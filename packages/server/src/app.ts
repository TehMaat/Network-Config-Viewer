// The server of Network Config Viewer: it serves the app and keeps the archive of the clients.
// It never reads the configurations: they are read in the browser, as before.

import { existsSync } from 'node:fs';
import { sep } from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import {
  Archive,
  ArchiveError,
  DEFAULT_ARCHIVE_LIMITS,
  type ArchiveLimits,
  type ClientIndex,
} from './archive.js';
import { localSession, requireAccess, serverAuth } from './auth.js';
import { MAX_MAP_BYTES } from './map.js';
import { MAX_MIGRATION_BYTES } from './migration.js';
import { MAX_RACK_BYTES } from './rack.js';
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
  /** The clock of the sessions and of the codes (tests). */
  now?: () => number;
}

/** Header names carrying the metadata of an uploaded file, whose body is the bytes. */
export const PATH_HEADER = 'x-ncv-path';
export const MODIFIED_HEADER = 'x-ncv-modified';

type IdParams = { id: string };
type FileParams = { id: string; fileId: string };

/** A file name for Content-Disposition, readable also by browsers without RFC 5987. */
function disposition(name: string): string {
  const ascii = name.replace(/[^A-Za-z0-9._ -]/g, '_') || 'download';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Who sees a client on a server for a team: the administrators always. */
const sees = (user: User | undefined, index: ClientIndex) =>
  user !== undefined && (user.role === 'admin' || !index.access || index.access.includes(user.id));

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const limits = { ...DEFAULT_ARCHIVE_LIMITS, ...options.limits };
  const archive = new Archive(options.dataDir, limits);
  await archive.init();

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
    // A client reserved to some users does not exist for the others.
    app.addHook('onRequest', async (request) => {
      if (!request.routeOptions.url?.startsWith('/api/clients/:id')) return;
      const index = await archive.get((request.params as IdParams).id);
      if (!sees(request.user, index)) throw new ArchiveError(404, 'not-found');
    });
  } else localSession(app);

  // Who may call each route on a server for a team; on this computer there are no users.
  const viewer = { config: { access: 'viewer' as const } };
  const editor = { config: { access: 'editor' as const } };
  const admin = { config: { access: 'admin' as const } };

  app.get('/api/clients', viewer, async (request) => ({
    clients: await archive.list(server ? (index) => sees(request.user, index) : undefined),
  }));

  app.post<{ Body: { name?: unknown } }>('/api/clients', editor, async (request, reply) => {
    reply.code(201);
    return archive.create(request.body?.name);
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
      async (request) => archive.setAccess(request.params.id, request.body?.users),
    );
  }

  app.patch<{ Params: IdParams; Body: { name?: unknown } }>(
    '/api/clients/:id',
    editor,
    async (request) => archive.rename(request.params.id, request.body?.name),
  );

  app.delete<{ Params: IdParams }>('/api/clients/:id', admin, async (request, reply) => {
    await archive.remove(request.params.id);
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
      reply.code(result.duplicate ? 200 : 201);
      return result;
    },
  );

  app.get<{ Params: FileParams }>(
    '/api/clients/:id/files/:fileId',
    viewer,
    async (request, reply) => {
      const index = await archive.get(request.params.id);
      const record = index.files.find((f) => f.id === request.params.fileId);
      if (!record) throw new ArchiveError(404, 'not-found');
      const bytes = await archive.readFileBytes(request.params.id, request.params.fileId);
      return reply
        .type('application/octet-stream')
        .header('content-disposition', disposition(record.path[record.path.length - 1]!))
        .send(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length));
    },
  );

  app.patch<{
    Params: FileParams;
    Body: { overrides?: unknown; pinnedAt?: unknown; proposed?: unknown };
  }>('/api/clients/:id/files/:fileId', editor, async (request) =>
    archive.updateFile(request.params.id, request.params.fileId, request.body ?? {}),
  );

  app.delete<{ Params: FileParams }>(
    '/api/clients/:id/files/:fileId',
    editor,
    async (request, reply) => {
      await archive.removeFile(request.params.id, request.params.fileId);
      return reply.code(204).send();
    },
  );

  // The map of the client changed by hand (#15, part 3), checked before it is written.
  app.get<{ Params: IdParams }>('/api/clients/:id/map', viewer, async (request) =>
    archive.readMap(request.params.id),
  );

  app.put<{ Params: IdParams; Body: unknown }>(
    '/api/clients/:id/map',
    { ...editor, bodyLimit: MAX_MAP_BYTES },
    async (request) => archive.writeMap(request.params.id, request.body),
  );

  // The racks of the client (#31), checked before they are written.
  app.get<{ Params: IdParams }>('/api/clients/:id/racks', viewer, async (request) =>
    archive.readRacks(request.params.id),
  );

  app.put<{ Params: IdParams; Body: unknown }>(
    '/api/clients/:id/racks',
    { ...editor, bodyLimit: MAX_RACK_BYTES },
    async (request) => archive.writeRacks(request.params.id, request.body),
  );

  // The choices of the conversions to FortiGate (#69), checked before they are written.
  app.get<{ Params: IdParams }>('/api/clients/:id/migrations', viewer, async (request) =>
    archive.readMigrations(request.params.id),
  );

  app.put<{ Params: IdParams; Body: unknown }>(
    '/api/clients/:id/migrations',
    { ...editor, bodyLimit: MAX_MIGRATION_BYTES },
    async (request) => archive.writeMigrations(request.params.id, request.body),
  );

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
      reply.code(201);
      return archive.importZip(zip);
    },
  );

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
