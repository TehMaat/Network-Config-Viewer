// NetBox read with its API (#129): what it is asked, which racks it is asked for, with which token,
// and where what it says does not go.

import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { ClientSummary } from '../src/archive.js';
import { cleanDevices, type Device } from '../src/live/devices.js';
import { NETBOX_CALLS } from '../src/live/netbox.js';
import { read, type LiveFile } from '../src/live/read.js';
import type { ReadingState } from '../src/live/readings.js';
import { LiveError, type LiveOptions } from '../src/live/ssh.js';
import { fakeApi, selfSigned } from './fake-api.js';
import {
  denied,
  json,
  NETBOX,
  netbox,
  TOKEN_V1,
  TOKEN_V2,
  type NetboxOptions,
} from './fake-netbox.js';
import { enter, folder, start, type Headers } from './people.js';

type Json = Record<string, unknown>;
const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  for (const one of open.splice(0)) await one.close();
});

const LIVE: LiveOptions = {
  allowLoopback: true,
  times: { connect: 3000, silence: 1000, total: 20_000, settle: 40 },
};
async function server(options: NetboxOptions = {}, certificate = selfSigned(), host = '127.0.0.1') {
  const fake = await fakeApi(netbox(options), { certificate, host });
  open.push(fake);
  return fake;
}
type Fake = Awaited<ReturnType<typeof server>>;
const entry = (fake: Fake, more: Partial<Device> = {}): Device => ({
  id: 'd1',
  name: 'NetBox',
  host: '127.0.0.1',
  port: fake.port,
  kind: 'netbox',
  hostKey: fake.fingerprint,
  ...more,
});

async function reading(device: Device, password = TOKEN_V2, options: LiveOptions = LIVE) {
  const files: LiveFile[] = [];
  const refused = await read(device, { user: '', password }, options, (file) => {
    files.push(file);
    return Promise.resolve();
  });
  expect(files).toHaveLength(1);
  const text = files[0]!.data.toString('utf8');
  return { refused, text, answers: JSON.parse(text) as Record<string, Json[]> };
}
async function refusal(what: Promise<unknown>): Promise<LiveError> {
  const why = await what.then(
    () => null,
    (e: unknown) => e,
  );
  expect(why).toBeInstanceOf(LiveError);
  return why as LiveError;
}
const names = (items: Json[] | undefined) => items!.map((i) => i.name);
const OURS = { console: 'Esempio Rete' };

describe('the calls to NetBox', () => {
  it('only read, and are those of the list', async () => {
    const fake = await server();
    await reading(entry(fake));
    expect(fake.asked.every((a) => a.method === 'GET' && a.body === '')).toBe(true);
    const known = Object.values(NETBOX_CALLS).map((call) => {
      const ids = '(?:rack_id|id)=\\d+(?:&(?:rack_id|id)=\\d+)*';
      const text = call.replace(/[.?*+]/g, '\\$&').replace('{ids}', ids);
      return new RegExp(
        `^/api/${text}${call.includes('fields') ? '&limit=\\d+&offset=\\d+' : ''}$`,
      );
    });
    for (const { path } of fake.asked)
      expect(
        known.some((k) => k.test(path)),
        path,
      ).toBe(true);
    expect(fake.asked.map((a) => a.path.split('?')[0])).toEqual(
      ['status', 'sites', 'racks', 'devices', 'device-types', 'front-ports', 'rear-ports'].map(
        (name) => (name === 'status' ? '/api/status/' : `/api/dcim/${name}/`),
      ),
    );
  });

  it('are only for the racks that were asked for', async () => {
    const fake = await server();
    const { answers, text } = await reading(entry(fake, OURS));
    expect(names(answers.racks)).toEqual(['Piano 1', 'Piano 2', 'Magazzino']);
    expect(answers.devices!.length).toBe(NETBOX.devices!.length - 2);
    expect(answers.front!.length).toBe(NETBOX['front-ports']!.length - 4);
    // Nothing of the devices of the others, not even in passing.
    expect(text).not.toContain('PP-X1');
    expect(fake.asked.map((a) => a.path).join()).not.toMatch(/rack_id=4/);

    const one = await reading(entry(fake, { ...OURS, site: 'magazzino-est' }));
    expect(names(one.answers.racks)).toEqual(['Magazzino']);
    expect(names((await reading(entry(fake, { site: 'Sede' }))).answers.racks)).toHaveLength(2);
  });

  it('go on until everything is there, however little a page has', async () => {
    const whole = await reading(entry(await server()));
    const fake = await server({ most: 7 });
    expect((await reading(entry(fake))).answers).toEqual(whole.answers);
    // The address of the next page is not followed.
    expect(fake.asked.some((a) => a.path.endsWith('&limit=500&offset=7'))).toBe(true);
  });

  it('ask for many racks a few at a time', async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ ...NETBOX.racks![0], id: i + 1 }));
    const fake = await server({
      more: (a) =>
        a.path.startsWith('/api/dcim/racks/')
          ? json({ count: many.length, results: many })
          : undefined,
    });
    await reading(entry(fake));
    const asked = fake.asked.filter((a) => a.path.startsWith('/api/dcim/devices/'));
    expect(asked.map((a) => a.path.match(/rack_id=/g)!.length)).toEqual([50, 50, 20]);
  });

  it('are the same for the versions before', async () => {
    const now = await reading(entry(await server()));
    for (const version of ['3.7', '4.4'] as const) {
      const { answers, text } = await reading(entry(await server({ version })), TOKEN_V1);
      expect(answers.version).toBe(`${version}.2`);
      expect(answers.devices).toEqual(now.answers.devices);
      expect(answers.front![0]).toMatchObject({ rear_port: { name: 'R01' } });
      // What is not needed does not go on.
      expect(text).not.toContain('segreto');
    }
  });
});

describe('the way into NetBox', () => {
  it('is a token of either kind, that is only where it has to be', async () => {
    for (const [token, header] of [
      [TOKEN_V1, `Token ${TOKEN_V1}`],
      [TOKEN_V2, `Bearer ${TOKEN_V2}`],
    ] as const) {
      const fake = await server();
      const { text } = await reading(entry(fake), token);
      expect(fake.asked.every((a) => a.authorization === header)).toBe(true);
      expect(text + fake.asked.map((a) => a.path).join()).not.toContain(token);
    }
  });

  it('has a certificate that is confirmed, or that a browser accepts', async () => {
    const fake = await server();
    const { code, hostKey } = await refusal(reading(entry(fake, { hostKey: undefined })));
    expect(code).toBe('host-key-new');
    expect(hostKey).toEqual({ type: 'certificate', fingerprint: fake.fingerprint });
    const other = entry(fake, { hostKey: selfSigned().fingerprint });
    expect((await refusal(reading(other))).code).toBe('host-key-changed');
    expect(fake.asked).toEqual([]);

    // Signed by someone who is known, for the name that was written: nothing to confirm, and a new
    // one every few months is no surprise.
    const certificate = selfSigned('localhost');
    // Where the name leads on this machine: on some of them it is the IPv6 one.
    const { address } = await lookup('localhost');
    const signed = await server({}, certificate, address);
    const known = { ...LIVE, cloud: { address: '', port: 0, ca: certificate.cert } };
    const named = (more: Partial<Device>) =>
      reading(entry(signed, { host: 'localhost', ...more }), TOKEN_V2, known);
    expect((await named({ hostKey: undefined })).refused).toEqual([]);
    expect((await named({ hostKey: selfSigned().fingerprint })).refused).toEqual([]);
    // Not for another name.
    const wrong = reading(entry(signed, { host: address, hostKey: undefined }), TOKEN_V2, known);
    expect((await refusal(wrong)).code).toBe('host-key-new');
  });

  it('says why nothing was read', async () => {
    const why = async (options: NetboxOptions, more: Partial<Device> = {}, token = TOKEN_V2) =>
      refusal(reading(entry(await server(options), more), token));
    expect((await why({}, {}, 'altro')).code).toBe('login-refused');
    expect((await why({ more: () => json({ altro: 1 }) })).code).toBe('no-api');
    expect((await why({ more: () => ({ status: 404, body: '<html>' }) })).code).toBe('no-api');
    const without = (part: string): NetboxOptions => ({
      more: (a) => (a.path.includes(part) ? denied('You do not have permission') : undefined),
    });
    expect((await why(without('/racks/'))).code).toBe('api-refused');
    expect((await why(without('/devices/'))).code).toBe('api-refused');
    expect(await why({}, { site: 'Altrove' })).toMatchObject({
      code: 'site-not-found',
      choices: ['Magazzino Est', 'Sede', 'Uffici Altra Azienda'],
    });
    expect(await why({}, { console: 'Nessuno' })).toMatchObject({
      code: 'tenant-not-found',
      choices: ['Altra Azienda', 'Esempio Rete'],
    });
    const none = {
      more: (a: { path: string }) =>
        /racks/.test(a.path) ? json({ count: 0, results: [] }) : undefined,
    };
    expect((await why(none)).code).toBe('no-racks');

    // Without the ports there are the racks all the same.
    const { refused, answers } = await reading(entry(await server(without('-ports/'))));
    expect(refused).toEqual(['dcim/front-ports', 'dcim/rear-ports']);
    expect(answers.racks).toHaveLength(4);
    expect(answers.front).toBeUndefined();
  });

  it('is in the list of the devices, with its tenant and its site', () => {
    const device = {
      ...entry({ port: 443, fingerprint: selfSigned().fingerprint } as Fake),
      ...OURS,
      site: 'Sede',
    };
    const file = { format: 'ncv-devices', version: 1, devices: [device] };
    expect(cleanDevices(file).devices).toEqual([device]);
  });
});

describe('NetBox in a client', () => {
  const LOCAL = { host: 'localhost', 'x-ncv-request': '1' };
  const call = (
    app: FastifyInstance,
    method: 'GET' | 'PUT' | 'POST',
    url: string,
    payload?: object,
    headers: Headers = LOCAL,
  ) => app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
  async function client(app: FastifyInstance, device: Device, headers?: Headers) {
    const made = await call(app, 'POST', '/api/clients', { name: 'Cliente' }, headers);
    const url = `/api/clients/${made.json<ClientSummary>().id}`;
    const document = { format: 'ncv-devices', version: 1, devices: [device] };
    const first = headers && { ...headers, 'if-match': '"none"' };
    expect((await call(app, 'PUT', `${url}/devices`, document, first)).statusCode).toBe(200);
    return url;
  }
  async function finished(app: FastifyInstance, url: string, body: object, headers?: Headers) {
    const started = await call(app, 'POST', `${url}/devices/d1/read`, body, headers);
    expect(started.statusCode).toBe(202);
    const at = `${url}/readings/${started.json<ReadingState>().id}`;
    for (;;) {
      const state = (await call(app, 'GET', at, undefined, headers)).json<ReadingState>();
      if (state.state !== 'running') return { at, state };
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  /** Everything there is in a folder. */
  const written = (dir: string): string =>
    readdirSync(dir)
      .map((name) => join(dir, name))
      .map((path) => (statSync(path).isDirectory() ? written(path) : readFileSync(path, 'latin1')))
      .join('\n');

  it('gives what it says to the page, and leaves nothing in the client', async () => {
    const dataDir = folder();
    const app = await buildApp({ dataDir, live: LIVE, credentialsKey: randomBytes(32) });
    open.push(app);
    const url = await client(app, entry(await server(), OURS));
    const { at, state } = await finished(app, url, { password: TOKEN_V2, save: true });
    expect(state).toMatchObject({ state: 'done', data: true });
    expect(state.files).toBeUndefined();
    const data = await call(app, 'GET', `${at}/data`);
    expect(data.headers).toMatchObject({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    expect(names(data.json<{ racks: Json[] }>().racks)).toContain('Piano 2');

    expect((await call(app, 'GET', url)).json<{ files: unknown[] }>().files).toEqual([]);
    const disk = written(dataDir);
    expect(disk).not.toContain('Piano 2');
    // The token is kept, but nobody can read it there; and it is enough for the next time.
    expect(disk + JSON.stringify(state) + data.body).not.toContain(TOKEN_V2);
    expect((await finished(app, url, {})).state.state).toBe('done');
    // It has no ports to follow.
    const watch = await call(app, 'POST', `${url}/devices/d1/watch`, {});
    const id = watch.json<{ id: string }>().id;
    await new Promise((resolve) => setTimeout(resolve, 50));
    const seen = (await call(app, 'GET', `${url}/watches/${id}`)).json<{ error: string }>();
    expect(seen.error).toBe('no-ports');
  });

  it('is of who may change the client, and of that client', async () => {
    const team = await start(folder(), { live: LIVE });
    open.push(team.app);
    const boss = await enter(team, 'marta', 'editor');
    const viewer = await enter(team, 'vera', 'viewer');
    const url = await client(team.app, entry(await server()), boss);
    const { at } = await finished(team.app, url, { password: TOKEN_V2 }, boss);
    expect((await call(team.app, 'GET', `${at}/data`, undefined, boss)).statusCode).toBe(200);
    for (const [method, path] of [
      ['GET', `${at}/data`],
      ['POST', `${url}/devices/d1/read`],
    ] as const) {
      const refused = await call(
        team.app,
        method,
        path,
        method === 'POST' ? {} : undefined,
        viewer,
      );
      expect(refused.statusCode).toBe(403);
    }
    const other = await client(team.app, entry(await server()), boss);
    const elsewhere = at.replace(url, other);
    expect((await call(team.app, 'GET', `${elsewhere}/data`, undefined, boss)).statusCode).toBe(
      404,
    );
  });
});
