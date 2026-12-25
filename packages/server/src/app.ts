// The server of Network Config Viewer: it serves the app and keeps the archive of the clients.
// It never reads the configurations: they are read in the browser, as before.

import { existsSync } from 'node:fs';
import { sep } from 'node:path';
import type { Readable } from 'node:stream';
import fastifyStatic from '@fastify/static';
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import {
  Archive,
  ArchiveError,
  DEFAULT_ARCHIVE_LIMITS,
  DOCUMENT_KINDS,
  type ArchiveLimits,
  type ClientIndex,
  type DocumentKind,
  type FileRecord,
} from './archive.js';
import { localSession, requireAccess, serverAuth } from './auth.js';
import { backup, removeLeftovers, restore, type RestoreResult } from './backup.js';
import { Encryption } from './encryption.js';
import { encryptionRoutes, requireOpen, tries } from './encryption-routes.js';
import { changedParts, History, MAX_ENTRIES, type HistoryAction } from './history.js';
import { Vault } from './live/credentials.js';
import { MAX_DEVICES_BYTES } from './live/devices.js';
import { Places, Readings, type LiveSettings } from './live/readings.js';
import { liveRoutes } from './live/routes.js';
import { Watches } from './live/watches.js';
import { MAX_MAP_BYTES } from './map.js';
import { MAX_MIGRATION_BYTES } from './migration.js';
import { MAX_RACK_BYTES } from './rack.js';
import { Presence } from './presence.js';
import { REFUSAL_MESSAGES, refusal, SECURITY_HEADERS, type Protections } from './security.js';
import type { ServerSettings } from './settings.js';
import { Users, type User } from './users.js';

export interface AppOptions {
  /** Folder of the archive: in Docker, the volume of the data. */
  dataDir: string;
  /** Built files of the app; without them only the archive is served (tests). */
  webDir?: string;
  logger?: FastifyServerOptions['logger'];
  limits?: Partial<ArchiveLimits>;
  /** The server for a team (#104); without it, the app of this computer, without users. */
  server?: ServerSettings;
  /** Encrypts the passwords of the devices that someone saves (#108). */
  credentialsKey?: Buffer;
  /** Opens the encrypted archive at the start (#139), for who does not want to type it. */
  archivePassword?: string;
  /** The readings over SSH: shorter times, and devices on this computer (tests). */
  live?: LiveSettings;
  /** How long a device is followed without anyone asking (tests). */
  watchLease?: number;
  /** The clock of the sessions and of the codes (tests). */
  now?: () => number;
}

/** Header names carrying the metadata of an uploaded file, whose body is the bytes. */
export const PATH_HEADER = 'x-ncv-path';
export const MODIFIED_HEADER = 'x-ncv-modified';
/** The password, or the recovery key, of an encrypted backup to restore. */
export const SECRET_HEADER = 'x-ncv-secret';

type IdParams = { id: string };
type FileParams = { id: string; fileId: string };

/** A file name for Content-Disposition, readable also by browsers without RFC 5987. */
function disposition(name: string): string {
  const ascii = name.replace(/[^A-Za-z0-9._ -]/g, '_') || 'download';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

const fileName = (file: FileRecord) => file.path[file.path.length - 1]!;

function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Written like the names of the files, for the letters that a header does not carry. */
function decodeSecret(value: string | undefined): string {
  try {
    return decodeURIComponent(value ?? '').slice(0, 1000);
  } catch {
    return '';
  }
}

/** Who sees a client on a server for a team: the administrators always. */
const sees = (user: User | undefined, index: ClientIndex) =>
  user !== undefined && (user.role === 'admin' || !index.access || index.access.includes(user.id));

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const limits = { ...DEFAULT_ARCHIVE_LIMITS, ...options.limits };
  const archive = new Archive(options.dataDir, limits);
  await archive.init();
  await removeLeftovers(options.dataDir);
  const encryption = new Encryption(archive, (error) => app.log.error(error));

  const { server } = options;
  const app = Fastify({
    logger: options.logger ?? false,
    // Only the address given by the proxy next to the server: the others are written by who calls.
    trustProxy: server?.proxy ? (_address: string, hop: number) => hop === 0 : false,
    ...(server?.tls ? { https: { ...server.tls, minVersion: 'TLSv1.2' as const } } : {}),
  }) as unknown as FastifyInstance;
  requireAccess(app);

  // Every request: only to the names of the server; every change: only from the app.
  const protections: Protections = server
    ? { name: server.name, forwardedHttps: server.proxy && !server.tls }
    : {};
  app.addHook('onRequest', async (request, reply) => {
    const why = refusal(request.method, request.headers, protections);
    if (why) {
      reply.code(403).type('text/plain; charset=utf-8').send(REFUSAL_MESSAGES[why]);
      return reply;
    }
  });

  app.addHook('onSend', async (request, reply, payload) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) reply.header(name, value);
    if (request.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
    return payload;
  });

  // Files arrive as they are, without any encoding: what is saved is what was loaded.
  app.addContentTypeParser(
    ['application/octet-stream', 'application/zip'],
    { parseAs: 'buffer' },
    (_request, body, done) => done(null, body),
  );

  // A backup can be larger than the memory: it is read while it arrives.
  app.addContentTypeParser('application/gzip', (_request, body, done) => done(null, body));

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ArchiveError) {
      return reply.code(error.status).send({ error: error.code });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status === 413) return reply.code(413).send({ error: 'too-large' });
    if (status !== undefined && status >= 400 && status < 500) {
      return reply.code(status).send({ error: 'bad-request' });
    }
    request.log.error(error);
    return reply.code(500).send({ error: 'internal' });
  });

  app.get('/api/health', { config: { access: 'anyone' } }, async () => ({ ok: true }));

  if (server) {
    serverAuth(app, {
      settings: server,
      users: new Users(options.dataDir),
      ...(options.now ? { now: options.now } : {}),
    });
    requireOpen(app, archive);
    // A client reserved to some users does not exist for the others.
    app.addHook('onRequest', async (request) => {
      if (!request.routeOptions.url?.startsWith('/api/clients/:id')) return;
      const index = await archive.get((request.params as IdParams).id);
      if (!sees(request.user, index)) throw new ArchiveError(404, 'not-found');
    });
  } else {
    localSession(app);
    requireOpen(app, archive);
  }

  // Who may call each route on a server for a team; on this computer there are no users.
  const viewer = { config: { access: 'viewer' as const } };
  const editor = { config: { access: 'editor' as const } };
  const admin = { config: { access: 'admin' as const } };

  app.get('/api/clients', viewer, async (request) => ({
    clients: await archive.list(server ? (index) => sees(request.user, index) : undefined),
  }));

  // Who changed what (#106), only where there are users to tell apart.
  const history = new History(archive.disk, options.now);
  const record = async (
    request: FastifyRequest,
    id: string | null,
    action: HistoryAction,
    what?: string[],
  ) => {
    if (!request.user) return;
    const dir = id === null ? archive.root : archive.clientDir(id);
    await history.add(dir, request.user.name, action, what);
  };

  app.post<{ Body: { name?: unknown } }>('/api/clients', editor, async (request, reply) => {
    const client = await archive.create(request.body?.name);
    await record(request, client.id, 'created', [client.name]);
    reply.code(201);
    return client;
  });

  app.get<{ Params: IdParams }>('/api/clients/:id', viewer, async (request) => {
    const index = await archive.get(request.params.id);
    if (!server || request.user?.role === 'admin') return index;
    const { access: _access, ...rest } = index;
    return rest;
  });

  if (server) {
    app.put<{ Params: IdParams; Body: { users?: unknown } }>(
      '/api/clients/:id/access',
      admin,
      async (request) => {
        const client = await archive.setAccess(request.params.id, request.body?.users);
        await record(request, client.id, 'access');
        return client;
      },
    );

    app.get<{ Params: IdParams }>('/api/clients/:id/history', viewer, async (request) => {
      const entries = await history.read(archive.clientDir(request.params.id));
      return { entries: entries.slice(-MAX_ENTRIES).reverse() };
    });

    // What the page asks every few seconds: what the others have changed, and who is there.
    const presence = new Presence(options.now);
    app.get<{ Params: IdParams }>(
      '/api/clients/:id/state',
      { config: { access: 'viewer', onItsOwn: true } },
      async (request) => {
        const { id } = request.params;
        const user = request.user!;
        const entries = await history.read(archive.clientDir(id));
        const files = entries.findLast((e) => e.action.startsWith('file-') && e.by !== user.name);
        return {
          tags: await archive.tags(id),
          by: Object.fromEntries(
            DOCUMENT_KINDS.flatMap((kind) => {
              const last = entries.findLast((e) => e.action === kind);
              return last ? [[kind, last.by]] : [];
            }),
          ),
          ...(files ? { files: { at: files.at, by: files.by } } : {}),
          others: presence.seen(id, user),
        };
      },
    );
  }

  app.patch<{ Params: IdParams; Body: { name?: unknown } }>(
    '/api/clients/:id',
    editor,
    async (request) => {
      const { name: before } = await archive.get(request.params.id);
      const client = await archive.rename(request.params.id, request.body?.name);
      await record(request, client.id, 'renamed', [before, client.name]);
      return client;
    },
  );

  app.delete<{ Params: IdParams }>('/api/clients/:id', admin, async (request, reply) => {
    const { name } = await archive.get(request.params.id);
    await archive.remove(request.params.id);
    history.forget(archive.clientDir(request.params.id));
    await record(request, null, 'deleted', [name]);
    return reply.code(204).send();
  });

  app.post<{ Params: IdParams; Body: Buffer }>(
    '/api/clients/:id/files',
    { ...editor, bodyLimit: limits.maxFileBytes },
    async (request, reply) => {
      if (!Buffer.isBuffer(request.body)) throw new ArchiveError(415, 'bytes-expected');
      let path: unknown;
      try {
        path = JSON.parse(decodeURIComponent(header(request.headers[PATH_HEADER]) ?? ''));
      } catch {
        throw new ArchiveError(400, 'invalid-path');
      }
      const modified = header(request.headers[MODIFIED_HEADER]);
      const bytes = new Uint8Array(
        request.body.buffer,
        request.body.byteOffset,
        request.body.length,
      );
      const result = await archive.addFile(request.params.id, bytes, path, modified);
      if (!result.duplicate) {
        await record(request, request.params.id, 'file-added', [fileName(result.record)]);
      }
      reply.code(result.duplicate ? 200 : 201);
      return result;
    },
  );

  app.get<{ Params: FileParams }>(
    '/api/clients/:id/files/:fileId',
    viewer,
    async (request, reply) => {
      const index = await archive.get(request.params.id);
      const file = index.files.find((f) => f.id === request.params.fileId);
      if (!file) throw new ArchiveError(404, 'not-found');
      const bytes = await archive.readFileBytes(request.params.id, request.params.fileId);
      return reply
        .type('application/octet-stream')
        .header('content-disposition', disposition(fileName(file)))
        .send(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length));
    },
  );

  app.patch<{
    Params: FileParams;
    Body: { overrides?: unknown; pinnedAt?: unknown; proposed?: unknown };
  }>('/api/clients/:id/files/:fileId', editor, async (request) => {
    const { id, fileId } = request.params;
    const file = await archive.updateFile(id, fileId, request.body ?? {});
    await record(request, id, 'file-corrected', [fileName(file)]);
    return file;
  });

  app.delete<{ Params: FileParams }>(
    '/api/clients/:id/files/:fileId',
    editor,
    async (request, reply) => {
      const { id, fileId } = request.params;
      await record(request, id, 'file-removed', [fileName(await archive.removeFile(id, fileId))]);
      return reply.code(204).send();
    },
  );

  /**
   * A document of the client, checked before it is written. The version goes in the ETag (#106):
   * a change says which one it starts from, and is refused if someone has changed it since. On a
   * server for a team it must say it; on this computer it may not.
   */
  const document = (url: string, kind: DocumentKind, bodyLimit: number) => {
    const tagged = (reply: FastifyReply, tag: string) => reply.header('etag', `"${tag}"`);

    app.get<{ Params: IdParams }>(url, viewer, async (request, reply) => {
      const { doc, tag } = await archive.readDocument(request.params.id, kind);
      tagged(reply, tag);
      return doc;
    });

    app.put<{ Params: IdParams; Body: unknown }>(
      url,
      { ...editor, bodyLimit },
      async (request, reply) => {
        const { id } = request.params;
        const expected = /^"([a-z0-9]+)"$/.exec(header(request.headers['if-match']) ?? '')?.[1];
        if (server && expected === undefined) throw new ArchiveError(428, 'version-needed');
        try {
          const saved = await archive.writeDocument(id, kind, request.body, expected);
          if (kind === 'device') await live.pruned(id);
          const parts = changedParts(kind, saved.before, saved.doc);
          if (parts.length > 0) await record(request, id, kind, parts);
          tagged(reply, saved.tag);
          return saved.doc;
        } catch (error) {
          if (!(error instanceof ArchiveError) || error.code !== 'changed') throw error;
          const entries = server ? await history.read(archive.clientDir(id)) : [];
          const last = entries.findLast((e) => e.action === kind);
          return reply
            .code(409)
            .send({ error: 'changed', ...(last ? { by: last.by, at: last.at } : {}) });
        }
      },
    );
  };
  // The map changed by hand (#15, part 3), the racks (#31) and the conversions (#69).
  document('/api/clients/:id/map', 'map', MAX_MAP_BYTES);
  document('/api/clients/:id/racks', 'rack', MAX_RACK_BYTES);
  document('/api/clients/:id/migrations', 'migration', MAX_MIGRATION_BYTES);

  // The devices read over SSH (#108): where they are, and the readings.
  const places = new Places();
  const live = liveRoutes(app, {
    archive,
    vault: new Vault(options.credentialsKey ?? null, archive.disk),
    readings: new Readings(options.live, places),
    watches: new Watches(options.live, places, options.watchLease),
    now: options.now ?? Date.now,
    record: (request, id, action, what) => record(request, id, action, what),
  });
  document('/api/clients/:id/devices', 'device', MAX_DEVICES_BYTES);

  app.get<{ Params: IdParams }>('/api/clients/:id/export', viewer, async (request, reply) => {
    const { name, zip } = await archive.exportZip(request.params.id);
    return reply
      .type('application/zip')
      .header('content-disposition', disposition(`${name}.zip`))
      .send(Buffer.from(zip.buffer, zip.byteOffset, zip.length));
  });

  app.post<{ Body: Buffer }>(
    '/api/import',
    { ...editor, bodyLimit: limits.maxImportBytes },
    async (request, reply) => {
      if (!Buffer.isBuffer(request.body)) throw new ArchiveError(415, 'bytes-expected');
      const zip = new Uint8Array(request.body.buffer, request.body.byteOffset, request.body.length);
      const client = await archive.importZip(zip);
      await record(request, client.id, 'imported', [client.name]);
      reply.code(201);
      return client;
    },
  );

  // The encryption of the archive (#139), and the wrong passwords of the backups with it.
  const passwords = tries(options.now);
  encryptionRoutes(app, {
    encryption,
    tries: passwords,
    record: (request, action) => record(request, null, action),
  });
  if (options.archivePassword !== undefined && archive.disk.closed) {
    await encryption.open(options.archivePassword, true).catch((error: unknown) => {
      if (!(error instanceof ArchiveError)) throw error;
      // The app starts anyway: the right one can be typed.
      app.log.error('NCV_ARCHIVE_PASSWORD_FILE: it does not open the archive.');
    });
  }

  // The whole archive (#106): a copy to keep elsewhere, and what is missing brought back.
  app.get('/api/backup', admin, async (request, reply) => {
    const release = encryption.hold();
    let copy: Readable;
    try {
      await record(request, null, 'backup');
      copy = backup(archive, { users: false });
    } catch (error) {
      release();
      throw error;
    }
    copy.once('close', release);
    const day = new Date(options.now?.() ?? Date.now()).toISOString().slice(0, 10);
    return reply
      .type('application/gzip')
      .header('content-disposition', disposition(`ncv-backup-${day}.tar.gz`))
      .send(copy);
  });

  app.post<{ Body: Readable }>('/api/restore', admin, async (request, reply) => {
    const { body } = request;
    if (typeof body?.pipe !== 'function') throw new ArchiveError(415, 'bytes-expected');
    const release = encryption.hold();
    let result: RestoreResult;
    try {
      const given = decodeSecret(header(request.headers[SECRET_HEADER]));
      const run = () =>
        restore(archive, body, {
          users: false,
          ...(given ? { secret: async () => given } : {}),
        });
      result = given ? await passwords.guard(request, reply, run) : await run();
    } finally {
      release();
    }
    if (result.restored.length > 0) await record(request, null, 'restored', result.restored);
    return result;
  });

  if (server) {
    app.get('/api/activity', admin, async () => {
      const entries = await history.read(archive.root);
      return { entries: entries.slice(-MAX_ENTRIES).reverse() };
    });
  }

  const webDir = options.webDir && existsSync(options.webDir) ? options.webDir : undefined;
  if (webDir) {
    await app.register(fastifyStatic, {
      root: webDir,
      index: ['index.html'],
      // File names under assets/ contain a hash of their content: cached forever.
      setHeaders: (res, path) => {
        res.header(
          'cache-control',
          path.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
      },
    });
  }

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/') || !webDir || request.method !== 'GET') {
      return reply.code(404).send({ error: 'not-found' });
    }
    return reply.header('cache-control', 'no-cache').sendFile('index.html');
  });

  return app;
}
