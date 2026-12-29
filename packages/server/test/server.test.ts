import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp, MODIFIED_HEADER, PATH_HEADER, type AppOptions } from '../src/app.js';
import type { ClientIndex, ClientSummary, FileRecord } from '../src/archive.js';
import { cleanMap, MAX_MAP_BYTES, type MapFile } from '../src/map.js';
import { cleanMigration, MAX_MIGRATION_BYTES, type MigrationFile } from '../src/migration.js';
import { cleanRacks, MAX_RACK_BYTES, type RackFile } from '../src/rack.js';
import { hostName, isLocalHost, SECURITY_HEADERS } from '../src/security.js';

// Synthetic content only. Bytes that must survive unchanged: BOM, CRLF, a byte that is not
// valid UTF-8, trailing spaces.
const CONFIG = Uint8Array.from([
  0xef,
  0xbb,
  0xbf,
  ...strToU8('hostname SW-ESEMPIO\r\ninterface Gi1/0/1 \r\n description caf'),
  0xe8,
  ...strToU8('\r\n'),
]);
const OTHER = strToU8('config system global\n    set hostname "FGT-ESEMPIO"\nend\n');

const apps: FastifyInstance[] = [];
const HOST = 'localhost:8080';
const CHANGE = { host: HOST, 'x-ncv-request': '1' };

async function start(
  options: Partial<AppOptions> = {},
  dataDir = mkdtempSync(join(tmpdir(), 'ncv-')),
) {
  const app = await buildApp({ dataDir, ...options });
  apps.push(app);
  return { app, dataDir };
}

afterEach(async () => {
  while (apps.length > 0) await apps.pop()!.close();
});

async function createClient(app: FastifyInstance, name = 'Cliente di prova') {
  const res = await app.inject({
    method: 'POST',
    url: '/api/clients',
    headers: CHANGE,
    payload: { name },
  });
  expect(res.statusCode).toBe(201);
  return res.json<ClientSummary>();
}

async function upload(
  app: FastifyInstance,
  client: string,
  bytes: Uint8Array,
  path: string[],
  extra: Record<string, string> = {},
) {
  return app.inject({
    method: 'POST',
    url: `/api/clients/${client}/files`,
    headers: {
      ...CHANGE,
      'content-type': 'application/octet-stream',
      [PATH_HEADER]: encodeURIComponent(JSON.stringify(path)),
      ...extra,
    },
    payload: Buffer.from(bytes),
  });
}

describe('protections', () => {
  it('knows the names of this computer', () => {
    expect(hostName('LOCALHOST:8080')).toBe('localhost');
    expect(hostName('[::1]:8080')).toBe('[::1]');
    expect(isLocalHost('127.0.0.1:9090')).toBe(true);
    expect(isLocalHost('localhost.evil.example')).toBe(false);
    expect(isLocalHost('evil.example:8080')).toBe(false);
    expect(isLocalHost(undefined)).toBe(false);
  });

  it('answers only to localhost, 127.0.0.1 and [::1], against DNS rebinding', async () => {
    const { app } = await start();
    for (const host of ['localhost:8080', '127.0.0.1:8080', '[::1]:8080']) {
      const res = await app.inject({ url: '/api/clients', headers: { host } });
      expect(res.statusCode, host).toBe(200);
    }
    for (const host of ['evil.example', 'evil.example:8080', 'localhost.evil.example']) {
      const res = await app.inject({ url: '/api/clients', headers: { host } });
      expect(res.statusCode, host).toBe(403);
      // The answer says which names are accepted (#15).
      expect(res.body, host).toContain('[::1]');
    }
  });

  it('accepts changes only from the app', async () => {
    const { app } = await start();
    const post = (headers: Record<string, string>) =>
      app.inject({ method: 'POST', url: '/api/clients', headers, payload: { name: 'X' } });
    expect((await post({ host: HOST })).statusCode).toBe(403);
    expect((await post({ ...CHANGE, origin: 'http://evil.example' })).statusCode).toBe(403);
    expect((await post({ ...CHANGE, origin: 'null' })).statusCode).toBe(403);
    expect((await post({ ...CHANGE, origin: 'http://localhost:9999' })).statusCode).toBe(403);
    expect((await post({ ...CHANGE, 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
    expect((await post({ ...CHANGE, origin: `http://${HOST}` })).statusCode).toBe(201);
    expect((await post({ ...CHANGE, 'sec-fetch-site': 'same-origin' })).statusCode).toBe(201);
    // No CORS: a preflight from another site gets no permission.
    const preflight = await app.inject({
      method: 'OPTIONS',
      url: '/api/clients',
      headers: {
        host: HOST,
        origin: 'http://evil.example',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'x-ncv-request',
      },
    });
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
    expect(preflight.headers['access-control-allow-headers']).toBeUndefined();
  });

  it('sends the security headers, and never keeps the archive in a cache', async () => {
    const { app } = await start();
    const res = await app.inject({ url: '/api/clients', headers: { host: HOST } });
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect(res.headers[name.toLowerCase()]).toBe(value);
    }
    expect(res.headers['content-security-policy']).toContain("connect-src 'self'");
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('chooses the names of the files on disk', async () => {
    const { app, dataDir } = await start();
    const client = await createClient(app);
    const res = await upload(app, client.id, CONFIG, ['../../../etc/passwd', '..\\..\\x.conf']);
    expect(res.statusCode).toBe(201);
    const record = res.json<{ record: FileRecord }>().record;
    expect(record.path).toEqual(['../../../etc/passwd', '..\\..\\x.conf']);
    expect(readdirSync(join(dataDir, 'clients', client.id, 'files'))).toEqual([record.id]);
    expect(readdirSync(dataDir)).toEqual(['clients']);
    // Ids that are not the server's own reach nothing.
    for (const url of [
      `/api/clients/..%2F..%2Fetc/files/${record.id}`,
      `/api/clients/${client.id}/files/..%2Fclient.json`,
    ]) {
      expect((await app.inject({ url, headers: { host: HOST } })).statusCode).toBe(404);
    }
  });

  it('limits the size of what it receives', async () => {
    const { app } = await start({ limits: { maxFileBytes: 16, maxFiles: 1 } });
    const client = await createClient(app);
    expect((await upload(app, client.id, CONFIG, ['big.txt'])).statusCode).toBe(413);
    expect((await upload(app, client.id, strToU8('hostname A\n'), ['a.txt'])).statusCode).toBe(201);
    expect((await upload(app, client.id, strToU8('hostname B\n'), ['b.txt'])).statusCode).toBe(413);
  });
});

describe('clients', () => {
  it('creates, lists, renames and deletes clients', async () => {
    const { app } = await start();
    const b = await createClient(app, 'Beta Srl');
    const a = await createClient(app, '  Alfa SpA  ');
    expect(a.name).toBe('Alfa SpA');
    const list = await app.inject({ url: '/api/clients', headers: { host: HOST } });
    expect(list.json<{ clients: ClientSummary[] }>().clients.map((c) => c.name)).toEqual([
      'Alfa SpA',
      'Beta Srl',
    ]);
    const renamed = await app.inject({
      method: 'PATCH',
      url: `/api/clients/${b.id}`,
      headers: CHANGE,
      payload: { name: 'Gamma Srl' },
    });
    expect(renamed.json<ClientSummary>().name).toBe('Gamma Srl');
    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/clients/${a.id}`,
      headers: CHANGE,
    });
    expect(removed.statusCode).toBe(204);
    expect(
      (await app.inject({ url: `/api/clients/${a.id}`, headers: { host: HOST } })).statusCode,
    ).toBe(404);
  });

  it('refuses empty, long or strange names', async () => {
    const { app } = await start();
    for (const name of ['', '   ', 'x'.repeat(101), 'a\nb', 42, undefined]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/clients',
        headers: CHANGE,
        payload: { name },
      });
      expect(res.statusCode, String(name)).toBe(400);
    }
  });
});

describe('files', () => {
  it('keeps every file byte for byte, once', async () => {
    const { app } = await start();
    const client = await createClient(app);
    const res = await upload(app, client.id, CONFIG, ['backup.zip', 'sede/sw.txt'], {
      [MODIFIED_HEADER]: '2025-11-03T10:21:33.000Z',
    });
    expect(res.statusCode).toBe(201);
    const { record } = res.json<{ record: FileRecord }>();
    expect(record).toMatchObject({
      path: ['backup.zip', 'sede/sw.txt'],
      size: CONFIG.length,
      modifiedAt: '2025-11-03T10:21:33.000Z',
      overrides: {},
    });
    const download = await app.inject({
      url: `/api/clients/${client.id}/files/${record.id}`,
      headers: { host: HOST },
    });
    expect(download.headers['content-type']).toBe('application/octet-stream');
    expect(download.headers['content-disposition']).toContain("filename*=UTF-8''sede%2Fsw.txt");
    expect(new Uint8Array(download.rawPayload)).toEqual(CONFIG);

    // The same bytes again: the file already there.
    const again = await upload(app, client.id, CONFIG, ['copia.txt']);
    expect(again.statusCode).toBe(200);
    expect(again.json<{ record: FileRecord; duplicate: boolean }>()).toMatchObject({
      duplicate: true,
      record: { id: record.id },
    });
    const index = await app.inject({ url: `/api/clients/${client.id}`, headers: { host: HOST } });
    expect(index.json<ClientIndex>().files).toHaveLength(1);
  });

  it('keeps the corrections and the choice of the current configuration', async () => {
    const { app } = await start();
    const client = await createClient(app);
    const { record } = (await upload(app, client.id, OTHER, ['fgt.conf'])).json<{
      record: FileRecord;
    }>();
    const patch = (payload: object) =>
      app.inject({
        method: 'PATCH',
        url: `/api/clients/${client.id}/files/${record.id}`,
        headers: CHANGE,
        payload,
      });
    const changed = await patch({
      overrides: { hostname: 'FGT-SEDE', os: '' },
      pinnedAt: '2026-11-21T10:00:00Z',
    });
    expect(changed.json<FileRecord>()).toMatchObject({
      overrides: { hostname: 'FGT-SEDE', os: '' },
      pinnedAt: '2026-11-21T10:00:00.000Z',
    });
    expect((await patch({ pinnedAt: null })).json<FileRecord>().pinnedAt).toBeUndefined();
    expect((await patch({ overrides: { password: 'x' } })).statusCode).toBe(400);
    expect((await patch({ overrides: { hostname: 'a\u0000b' } })).statusCode).toBe(400);
    expect((await patch({ pinnedAt: 'ieri' })).statusCode).toBe(400);
    // A configuration made by the app (#69): a proposal, until the user says otherwise.
    expect((await patch({ proposed: true })).json<FileRecord>().proposed).toBe(true);
    expect((await patch({ proposed: null })).json<FileRecord>().proposed).toBeUndefined();
    expect((await patch({ proposed: false })).statusCode).toBe(400);
    expect((await patch({ proposed: 'sì' })).statusCode).toBe(400);

    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/clients/${client.id}/files/${record.id}`,
      headers: CHANGE,
    });
    expect(removed.statusCode).toBe(204);
    const index = await app.inject({ url: `/api/clients/${client.id}`, headers: { host: HOST } });
    expect(index.json<ClientIndex>().files).toEqual([]);
  });

  it('keeps everything after a restart', async () => {
    const first = await start();
    const client = await createClient(first.app);
    const { record } = (await upload(first.app, client.id, CONFIG, ['sw.txt'])).json<{
      record: FileRecord;
    }>();
    await first.app.close();
    apps.length = 0;

    const { app } = await start({}, first.dataDir);
    const list = await app.inject({ url: '/api/clients', headers: { host: HOST } });
    expect(list.json<{ clients: ClientSummary[] }>().clients).toMatchObject([
      { id: client.id, name: client.name, files: 1, size: CONFIG.length },
    ]);
    const download = await app.inject({
      url: `/api/clients/${client.id}/files/${record.id}`,
      headers: { host: HOST },
    });
    expect(new Uint8Array(download.rawPayload)).toEqual(CONFIG);
  });

  it('accepts only bytes as the content of a file', async () => {
    const { app } = await start();
    const client = await createClient(app);
    const res = await app.inject({
      method: 'POST',
      url: `/api/clients/${client.id}/files`,
      headers: { ...CHANGE, [PATH_HEADER]: encodeURIComponent('["a.txt"]') },
      payload: { text: 'hostname A' },
    });
    expect(res.statusCode).toBe(415);
    const noPath = await app.inject({
      method: 'POST',
      url: `/api/clients/${client.id}/files`,
      headers: { ...CHANGE, 'content-type': 'application/octet-stream' },
      payload: Buffer.from('hostname A'),
    });
    expect(noPath.statusCode).toBe(400);
  });
});

describe('export and import', () => {
  async function exported(app: FastifyInstance, client: string) {
    const res = await app.inject({ url: `/api/clients/${client}/export`, headers: { host: HOST } });
    expect(res.headers['content-type']).toBe('application/zip');
    return new Uint8Array(res.rawPayload);
  }

  const importZip = (app: FastifyInstance, zip: Uint8Array) =>
    app.inject({
      method: 'POST',
      url: '/api/import',
      headers: { ...CHANGE, 'content-type': 'application/zip' },
      payload: Buffer.from(zip),
    });

  it('exports a client in a zip file and imports it back, byte for byte', async () => {
    const { app } = await start();
    const client = await createClient(app, 'Esempio Srl');
    const one = (await upload(app, client.id, CONFIG, ['backup.zip', 'sede/sw.txt'])).json<{
      record: FileRecord;
    }>().record;
    await upload(app, client.id, OTHER, ['fgt.conf']);
    await app.inject({
      method: 'PATCH',
      url: `/api/clients/${client.id}/files/${one.id}`,
      headers: CHANGE,
      payload: { overrides: { hostname: 'SW-SEDE' }, pinnedAt: '2026-11-21T10:00:00Z' },
    });

    const zip = await exported(app, client.id);
    // Readable also by hand: an index and the original files with their names.
    const entries = unzipSync(zip);
    expect(Object.keys(entries).sort()).toEqual([
      'client.json',
      'files/0001-sw.txt',
      'files/0002-fgt.conf',
    ]);
    expect(entries['files/0001-sw.txt']).toEqual(CONFIG);
    expect(JSON.parse(strFromU8(entries['client.json']!))).toMatchObject({
      format: 'ncv-client-export',
      name: 'Esempio Srl',
    });

    const imported = await importZip(app, zip);
    expect(imported.statusCode).toBe(201);
    const copy = imported.json<ClientSummary>();
    expect(copy.id).not.toBe(client.id);
    expect(copy).toMatchObject({ name: 'Esempio Srl', files: 2 });
    const index = (
      await app.inject({ url: `/api/clients/${copy.id}`, headers: { host: HOST } })
    ).json<ClientIndex>();
    expect(index.files.map((f) => f.path)).toEqual([['backup.zip', 'sede/sw.txt'], ['fgt.conf']]);
    expect(index.files[0]).toMatchObject({
      overrides: { hostname: 'SW-SEDE' },
      pinnedAt: '2026-11-21T10:00:00.000Z',
    });
    for (const [record, bytes] of [
      [index.files[0]!, CONFIG],
      [index.files[1]!, OTHER],
    ] as const) {
      const download = await app.inject({
        url: `/api/clients/${copy.id}/files/${record.id}`,
        headers: { host: HOST },
      });
      expect(new Uint8Array(download.rawPayload)).toEqual(bytes);
    }
  });

  it('refuses a damaged or foreign zip file, and keeps nothing of it', async () => {
    const { app, dataDir } = await start();
    const client = await createClient(app);
    await upload(app, client.id, CONFIG, ['sw.txt']);
    const entries = unzipSync(await exported(app, client.id));
    const before = readdirSync(join(dataDir, 'clients'));

    const changed = { ...entries, 'files/0001-sw.txt': strToU8('hostname ALTRO\n') };
    const corrupt = await importZip(app, zipSync(changed));
    expect(corrupt.statusCode).toBe(400);
    expect(corrupt.json()).toEqual({ error: 'corrupt-file' });

    const foreign = zipSync({ 'client.json': strToU8('{"format":"altro"}') });
    expect((await importZip(app, foreign)).statusCode).toBe(400);
    expect((await importZip(app, strToU8('non sono uno zip'))).statusCode).toBe(400);
    expect(readdirSync(join(dataDir, 'clients'))).toEqual(before);
  });
});

describe('the map changed by hand', () => {
  // The map of the example client: the same file is checked by the tests of the core.
  const EXAMPLE = JSON.parse(
    readFileSync(new URL('../../../samples/mappa-esempio.json', import.meta.url), 'utf8'),
  ) as MapFile;

  const putMap = (
    app: FastifyInstance,
    client: string,
    map: unknown,
    headers: Record<string, string> = CHANGE,
  ) =>
    app.inject({
      method: 'PUT',
      url: `/api/clients/${client}/map`,
      headers: { ...headers, 'content-type': 'application/json' },
      // A string is sent as it is: JSON that an object literal of JavaScript cannot write.
      payload: typeof map === 'string' ? map : JSON.stringify(map),
    });
  const getMap = (app: FastifyInstance, client: string) =>
    app.inject({ url: `/api/clients/${client}/map`, headers: { host: HOST } });

  it('accepts the map of the example client as it is', () => {
    const { updatedAt: _updatedAt, ...rest } = EXAMPLE;
    expect(cleanMap(EXAMPLE)).toEqual(rest);
  });

  it('keeps the map of a client next to its index, readable by hand', async () => {
    const { app, dataDir } = await start();
    const client = await createClient(app);
    // No map yet: an empty one.
    expect((await getMap(app, client.id)).json()).toEqual({ format: 'ncv-map', version: 1 });

    const before = Date.now();
    const saved = await putMap(app, client.id, EXAMPLE);
    expect(saved.statusCode).toBe(200);
    const map = saved.json<MapFile>();
    expect(map.links).toEqual(EXAMPLE.links);
    // The time of the change is the server's.
    expect(Date.parse(map.updatedAt!)).toBeGreaterThanOrEqual(before - 1000);
    expect((await getMap(app, client.id)).json()).toEqual(map);
    const file = readFileSync(join(dataDir, 'clients', client.id, 'map.json'), 'utf8');
    expect(file).toBe(`${JSON.stringify(map, null, 2)}\n`);
    expect(readdirSync(join(dataDir, 'clients', client.id)).sort()).toEqual([
      'client.json',
      'files',
      'map.json',
    ]);

    // After a restart of the server, the map is still there.
    const again = await start({}, dataDir);
    expect((await getMap(again.app, client.id)).json()).toEqual(map);
  });

  it('accepts changes of the map only from the app, and only for a client that exists', async () => {
    const { app } = await start();
    const client = await createClient(app);
    expect((await putMap(app, client.id, EXAMPLE, { host: HOST })).statusCode).toBe(403);
    expect(
      (await putMap(app, client.id, EXAMPLE, { ...CHANGE, origin: 'http://evil.example' }))
        .statusCode,
    ).toBe(403);
    expect(
      (await putMap(app, client.id, EXAMPLE, { ...CHANGE, host: 'evil.example:8080' })).statusCode,
    ).toBe(403);
    expect((await putMap(app, '00000000-0000-4000-8000-000000000000', EXAMPLE)).statusCode).toBe(
      404,
    );
    expect((await putMap(app, '..%2F..%2Fetc', EXAMPLE)).statusCode).toBe(404);
    expect((await getMap(app, '00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
  });

  it('refuses a map that is not valid, too long or too big', async () => {
    const { app, dataDir } = await start();
    const client = await createClient(app);
    const base = { format: 'ncv-map', version: 1 };
    const link = { id: 'l1', kind: 'cable', a: { device: 'SW-A' }, b: { external: 'nas' } };
    for (const bad of [
      null,
      [],
      { ...base, version: 2 },
      { format: 'altro', version: 1 },
      { ...base, extra: true },
      { ...base, sites: { Sede: 42 } },
      { ...base, sites: { Sede: 'x'.repeat(101) } },
      { ...base, sites: { Sede: 'riga\nnuova' } },
      '{"format":"ncv-map","version":1,"deviceSites":{"__proto__":"Sede"}}',
      { ...base, links: [{ ...link, kind: 'fibra' }] },
      { ...base, links: [{ ...link, id: '../x' }] },
      { ...base, links: [link, link] },
      { ...base, links: [{ ...link, a: { device: 'SW-A', external: 'nas' } }] },
      { ...base, links: [{ ...link, note: 'n'.repeat(501) }] },
      { ...base, externals: [{ id: 'nas', label: '' }] },
      { ...base, decisions: { 'cable:a|b': 'forse' } },
      { ...base, positions: { devices: { 'SW-A': { x: 'uno', y: 2 } } } },
      { ...base, positions: { devices: { 'SW-A': { x: 1e9, y: 2 } } } },
      { ...base, positions: { switches: {} } },
    ]) {
      const res = await putMap(app, client.id, bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
    }
    const big = { ...base, sites: { Sede: 'x' }, note: 'x'.repeat(MAX_MAP_BYTES) };
    expect((await putMap(app, client.id, big)).statusCode).toBe(413);
    expect(readdirSync(join(dataDir, 'clients', client.id)).sort()).toEqual([
      'client.json',
      'files',
    ]);
  });

  it('goes in the exported client and comes back with it, checked', async () => {
    const { app } = await start();
    const client = await createClient(app, 'Con mappa');
    await upload(app, client.id, CONFIG, ['sw.txt']);
    const map = (await putMap(app, client.id, EXAMPLE)).json<MapFile>();
    const zip = new Uint8Array(
      (await app.inject({ url: `/api/clients/${client.id}/export`, headers: { host: HOST } }))
        .rawPayload,
    );
    const entries = unzipSync(zip);
    expect(Object.keys(entries).sort()).toEqual(['client.json', 'files/0001-sw.txt', 'map.json']);
    const manifest = JSON.parse(strFromU8(entries['client.json']!)) as {
      map: { entry: string; size: number; sha256: string };
    };
    expect(manifest.map).toMatchObject({ entry: 'map.json', size: entries['map.json']!.length });

    const imported = await app.inject({
      method: 'POST',
      url: '/api/import',
      headers: { ...CHANGE, 'content-type': 'application/zip' },
      payload: Buffer.from(zip),
    });
    expect(imported.statusCode).toBe(201);
    const copy = imported.json<ClientSummary>();
    expect((await getMap(app, copy.id)).json()).toEqual(map);

    // A map changed inside the zip file: nothing is imported.
    const changed = zipSync({
      ...entries,
      'map.json': strToU8('{"format":"ncv-map","version":1}'),
    });
    const refused = await app.inject({
      method: 'POST',
      url: '/api/import',
      headers: { ...CHANGE, 'content-type': 'application/zip' },
      payload: Buffer.from(changed),
    });
    expect(refused.json()).toEqual({ error: 'corrupt-file' });
  });

  it('imports the clients exported before the map and the racks, without them', async () => {
    const { app } = await start();
    // As 0.1.0 exported a client: an index and the files, no map.
    const manifest = {
      format: 'ncv-client-export',
      version: 1,
      name: 'Esportato con la 0.1.0',
      createdAt: '2026-11-21T07:35:15.966Z',
      exportedAt: '2026-11-21T07:35:16.023Z',
      files: [
        {
          entry: 'files/0001-sw.txt',
          path: ['sw.txt'],
          size: CONFIG.length,
          sha256: createHash('sha256').update(CONFIG).digest('hex'),
          addedAt: '2026-11-21T07:35:15.969Z',
          overrides: {},
        },
      ],
    };
    const zip = zipSync({
      'client.json': strToU8(JSON.stringify(manifest)),
      'files/0001-sw.txt': CONFIG,
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/import',
      headers: { ...CHANGE, 'content-type': 'application/zip' },
      payload: Buffer.from(zip),
    });
    expect(res.statusCode).toBe(201);
    const copy = res.json<ClientSummary>();
    expect(copy).toMatchObject({ name: 'Esportato con la 0.1.0', files: 1 });
    expect((await getMap(app, copy.id)).json()).toEqual({ format: 'ncv-map', version: 1 });
    const racks = await app.inject({ method: 'GET', url: `/api/clients/${copy.id}/racks` });
    expect(racks.json()).toEqual({ format: 'ncv-rack', version: 1 });
  });
});

describe('the racks of a client', () => {
  // The racks of the example client: the same file is checked by the tests of the core.
  const EXAMPLE = JSON.parse(
    readFileSync(new URL('../../../samples/rack-esempio.json', import.meta.url), 'utf8'),
  ) as RackFile;

  const putRacks = (
    app: FastifyInstance,
    client: string,
    racks: unknown,
    headers: Record<string, string> = CHANGE,
  ) =>
    app.inject({
      method: 'PUT',
      url: `/api/clients/${client}/racks`,
      headers: { ...headers, 'content-type': 'application/json' },
      payload: typeof racks === 'string' ? racks : JSON.stringify(racks),
    });
  const getRacks = (app: FastifyInstance, client: string) =>
    app.inject({ url: `/api/clients/${client}/racks`, headers: { host: HOST } });

  it('accepts the racks of the example client as they are', () => {
    const { updatedAt: _updatedAt, ...rest } = EXAMPLE;
    expect(cleanRacks(EXAMPLE)).toEqual(rest);
  });

  it('keeps the racks next to the index, readable by hand, also after a restart', async () => {
    const { app, dataDir } = await start();
    const client = await createClient(app);
    expect((await getRacks(app, client.id)).json()).toEqual({ format: 'ncv-rack', version: 1 });

    const saved = await putRacks(app, client.id, EXAMPLE);
    expect(saved.statusCode).toBe(200);
    const racks = saved.json<RackFile>();
    expect(racks.racks).toEqual(EXAMPLE.racks);
    const file = readFileSync(join(dataDir, 'clients', client.id, 'rack.json'), 'utf8');
    expect(file).toBe(`${JSON.stringify(racks, null, 2)}\n`);
    const again = await start({}, dataDir);
    expect((await getRacks(again.app, client.id)).json()).toEqual(racks);
  });

  it('accepts changes only from the app, and only for a client that exists', async () => {
    const { app } = await start();
    const client = await createClient(app);
    expect((await putRacks(app, client.id, EXAMPLE, { host: HOST })).statusCode).toBe(403);
    expect((await putRacks(app, '00000000-0000-4000-8000-000000000000', EXAMPLE)).statusCode).toBe(
      404,
    );
  });

  it('refuses racks that are not valid, with items outside or on top of each other', async () => {
    const { app, dataDir } = await start();
    const client = await createClient(app);
    const base = { format: 'ncv-rack', version: 1 };
    const item = { id: 'i1', kind: 'device', unit: 1, height: 1, device: 'SW-A' };
    const rack = { id: 'r1', site: 'Sede', name: 'CED', units: 12, items: [item] };
    const withItem = (extra: Record<string, unknown>) => ({
      ...base,
      racks: [{ ...rack, items: [{ ...item, ...extra }] }],
    });
    for (const bad of [
      null,
      { ...base, version: 2 },
      { ...base, extra: true },
      { ...base, racks: [{ ...rack, units: 0 }] },
      { ...base, racks: [{ ...rack, units: 61 }] },
      { ...base, racks: [{ ...rack, name: '' }] },
      { ...base, racks: [{ ...rack, site: 'riga\nnuova' }] },
      { ...base, racks: [rack, rack] },
      { ...base, racks: [{ ...rack, items: [item, item] }] },
      { ...base, racks: [{ ...rack, items: [item, { ...item, id: 'i2' }] }] },
      {
        ...base,
        racks: [
          {
            ...rack,
            items: [
              { ...item, unit: 2 },
              { ...item, id: 'i2', unit: 1, height: 3 },
            ],
          },
        ],
      },
      withItem({ unit: 12, height: 2 }),
      withItem({ unit: 1.5 }),
      withItem({ kind: 'server' }),
      withItem({ device: undefined }),
      withItem({ kind: 'ups', device: 'SW-A' }),
      withItem({ kind: 'patch-panel', device: undefined, ports: 12 }),
      withItem({ ports: 24 }),
      withItem({ member: 0 }),
      withItem({ id: '../x' }),
      withItem({ note: 'n'.repeat(501) }),
      // Sockets (#32): only on a patch panel, in its numbers, never empty, a port or free.
      withItem({ sockets: [{ n: 1, free: true }] }),
      ...[
        [{ n: 0, free: true }],
        [{ n: 25, free: true }],
        [{ n: 1 }],
        [{ n: 1, device: 'SW-A' }],
        [{ n: 1, device: 'SW-A', port: 'Gi1/0/1', free: true }],
        [{ n: 1, free: false }],
        [{ n: 1, label: 'x'.repeat(101) }],
        [{ n: 1, free: true, extra: 1 }],
        [
          { n: 1, free: true },
          { n: 1, label: 'PDL-1' },
        ],
      ].map((sockets) => withItem({ kind: 'patch-panel', device: undefined, ports: 24, sockets })),
    ]) {
      const res = await putRacks(app, client.id, bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid-rack' });
    }
    const big = { ...base, note: 'x'.repeat(MAX_RACK_BYTES) };
    expect((await putRacks(app, client.id, big)).statusCode).toBe(413);
    expect(readdirSync(join(dataDir, 'clients', client.id)).sort()).toEqual([
      'client.json',
      'files',
    ]);
  });

  it('goes in the exported client and comes back with it, checked', async () => {
    const { app } = await start();
    const client = await createClient(app, 'Con rack');
    await upload(app, client.id, CONFIG, ['sw.txt']);
    const racks = (await putRacks(app, client.id, EXAMPLE)).json<RackFile>();
    const zip = new Uint8Array(
      (await app.inject({ url: `/api/clients/${client.id}/export`, headers: { host: HOST } }))
        .rawPayload,
    );
    const entries = unzipSync(zip);
    expect(Object.keys(entries).sort()).toEqual(['client.json', 'files/0001-sw.txt', 'rack.json']);
    const manifest = JSON.parse(strFromU8(entries['client.json']!)) as {
      rack: { entry: string; size: number; sha256: string };
    };
    expect(manifest.rack).toMatchObject({
      entry: 'rack.json',
      size: entries['rack.json']!.length,
    });
    const imported = await app.inject({
      method: 'POST',
      url: '/api/import',
      headers: { ...CHANGE, 'content-type': 'application/zip' },
      payload: Buffer.from(zip),
    });
    expect(imported.statusCode).toBe(201);
    expect((await getRacks(app, imported.json<ClientSummary>().id)).json()).toEqual(racks);

    // Racks changed inside the zip file: nothing is imported.
    const changed = zipSync({
      ...entries,
      'rack.json': strToU8('{"format":"ncv-rack","version":1}'),
    });
    const refused = await app.inject({
      method: 'POST',
      url: '/api/import',
      headers: { ...CHANGE, 'content-type': 'application/zip' },
      payload: Buffer.from(changed),
    });
    expect(refused.json()).toEqual({ error: 'corrupt-file' });
  });

  it('imports the example client with its map and its racks', async () => {
    const { app } = await start();
    const zip = readFileSync(new URL('../../../samples/cliente-esempio.zip', import.meta.url));
    const res = await app.inject({
      method: 'POST',
      url: '/api/import',
      headers: { ...CHANGE, 'content-type': 'application/zip' },
      payload: zip,
    });
    expect(res.statusCode).toBe(201);
    const racks = (await getRacks(app, res.json<ClientSummary>().id)).json<RackFile>();
    expect(racks.racks).toEqual(EXAMPLE.racks);
    expect(racks.updatedAt).toBe(EXAMPLE.updatedAt);
  });
});

describe('the conversions of a client', () => {
  // The choices of the example client: the same file is in samples/cliente-esempio.zip.
  const EXAMPLE = JSON.parse(
    readFileSync(new URL('../../../samples/migrazione-esempio.json', import.meta.url), 'utf8'),
  ) as MigrationFile;

  const putMigrations = (
    app: FastifyInstance,
    client: string,
    value: unknown,
    headers: Record<string, string> = CHANGE,
  ) =>
    app.inject({
      method: 'PUT',
      url: `/api/clients/${client}/migrations`,
      headers: { ...headers, 'content-type': 'application/json' },
      payload: typeof value === 'string' ? value : JSON.stringify(value),
    });
  const getMigrations = (app: FastifyInstance, client: string) =>
    app.inject({ url: `/api/clients/${client}/migrations`, headers: { host: HOST } });

  it('accepts the place of the new switch in the rack, and how the cables are proposed', () => {
    const value = {
      format: 'ncv-migration',
      version: 1,
      switches: {
        'sw-a': {
          target: { os: 'aos-cx', members: [{ model: 'JL661A', rack: 'r1', unit: 12 }] },
          cabling: 'vlan',
          done: '2026-12-23T18:00:00.000Z',
          ports: {},
        },
      },
    };
    expect(cleanMigration(value)).toEqual(value);
  });

  it('accepts a Meraki, that has no version to choose (#124)', () => {
    const plan = (target: object) => ({
      format: 'ncv-migration',
      version: 1,
      switches: { 'sw-a': { target, ports: {} } },
    });
    const target = { os: 'meraki', members: [{ model: 'MS250-48FP' }] };
    expect(cleanMigration(plan(target))).toEqual(plan(target));
    expect(() => cleanMigration(plan({ ...target, version: '17.12' }))).toThrow(
      'invalid-migration',
    );
  });

  it('accepts a FortiSwitch managed by a FortiGate, with its own choices only (#137)', () => {
    const plan = (target: object) => ({
      format: 'ncv-migration',
      version: 1,
      switches: { 'sw-a': { target, ports: {} } },
    });
    const target = {
      os: 'fortilink',
      version: '7.4',
      members: [{ model: 'FS-448E-FPOE' }],
      fortigate: 'fgt-a',
      serial: 'S448EFTF00000001',
      gateways: true,
    };
    expect(cleanMigration(plan(target))).toEqual(plan(target));
    const wrong = [
      { serial: 'S448\nend' },
      { serial: 's448eftf00000001' },
      { serial: 'S448EFTF0000000100000' },
      { gateways: false },
      { fortigate: 7 },
      { version: '7.2' },
      { os: 'fortiswitchos', version: '7.6' },
    ];
    for (const more of wrong)
      expect(() => cleanMigration(plan({ ...target, ...more })), JSON.stringify(more)).toThrow(
        'invalid-migration',
      );
  });

  it('accepts the choices of the example client as they are', () => {
    const { updatedAt: _updatedAt, ...rest } = EXAMPLE;
    expect(cleanMigration(EXAMPLE)).toEqual(rest);
  });

  it('keeps the choices next to the index, readable by hand, also after a restart', async () => {
    const { app, dataDir } = await start();
    const client = await createClient(app);
    expect((await getMigrations(app, client.id)).json()).toEqual({
      format: 'ncv-migration',
      version: 1,
    });
    const saved = await putMigrations(app, client.id, EXAMPLE);
    expect(saved.statusCode).toBe(200);
    const value = saved.json<MigrationFile>();
    expect(value.migrations).toEqual(EXAMPLE.migrations);
    expect(value.switches).toEqual(EXAMPLE.switches);
    const file = readFileSync(join(dataDir, 'clients', client.id, 'migration.json'), 'utf8');
    expect(file).toBe(`${JSON.stringify(value, null, 2)}\n`);
    const again = await start({}, dataDir);
    expect((await getMigrations(again.app, client.id)).json()).toEqual(value);
    expect((await putMigrations(app, client.id, EXAMPLE, { host: HOST })).statusCode).toBe(403);
  });

  it('keeps the central NAT option of a conversion (#71)', async () => {
    const { app } = await start();
    const client = await createClient(app);
    const value = {
      format: 'ncv-migration',
      version: 1,
      migrations: {
        'fgt-a': {
          target: { model: 'FG-200F', version: '7.4' },
          interfaces: {},
          skip: { policies: [], objects: [] },
          options: { centralNat: true },
        },
      },
    };
    expect((await putMigrations(app, client.id, value)).statusCode).toBe(200);
    expect((await getMigrations(app, client.id)).json().migrations).toEqual(value.migrations);
  });

  it('refuses choices that are not valid', async () => {
    const { app, dataDir } = await start();
    const client = await createClient(app);
    const base = { format: 'ncv-migration', version: 1 };
    const one = {
      target: { model: 'FG-100F', version: '7.4' },
      interfaces: { port1: { port: 'port1' } },
      skip: { policies: [], objects: [] },
    };
    const withDevice = (extra: Record<string, unknown>) => ({
      ...base,
      migrations: { 'fw-a': { ...one, ...extra } },
    });
    const withSwitch = (extra: Record<string, unknown>) => ({
      ...base,
      switches: {
        'sw-a': { target: { os: 'aos-cx', members: [{ model: 'JL661A' }] }, ports: {}, ...extra },
      },
    });
    for (const bad of [
      null,
      { ...base, version: 2 },
      { ...base, extra: true },
      { ...base, migrations: [] },
      withDevice({ target: { version: '6.4' } }),
      withDevice({ target: { version: '7.4', ports: ['port1', 'port1'] } }),
      withDevice({ target: { version: '7.4', ports: ['porta uno'] } }),
      withDevice({ target: { version: '7.4', hostname: 'h'.repeat(36) } }),
      withDevice({ target: { version: '7.4', password: 'x' } }),
      withDevice({ interfaces: { port1: { port: 'port1', skip: true } } }),
      withDevice({ interfaces: { port1: { skip: false } } }),
      withDevice({ interfaces: { port1: { name: 'nome con spazi' } } }),
      withDevice({ interfaces: { port1: { name: 'n'.repeat(16) } } }),
      withDevice({ skip: { policies: [1] } }),
      withDevice({ skip: { rules: [] } }),
      withDevice({ context: 'riga\nnuova' }),
      withDevice({ options: { centralNat: 'yes' } }),
      withDevice({ options: { psk: 'x' } }),
      { ...base, switches: [] },
      withSwitch({ target: { os: 'junos', members: [] } }),
      withSwitch({ target: { os: 'toString', members: [] } }),
      withSwitch({ target: { os: 'aos-cx', version: '17.12', members: [] } }),
      withSwitch({ target: { os: 'aos-cx' } }),
      withSwitch({ target: { os: 'aos-cx', members: ['JL661A'] } }),
      withSwitch({ target: { os: 'aos-cx', members: [{ model: 'JL661A', slot: 1 }] } }),
      withSwitch({ target: { os: 'aos-cx', members: Array(17).fill({ model: 'JL661A' }) } }),
      withSwitch({ target: { os: 'aos-cx', members: [{ model: 'JL661A', rack: 'r1' }] } }),
      withSwitch({ target: { os: 'aos-cx', members: [{ model: 'JL661A', unit: 4 }] } }),
      withSwitch({ target: { os: 'aos-cx', members: [{ model: 'JL661A', rack: 'r1', unit: 0 }] } }),
      withSwitch({
        target: { os: 'aos-cx', members: [{ model: 'JL661A', rack: 'r1', unit: '4' }] },
      }),
      withSwitch({ cabling: 'spiral' }),
      withSwitch({ done: 'yesterday' }),
      withSwitch({ done: true }),
      withSwitch({ with: ['sw-b', 'sw-b'] }),
      withSwitch({ ports: { 'sw-a': { '1': {} } } }),
      withSwitch({ ports: { 'sw-a': { '1': { port: '1/1/1', skip: true } } } }),
      withSwitch({ ports: { 'sw-a': { '1': { port: 'porta uno' } } } }),
      withSwitch({ note: 'x' }),
    ]) {
      const res = await putMigrations(app, client.id, bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid-migration' });
    }
    // A name that would change an object: refused when it is read.
    expect(
      (
        await putMigrations(
          app,
          client.id,
          `{"format":"ncv-migration","version":1,"migrations":{"__proto__":{}}}`,
        )
      ).statusCode,
    ).toBe(400);
    const big = { ...base, note: 'x'.repeat(MAX_MIGRATION_BYTES) };
    expect((await putMigrations(app, client.id, big)).statusCode).toBe(413);
    expect(readdirSync(join(dataDir, 'clients', client.id)).sort()).toEqual([
      'client.json',
      'files',
    ]);
  });

  it('goes in the exported client with the proposals, and comes back with them', async () => {
    const { app } = await start();
    const client = await createClient(app, 'Con migrazione');
    const { record } = (await upload(app, client.id, OTHER, ['FGT-BR4.conf'])).json<{
      record: FileRecord;
    }>();
    await app.inject({
      method: 'PATCH',
      url: `/api/clients/${client.id}/files/${record.id}`,
      headers: CHANGE,
      payload: { proposed: true },
    });
    const value = (await putMigrations(app, client.id, EXAMPLE)).json<MigrationFile>();
    const zip = new Uint8Array(
      (await app.inject({ url: `/api/clients/${client.id}/export`, headers: { host: HOST } }))
        .rawPayload,
    );
    const entries = unzipSync(zip);
    expect(Object.keys(entries).sort()).toEqual([
      'client.json',
      'files/0001-FGT-BR4.conf',
      'migration.json',
    ]);
    const imported = await app.inject({
      method: 'POST',
      url: '/api/import',
      headers: { ...CHANGE, 'content-type': 'application/zip' },
      payload: Buffer.from(zip),
    });
    expect(imported.statusCode).toBe(201);
    const copy = imported.json<ClientSummary>().id;
    expect((await getMigrations(app, copy)).json()).toEqual(value);
    const index = (
      await app.inject({ url: `/api/clients/${copy}`, headers: { host: HOST } })
    ).json<{
      files: FileRecord[];
    }>();
    expect(index.files[0]!.proposed).toBe(true);
  });

  it('imports the example client with its choices', async () => {
    const { app } = await start();
    const zip = readFileSync(new URL('../../../samples/cliente-esempio.zip', import.meta.url));
    const res = await app.inject({
      method: 'POST',
      url: '/api/import',
      headers: { ...CHANGE, 'content-type': 'application/zip' },
      payload: zip,
    });
    expect(res.statusCode).toBe(201);
    const value = (await getMigrations(app, res.json<ClientSummary>().id)).json<MigrationFile>();
    expect(value).toEqual(EXAMPLE);
  });
});

describe('the app', () => {
  it('serves the files of the app with the same headers', async () => {
    const webDir = mkdtempSync(join(tmpdir(), 'ncv-web-'));
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>NCV</title>');
    mkdirSync(join(webDir, 'assets'));
    writeFileSync(join(webDir, 'assets', 'index-abc123.js'), 'console.log(1);');
    const { app } = await start({ webDir });

    const page = await app.inject({ url: '/', headers: { host: HOST } });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<title>NCV</title>');
    expect(page.headers['content-security-policy']).toBe(
      SECURITY_HEADERS['Content-Security-Policy'],
    );
    expect(page.headers['cache-control']).toBe('no-cache');

    const asset = await app.inject({ url: '/assets/index-abc123.js', headers: { host: HOST } });
    expect(asset.headers['content-type']).toContain('javascript');
    expect(asset.headers['cache-control']).toContain('immutable');

    const other = await app.inject({ url: '/qualsiasi', headers: { host: HOST } });
    expect(other.body).toContain('<title>NCV</title>');
    const api = await app.inject({ url: '/api/niente', headers: { host: HOST } });
    expect(api.statusCode).toBe(404);
    expect(api.json()).toEqual({ error: 'not-found' });

    const foreign = await app.inject({ url: '/', headers: { host: 'evil.example' } });
    expect(foreign.statusCode).toBe(403);
  });
});
