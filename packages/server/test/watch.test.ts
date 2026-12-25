// The ports followed while the sockets are surveyed (#127): what a device is sent, for how long, who
// may do it, and where the password does not go.

import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp, type AppOptions } from '../src/app.js';
import type { ClientSummary } from '../src/archive.js';
import { canWatch, commandsOf, recipeOf, SSH_KINDS } from '../src/live/commands.js';
import type { Device } from '../src/live/devices.js';
import type { WatchState } from '../src/live/watches.js';
import { fakeApi, type Answer, type Asked } from './fake-api.js';
import { fakeDevice, outputsOf, type FakeOptions } from './fake-device.js';
import { no, omadaController } from './fake-omada.js';
import { reader, unifiConsole } from './fake-unifi.js';
import { enter, error, folder, start, type Headers } from './people.js';

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  // The app first: it leaves the devices, that would wait for it.
  for (const one of open.splice(0)) await one.close();
});

const PORTS = 'show interfaces status';
const session = readFileSync(
  join(import.meta.dirname, '../../../samples/show/sw-br1-acc_sessione.txt'),
  'latin1',
);
async function device(more: Partial<FakeOptions> = {}) {
  // The outputs change while the test runs.
  const outputs = outputsOf(session, 'SW-BR1-ACC');
  const fake = await fakeDevice({
    prompt: 'SW-BR1-ACC',
    noPages: 'terminal length 0',
    outputs,
    ...more,
  });
  open.push(fake);
  return { ...fake, outputs };
}
async function api(answer: (asked: Asked) => Answer) {
  const fake = await fakeApi(answer);
  open.push(fake);
  return fake;
}

const LOCAL = { host: 'localhost', 'x-ncv-request': '1' };
const TIMES = { connect: 3000, silence: 1500, total: 20_000, settle: 40, every: 30, watch: 20_000 };
const live = { allowLoopback: true, times: TIMES };
const OPTIONS = { live, credentialsKey: randomBytes(32) };

async function local(more: Partial<AppOptions> = {}) {
  const dataDir = folder();
  const app = await buildApp({ dataDir, ...OPTIONS, ...more });
  open.push(app);
  return { app, dataDir };
}
const call = (
  app: FastifyInstance,
  method: 'GET' | 'PUT' | 'POST' | 'DELETE',
  url: string,
  payload?: object,
  headers: Headers = LOCAL,
) => app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

const entry = (
  fake: { port: number; fingerprint: string },
  more: Partial<Device> = {},
): Device => ({
  id: 'd1',
  name: 'Switch BR1',
  host: '127.0.0.1',
  port: fake.port,
  kind: 'cisco-ios',
  hostKey: fake.fingerprint,
  ...more,
});
async function client(app: FastifyInstance, devices: Device[], headers?: Headers) {
  const made = await call(app, 'POST', '/api/clients', { name: 'Cliente' }, headers);
  const url = `/api/clients/${made.json<ClientSummary>().id}`;
  const document = { format: 'ncv-devices', version: 1, devices };
  const first = headers && { ...headers, 'if-match': '"none"' };
  expect((await call(app, 'PUT', `${url}/devices`, document, first)).statusCode).toBe(200);
  return url;
}
const login = (fake: { user: string; password: string }) => ({
  user: fake.user,
  password: fake.password,
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Asks until something is true. */
async function until(
  app: FastifyInstance,
  url: string,
  check: (state: WatchState) => boolean,
  after = 0,
  headers?: Headers,
) {
  for (let tries = 0; tries < 200; tries++) {
    const answer = await call(app, 'GET', `${url}?after=${after}`, undefined, headers);
    const state = answer.json<WatchState>();
    if (check(state)) return { state, body: answer.body };
    await pause(20);
  }
  throw new Error('It never happened');
}
const failed = (s: WatchState) => s.state === 'failed';
const log = (s: WatchState) => (s.ports as { log: string } | undefined)?.log ?? '';

describe('the commands of the ports', () => {
  it('are among those of the reading of the same device', () => {
    for (const kind of SSH_KINDS.filter(canWatch)) {
      expect(commandsOf(kind)).toContain(recipeOf(kind).ports);
    }
  });
});

describe('the ports of a device', () => {
  it('are asked in one session, and told when they change', async () => {
    const { app } = await local();
    const fake = await device();
    const url = await client(app, [entry(fake)]);
    const started = await call(app, 'POST', `${url}/devices/d1/watch`, login(fake));
    expect(started.statusCode).toBe(202);
    const watch = `${url}/watches/${started.json<WatchState>().id}`;
    const { state } = await until(app, watch, (s) => s.state === 'watching');
    expect(state.seq).toBe(1);
    expect(log(state)).toMatch(new RegExp(`^SW-BR1-ACC#${PORTS}\\r\\n`));

    // As long as they are the same there is nothing to say, however many times they are asked.
    const asked = fake.typed.length;
    await until(app, watch, () => fake.typed.length > asked + 2, 1);
    const same = await call(app, 'GET', `${watch}?after=1`);
    expect(same.json<WatchState>()).toMatchObject({ state: 'watching', seq: 1 });
    expect(same.json<WatchState>().ports).toBeUndefined();

    fake.outputs[PORTS] = fake.outputs[PORTS]!.replace('connected ', 'notconnect');
    const changed = await until(app, watch, (s) => s.seq === 2, 1);
    expect(log(changed.state)).toContain('notconnect');
    expect(changed.body).not.toContain(fake.password);

    expect((await call(app, 'DELETE', watch)).statusCode).toBe(204);
    expect((await call(app, 'GET', watch)).statusCode).toBe(404);
    const sent = fake.typed.length;
    await pause(150);
    expect(fake.typed.length).toBe(sent);
    expect(fake.sessions()).toBe(1);
    expect(fake.passwords).toEqual([fake.password]);
    const { terminal } = recipeOf('cisco-ios');
    expect(new Set(fake.typed)).toEqual(new Set([...terminal, PORTS]));
  });

  it('are left when nobody asks any more', async () => {
    const { app } = await local({ watchLease: 200 });
    const fake = await device();
    const url = await client(app, [entry(fake)]);
    const started = await call(app, 'POST', `${url}/devices/d1/watch`, login(fake));
    const watch = `${url}/watches/${started.json<WatchState>().id}`;
    // Asking keeps it, for longer than it would last alone.
    const from = Date.now();
    await until(app, watch, () => Date.now() - from > 400);
    await pause(300);
    expect((await call(app, 'GET', watch)).statusCode).toBe(404);
    const sent = fake.typed.length;
    await pause(100);
    expect(fake.typed.length).toBe(sent);
    // And the device is free again.
    const again = await call(app, 'POST', `${url}/devices/d1/watch`, login(fake));
    expect(again.statusCode).toBe(202);
  });

  it('are read by one at a time, and a page opened again takes the place of the one before', async () => {
    const { app } = await local();
    const fake = await device();
    const url = await client(app, [entry(fake)]);
    const start = () => call(app, 'POST', `${url}/devices/d1/watch`, login(fake));
    const first = (await start()).json<WatchState>().id;
    await until(app, `${url}/watches/${first}`, (s) => s.state === 'watching');
    const reading = await call(app, 'POST', `${url}/devices/d1/read`, login(fake));
    expect([reading.statusCode, error(reading)]).toEqual([409, 'device-busy']);

    const second = await start();
    expect(second.statusCode).toBe(202);
    const old = await until(app, `${url}/watches/${first}`, failed);
    expect(old.state.error).toBe('replaced');
    await until(app, `${url}/watches/${second.json<WatchState>().id}`, (s) => s.seq === 1);
  });

  it('are not asked with a wrong password, and it is sent once', async () => {
    const { app } = await local();
    const fake = await device();
    const url = await client(app, [entry(fake)]);
    const wrong = { user: fake.user, password: 'sbagliata' };
    const started = await call(app, 'POST', `${url}/devices/d1/watch`, wrong);
    const watch = `${url}/watches/${started.json<WatchState>().id}`;
    const { state, body } = await until(app, watch, failed);
    expect(state.error).toBe('login-refused');
    expect(body).not.toContain('sbagliata');
    await pause(100);
    expect(fake.passwords).toEqual(['sbagliata']);
    expect(error(await call(app, 'POST', `${url}/devices/d1/watch`, {}))).toBe(
      'credentials-needed',
    );
  });

  it('say why they cannot be followed', async () => {
    const { app } = await local();
    const without = await device({ outputs: {} });
    const fake = await device();
    const url = await client(app, [
      entry(without),
      entry(fake, { id: 'd2', hostKey: undefined as never }),
      entry(fake, { id: 'd3', kind: 'gaia' }),
    ]);
    const why = async (id: string) => {
      const started = await call(app, 'POST', `${url}/devices/${id}/watch`, login(fake));
      return (await until(app, `${url}/watches/${started.json<WatchState>().id}`, failed)).state;
    };
    expect((await why('d1')).error).toBe('no-ports');
    expect(await why('d2')).toMatchObject({
      error: 'host-key-new',
      hostKey: { fingerprint: fake.fingerprint },
    });
    expect((await why('d3')).error).toBe('no-ports');
    expect(fake.passwords).toEqual([]);
  });

  it('use a saved password, which is written nowhere else', async () => {
    const { app, dataDir } = await local();
    const fake = await device();
    const url = await client(app, [entry(fake)]);
    const first = await call(app, 'POST', `${url}/devices/d1/watch`, {
      ...login(fake),
      save: true,
    });
    await until(app, `${url}/watches/${first.json<WatchState>().id}`, (s) => s.seq === 1);
    for (let tries = 0; tries < 50; tries++) {
      const { saved } = (await call(app, 'GET', `${url}/credentials`)).json<{ saved: object }>();
      if ('d1' in saved) break;
      await pause(20);
    }
    const again = await call(app, 'POST', `${url}/devices/d1/watch`, {});
    await until(app, `${url}/watches/${again.json<WatchState>().id}`, (s) => s.seq === 1);
    for (const name of readdirSync(dataDir, { recursive: true, encoding: 'utf8' })) {
      const path = join(dataDir, name);
      if (!statSync(path).isFile()) continue;
      const bytes = readFileSync(path);
      const text = name.endsWith('.gz') ? gunzipSync(bytes) : bytes;
      expect(text.includes(fake.password), name).toBe(false);
    }
  });

  it('are only for who may change the client', async () => {
    const server = await start(folder(), OPTIONS);
    open.push(server.app);
    const { app } = server;
    const editor = await enter(server, 'anna', 'editor');
    const viewer = await enter(server, 'bruno', 'viewer');
    const colleague = await enter(server, 'carla', 'editor');
    const fake = await device();
    const url = await client(app, [entry(fake)], editor);
    const refused = await call(app, 'POST', `${url}/devices/d1/watch`, login(fake), viewer);
    expect(refused.statusCode).toBe(403);
    const started = await call(app, 'POST', `${url}/devices/d1/watch`, login(fake), editor);
    const watch = `${url}/watches/${started.json<WatchState>().id}`;
    await until(app, watch, (s) => s.state === 'watching', 0, editor);
    expect((await call(app, 'GET', watch, undefined, viewer)).statusCode).toBe(403);
    // Someone else does not take the place of who is there.
    const other = await call(app, 'POST', `${url}/devices/d1/watch`, login(fake), colleague);
    expect(error(other)).toBe('device-busy');
    await until(app, watch, (s) => s.state === 'watching', 0, editor);
  });
});

describe('the ports of a controller', () => {
  const follow = async (more: Partial<Device>, answer: (asked: Asked) => Answer, who: object) => {
    const { app } = await local();
    const fake = await api(answer);
    const url = await client(app, [entry(fake, more)]);
    const started = await call(app, 'POST', `${url}/devices/d1/watch`, who);
    return { app, fake, watch: `${url}/watches/${started.json<WatchState>().id}` };
  };

  it('of UniFi are asked with one call, and the session is closed at the end', async () => {
    const target = await follow({ kind: 'unifi-api' }, unifiConsole(), reader);
    const { app, fake, watch } = target;
    await until(app, watch, () => fake.asked.length > 6);
    expect((await call(app, 'DELETE', watch)).statusCode).toBe(204);
    const paths = fake.asked.map((a) => `${a.method} ${a.path}`);
    expect(paths.slice(0, 3)).toEqual([
      'GET /',
      'POST /api/auth/login',
      'GET /proxy/network/api/self/sites',
    ]);
    expect(paths.at(-1)).toBe('POST /api/auth/logout');
    expect(new Set(paths.slice(3, -1))).toEqual(
      new Set(['GET /proxy/network/api/s/default/stat/device']),
    );
  });

  it('end when the way in has expired, and are never asked with another try', async () => {
    let calls = 0;
    const { app, fake, watch } = await follow(
      { kind: 'omada-api' },
      omadaController((path) =>
        path.includes('switches/ports/overview') && ++calls > 3 ? no(-44112) : undefined,
      ),
      { user: 'id-di-esempio', password: 'segreto-di-esempio' },
    );
    const { state } = await until(app, watch, failed);
    expect(state.error).toBe('closed');
    expect(fake.asked.filter((a) => a.method === 'POST')).toHaveLength(1);
  });
});
