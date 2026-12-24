// A FortiGate and a FortiManager read with their API (#112), with servers that answer as they do:
// what they are asked, what is saved, what is refused, and where the tokens do not go.

import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { ClientIndex, ClientSummary } from '../src/archive.js';
import type { Device } from '../src/live/devices.js';
import { FORTIGATE_CALLS, FORTIMANAGER_CALLS, packagePaths } from '../src/live/fortinet.js';
import { read, type LiveFile } from '../src/live/read.js';
import type { ReadingState } from '../src/live/readings.js';
import { LiveError, type LiveOptions } from '../src/live/ssh.js';
import { fakeApi, selfSigned, type Answer, type Asked } from './fake-api.js';
import {
  admin,
  BACKUP,
  CONFIG,
  envelope,
  fortigate,
  fortimanager,
  PASSWORD,
  result,
  revisionOf,
  rpc,
  sample,
  STATE,
  TOKEN,
} from './fake-fortinet.js';
import { reader, unifiConsole } from './fake-unifi.js';
import { error, folder } from './people.js';

const QUICK = { connect: 3000, silence: 1000, total: 20_000, settle: 40 };
const OPTIONS: LiveOptions = { allowLoopback: true, times: QUICK };

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  while (open.length > 0) await open.pop()!.close();
});
async function api(answer: (asked: Asked) => Answer) {
  const fake = await fakeApi(answer);
  open.push(fake);
  return fake;
}
type Fake = Awaited<ReturnType<typeof api>>;

const device = (fake: Fake, more: Partial<Device> = {}): Device => ({
  id: 'd1',
  name: 'Firewall',
  host: '127.0.0.1',
  port: fake.port,
  kind: 'fortigate-api',
  hostKey: fake.fingerprint,
  ...more,
});
const withToken = { user: '', password: TOKEN };

/** Reads, and gives back the files with the calls refused. */
async function reading(target: Device, credentials = withToken, more: Partial<LiveOptions> = {}) {
  const files: LiveFile[] = [];
  const refused = await read(target, credentials, { ...OPTIONS, ...more }, (file) => {
    files.push(file);
    return Promise.resolve();
  });
  return { files, refused, texts: files.map((f) => f.data.toString('utf8')) };
}
async function refusal(work: Promise<unknown>): Promise<LiveError> {
  const why = await work.then(
    () => null,
    (e: unknown) => e,
  );
  expect(why).toBeInstanceOf(LiveError);
  return why as LiveError;
}

describe('the calls', () => {
  it('only read', () => {
    const { status, vdoms, backup, device: whole, vdom } = FORTIGATE_CALLS;
    for (const path of [status, backup, ...whole, ...vdom]) {
      expect(path).toMatch(/^\/api\/v2\/monitor\/[a-z\d/-]+$/);
    }
    expect(vdoms).toBe('/api/v2/cmdb/system/vdom?format=name');
    const { login, logout, revision, objects, package: rules, ...others } = FORTIMANAGER_CALLS;
    expect([login, logout, revision]).toEqual([
      ['exec', '/sys/login/user'],
      ['exec', '/sys/logout'],
      ['exec', '/deployment/checkout/revision'],
    ]);
    for (const [method] of [...Object.values(others), ...objects, ...rules]) {
      expect(method).toBe('get');
    }
  });

  it('find the packages in their folders', () => {
    const inside = { name: 'Filiali', type: 'folder', subobj: [{ name: 'Standard', type: 'pkg' }] };
    expect(packagePaths([inside, { name: 'Sede', type: 'pkg' }, { name: 1 }])).toEqual([
      'Filiali/Standard',
      'Sede',
    ]);
    expect(packagePaths(null)).toEqual([]);
  });
});

// ---- FortiGate --------------------------------------------------------------------------

describe('a FortiGate', () => {
  it('gives its configuration and its state, as they arrive', async () => {
    const fake = await api(fortigate());
    const { files, refused, texts } = await reading(device(fake));
    expect(files.map((f) => `${f.name}.${f.extension}`)).toEqual(['FGT-BR2.txt']);
    expect(refused).toEqual([]);
    const log = texts[0]!;
    expect(log).toContain(
      `FGT-BR2 (global) # GET ${BACKUP}?destination=file&scope=global\n${CONFIG}`,
    );
    for (const [call, answer] of STATE) expect(log).toContain(`FGT-BR2 # ${call}\n${answer}\n`);
    // Nothing is kept of what is empty, and the token is only in the calls.
    expect(log).not.toContain('managed-switch');
    expect(log).not.toContain(TOKEN);
    expect(new Set(fake.asked.map((a) => a.method))).toEqual(new Set(['GET']));
    expect(fake.asked.map((a) => a.path).join()).not.toContain(TOKEN);
  });

  it('takes the backup with a POST from FortiOS 7.6, and with the other method if needed', async () => {
    const status = STATE.get('GET /api/v2/monitor/system/status')!;
    const post = (asked: Asked): Answer | undefined => {
      if (asked.path === FORTIGATE_CALLS.status)
        return { body: status.replace('v7.4.4', 'v7.6.3') };
      if (!asked.path.startsWith(BACKUP)) return undefined;
      return asked.method === 'POST' ? { body: CONFIG } : { status: 405, body: '' };
    };
    const newer = await api(fortigate(post));
    const first = await reading(device(newer));
    expect(first.texts[0]).toContain(`FGT-BR2 (global) # POST ${BACKUP}\n#config-version=`);
    const [backup] = newer.asked.filter((a) => a.path.startsWith(BACKUP));
    expect(JSON.parse(backup!.body)).toEqual({ destination: 'file', scope: 'global' });

    const older = await api(
      fortigate((a) => (a.path === FORTIGATE_CALLS.status ? post(a) : undefined)),
    );
    const second = await reading(device(older));
    expect(second.texts[0]).toContain(`# GET ${BACKUP}`);
    expect(second.refused).toEqual([]);
  });

  it('asks every VDOM', async () => {
    const vdoms = sample('fortigate/fgt-hq-100f-fortios-7.2-vdom.conf');
    const fake = await api(
      fortigate((a) => (a.path.startsWith(BACKUP) ? { body: vdoms } : undefined)),
    );
    const { texts } = await reading(device(fake));
    for (const vdom of ['root', 'OFFICE', 'DMZ']) {
      expect(texts[0]).toContain(
        `FGT-BR2 (${vdom}) # GET /api/v2/monitor/router/ipv4?vdom=${vdom}\n`,
      );
    }
    expect(texts[0]).toContain('(global) # GET /api/v2/monitor/system/interface?global=1\n');
  });

  it('gives only its state to a token that cannot take the backup', async () => {
    const fake = await api(
      fortigate((a) => {
        if (a.path.startsWith(BACKUP)) return { status: 403, body: '' };
        if (a.path === FORTIGATE_CALLS.vdoms)
          return { body: envelope('system', [{ name: 'root' }, { name: 'a;b' }]) };
        return undefined;
      }),
    );
    const { refused, texts } = await reading(device(fake));
    expect(refused).toEqual([BACKUP]);
    expect(texts[0]).not.toContain('config-version');
    expect(texts[0]).toContain('FGT-BR2 # GET /api/v2/monitor/vpn/ipsec\n');
    // A refusal is not an invitation to try the other method.
    expect(fake.asked.filter((a) => a.path.startsWith(BACKUP))).toHaveLength(1);
  });

  it('receives the token only with the certificate that was confirmed', async () => {
    const fake = await api(fortigate());
    const unknown = await refusal(reading(device(fake, { hostKey: undefined })));
    expect(unknown).toMatchObject({
      code: 'host-key-new',
      hostKey: { type: 'certificate', fingerprint: fake.fingerprint },
    });
    const other = await refusal(reading(device(fake, { hostKey: selfSigned().fingerprint })));
    expect(other.code).toBe('host-key-changed');
    expect(fake.asked).toEqual([]);
  });

  it('says why it was not read', async () => {
    const code = async (answer: (asked: Asked) => Answer, credentials = withToken) =>
      (await refusal(reading(device(await api(answer)), credentials))).code;
    expect(await code(fortigate(), { user: '', password: 'altro' })).toBe('login-refused');
    expect(await code(() => ({ body: '<html>' }))).toBe('no-api');
    expect(await code(() => ({ status: 302, body: '' }))).toBe('no-api');
    expect(await code(() => 'cut')).toBe('closed');
    expect(await code(() => 'hang')).toBe('timeout');
    const nothing = fortigate((a) =>
      a.path === FORTIGATE_CALLS.status ? undefined : { status: 403, body: '' },
    );
    expect(await code(nothing)).toBe('api-refused');
    // Something that is not HTTPS at all.
    const plain = createServer((socket) => socket.resume().end('SSH-2.0-OpenSSH\r\n'));
    await new Promise<void>((resolve) => plain.listen(0, '127.0.0.1', resolve));
    open.push({ close: () => new Promise((resolve) => plain.close(resolve)) });
    const { port } = plain.address() as { port: number };
    const fake = await api(fortigate());
    expect((await refusal(reading(device(fake, { port })))).code).toBe('no-api');
  });

  it('answers within a limit', async () => {
    const fake = await api(fortigate());
    const { code } = await refusal(reading(device(fake), withToken, { maxBytes: 100 }));
    expect(code).toBe('too-large');
  });
});

// ---- FortiManager -----------------------------------------------------------------------

const manager = (fake: Fake, more: Partial<Device> = {}) =>
  device(fake, { kind: 'fortimanager', ...more });
const urls = (fake: Fake) => fake.asked.map((a) => rpc(a).params[0].url);

describe('a FortiManager', () => {
  it('gives its ADOM and the last configurations of the FortiGates', async () => {
    const fake = await api(fortimanager());
    const { files, refused, texts } = await reading(manager(fake), admin);
    expect(files.map((f) => `${f.name}.${f.extension}`)).toEqual([
      'FMG-HQ.txt',
      'FGT-BR1.conf',
      'FGT-BR2.conf',
    ]);
    // What the device answers, and nothing else: the sample is a log of this kind.
    expect(texts[0]).toBe(sample('fortimanager/fmg-hq_root.txt'));
    expect(texts.slice(1)).toEqual([revisionOf('FGT-BR1'), CONFIG]);
    expect(refused).toEqual(['/deployment/checkout/revision (FGT-HQ)']);
    expect(urls(fake)).toContain('/pm/config/adom/root/pkg/Filiali/Standard/firewall/policy');
    expect(urls(fake).at(-1)).toBe('/sys/logout');
    expect(texts.join()).not.toContain(PASSWORD);
    // Never the user and the password it manages the devices with.
    const devices = fake.asked.map(rpc).find((c) => c.params[0].url.endsWith('/device'))!;
    expect(devices.params[0].fields).toContain('name');
    expect(devices.params[0].fields!.join()).not.toMatch(/adm|pass|psk/);
  });

  it('is read with a token too, and without the configurations', async () => {
    const fake = await api(fortimanager());
    const { files } = await reading(manager(fake, { withoutDevices: true }));
    expect(files).toHaveLength(1);
    const all = urls(fake).join();
    expect(all).not.toMatch(/login|logout|revision/);
    expect(fake.asked.every((a) => !a.body.includes(TOKEN))).toBe(true);
  });

  it('has a log for every ADOM', async () => {
    const fake = await api(
      fortimanager((c) =>
        c.params[0].url === '/dvmdb/adom/Clienti' ? result(0, { name: 'Clienti' }) : undefined,
      ),
    );
    const { files, texts } = await reading(manager(fake, { adom: 'Clienti' }), admin);
    expect(files.map((f) => f.name)).toEqual(['FMG-HQ_Clienti']);
    expect(texts[0]).toContain('FMG-HQ (Clienti) # get /dvmdb/adom/Clienti\n');
  });

  it('says why it was not read, and is always left', async () => {
    const wrong = await api(fortimanager());
    const code = async (target: Device, credentials = admin) =>
      (await refusal(reading(target, credentials))).code;
    expect(await code(manager(wrong), { ...admin, password: 'altra' })).toBe('login-refused');
    expect(urls(wrong)).toEqual(['/sys/login/user']);
    expect(await code(manager(wrong), { user: '', password: 'altro' })).toBe('login-refused');

    const fake = await api(fortimanager());
    expect(await code(manager(fake, { adom: 'Altro' }))).toBe('adom-not-found');
    expect(urls(fake).at(-1)).toBe('/sys/logout');
    const none = await api(fortimanager((c) => (c.method === 'get' ? result(-11) : undefined)));
    expect(await code(manager(none))).toBe('api-refused');
    expect(urls(none).at(-1)).toBe('/sys/logout');
  });

  it('is left also when the reading is stopped', async () => {
    const stop = new AbortController();
    const fake = await api(
      fortimanager((c) => {
        if (!c.params[0].url.endsWith('/firewall/address')) return undefined;
        setTimeout(() => stop.abort(), 20);
        return 'hang';
      }),
    );
    const { code } = await refusal(reading(manager(fake), admin, { signal: stop.signal }));
    expect(code).toBe('stopped');
    expect(urls(fake).at(-1)).toBe('/sys/logout');
  });
});

// ---- The client -------------------------------------------------------------------------

describe('the readings with an API of a client', () => {
  const LOCAL = { host: 'localhost', 'x-ncv-request': '1' };
  async function client() {
    const dataDir = folder();
    const live = { allowLoopback: true, times: QUICK };
    const app = await buildApp({ dataDir, live, credentialsKey: randomBytes(32) });
    open.push(app);
    const call = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) =>
      app.inject({ method, url, headers: LOCAL, ...(payload ? { payload } : {}) });
    const made = await call('POST', '/api/clients', { name: 'Cliente' });
    const base = `/api/clients/${made.json<ClientSummary>().id}`;
    const save = (d: Device) =>
      call('PUT', `${base}/devices`, { format: 'ncv-devices', version: 1, devices: [d] });
    const start = (payload: object) => call('POST', `${base}/devices/d1/read`, payload);
    const finish = async (payload: object) => {
      const { id } = (await start(payload)).json<ReadingState>();
      for (;;) {
        const answer = await call('GET', `${base}/readings/${id}`);
        const state = answer.json<ReadingState>();
        if (state.state !== 'running') return { state, body: answer.body };
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    const files = async () => (await call('GET', base)).json<ClientIndex>().files;
    return { dataDir, call, base, save, start, finish, files };
  }

  it('save every file with the device it comes from', async () => {
    const fake = await api(fortimanager());
    const { save, finish, files } = await client();
    expect((await save(manager(fake))).statusCode).toBe(200);
    const { state } = await finish(admin);
    expect(state).toMatchObject({ state: 'done' });
    expect(state.done).toBe(state.total);
    expect(state.files).toHaveLength(3);
    const saved = await files();
    expect(saved.map((f) => f.device)).toEqual(['d1', 'd1', 'd1']);
    expect(saved.map((f) => f.path[0]!.replace(/_\d{4}-\d\d-\d\d_\d{4}/, ''))).toEqual([
      'FMG-HQ.txt',
      'FGT-BR1.conf',
      'FGT-BR2.conf',
    ]);
  });

  it('take a token, keep it encrypted when asked, and write it nowhere', async () => {
    const fake = await api(fortigate());
    const { dataDir, call, base, save, start, finish } = await client();
    await save(device(fake));
    // A password is not a token: it does not leave.
    expect(error(await start({ user: 'admin', password: PASSWORD }))).toBe('credentials-needed');
    expect(fake.asked).toEqual([]);
    const first = await finish({ password: TOKEN, save: true });
    expect(first.state).toMatchObject({ state: 'done' });
    expect(first.body).not.toContain(TOKEN);
    const saved = await call('GET', `${base}/credentials`);
    expect(saved.json()).toEqual({ available: true, saved: { d1: '' } });
    expect((await finish({})).state).toMatchObject({ state: 'done' });
    const all = readdirSync(dataDir, { recursive: true, encoding: 'utf8' })
      .map((name) => join(dataDir, name))
      .filter((path) => statSync(path).isFile());
    for (const path of all) expect(readFileSync(path, 'latin1'), path).not.toContain(TOKEN);
  });

  it('use a saved password only for what it was saved for', async () => {
    const fake = await api(unifiConsole());
    const { save, start, finish } = await client();
    const controller = (site?: string) =>
      save(device(fake, { kind: 'unifi-api', ...(site ? { site } : {}) }));
    await controller();
    expect((await finish({ ...reader, save: true })).state).toMatchObject({ state: 'done' });
    // Another site is another customer: it is typed again, and says which ones there are.
    await controller('Altro cliente');
    expect(error(await start({}))).toBe('credentials-needed');
    expect((await finish(reader)).state).toMatchObject({
      state: 'failed',
      error: 'site-not-found',
      choices: ['Filiale 11'],
    });
    await controller();
    expect((await finish({})).state).toMatchObject({ state: 'done' });
  });

  it('have their own settings in the list', async () => {
    const fake = await api(fortigate());
    const { save } = await client();
    const status = async (d: Partial<Device>) => (await save(device(fake, d))).statusCode;
    expect(await status({ kind: 'fortimanager', adom: 'Clienti', withoutDevices: true })).toBe(200);
    expect(await status({ kind: 'fortimanager', adom: 'a/b' })).toBe(400);
    expect(await status({ adom: 'root' })).toBe(400);
    // The key of an SSH host is not the fingerprint of a certificate.
    expect(await status({ hostKey: `SHA256:${'a'.repeat(43)}` })).toBe(400);
    expect(await status({ kind: 'cisco-ios' })).toBe(400);
  });
});
