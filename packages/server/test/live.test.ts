// The devices read over SSH (#108), with a device that answers as a Cisco one: what it is sent,
// what is saved, what is refused, and where the passwords do not go.

import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { ClientIndex, ClientSummary } from '../src/archive.js';
import {
  commandsOf,
  DEVICE_KINDS,
  RECIPES,
  namesOf,
  recipeOf,
  stepsOf,
  vdomNames,
  type DeviceKind,
} from '../src/live/commands.js';
import type { Device } from '../src/live/devices.js';
import type { ReadingState } from '../src/live/readings.js';
import { logName } from '../src/live/routes.js';
import { LiveError, readDevice, type LiveOptions, type LiveTarget } from '../src/live/ssh.js';
import { Terminal } from '../src/live/terminal.js';
import { BRANDS } from './brands.js';
import { fakeDevice, outputsOf, type FakeOptions } from './fake-device.js';
import { enter, error, folder, start, type Headers } from './people.js';

const sample = (path: string) =>
  readFileSync(join(import.meta.dirname, '../../../samples', path), 'latin1');

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  while (open.length > 0) await open.pop()!.close();
});
async function device(options: FakeOptions) {
  const fake = await fakeDevice(options);
  open.push(fake);
  return fake;
}

const IOS: FakeOptions = {
  prompt: 'SW-BR1-ACC',
  outputs: {
    ...outputsOf(sample('show/sw-br1-acc_sessione.txt'), 'SW-BR1-ACC'),
    'show running-config': sample('cisco-ios/sw-br1-acc-c2960x-ios-15.2-stack.txt'),
  },
  noPages: 'terminal length 0',
};
const QUICK = { connect: 3000, silence: 1500, total: 20_000, settle: 40 };
const OPTIONS: LiveOptions = { allowLoopback: true, times: QUICK };

type Fake = Awaited<ReturnType<typeof fakeDevice>>;
const target = (fake: Fake, more: Partial<LiveTarget> = {}): LiveTarget => ({
  host: '127.0.0.1',
  port: fake.port,
  kind: 'cisco-ios',
  hostKey: fake.fingerprint,
  ...more,
});
const who = (fake: Fake, more: object = {}) => ({
  user: fake.user,
  password: fake.password,
  ...more,
});
const refusal = async (reading: Promise<unknown>): Promise<LiveError> => {
  const why = await reading.then(
    () => null,
    (e: unknown) => e,
  );
  expect(why).toBeInstanceOf(LiveError);
  return why as LiveError;
};

describe('the commands', () => {
  /** What only shows, on every system; and what only changes how the session writes. */
  const SHOWS =
    /^(show|display|get|diagnose (vpn ike gateway list|sys sdwan (health-check|service4?)|switch-controller switch-info (mac-table|lldp neighbors-summary|poe summary)|switch (physical-ports summary|mac-address list))|execute switch-controller get-conn-status)( [a-z\d -]+)?$/;
  const SHELL = [
    'show configuration | display set',
    'cat /etc/version',
    'cat /conf/config.xml',
    'cat /data/udapi-config/ubios-udapi-server/ubios-udapi-server.state',
    'opnsense-version',
    'ifconfig',
    'netstat -rn -f inet',
    'swanctl --list-sas',
    'arp -an',
  ];
  const SESSION =
    /^(terminal (length|width|pager|datadump)( \d+)?|no page|screen-length disable|set clienv rows 0|set cli (screen-length 0|screen-width 0|complete-on-space off))$/;

  it('only show things, and only change how the session writes', () => {
    for (const kind of DEVICE_KINDS) {
      for (const command of commandsOf(kind)) {
        if (!SHELL.includes(command)) expect(command).toMatch(SHOWS);
      }
      const { terminal, opening, domains } = recipeOf(kind);
      for (const command of terminal) expect(command).toMatch(SESSION);
      for (const { type } of opening ?? []) expect(['', 'a', '8', 'cli', 'clish']).toContain(type);
      if (domains) {
        expect([domains.enter, domains.leave]).toEqual(['config global', 'end']);
        expect(domains.inside('OFFICE', 'get system status')).toBe('sudo OFFICE get system status');
      }
    }
  });

  it('take from the configuration only names of VDOMs that can be typed', () => {
    const list = 'config vdom\nedit root\nnext\nedit "DMZ_1"\nnext\nedit a;b\nnext\nend\n';
    const inside = 'config vdom\nedit root\nconfig system x\nedit no\nend\nend\n';
    expect(vdomNames(list + inside)).toEqual(['root', 'DMZ_1']);
    expect(vdomNames('config system global\nend\n')).toEqual([]);
  });
});

describe('every brand', () => {
  it.each(BRANDS.map((b) => [b.kind, b.name, b] as const))('%s: %s', async (kind, name, b) => {
    const fake = await device(b.options);
    const result = await readDevice(
      target(fake, { kind }),
      who(fake, b.options.enable ? { enable: b.options.enable } : {}),
      OPTIONS,
    );
    expect(result.name).toBe(name);
    const log = result.log.toString('latin1').replace(/\r\n/g, '\n');
    const { config, terminal } = recipeOf(kind);
    expect(log).not.toContain('\r');
    expect(log).toContain(`${config}\n${b.options.outputs[config]!.trimEnd()}\n`);
    for (const mark of ['More', 'MORE', 'Press any key', 'altra-segreta']) {
      if (!b.options.outputs[config]!.includes(mark)) expect(log).not.toContain(mark);
    }
    // Nothing else was typed: the way in, the settings of the session and the commands.
    const known = new Set([
      ...(b.opening ?? []),
      ...terminal,
      ...commandsOf(kind),
      ...['enable', 'exit', fake.user],
    ]);
    const typed = fake.typed.map((c) => c.replace(/^sudo (root|OFFICE|DMZ) /, ''));
    const extra = typed.filter((c) => !known.has(c));
    expect(extra).toEqual(b.options.vdoms ? ['config global', 'end'] : []);
    expect(fake.passwords).toEqual([
      fake.password,
      ...(b.options.enable ? [b.options.enable] : []),
    ]);
    // What the device does not know is told, by the first of its names.
    const answers = Object.keys(b.options.outputs).map((c) => c.replace(/^sudo \S+ /, ''));
    const missing = stepsOf(kind)
      .map(namesOf)
      .filter((names) => !names.some((n) => answers.includes(n)));
    expect(result.refused.filter((c) => !c.startsWith('sudo '))).toEqual(missing.map((n) => n[0]));
  });

  it('asks each VDOM for its state', async () => {
    const { kind, options } = BRANDS.find((b) => b.name === 'FGT-HQ')!;
    const fake = await device(options);
    const { log } = await readDevice(target(fake, { kind }), who(fake), OPTIONS);
    const text = log.toString('latin1');
    expect(fake.typed).toContain('sudo root get vpn ipsec tunnel summary');
    expect(text).toContain('FGT-HQ (global) # sudo OFFICE get vpn ipsec tunnel summary\r\n');
    expect(text).toContain('FGT-HQ (global) # get system interface physical\r\n');
    expect(text).not.toContain('# config global');
  });
});

describe('the mark of a page', () => {
  it.each([
    '-- MORE --, next page: Space, next line: Enter, quit: Control-C',
    '--More-- or (q)uit',
    '--More-- (q) quit (u) pageup (/) search (n) repeat',
    'Press any key to continue (Q to quit)',
    '  ---- More ----',
  ])('goes away wherever it is cut: %s', (mark) => {
    for (let cut = 1; cut < mark.length; cut++) {
      const terminal = new Terminal();
      const first = terminal.add(`one\r\n${mark.slice(0, cut)}`);
      expect(terminal.add(mark.slice(cut)) || first).toBe(true);
      terminal.add(`\r${' '.repeat(mark.length)}\r`);
      terminal.add('two\r\n');
      expect(terminal.text).toBe('one\r\ntwo\r\n');
    }
  });
});

describe('a session', () => {
  it('sends the commands of its kind and gives back the log as a person would copy it', async () => {
    const fake = await device(IOS);
    const steps: string[] = [];
    const result = await readDevice(target(fake), who(fake), {
      ...OPTIONS,
      progress: (command, done, total) => steps.push(`${done}/${total} ${command}`),
    });
    expect(fake.typed.filter((c) => c !== 'exit')).toEqual([
      ...RECIPES['cisco-ios'].terminal,
      ...commandsOf('cisco-ios'),
    ]);
    expect(result.name).toBe('SW-BR1-ACC');
    const log = result.log.toString('latin1').replace(/\r\n/g, '\n');
    const config = IOS.outputs['show running-config']!.replace(/\r\n/g, '\n').trimEnd();
    expect(log).toContain(`SW-BR1-ACC#show running-config\n${config}\n`);
    expect(log.startsWith('SW-BR1-ACC#show version\n')).toBe(true);
    expect(log.endsWith('\nSW-BR1-ACC#')).toBe(true);
    // The commands this device does not know are told, and are not in the log.
    const unknown = commandsOf('cisco-ios').filter((c) => !(c in IOS.outputs));
    expect(result.refused).toEqual(unknown);
    for (const command of unknown) expect(log).not.toContain(command);
    expect(log).not.toContain('Invalid input');
    expect(steps[0]).toBe('0/12 show version');
    expect(steps.at(-1)).toMatch(/^12\/12 /);
  });

  it.each<[DeviceKind, string, string, string]>([
    ['cisco-nxos', 'SW-DC-NX1', 'show/sw-dc-nx1_sessione.txt', 'cisco-nxos'],
    ['cisco-sb', 'SW-BR3-ACC', 'show/sw-br3-acc_sessione.txt', 'cisco-sb'],
    ['cisco-asa', 'FW-BR4', 'show/fw-br4_sessione.txt', 'cisco-asa'],
  ])('reads %s without giving up at a page', async (kind, prompt, session, dir) => {
    const marks = {
      'cisco-nxos': { mark: '\u001b[7m--More--\u001b[m', erase: '\r\u001b[K' },
      'cisco-sb': {
        mark: 'More: <space>,  Quit: q or CTRL+Z, One line: <return> ',
        erase: `\r${' '.repeat(54)}\r`,
      },
      'cisco-asa': { mark: '<--- More --->', erase: `\r${' '.repeat(14)}\r` },
    }[kind as 'cisco-asa'];
    const file = readdirSync(join(import.meta.dirname, '../../../samples', dir))[0]!;
    const config = sample(`${dir}/${file}`);
    const fake = await device({
      prompt,
      space: kind !== 'cisco-sb',
      outputs: { ...outputsOf(sample(session), prompt), 'show running-config': config },
      // Never told to stop: every page is turned.
      page: { lines: 40, ...marks },
    });
    const result = await readDevice(target(fake, { kind }), who(fake), OPTIONS);
    const log = result.log.toString('latin1').replace(/\r\n/g, '\n');
    expect(log).toContain(config.replace(/\r\n/g, '\n').trimEnd());
    expect(log).not.toMatch(/more/i.test(config) ? /--More--|<--- More/ : /more/i);
  });

  it('enters with a question instead of a password, or in the terminal', async () => {
    for (const login of ['keyboard', 'terminal'] as const) {
      const fake = await device({ ...IOS, login });
      const { name } = await readDevice(target(fake), who(fake), OPTIONS);
      expect(name).toBe('SW-BR1-ACC');
      expect(fake.passwords).toEqual([fake.password]);
    }
  });

  it('is not fooled by a welcome message that looks like a prompt', async () => {
    const fake = await device({ ...IOS, welcome: '\r\n*****\r\nSOLO-AUTORIZZATI#\r\n\r\n' });
    const { name } = await readDevice(target(fake), who(fake), OPTIONS);
    expect(name).toBe('SW-BR1-ACC');
  });

  it('asks for the password of enable, and tries it once', async () => {
    const fake = await device({ ...IOS, enable: 'altra-segreta' });
    expect((await refusal(readDevice(target(fake), who(fake), OPTIONS))).code).toBe(
      'enable-needed',
    );
    const wrong = readDevice(target(fake), who(fake, { enable: 'sbagliata' }), OPTIONS);
    expect((await refusal(wrong)).code).toBe('enable-refused');
    expect(fake.passwords.filter((p) => p === 'sbagliata')).toHaveLength(1);
    const { log } = await readDevice(target(fake), who(fake, { enable: 'altra-segreta' }), OPTIONS);
    expect(log.toString('latin1')).not.toContain('altra-segreta');
  });

  it('sends a password only to the confirmed host, and only once', async () => {
    const fake = await device(IOS);
    const fresh = await refusal(
      readDevice(target(fake, { hostKey: undefined }), who(fake), OPTIONS),
    );
    expect(fresh.code).toBe('host-key-new');
    expect(fresh.hostKey).toEqual({ type: 'ssh-rsa', fingerprint: fake.fingerprint });
    const other = `SHA256:${'A'.repeat(43)}`;
    const changed = await refusal(readDevice(target(fake, { hostKey: other }), who(fake), OPTIONS));
    expect(changed.code).toBe('host-key-changed');
    expect(fake.passwords).toEqual([]);

    for (const login of ['password', 'keyboard', 'terminal'] as const) {
      const strict = await device({ ...IOS, login });
      const wrong = readDevice(target(strict), who(strict, { password: 'sbagliata' }), OPTIONS);
      expect((await refusal(wrong)).code).toBe('login-refused');
      expect(strict.passwords).toEqual(['sbagliata']);
    }
  });

  it('uses the old algorithms only where the user says so', async () => {
    const fake = await device({
      ...IOS,
      algorithms: { kex: ['diffie-hellman-group14-sha1'], cipher: ['aes128-cbc'] },
    });
    expect((await refusal(readDevice(target(fake), who(fake), OPTIONS))).code).toBe(
      'old-algorithms',
    );
    const { name } = await readDevice(target(fake, { oldAlgorithms: true }), who(fake), OPTIONS);
    expect(name).toBe('SW-BR1-ACC');
  });

  it('gives up on a device that stops answering, and when it is told to', async () => {
    const fake = await device({ ...IOS, hangAt: 'show interfaces status' });
    expect((await refusal(readDevice(target(fake), who(fake), OPTIONS))).code).toBe('timeout');
    const abort = new AbortController();
    const reading = readDevice(target(fake), who(fake), {
      ...OPTIONS,
      signal: abort.signal,
      progress: (_command, done) => done === 3 && abort.abort(),
    });
    expect((await refusal(reading)).code).toBe('stopped');
  });

  it('fails when the configuration is not allowed, instead of saving half a device', async () => {
    const fake = await device({ ...IOS, outputs: { 'show version': 'Cisco IOS Software\n' } });
    expect((await refusal(readDevice(target(fake), who(fake), OPTIONS))).code).toBe(
      'config-refused',
    );
  });

  it('never goes to this server or to addresses of nobody', async () => {
    const fake = await device(IOS);
    for (const host of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '0.0.0.0', '169.254.169.254']) {
      const why = await refusal(readDevice(target(fake, { host }), who(fake), { times: QUICK }));
      expect(why.code, host).toBe('address-not-allowed');
    }
    expect(fake.sessions()).toBe(0);
  });
});

describe('the terminal', () => {
  it('takes away the marks of the pages and the codes, wherever they are cut', () => {
    const back = '\b'.repeat(10);
    const page = 'uno\r\n\u001b[7m --More-- \u001b[m';
    for (const erase of [
      `${back}${' '.repeat(10)}${back}`,
      `\r${' '.repeat(10)}\r`,
      '\r\u001b[K',
    ]) {
      const rest = `${erase}  due\r\n  tre\r\nSW#`;
      const cuts = (text: string, at: number) => [text.slice(0, at), text.slice(at)];
      for (let cut = 0; cut <= rest.length; cut++) {
        const terminal = new Terminal();
        const keys = cuts(page, Math.min(cut, page.length - 4)).filter((p) => terminal.add(p));
        expect(keys).toHaveLength(1);
        for (const part of cuts(rest, cut)) expect(terminal.add(part)).toBe(false);
        expect(terminal.text, String(cut)).toBe('uno\r\n  due\r\n  tre\r\nSW#');
      }
    }
  });
});

describe('the name of the file', () => {
  it('has the time of who reads', () => {
    const time = Date.parse('2026-12-24T23:05:00Z');
    expect(logName('SW-HQ', time, 'Europe/Rome')).toBe('SW-HQ_2026-12-25_0005.txt');
    expect(logName('../SW', time, 'Nowhere')).toBe('.._SW_2026-12-24_2305.txt');
  });
});

const LOCAL = { host: 'localhost', 'x-ncv-request': '1' };
const KEY = randomBytes(32);
const live = { allowLoopback: true, times: QUICK };

async function local(dataDir = folder(), credentialsKey: Buffer | null = KEY) {
  const app = await buildApp({ dataDir, live, ...(credentialsKey ? { credentialsKey } : {}) });
  open.push(app);
  return app;
}
const call = (
  app: FastifyInstance,
  method: 'GET' | 'PUT' | 'POST' | 'DELETE',
  url: string,
  payload?: object,
  headers: Headers = LOCAL,
) => app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

async function newClient(app: FastifyInstance, headers?: Headers): Promise<string> {
  const answer = await call(app, 'POST', '/api/clients', { name: 'Cliente' }, headers);
  return `/api/clients/${answer.json<ClientSummary>().id}`;
}
const entry = (fake: Fake, more: Partial<Device> = {}): Device => ({
  id: 'd1',
  name: 'Switch BR1',
  host: '127.0.0.1',
  port: fake.port,
  kind: 'cisco-ios',
  hostKey: fake.fingerprint,
  ...more,
});
const saveDevices = (app: FastifyInstance, client: string, devices: Device[], headers?: Headers) =>
  call(app, 'PUT', `${client}/devices`, { format: 'ncv-devices', version: 1, devices }, headers);

async function finish(app: FastifyInstance, client: string, id: string, headers?: Headers) {
  for (;;) {
    const answer = await call(app, 'GET', `${client}/readings/${id}`, undefined, headers);
    const state = answer.json<ReadingState>();
    if (state.state !== 'running') return { state, body: answer.body };
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function allFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).isFile());
}

describe('the readings of a client', () => {
  it('saves what it reads as a file, with the device it comes from', async () => {
    const app = await local();
    const client = await newClient(app);
    const fake = await device(IOS);
    expect((await saveDevices(app, client, [entry(fake)])).statusCode).toBe(200);
    const started = await call(app, 'POST', `${client}/devices/d1/read`, {
      ...who(fake),
      timeZone: 'Europe/Rome',
    });
    expect(started.statusCode).toBe(202);
    const { state, body } = await finish(app, client, started.json<ReadingState>().id);
    expect(state).toMatchObject({ state: 'done', device: 'd1', done: 12, total: 12 });
    expect(body).not.toContain(fake.password);
    const { files } = (await call(app, 'GET', client)).json<ClientIndex>();
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ id: state.file!.id, device: 'd1' });
    expect(files[0]!.path[0]).toMatch(/^SW-BR1-ACC_\d{4}-\d\d-\d\d_\d{4}\.txt$/);
    // Nothing was asked to be saved.
    const saved = await call(app, 'GET', `${client}/credentials`);
    expect(saved.json()).toEqual({ available: true, saved: {} });
  });

  it('says what went wrong, without what was typed', async () => {
    const app = await local();
    const client = await newClient(app);
    const fake = await device(IOS);
    await saveDevices(app, client, [entry(fake), entry(fake, { id: 'd2', hostKey: undefined })]);
    const read = async (id: string, payload: object) =>
      finish(
        app,
        client,
        (await call(app, 'POST', `${client}/devices/${id}/read`, payload)).json<ReadingState>().id,
      );
    const wrong = await read('d1', { user: fake.user, password: 'sbagliata' });
    expect(wrong.state).toMatchObject({ state: 'failed', error: 'login-refused' });
    expect(wrong.body).not.toContain('sbagliata');
    const unknown = await read('d2', who(fake));
    expect(unknown.state).toMatchObject({
      error: 'host-key-new',
      hostKey: { fingerprint: fake.fingerprint },
    });
    const refused = async (id: string, payload: object) =>
      error(await call(app, 'POST', `${client}/devices/${id}/read`, payload));
    expect(await refused('d1', {})).toBe('credentials-needed');
    expect(await refused('d1', who(fake, { password: 'a\nreload' }))).toBe('invalid-credentials');
    expect(await refused('d9', who(fake))).toBe('not-found');
  });

  it('reads a device once at a time, and stops when asked', async () => {
    const app = await local();
    const client = await newClient(app);
    const other = await newClient(app);
    const fake = await device({ ...IOS, hangAt: 'show version' });
    await saveDevices(app, client, [entry(fake)]);
    const url = `${client}/devices/d1/read`;
    const { id } = (await call(app, 'POST', url, who(fake))).json<ReadingState>();
    expect(error(await call(app, 'POST', url, who(fake)))).toBe('device-busy');
    expect((await call(app, 'GET', `${other}/readings/${id}`)).statusCode).toBe(404);
    expect((await call(app, 'DELETE', `${client}/readings/${id}`)).statusCode).toBe(204);
    const { state } = await finish(app, client, id);
    expect(state.error).toBe('stopped');
  });

  it('refuses a list of devices with something else in it', async () => {
    const app = await local();
    const client = await newClient(app);
    const fake = await device(IOS);
    for (const wrong of [
      { password: 'x' },
      { host: 'a b' },
      { host: '-oProxyCommand=x' },
      { port: 0 },
      { kind: 'linux' },
      { hostKey: 'SHA256:x' },
    ]) {
      const answer = await saveDevices(app, client, [entry(fake, wrong as Partial<Device>)]);
      expect(error(answer), JSON.stringify(wrong)).toBe('invalid-devices');
    }
  });
});

describe('the saved passwords', () => {
  async function saved(dataDir: string) {
    const app = await local(dataDir);
    const client = await newClient(app);
    const fake = await device(IOS);
    await saveDevices(app, client, [entry(fake)]);
    const read = async (payload: object) => {
      const answer = await call(app, 'POST', `${client}/devices/d1/read`, payload);
      return answer.statusCode === 202
        ? (await finish(app, client, answer.json<ReadingState>().id)).state
        : error(answer);
    };
    expect(await read({ ...who(fake), save: true })).toMatchObject({ state: 'done' });
    return { app, client, fake, read };
  }
  const list = async (app: FastifyInstance, client: string) =>
    (await call(app, 'GET', `${client}/credentials`)).json<{ saved: object }>().saved;

  it('are used again, are encrypted, and are in no export and no backup', async () => {
    const dataDir = folder();
    const { app, client, fake, read } = await saved(dataDir);
    expect(await list(app, client)).toEqual({ d1: fake.user });
    expect(await read({})).toMatchObject({ state: 'done' });
    for (const path of allFiles(dataDir)) {
      expect(readFileSync(path, 'latin1'), path).not.toContain(fake.password);
    }
    const zip = await call(app, 'GET', `${client}/export`);
    expect(zip.statusCode).toBe(200);
    expect(zip.rawPayload.toString('latin1')).toContain('devices.json');
    expect(zip.rawPayload.toString('latin1')).not.toContain('credentials');
    // Imported elsewhere: the devices are there, their passwords are not.
    const again = await app.inject({
      method: 'POST',
      url: '/api/import',
      headers: { ...LOCAL, 'content-type': 'application/zip' },
      payload: zip.rawPayload,
    });
    const copy = `/api/clients/${again.json<ClientSummary>().id}`;
    expect((await call(app, 'GET', `${copy}/devices`)).json()).toMatchObject({
      devices: [{ id: 'd1' }],
    });
    expect((await call(app, 'GET', copy)).json<ClientIndex>().files[0]!.device).toBe('d1');
    expect(await list(app, copy)).toEqual({});
  });

  it('are good only for the address and the key of the host they were typed for', async () => {
    const { app, client, fake, read } = await saved(folder());
    const trap = await device(IOS);
    for (const change of [
      { port: trap.port, hostKey: trap.fingerprint },
      { hostKey: trap.fingerprint },
      { host: 'localhost' },
    ]) {
      await saveDevices(app, client, [entry(fake, change)]);
      expect(await list(app, client)).toEqual({});
      expect(await read({})).toBe('credentials-needed');
    }
    expect(trap.passwords).toEqual([]);
    // A new name is still the same device.
    await saveDevices(app, client, [entry(fake, { name: 'Altro nome' })]);
    expect(await list(app, client)).toEqual({ d1: fake.user });
  });

  it('go away when asked, with the device, and with another key', async () => {
    const dataDir = folder();
    const { app, client, fake } = await saved(dataDir);
    const other = await local(dataDir, randomBytes(32));
    expect(await list(other, client)).toEqual({});
    await saveDevices(app, client, []);
    await saveDevices(app, client, [entry(fake)]);
    expect(await list(app, client)).toEqual({});

    const second = await saved(dataDir);
    await call(second.app, 'DELETE', `${second.client}/credentials/d1`);
    expect(await list(second.app, second.client)).toEqual({});
  });

  it('cannot be saved without a key', async () => {
    const dataDir = folder();
    const app = await local(dataDir, null);
    const client = await newClient(app);
    const fake = await device(IOS);
    await saveDevices(app, client, [entry(fake)]);
    const answer = await call(app, 'POST', `${client}/devices/d1/read`, {
      ...who(fake),
      save: true,
    });
    await finish(app, client, answer.json<ReadingState>().id);
    expect((await call(app, 'GET', `${client}/credentials`)).json()).toEqual({
      available: false,
      saved: {},
    });
    expect(allFiles(dataDir).some((p) => p.endsWith('credentials.json'))).toBe(false);
  });
});

describe('on a server for a team', () => {
  it('only who may change the client reads, and the others see who did', async () => {
    const server = await start(folder(), { live, credentialsKey: KEY });
    open.push(server.app);
    const editor = await enter(server, 'giulia', 'editor');
    const viewer = await enter(server, 'marco', 'viewer');
    const admin = await enter(server, 'anna', 'admin');
    const client = await newClient(server.app, editor);
    const fake = await device(IOS);
    await saveDevices(server.app, client, [entry(fake)], { ...editor, 'if-match': '"none"' });
    const url = `${client}/devices/d1/read`;
    expect((await call(server.app, 'POST', url, who(fake), viewer)).statusCode).toBe(403);
    expect(
      (await call(server.app, 'GET', `${client}/credentials`, undefined, viewer)).statusCode,
    ).toBe(403);
    const answer = await call(server.app, 'POST', url, { ...who(fake), save: true }, editor);
    await finish(server.app, client, answer.json<ReadingState>().id, editor);
    const history = await call(server.app, 'GET', `${client}/history`, undefined, viewer);
    expect(history.json<{ entries: object[] }>().entries[0]).toMatchObject({
      by: 'giulia',
      action: 'file-read',
      what: ['Switch BR1'],
    });
    expect(history.body).not.toContain(fake.password);
    const backup = await call(server.app, 'GET', '/api/backup', undefined, admin);
    const tar = gunzipSync(backup.rawPayload).toString('latin1');
    expect(tar).toContain('devices.json');
    expect(tar).not.toContain('credentials.json');
  });
});
