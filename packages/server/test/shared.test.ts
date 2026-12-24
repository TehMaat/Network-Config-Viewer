// More people on the same archive (#106): versions of the documents, history, who is there, and
// the backup of the whole archive.

import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { Archive, type ClientSummary } from '../src/archive.js';
import { run } from '../src/archive-cli.js';
import type { RestoreResult } from '../src/backup.js';
import type { HistoryEntry } from '../src/history.js';
import { IDLE } from '../src/sessions.js';
import { enter, error, folder, start, upload, type Headers, type Server } from './people.js';

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  while (open.length > 0) await open.pop()!.close();
});
async function team() {
  const server = await start();
  open.push(server.app);
  return server;
}

const LOCAL = { host: 'localhost', 'x-ncv-request': '1' };
async function local(dataDir = folder()) {
  const app = await buildApp({ dataDir });
  open.push(app);
  return app;
}

async function client(server: Server, headers: Headers, name = 'Cliente') {
  const response = await server.app.inject({
    method: 'POST',
    url: '/api/clients',
    headers,
    payload: { name },
  });
  return response.json<ClientSummary>().id;
}

const map = (sites: Record<string, string>) => ({ format: 'ncv-map', version: 1, sites });
const get = (server: Server, headers: Headers, url: string) => server.app.inject({ url, headers });
const put = (server: Server, headers: Headers, url: string, payload: object, tag?: unknown) =>
  server.app.inject({
    method: 'PUT',
    url,
    headers: { ...headers, ...(tag ? { 'if-match': String(tag) } : {}) },
    payload,
  });
const historyOf = async (server: Server, headers: Headers, id: string) =>
  (await get(server, headers, `/api/clients/${id}/history`)).json<{ entries: HistoryEntry[] }>()
    .entries;

describe('two people on the same document', () => {
  it('refuses a change that starts from an old version, and says whose the new one is', async () => {
    const server = await team();
    const anna = await enter(server, 'anna', 'admin');
    const elio = await enter(server, 'elio', 'editor');
    const id = await client(server, anna);
    for (const [url, doc] of [
      ['map', map({ a: 'A' })],
      ['racks', { format: 'ncv-rack', version: 1, racks: [] }],
      ['migrations', { format: 'ncv-migration', version: 1 }],
    ] as const) {
      const path = `/api/clients/${id}/${url}`;
      const first = (await get(server, anna, path)).headers.etag;
      expect(first).toBe('"none"');
      const saved = await put(server, elio, path, doc, first);
      expect(saved.statusCode).toBe(200);
      expect(saved.headers.etag).not.toBe(first);
      expect((await get(server, anna, path)).headers.etag).toBe(saved.headers.etag);
      const late = await put(server, anna, path, doc, first);
      expect(late.statusCode).toBe(409);
      expect(error(late)).toBe('changed');
      // From the version just read it goes through.
      expect((await put(server, anna, path, doc, saved.headers.etag)).statusCode).toBe(200);
    }
    const path = `/api/clients/${id}/map`;
    const tag = (await get(server, anna, path)).headers.etag;
    await put(server, elio, path, map({ a: 'B' }), tag);
    const late = await put(server, anna, path, map({ a: 'C' }), tag);
    expect(late.json()).toMatchObject({ error: 'changed', by: 'elio' });
    expect((await get(server, anna, path)).json()).toMatchObject({ sites: { a: 'B' } });
  });

  it('wants the version on a server for a team, and on this computer only if it is there', async () => {
    const server = await team();
    const anna = await enter(server, 'anna', 'admin');
    const id = await client(server, anna);
    const blind = await put(server, anna, `/api/clients/${id}/map`, map({}));
    expect(blind.statusCode).toBe(428);
    expect(error(blind)).toBe('version-needed');

    const app = await local();
    const { id: mine } = (
      await app.inject({
        method: 'POST',
        url: '/api/clients',
        headers: LOCAL,
        payload: { name: 'X' },
      })
    ).json<ClientSummary>();
    const save = (headers: Headers) =>
      app.inject({
        method: 'PUT',
        url: `/api/clients/${mine}/map`,
        headers: { ...LOCAL, ...headers },
        payload: map({ a: 'A' }),
      });
    expect((await save({})).statusCode).toBe(200);
    const late = await save({ 'if-match': '"none"' });
    expect(late.statusCode).toBe(409);
    expect(late.json()).toEqual({ error: 'changed' });
    // No users, no history.
    expect(
      (await app.inject({ url: `/api/clients/${mine}/history`, headers: LOCAL })).statusCode,
    ).toBe(404);
  });
});

describe('the history of a client', () => {
  it('tells who changed what, and the changes of a while only once', async () => {
    const server = await team();
    const anna = await enter(server, 'anna', 'admin');
    const elio = await enter(server, 'elio', 'editor');
    const id = await client(server, anna);
    const { record } = (await upload(server.app, elio, id, 'sw.txt', 'hostname sw')).json<{
      record: { id: string };
    }>();
    await upload(server.app, anna, id, 'uguale.txt', 'hostname sw');
    let tag: unknown = '"none"';
    const save = async (headers: Headers, sites: Record<string, string>) => {
      tag = (await put(server, headers, `/api/clients/${id}/map`, map(sites), tag)).headers.etag;
    };
    await save(elio, { a: 'A' });
    await save(elio, { a: 'AA' });
    await save(anna, { a: 'AA', b: 'B' });
    await save(elio, { a: 'A' });
    server.clock.time += 6 * 60 * 1000;
    await save(elio, { a: 'AB' });
    // Saved again as it was: nothing to tell.
    await save(anna, { a: 'AB' });
    await server.app.inject({
      method: 'DELETE',
      url: `/api/clients/${id}/files/${record.id}`,
      headers: elio,
    });
    await server.app.inject({
      method: 'PATCH',
      url: `/api/clients/${id}`,
      headers: anna,
      payload: { name: 'Nuovo nome' },
    });
    const entries = await historyOf(server, elio, id);
    expect(entries.map(({ by, action, what }) => [by, action, what])).toEqual([
      ['anna', 'renamed', ['Cliente', 'Nuovo nome']],
      ['elio', 'file-removed', ['sw.txt']],
      ['elio', 'map', ['sites']],
      ['elio', 'map', ['sites']],
      ['anna', 'map', ['sites']],
      ['elio', 'map', ['sites']],
      ['elio', 'file-added', ['sw.txt']],
      ['anna', 'created', ['Cliente']],
    ]);
    // It holds names: it is not in the exported client, but it survives a restart.
    const zip = (await get(server, elio, `/api/clients/${id}/export`)).rawPayload;
    expect(zip.includes(Buffer.from('history'))).toBe(false);
    const lines = readFileSync(join(server.dataDir, 'clients', id, 'history.jsonl'), 'utf8');
    expect(lines.trim().split('\n')).toHaveLength(entries.length);

    await server.app.inject({ method: 'DELETE', url: `/api/clients/${id}`, headers: anna });
    const activity = (await get(server, anna, '/api/activity')).json<{ entries: HistoryEntry[] }>();
    expect(activity.entries[0]).toMatchObject({
      by: 'anna',
      action: 'deleted',
      what: ['Nuovo nome'],
    });
    expect((await get(server, elio, '/api/activity')).statusCode).toBe(403);
  });
});

describe('what the others are doing', () => {
  it('tells the versions, the files changed by others and who has the client open', async () => {
    const server = await team();
    const anna = await enter(server, 'anna', 'admin');
    const elio = await enter(server, 'elio', 'editor');
    const id = await client(server, anna);
    const state = async (headers: Headers) =>
      (await get(server, headers, `/api/clients/${id}/state`)).json<{
        tags: Record<string, string>;
        by: Record<string, string>;
        files?: { by: string };
        others: string[];
      }>();
    expect(await state(anna)).toEqual({
      tags: { map: 'none', rack: 'none', migration: 'none', device: 'none' },
      by: {},
      others: [],
    });
    expect((await state(elio)).others).toEqual(['anna']);
    await upload(server.app, elio, id, 'sw.txt', 'hostname sw');
    const saved = await put(server, elio, `/api/clients/${id}/map`, map({ a: 'A' }), '"none"');
    const seen = await state(anna);
    expect(`"${seen.tags.map}"`).toBe(saved.headers.etag);
    expect(seen.by).toEqual({ map: 'elio' });
    expect(seen.files?.by).toBe('elio');
    expect(seen.others).toEqual(['elio']);
    // Their own files are no news.
    expect((await state(elio)).files).toBeUndefined();
    server.clock.time += 50_000;
    expect((await state(anna)).others).toEqual([]);
  });

  it('does not keep open a session that nobody is using', async () => {
    const server = await team();
    const anna = await enter(server, 'anna', 'admin');
    const id = await client(server, anna);
    const calls = 5;
    for (let i = 0; i < calls; i++) {
      server.clock.time += IDLE / calls;
      expect((await get(server, anna, `/api/clients/${id}/state`)).statusCode).toBe(200);
    }
    server.clock.time += 1000;
    expect((await get(server, anna, `/api/clients/${id}/state`)).statusCode).toBe(401);
  });

  it('says nothing of a reserved client', async () => {
    const server = await team();
    const anna = await enter(server, 'anna', 'admin');
    const vera = await enter(server, 'vera', 'viewer');
    const id = await client(server, anna);
    await put(server, anna, `/api/clients/${id}/access`, { users: [] });
    for (const url of ['state', 'history', 'map']) {
      expect((await get(server, vera, `/api/clients/${id}/${url}`)).statusCode).toBe(404);
    }
  });
});

describe('the backup of the whole archive', () => {
  /** Two clients with their files, one of them larger than the pieces of a stream. */
  async function full() {
    const server = await team();
    const anna = await enter(server, 'anna', 'admin');
    const one = await client(server, anna, 'Uno');
    const two = await client(server, anna, 'Due');
    const large = randomBytes(300_001);
    await upload(server.app, anna, one, 'fgt.conf', 'config system global\r\nend\r\n');
    await upload(server.app, anna, one, 'grande.bin', large);
    await upload(server.app, anna, two, 'vuoto.txt', '');
    await put(server, anna, `/api/clients/${one}/map`, map({ a: 'A' }), '"none"');
    await put(server, anna, `/api/clients/${two}/access`, { users: [] });
    return { server, anna, one, two };
  }

  /** Every file of a client with its bytes. */
  const disk = (dataDir: string, id: string) => {
    const dir = join(dataDir, 'clients', id);
    return Object.fromEntries(
      (readdirSync(dir, { recursive: true }) as string[])
        .filter((f) => statSync(join(dir, f)).isFile())
        .sort()
        .map((f) => [f, readFileSync(join(dir, f)).toString('base64')]),
    );
  };

  const download = async (server: Server, headers: Headers) => {
    const response = await get(server, headers, '/api/backup');
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-disposition']).toContain('ncv-backup-2026-12-24.tar.gz');
    return response.rawPayload;
  };
  const bring = (server: Server, headers: Headers, payload: Buffer) =>
    server.app.inject({
      method: 'POST',
      url: '/api/restore',
      headers: { ...headers, 'content-type': 'application/gzip' },
      payload,
    });

  it('brings back a deleted client as it was, and leaves the others alone', async () => {
    const { server, anna, one, two } = await full();
    const before = disk(server.dataDir, one);
    const copy = await download(server, anna);
    // The users and their secrets are not in what the app downloads.
    expect(gunzipSync(copy).includes(Buffer.from('users.json'))).toBe(false);

    await server.app.inject({ method: 'DELETE', url: `/api/clients/${one}`, headers: anna });
    await server.app.inject({
      method: 'PATCH',
      url: `/api/clients/${two}`,
      headers: anna,
      payload: { name: 'Due cambiato' },
    });
    const changed = disk(server.dataDir, two);
    const response = await bring(server, anna, copy);
    expect(response.json<RestoreResult>()).toEqual({
      restored: ['Uno'],
      kept: ['Due'],
      damaged: [],
      users: false,
    });
    expect(disk(server.dataDir, one)).toEqual(before);
    expect(disk(server.dataDir, two)).toEqual(changed);
    expect(readdirSync(server.dataDir).filter((f) => f.startsWith('restore-'))).toEqual([]);
    expect((await historyOf(server, anna, one)).at(-1)).toMatchObject({ action: 'created' });
  });

  it('is only for the administrators', async () => {
    const { server } = await full();
    const elio = await enter(server, 'elio', 'editor');
    expect((await get(server, elio, '/api/backup')).statusCode).toBe(403);
    expect((await bring(server, elio, Buffer.from(''))).statusCode).toBe(403);
  });

  it('refuses what is not a backup, or is cut, and brings back nothing', async () => {
    const { server, anna, one } = await full();
    const copy = await download(server, anna);
    await server.app.inject({ method: 'DELETE', url: `/api/clients/${one}`, headers: anna });
    const tar = gunzipSync(copy);
    const evil = Buffer.from(tar);
    evil.write('../../../evil', 0);
    for (const wrong of [
      Buffer.from('ciao'),
      copy.subarray(0, copy.length - 100),
      gzipSync(tar.subarray(0, tar.length - 2048)),
      gzipSync(evil),
      gzipSync(Buffer.alloc(1024)),
    ]) {
      const response = await bring(server, anna, wrong);
      expect(response.statusCode).toBe(400);
      expect(error(response)).toBe('invalid-backup');
      expect(existsSync(join(server.dataDir, 'clients', one))).toBe(false);
    }
  });

  it('leaves out a client with a file that is not the same', async () => {
    const { server, anna, one, two } = await full();
    const tar = gunzipSync(await download(server, anna));
    tar[tar.indexOf('config system global')] = 'C'.charCodeAt(0);
    for (const id of [one, two]) {
      await server.app.inject({ method: 'DELETE', url: `/api/clients/${id}`, headers: anna });
    }
    const result = (await bring(server, anna, gzipSync(tar))).json<RestoreResult>();
    expect(result).toMatchObject({ restored: ['Due'], damaged: ['Uno'] });
    expect(existsSync(join(server.dataDir, 'clients', one))).toBe(false);
  });

  it('works from the command line, with the users, on a new server', async () => {
    const { server, one, two } = await full();
    const lines: string[] = [];
    const print = (line: string) => void lines.push(line);
    const out = new PassThrough();
    const parts: Buffer[] = [];
    out.on('data', (b: Buffer) => parts.push(b));
    const nothing = Readable.from([]);
    expect(await run(['backup'], new Archive(server.dataDir), nothing, out, print)).toBe(0);
    const copy = Buffer.concat(parts);

    const other = folder();
    const target = new Archive(other);
    const restore = () => run(['restore'], target, Readable.from([copy]), new PassThrough(), print);
    expect(await restore()).toBe(0);
    for (const id of [one, two]) expect(disk(other, id)).toEqual(disk(server.dataDir, id));
    const users = join(other, 'users.json');
    expect(readFileSync(users)).toEqual(readFileSync(join(server.dataDir, 'users.json')));
    expect(statSync(users).mode & 0o777).toBe(0o600);
    expect(lines).toEqual(['Restored: Due', 'Restored: Uno', 'Restored: the users']);

    // Again: nothing is touched, not even the users.
    writeFileSync(users, '{"format":"ncv-users","version":1,"users":[]}');
    lines.length = 0;
    expect(await restore()).toBe(0);
    expect(lines.every((l) => l.startsWith('Already in the archive'))).toBe(true);
    expect(readFileSync(users, 'utf8')).toContain('"users":[]');
    expect(await run([], target, nothing, new PassThrough(), print)).toBe(2);
    rmSync(other, { recursive: true });
  });

  it('works on this computer too, without users', async () => {
    const dataDir = folder();
    const app = await local(dataDir);
    const { id } = (
      await app.inject({
        method: 'POST',
        url: '/api/clients',
        headers: LOCAL,
        payload: { name: 'X' },
      })
    ).json<ClientSummary>();
    await upload(app, LOCAL, id, 'a.txt', 'a');
    const copy = (await app.inject({ url: '/api/backup', headers: LOCAL })).rawPayload;
    await app.inject({ method: 'DELETE', url: `/api/clients/${id}`, headers: LOCAL });
    const response = await app.inject({
      method: 'POST',
      url: '/api/restore',
      headers: { ...LOCAL, 'content-type': 'application/gzip' },
      payload: copy,
    });
    expect(response.json<RestoreResult>().restored).toEqual(['X']);
    expect(existsSync(join(dataDir, 'activity.jsonl'))).toBe(false);
    expect(existsSync(join(dataDir, 'history.jsonl'))).toBe(false);
  });
});
