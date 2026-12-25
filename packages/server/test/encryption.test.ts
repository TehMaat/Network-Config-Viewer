// The encryption of the archive with a password (#139). Synthetic content only.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { gunzipSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp, SECRET_HEADER, type AppOptions } from '../src/app.js';
import { run } from '../src/archive-cli.js';
import { Archive, type ClientSummary, type FileRecord } from '../src/archive.js';
import type { RestoreResult } from '../src/backup.js';
import type { EncryptionInfo } from '../src/encryption.js';
import { archivePassword, SettingsError } from '../src/settings.js';
import { enter, error, start, upload, type Headers, type Server } from './people.js';

const LOCAL = { host: 'localhost:8080', 'x-ncv-request': '1' };
const PASSWORD = 'graffetta batteria cavallo';
const OTHER = 'un altro archivio chiuso';
const CONFIG = Buffer.from('config system global\r\n    set hostname "FGT-ESEMPIO"\r\nend\r\n');
/** What must not be found on the disk of an encrypted archive. */
const SECRETS = ['Cliente di prova', 'fgt-esempio', 'FGT-ESEMPIO', 'Armadio', 'nota di prova'];

const apps: FastifyInstance[] = [];
const folders: string[] = [];
afterEach(async () => {
  while (apps.length > 0) await apps.pop()!.close();
  while (folders.length > 0) rmSync(folders.pop()!, { recursive: true, force: true });
});

const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ncv-enc-'));
  folders.push(dir);
  return dir;
};

async function local(dataDir = folder(), options: Partial<AppOptions> = {}) {
  const app = await buildApp({ dataDir, ...options });
  apps.push(app);
  const call = (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ) => app.inject({ method, url, headers: LOCAL, ...(payload ? { payload } : {}) });
  const info = async () => (await call('GET', '/api/encryption')).json<EncryptionInfo>();
  const ready = async (state: EncryptionInfo['state']) => {
    await expect.poll(async () => (await info()).state, { timeout: 10_000 }).toBe(state);
  };
  return { app, dataDir, call, info, ready };
}
type Local = Awaited<ReturnType<typeof local>>;

const restart = async (server: Local, options?: Partial<AppOptions>) => {
  await server.app.close();
  apps.splice(apps.indexOf(server.app), 1);
  return local(server.dataDir, options);
};

const RACKS = {
  format: 'ncv-rack',
  version: 1,
  racks: [{ id: 'r1', site: 'Sede', name: 'Armadio', units: 12, items: [] }],
};

/** A client with files and documents. */
async function fill({ app, call }: Local) {
  const { id } = (
    await call('POST', '/api/clients', { name: 'Cliente di prova' })
  ).json<ClientSummary>();
  const send = async (name: string, content: string | Buffer) =>
    (await upload(app, LOCAL, id, name, content)).json<{ record: FileRecord }>().record.id;
  const file = await send('fgt-esempio.conf', CONFIG);
  const empty = await send('vuoto.txt', '');
  // A file that looks like an encrypted one.
  const strange = await send('strano.bin', Buffer.concat([Buffer.from('NCVSEAL1'), CONFIG]));
  const map = {
    format: 'ncv-map',
    version: 1,
    externals: [{ id: 'e1', label: 'WAN', detail: 'nota di prova' }],
  };
  expect((await call('PUT', `/api/clients/${id}/map`, map)).statusCode).toBe(200);
  expect((await call('PUT', `/api/clients/${id}/racks`, RACKS)).statusCode).toBe(200);
  return { id, file, empty, strange };
}

const everything = (dir: string) =>
  Object.fromEntries(
    (readdirSync(dir, { recursive: true }) as string[])
      .filter((f) => statSync(join(dir, f)).isFile())
      .sort()
      .map((f) => [f, readFileSync(join(dir, f))]),
  );
const found = (dir: string) =>
  Object.entries(everything(dir)).flatMap(([name, bytes]) =>
    SECRETS.filter((text) => bytes.includes(text)).map((text) => `${name}: ${text}`),
  );

async function encrypt(server: Local, password = PASSWORD) {
  const response = await server.call('POST', '/api/encryption', { password });
  expect(response.statusCode).toBe(200);
  await server.ready('open');
  return response.json<{ recovery: string }>().recovery;
}
const unlock = (server: Local, secret: string) =>
  server.call('POST', '/api/encryption/open', { secret });

describe('the encryption of the archive', () => {
  it('leaves nothing readable on the disk, and the same bytes in the app', async () => {
    const server = await local();
    const { id, file, empty, strange } = await fill(server);
    expect(await server.info()).toEqual({ state: 'off' });
    expect(found(server.dataDir).length).toBeGreaterThan(3);
    // Left by a sudden stop, before the encryption.
    writeFileSync(join(server.dataDir, 'clients', id, 'files', `${file}.x.tmp`), CONFIG);
    writeFileSync(join(server.dataDir, 'clients', id, 'client.json.x.tmp'), 'Cliente di prova');
    mkdirSync(join(server.dataDir, 'restore-x'));
    writeFileSync(join(server.dataDir, 'restore-x', 'a'), CONFIG);

    const recovery = await encrypt(server);
    expect(recovery).toMatch(/^([a-z2-9]{5}-){7}[a-z2-9]{5}$/);
    expect(found(server.dataDir)).toEqual([]);
    expect(Object.keys(everything(server.dataDir)).filter((f) => f.includes('x'))).toEqual([]);

    const content = async (fileId: string) =>
      (await server.call('GET', `/api/clients/${id}/files/${fileId}`)).rawPayload;
    expect(await content(file)).toEqual(CONFIG);
    expect(await content(empty)).toEqual(Buffer.alloc(0));
    expect(await content(strange)).toEqual(Buffer.concat([Buffer.from('NCVSEAL1'), CONFIG]));
    expect((await server.call('GET', `/api/clients/${id}/racks`)).json()).toMatchObject(RACKS);

    // What is new is encrypted too, and what is written again.
    await upload(server.app, LOCAL, id, 'nuovo.conf', 'hostname FGT-ESEMPIO-2');
    await server.call('PATCH', `/api/clients/${id}`, { name: 'Cliente di prova 2' });
    await server.call('POST', '/api/clients', { name: 'Cliente di prova 3' });
    expect(found(server.dataDir)).toEqual([]);
    // The export of one client is for someone else: in the clear.
    const zip = (await server.call('GET', `/api/clients/${id}/export`)).rawPayload;
    expect(zip.includes('client.json')).toBe(true);
  });

  it('is closed after every start, until the password or the recovery key', async () => {
    let server = await local();
    const { id } = await fill(server);
    const recovery = await encrypt(server);
    for (const secret of [PASSWORD, recovery, ` ${recovery.toUpperCase().replace(/-/g, ' ')} `]) {
      server = await restart(server);
      expect((await server.info()).state).toBe('closed');
      expect((await server.call('GET', '/api/health')).statusCode).toBe(200);
      for (const url of ['/api/clients', `/api/clients/${id}`, '/api/backup']) {
        const response = await server.call('GET', url);
        expect([response.statusCode, error(response)]).toEqual([423, 'archive-closed']);
      }
      const again = await server.call('POST', '/api/encryption', { password: OTHER });
      expect(error(again)).toBe('archive-closed');
      const wrong = await unlock(server, 'non è questa');
      expect([wrong.statusCode, error(wrong)]).toEqual([400, 'wrong-password']);
      expect((await unlock(server, secret)).json<EncryptionInfo>().state).toBe('open');
      expect(
        (await server.call('GET', '/api/clients')).json<{ clients: object[] }>().clients,
      ).toHaveLength(1);
    }
  });

  it('limits the wrong passwords, and never writes them in the log', async () => {
    const lines: string[] = [];
    const stream = { write: (line: string) => void lines.push(line) };
    let server = await local();
    await fill(server);
    await encrypt(server);
    const clock = { time: Date.now() };
    server = await restart(server, {
      logger: { level: 'debug', stream },
      now: () => clock.time,
    });
    for (let i = 0; i < 5; i++) {
      expect((await unlock(server, `segreta sbagliata ${i}`)).statusCode).toBe(400);
    }
    const blocked = await unlock(server, PASSWORD);
    expect([blocked.statusCode, error(blocked)]).toEqual([429, 'too-many-tries']);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    clock.time += 16 * 60 * 1000;
    expect((await unlock(server, PASSWORD)).statusCode).toBe(200);
    expect(lines.join('')).toContain('wrong password of the archive');
    expect(lines.join('')).not.toMatch(/segreta sbagliata|graffetta/);
  });

  it('does not open what was changed or moved on the disk', async () => {
    const server = await local();
    const { id, file, strange } = await fill(server);
    await encrypt(server);
    const dir = join(server.dataDir, 'clients', id);
    const read = async (what: string) => {
      const response = await server.call('GET', `/api/clients/${id}/${what}`);
      return response.statusCode === 200 ? 'open' : error(response);
    };
    const path = join(dir, 'files', file);
    const sealed = readFileSync(path);
    const changed = Buffer.from(sealed);
    changed[changed.length - 20]! ^= 1;
    writeFileSync(path, changed);
    expect(await read(`files/${file}`)).toBe('damaged');
    // Another file of the same archive, and one in the clear.
    writeFileSync(path, readFileSync(join(dir, 'files', strange)));
    expect(await read(`files/${file}`)).toBe('damaged');
    writeFileSync(path, CONFIG);
    expect(await read(`files/${file}`)).toBe('damaged');
    writeFileSync(path, sealed);
    expect(await read(`files/${file}`)).toBe('open');

    // A damaged document is not an empty one: nothing is written over it.
    const map = readFileSync(join(dir, 'map.json'));
    map[30]! ^= 1;
    writeFileSync(join(dir, 'map.json'), map);
    expect(await read('map')).toBe('damaged');
    const empty = { format: 'ncv-map', version: 1 };
    expect((await server.call('PUT', `/api/clients/${id}/map`, empty)).statusCode).toBe(500);
    expect(readFileSync(join(dir, 'map.json'))).toEqual(map);
  });

  it('goes on from where it was after a sudden stop, both ways', async () => {
    let server = await local();
    const { id } = await fill(server);
    for (let i = 0; i < 60; i++) {
      await upload(server.app, LOCAL, id, `fgt-esempio-${i}.conf`, `hostname FGT-ESEMPIO-${i}`);
    }
    const contents = async () => {
      const index = (await server.call('GET', `/api/clients/${id}`)).json<{
        files: FileRecord[];
      }>();
      return Promise.all(
        index.files.map(async (f) =>
          (await server.call('GET', `/api/clients/${id}/files/${f.id}`)).rawPayload.toString(),
        ),
      );
    };
    const before = await contents();
    const original = everything(join(server.dataDir, 'clients'));

    await server.call('POST', '/api/encryption', { password: PASSWORD });
    expect((await server.info()).state).toBe('encrypting');
    // It can be used meanwhile; only the copies wait.
    expect(await contents()).toEqual(before);
    server = await restart(server);
    const half = Object.values(everything(server.dataDir)).filter((b) =>
      b.subarray(0, 8).equals(Buffer.from('NCVSEAL1')),
    );
    expect(half.length).toBeLessThan(65);
    expect((await server.info()).state).toBe('closed');
    const out = new PassThrough();
    const lines: string[] = [];
    const print = (line: string) => void lines.push(line);
    expect(await run(['backup'], new Archive(server.dataDir), Readable.from([]), out, print)).toBe(
      1,
    );
    expect(lines[0]).toContain('being encrypted');

    await unlock(server, PASSWORD);
    await server.ready('open');
    expect(found(server.dataDir)).toEqual([]);
    expect(await contents()).toEqual(before);

    const off = (secret: string) => server.call('POST', '/api/encryption/off', { secret });
    expect(error(await off('non è questa'))).toBe('wrong-password');
    expect((await off(PASSWORD)).json<EncryptionInfo>().state).toBe('decrypting');
    server = await restart(server);
    expect((await server.info()).state).toBe('closed');
    await unlock(server, PASSWORD);
    await server.ready('off');
    expect(await contents()).toEqual(before);
    // The same files as before the encryption.
    expect(everything(join(server.dataDir, 'clients'))).toEqual(original);
    expect(existsSync(join(server.dataDir, 'encryption.json'))).toBe(false);
  }, 30_000);

  it('changes the password and the recovery key, without writing the files again', async () => {
    let server = await local();
    await fill(server);
    const weak = await server.call('POST', '/api/encryption', { password: 'corta' });
    expect(error(weak)).toBe('weak-password');
    const first = await encrypt(server);
    const files = everything(join(server.dataDir, 'clients'));
    const change = (secret: string, password: string) =>
      server.call('PUT', '/api/encryption/password', { secret, password });
    expect(error(await change('non è questa', OTHER))).toBe('wrong-password');
    // Who has forgotten the password uses the recovery key.
    expect((await change(first, OTHER)).statusCode).toBe(200);
    const renewed = await server.call('POST', '/api/encryption/recovery', { secret: OTHER });
    const { recovery } = renewed.json<{ recovery: string }>();
    expect(everything(join(server.dataDir, 'clients'))).toEqual(files);

    server = await restart(server);
    for (const old of [PASSWORD, first]) {
      expect(error(await unlock(server, old))).toBe('wrong-password');
    }
    expect((await unlock(server, recovery)).statusCode).toBe(200);
    server = await restart(server);
    expect((await unlock(server, OTHER)).statusCode).toBe(200);
  });

  it('does not start when the key of the archive is damaged', async () => {
    const server = await local();
    await fill(server);
    await encrypt(server);
    writeFileSync(join(server.dataDir, 'encryption.json'), '{}');
    await expect(buildApp({ dataDir: server.dataDir })).rejects.toThrow('encryption.json');
  });

  it('can be opened at the start by a file, for who chooses it', async () => {
    const dir = folder();
    const path = join(dir, 'password.txt');
    writeFileSync(path, `${PASSWORD}\n`);
    expect(archivePassword({})).toBeNull();
    expect(archivePassword({ NCV_ARCHIVE_PASSWORD_FILE: path })).toBe(PASSWORD);
    writeFileSync(path, '\n');
    expect(() => archivePassword({ NCV_ARCHIVE_PASSWORD_FILE: path })).toThrow(SettingsError);
    expect(() => archivePassword({ NCV_ARCHIVE_PASSWORD_FILE: join(dir, 'no') })).toThrow(
      SettingsError,
    );

    let server = await local();
    await fill(server);
    await encrypt(server);
    server = await restart(server, { archivePassword: PASSWORD });
    expect(await server.info()).toMatchObject({ state: 'open', fromFile: true });
    // An old password in the file: the app starts, and asks for the right one.
    server = await restart(server, { archivePassword: OTHER });
    expect((await server.info()).state).toBe('closed');
    expect((await unlock(server, PASSWORD)).statusCode).toBe(200);
  });
});

describe('the backup of an encrypted archive', () => {
  const download = async (server: Local) => {
    const response = await server.call('GET', '/api/backup');
    expect(response.statusCode).toBe(200);
    return response.rawPayload;
  };
  const bring = (server: Local, payload: Buffer, secret?: string) =>
    server.app.inject({
      method: 'POST',
      url: '/api/restore',
      headers: {
        ...LOCAL,
        'content-type': 'application/gzip',
        ...(secret ? { [SECRET_HEADER]: encodeURIComponent(secret) } : {}),
      },
      payload,
    });
  const plainText = (copy: Buffer) => SECRETS.filter((text) => gunzipSync(copy).includes(text));

  it('is encrypted, and comes back in the same archive without a password', async () => {
    const server = await local();
    const { id, file } = await fill(server);
    await encrypt(server);
    const copy = await download(server);
    expect(plainText(copy)).toEqual([]);
    await server.call('DELETE', `/api/clients/${id}`);
    const { id: other } = (
      await server.call('POST', '/api/clients', { name: 'Altro' })
    ).json<ClientSummary>();
    expect((await bring(server, copy)).json<RestoreResult>()).toEqual({
      restored: ['Cliente di prova'],
      kept: [],
      damaged: [],
      users: false,
    });
    expect((await server.call('GET', `/api/clients/${id}/files/${file}`)).rawPayload).toEqual(
      CONFIG,
    );
    expect(found(server.dataDir)).toEqual([]);
    expect((await server.call('GET', `/api/clients/${other}`)).statusCode).toBe(200);
    expect((await bring(server, copy)).json<RestoreResult>().kept).toEqual(['Cliente di prova']);
  });

  it('goes in another archive with its password, as that archive is', async () => {
    const source = await local();
    const { id, file } = await fill(source);
    const plain = await download(source);
    const recovery = await encrypt(source);
    const copy = await download(source);

    const open = await local();
    const closed = await bring(open, copy);
    expect([closed.statusCode, error(closed)]).toEqual([400, 'key-needed']);
    expect(error(await bring(open, copy, OTHER))).toBe('wrong-password');
    expect(readdirSync(join(open.dataDir, 'clients'))).toEqual([]);
    expect((await bring(open, copy, PASSWORD)).json<RestoreResult>().restored).toHaveLength(1);
    const name = join('clients', id, 'files', file);
    expect(readFileSync(join(open.dataDir, name))).toEqual(CONFIG);

    // Encrypted with another key; from a backup in the clear too, never on the disk as it is.
    for (const [backup, secret] of [
      [copy, recovery],
      [plain, undefined],
    ] as const) {
      const sealed = await local();
      await encrypt(sealed, OTHER);
      expect((await bring(sealed, backup, secret)).json<RestoreResult>().restored).toHaveLength(1);
      expect(found(sealed.dataDir)).toEqual([]);
      const response = await sealed.call('GET', `/api/clients/${id}/files/${file}`);
      expect(response.rawPayload).toEqual(CONFIG);
    }
  });

  it('leaves out a client that was changed in the backup', async () => {
    const server = await local();
    const { id, file } = await fill(server);
    await encrypt(server);
    const path = join(server.dataDir, 'clients', id, 'files', file);
    const bytes = readFileSync(path);
    bytes[25]! ^= 1;
    writeFileSync(path, bytes);
    const copy = await download(server);
    await server.call('DELETE', `/api/clients/${id}`);
    const result = (await bring(server, copy)).json<RestoreResult>();
    expect(result).toMatchObject({ restored: [], damaged: ['Cliente di prova'] });
    expect(existsSync(join(server.dataDir, 'clients', id))).toBe(false);
  });

  it('is made from the command line also when closed, and restored with the password', async () => {
    const server = await local();
    const { id, file } = await fill(server);
    await encrypt(server);
    const lines: string[] = [];
    const print = (line: string) => void lines.push(line);
    const out = new PassThrough();
    const parts: Buffer[] = [];
    out.on('data', (b: Buffer) => parts.push(b));
    const nothing = Readable.from([]);
    expect(await run(['backup'], new Archive(server.dataDir), nothing, out, print)).toBe(0);
    const copy = Buffer.concat(parts);
    expect(plainText(copy)).toEqual([]);

    const other = folder();
    const restore = (args: string[], ...input: Buffer[]) =>
      run(['restore', ...args], new Archive(other), Readable.from(input), out, print);
    expect(await restore([], copy)).toBe(1);
    expect(lines.pop()).toContain('--password');
    expect(await restore(['--password'], Buffer.from(`${OTHER}\n`), copy)).toBe(1);
    expect(lines.pop()).toContain('does not open');
    // The line can come in pieces, and with the first bytes of the backup.
    const input = Buffer.concat([Buffer.from(`${PASSWORD}\r\n`), copy]);
    expect(await restore(['--password'], input.subarray(0, 7), input.subarray(7))).toBe(0);
    expect(lines.pop()).toBe('Restored: Cliente di prova');
    expect(readFileSync(join(other, 'clients', id, 'files', file))).toEqual(CONFIG);

    // In the archive itself, closed for this command.
    await server.call('DELETE', `/api/clients/${id}`);
    const back = (args: string[], ...content: Buffer[]) =>
      run(['restore', ...args], new Archive(server.dataDir), Readable.from(content), out, print);
    expect(await back([], copy)).toBe(1);
    expect(lines.pop()).toContain('--password');
    expect(await back(['--password'], input)).toBe(0);
    expect((await server.call('GET', `/api/clients/${id}/files/${file}`)).rawPayload).toEqual(
      CONFIG,
    );
    expect(await run(['backup', '--password'], new Archive(other), nothing, out, print)).toBe(2);
  });
});

describe('the encrypted archive of a team', () => {
  const call = (server: Server, headers: Headers, method: 'GET' | 'POST', url: string, body = {}) =>
    server.app.inject({ method, url, headers, ...(method === 'POST' ? { payload: body } : {}) });

  it('is opened by an administrator; the others know that it is closed', async () => {
    const dataDir = folder();
    const key = { credentialsKey: Buffer.alloc(32, 7) };
    let server = await start(dataDir, key);
    let anna = await enter(server, 'anna', 'admin');
    let elio = await enter(server, 'elio', 'editor');
    const { id } = (
      await call(server, anna, 'POST', '/api/clients', { name: 'Cliente di prova' })
    ).json<ClientSummary>();
    await upload(server.app, elio, id, 'fgt-esempio.conf', CONFIG);
    writeFileSync(
      join(dataDir, 'clients', id, 'credentials.json'),
      '{"format":"ncv-credentials","version":1,"devices":{"d":{"user":"Armadio"}}}',
      { mode: 0o600 },
    );
    const refused = await call(server, elio, 'POST', '/api/encryption', { password: PASSWORD });
    expect(refused.statusCode).toBe(403);
    expect(
      (await call(server, anna, 'POST', '/api/encryption', { password: PASSWORD })).statusCode,
    ).toBe(200);
    const state = async (headers: Headers) =>
      (await call(server, headers, 'GET', '/api/encryption')).json<EncryptionInfo>().state;
    await expect.poll(() => state(elio)).toBe('open');
    expect(found(dataDir)).toEqual([]);
    const saved = join(dataDir, 'clients', id, 'credentials.json');
    expect(statSync(saved).mode & 0o777).toBe(0o600);
    // The names of the people, in the history of the client.
    const history = readFileSync(join(dataDir, 'clients', id, 'history.jsonl'));
    expect(history.includes('elio')).toBe(false);
    await server.app.close();

    server = await start(dataDir, key);
    anna = await enter(server, 'anna2', 'admin');
    elio = await enter(server, 'elio2', 'editor');
    expect(await state(elio)).toBe('closed');
    expect((await call(server, elio, 'GET', `/api/clients/${id}`)).statusCode).toBe(423);
    // The users are managed also while it is closed.
    expect((await call(server, anna, 'GET', '/api/users')).statusCode).toBe(200);
    const open = (headers: Headers) =>
      call(server, headers, 'POST', '/api/encryption/open', { secret: PASSWORD });
    expect((await open(elio)).statusCode).toBe(403);
    expect((await open(anna)).statusCode).toBe(200);
    const entries = (await call(server, elio, 'GET', `/api/clients/${id}/history`)).json<{
      entries: { by: string; action: string }[];
    }>().entries;
    expect(entries.map((e) => [e.by, e.action])).toEqual([
      ['elio', 'file-added'],
      ['anna', 'created'],
    ]);
    const activity = (await call(server, anna, 'GET', '/api/activity')).json<{
      entries: { action: string }[];
    }>().entries;
    expect(activity[0]).toMatchObject({ by: 'anna', action: 'encrypted' });
    await server.app.close();
  });
});
