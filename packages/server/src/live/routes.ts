// The devices of a client read over SSH (#108) or with their API (#112): who may change the client
// starts a reading, asks how it is going, stops it; or follows its ports (#127). The passwords and the tokens arrive here and
// go to the device: no answer has them.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ArchiveError, type Archive } from '../archive.js';
import type { HistoryAction } from '../history.js';
import { isApi, tokenOnly } from './commands.js';
import type { Vault } from './credentials.js';
import type { Device } from './devices.js';
import type { Readings } from './readings.js';
import type { LiveFile } from './read.js';
import type { Credentials } from './ssh.js';
import type { Watches } from './watches.js';

interface LiveDeps {
  archive: Archive;
  vault: Vault;
  readings: Readings;
  watches: Watches;
  now: () => number;
  record(request: FastifyRequest, id: string, action: HistoryAction, what: string[]): Promise<void>;
}

type Params = { id: string };
type DeviceParams = Params & { deviceId: string };
type ReadingParams = Params & { readingId: string };
type WatchParams = Params & { watchId: string };

interface ReadBody {
  user?: unknown;
  password?: unknown;
  enable?: unknown;
  save?: unknown;
  timeZone?: unknown;
}

const MAX_SECRET = 500;

/** What is typed to get in, or null to use what is saved. */
function typed(body: ReadBody, token: boolean): Credentials | null {
  const secret = (value: unknown, code: string): string => {
    // A line break would be another command.
    if (typeof value !== 'string' || value.length === 0 || value.length > MAX_SECRET) {
      throw new ArchiveError(400, code);
    }
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(value)) throw new ArchiveError(400, code);
    return value;
  };
  if (body.password === undefined) return null;
  return {
    // Without a user, what is typed is the token of the API.
    user:
      token && (body.user === undefined || body.user === '')
        ? ''
        : secret(body.user, 'invalid-credentials'),
    password: secret(body.password, 'invalid-credentials'),
    ...(body.enable !== undefined && body.enable !== ''
      ? { enable: secret(body.enable, 'invalid-credentials') }
      : {}),
  };
}

/** "SW-HQ-CORE_2026-12-24_1015.txt", at the time of who reads. */
export function logName(
  name: string,
  time: number,
  timeZone: unknown,
  extension: LiveFile['extension'] = 'txt',
): string {
  const options = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  } as const;
  let format: Intl.DateTimeFormat;
  try {
    const zone = typeof timeZone === 'string' ? timeZone : 'UTC';
    format = new Intl.DateTimeFormat('en', { ...options, timeZone: zone });
  } catch {
    format = new Intl.DateTimeFormat('en', { ...options, timeZone: 'UTC' });
  }
  const parts = Object.fromEntries(format.formatToParts(time).map((p) => [p.type, p.value]));
  const safe = name.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80);
  return `${safe}_${parts.year}-${parts.month}-${parts.day}_${parts.hour}${parts.minute}.${extension}`;
}

export function liveRoutes(app: FastifyInstance, deps: LiveDeps) {
  const { archive, vault, readings, watches } = deps;
  const editor = { config: { access: 'editor' as const } };
  app.addHook('onClose', async () => {
    await Promise.all([readings.close(), watches.close()]);
  });

  const devicesOf = async (id: string): Promise<Device[]> =>
    (await archive.readDocument(id, 'device')).doc.devices ?? [];
  const find = async ({ id, deviceId }: DeviceParams): Promise<Device> => {
    const device = (await devicesOf(id)).find((d) => d.id === deviceId);
    if (!device) throw new ArchiveError(404, 'not-found');
    return device;
  };

  /** What was typed to get in, and what gets in: the same, or what is saved. */
  const wayIn = async (id: string, device: Device, body: ReadBody) => {
    const given = typed(body, isApi(device.kind));
    const credentials = given ?? (await vault.open(archive.clientDir(id), id, device));
    const wrong = tokenOnly(device.kind) && credentials?.user;
    if (!credentials || wrong) throw new ArchiveError(400, 'credentials-needed');
    return {
      credentials,
      /** Once the device has let in: only then they are known to be good. */
      async save() {
        if (!given || body.save !== true) return;
        await vault.save(archive.clientDir(id), id, device, given);
      },
    };
  };

  // Which devices have a password saved, and for which user: never the password.
  app.get<{ Params: Params }>('/api/clients/:id/credentials', editor, async (request) => {
    const { id } = request.params;
    const devices = await devicesOf(id);
    return {
      available: vault.available,
      saved: await vault.saved(archive.clientDir(id), id, devices),
    };
  });

  app.delete<{ Params: DeviceParams }>(
    '/api/clients/:id/credentials/:deviceId',
    editor,
    async (request, reply) => {
      const { id, deviceId } = request.params;
      await archive.get(id);
      await vault.forget(archive.clientDir(id), (d) => d === deviceId);
      return reply.code(204).send();
    },
  );

  app.post<{ Params: DeviceParams; Body: ReadBody | null }>(
    '/api/clients/:id/devices/:deviceId/read',
    editor,
    async (request, reply) => {
      const { id } = request.params;
      const device = await find(request.params);
      const body = request.body ?? {};
      const { credentials, save } = await wayIn(id, device, body);
      const time = deps.now();
      const reading = readings.start(
        id,
        device,
        credentials,
        async ({ name, extension, data }) => {
          const path = [logName(name, time, body.timeZone, extension)];
          return (await archive.addFile(id, data, path, undefined, device.id)).record;
        },
        async () => {
          await save();
          // Nothing of NetBox is in the client yet.
          if (device.kind !== 'netbox') await deps.record(request, id, 'file-read', [device.name]);
        },
      );
      return reply.code(202).send(reading);
    },
  );

  app.get<{ Params: ReadingParams }>(
    '/api/clients/:id/readings/:readingId',
    editor,
    async (request) => readings.get(request.params.id, request.params.readingId),
  );

  app.get<{ Params: ReadingParams }>(
    '/api/clients/:id/readings/:readingId/data',
    editor,
    async (request, reply) =>
      reply
        .type('application/json; charset=utf-8')
        .send(readings.data(request.params.id, request.params.readingId)),
  );

  app.delete<{ Params: ReadingParams }>(
    '/api/clients/:id/readings/:readingId',
    editor,
    async (request, reply) => {
      await readings.stop(request.params.id, request.params.readingId);
      return reply.code(204).send();
    },
  );

  app.post<{ Params: DeviceParams; Body: ReadBody | null }>(
    '/api/clients/:id/devices/:deviceId/watch',
    editor,
    async (request, reply) => {
      const { id } = request.params;
      const device = await find(request.params);
      const { credentials, save } = await wayIn(id, device, request.body ?? {});
      const owner = request.user?.id ?? '';
      return reply.code(202).send(await watches.start(id, device, credentials, owner, save));
    },
  );

  app.get<{ Params: WatchParams; Querystring: { after?: string } }>(
    '/api/clients/:id/watches/:watchId',
    editor,
    async (request) =>
      watches.get(request.params.id, request.params.watchId, Number(request.query.after ?? 0)),
  );

  app.delete<{ Params: WatchParams }>(
    '/api/clients/:id/watches/:watchId',
    editor,
    async (request, reply) => {
      await watches.stop(request.params.id, request.params.watchId);
      return reply.code(204).send();
    },
  );

  return {
    /** The devices have changed: the passwords of those that are gone go too. */
    async pruned(id: string): Promise<void> {
      const left = new Set((await devicesOf(id)).map((d) => d.id));
      await vault.forget(archive.clientDir(id), (d) => !left.has(d));
    },
  };
}
