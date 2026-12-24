// Aruba Central (#120), with a server that answers as who gives the tokens and as Central: what they
// are asked, how often, what is saved, what is refused, and where the secret does not go.

import { afterEach, describe, expect, it } from 'vitest';
import { CENTRAL_CALLS } from '../src/live/central.js';
import { commandsOf } from '../src/live/commands.js';
import { CENTRAL_CLOUD, cleanDevices, type Device } from '../src/live/devices.js';
import { read, type LiveFile } from '../src/live/read.js';
import { LiveError, type LiveOptions } from '../src/live/ssh.js';
import { fakeApi, selfSigned, type Answer, type Asked } from './fake-api.js';
import {
  ALLOWED,
  BRANCH5,
  central,
  DEVICES,
  LOG,
  no,
  ok,
  PLANT,
  RUNS,
  SECRET,
  STACK,
  TOKEN,
} from './fake-central.js';

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  while (open.length > 0) await open.pop()!.close();
});

async function cloud(
  answer: (asked: Asked) => Answer,
  more: Partial<Device> = {},
  times: LiveOptions['times'] = {},
) {
  const certificate = selfSigned('*.api.central.arubanetworks.com', CENTRAL_CLOUD.token);
  const fake = await fakeApi(answer, { certificate });
  open.push(fake);
  const device: Device = {
    id: 'd1',
    name: 'Central',
    host: CENTRAL_CLOUD.hosts[0]!,
    port: CENTRAL_CLOUD.port,
    kind: 'aruba-central',
    ...more,
  };
  const options: LiveOptions = {
    allowLoopback: true,
    times: { connect: 3000, silence: 1000, total: 20_000, settle: 2, pace: 0, ...times },
    cloud: { address: '127.0.0.1', port: fake.port, ca: certificate.cert },
  };
  return { fake, device, options };
}
type Target = Awaited<ReturnType<typeof cloud>>;

async function reading({ device, options }: Target, credentials = SECRET) {
  const files: LiveFile[] = [];
  const refused = await read(device, credentials, options, (file) => {
    files.push(file);
    return Promise.resolve();
  });
  const logs = Object.fromEntries(files.map((f) => [f.name, f.data.toString('utf8')]));
  return { files, refused, logs };
}
async function refusal(target: Target, credentials = SECRET): Promise<LiveError> {
  const why = await reading(target, credentials).then(
    () => null,
    (e: unknown) => e,
  );
  expect(why).toBeInstanceOf(LiveError);
  return why as LiveError;
}
const typed = (log: string) => [...log.matchAll(/^[\w-]+# (show .*)$/gm)].map((m) => m[1]!);

describe('the calls to Aruba Central', () => {
  it('only read, but for the token and the show commands of the list', async () => {
    const { fake, ...target } = await cloud(central());
    const { logs } = await reading({ fake, ...target });
    const known = Object.values(CENTRAL_CALLS)
      .flat()
      .map((call) => {
        const text = call.replace(/[.?*+]/g, '\\$&').replace(/\{\w+\}/g, '[\\w-]+');
        return new RegExp(`^${text}$`);
      });
    for (const { path } of fake.asked)
      expect(
        known.some((k) => k.test(path)),
        path,
      ).toBe(true);
    const posts = fake.asked.filter((a) => a.method !== 'GET');
    expect(posts.map((a) => `${a.method} ${a.path}`).sort()).toEqual([
      'POST /as/token.oauth2',
      ...Object.keys(RUNS)
        .map((d) => `POST /network-troubleshooting/v1/${d}/showCommands`)
        .sort(),
    ]);
    const kinds = { cx: 'aos-cx', 'aos-s': 'arubaos-switch', aps: 'aruba-instant' } as const;
    for (const { path, body } of posts.filter((a) => a.path.endsWith('/showCommands'))) {
      const { commands } = JSON.parse(body) as { commands: string[] };
      const own = commandsOf(kinds[path.split('/')[3] as keyof typeof kinds]);
      for (const command of commands) expect(own).toContain(command);
      for (const command of commands) expect(command).toMatch(/^show /);
    }
    expect(Object.keys(logs).sort()).toEqual([
      'IAP-BR5',
      'SW-BR4-ACC',
      'SW-ST-ACC1',
      'Stabilimento',
    ]);
  });

  it('do not carry the secret nor the token where they can be read', async () => {
    const target = await cloud(central());
    const { logs, refused } = await reading(target);
    const { asked } = target.fake;
    for (const secret of [SECRET.user, SECRET.password, TOKEN]) {
      expect(JSON.stringify([logs, refused])).not.toContain(secret);
      expect(asked.map((a) => a.path).join()).not.toContain(secret);
    }
    // The secret only to who gives the tokens, and the token only to Central.
    const [first, ...rest] = asked;
    expect(first!.headers.host).toBe(CENTRAL_CLOUD.token);
    expect(first!.authorization).toBeUndefined();
    expect(rest.every((a) => a.headers.host === CENTRAL_CLOUD.hosts[0])).toBe(true);
    expect(rest.every((a) => !a.body.includes(SECRET.password))).toBe(true);
  });

  it('are not more than those an account can make', async () => {
    const at: number[] = [];
    const counted = central(() => {
      at.push(Date.now());
      return undefined;
    });
    await reading(await cloud(counted, { site: 'Stabilimento' }, { pace: 20 }));
    expect(at.at(-1)! - at[1]!).toBeGreaterThanOrEqual((at.length - 2) * 20 - 25);
  });

  it('wait when they are told to, and go on to the next page', async () => {
    let told = false;
    const path = '/network-monitoring/v1/devices?limit=1000';
    const pages = central((asked) => {
      if (asked === path && !told) {
        told = true;
        return no(429, { 'retry-after': '0' });
      }
      const [first, ...others] = DEVICES;
      if (asked === path) return ok({ items: [first], count: 1, total: DEVICES.length, next: '2' });
      return asked === `${path}&next=2` ? ok({ items: others, next: null }) : undefined;
    });
    expect((await reading(await cloud(pages))).files).toHaveLength(4);
  });
});

describe('what is read from Aruba Central', () => {
  it('is a session for each switch and each cluster, and the answers for a site', async () => {
    const { logs, refused } = await reading(await cloud(central()));
    expect(logs.Stabilimento).toBe(LOG);
    expect(typed(logs['SW-ST-ACC1']!).slice(0, 3)).toEqual([
      'show version',
      'show system',
      'show running-config',
    ]);
    const config = RUNS['cx/CNSTSW0021']!.outputs['show running-config']!;
    expect(logs['SW-ST-ACC1']).toContain(`SW-ST-ACC1# show running-config\n${config.trimEnd()}\n`);
    // Of the two names of a command, the one the switch has.
    const own = typed(logs['SW-BR4-ACC']!);
    expect(own).toContain('show lldp info remote-device');
    expect(own).not.toContain('show lldp info remote-device detail');
    expect(logs['IAP-BR5']).toContain('## Command: show running-config');
    expect(typed(logs['IAP-BR5']!)).toContain('show aps');
    // What is not there: off, without a reader, or not in the list of a CX.
    expect(refused).toEqual(
      expect.arrayContaining([
        'SW-BR4-MAG: Offline',
        'AP-ST-03: OFFLINE',
        'GW-ST-01: GATEWAY',
        'SW-BR4-ACC: show stacking',
        'SW-ST-ACC1: show vsf',
      ]),
    );
  });

  it('is asked once for a stack, with its ID', async () => {
    const target = await cloud(central());
    await reading(target);
    const runs = target.fake.asked.filter((a) => /\/aos-s\/.*showCommands$/.test(a.path));
    expect(runs.map((a) => a.path)).toEqual([
      `/network-troubleshooting/v1/aos-s/${STACK}/showCommands`,
    ]);
  });

  it('has only what a CX lets run', async () => {
    const without = central((path) =>
      path.endsWith('/show-commands')
        ? ok([
            {
              categoryName: 'A',
              commands: [{ command: 'Show  Version' }, { command: 'show arp' }],
            },
          ])
        : undefined,
    );
    const target = await cloud(without, { site: PLANT! });
    const { logs, refused } = await reading(target);
    expect(typed(logs['SW-ST-ACC1']!)).toEqual(['show version']);
    expect(refused).toContain('SW-ST-ACC1: show running-config');
    // Without the list, all of them are tried.
    const silent = await cloud(
      central((path) => (path.endsWith('/show-commands') ? no(403) : undefined)),
      { site: 'Stabilimento' },
    );
    expect(typed((await reading(silent)).logs['SW-ST-ACC1']!)).toContain('show running-config');
    expect(ALLOWED).toContain('show running-config');
  });

  it('is of the site asked for', async () => {
    const target = await cloud(central(), { site: 'filiale 5' });
    const { logs, refused } = await reading(target);
    expect(Object.keys(logs)).toEqual(['IAP-BR5']);
    expect(refused.every((r) => r.startsWith('IAP-BR5: '))).toBe(true);
    expect(target.fake.asked.some((a) => a.path.includes(PLANT!))).toBe(false);
    const byId = await reading(await cloud(central(), { site: BRANCH5! }));
    expect(Object.keys(byId.logs)).toEqual(['IAP-BR5']);
    expect(await refusal(await cloud(central(), { site: 'Filiale 99' }))).toMatchObject({
      code: 'site-not-found',
      choices: ['Filiale 4', 'Filiale 5', 'Stabilimento'],
    });
  });

  it('goes on without a device that does not answer', async () => {
    const busy = central((path, { method }) => {
      if (method === 'POST' && path.includes('/cx/')) return no(409);
      if (path.includes('/aos-s/') && path.includes('/async-operations/'))
        return ok({ status: 'FAILED', progressPercent: 100, failReason: 'Device disconnected' });
      return path.includes('/clients?') ? no(403) : undefined;
    });
    const { logs, refused } = await reading(await cloud(busy));
    expect(Object.keys(logs).sort()).toEqual(['IAP-BR5', 'Stabilimento']);
    expect(refused).toEqual(
      expect.arrayContaining(['SW-ST-ACC1: show', 'SW-BR4-ACC: show', 'Stabilimento: clients']),
    );
  });

  it('waits for a device, but not for ever', async () => {
    const slow = central(undefined, { polls: 8 });
    expect((await reading(await cloud(slow))).files).toHaveLength(4);
    const never = central(undefined, { polls: Infinity });
    const target = await cloud(never, { site: 'Filiale 5' }, { silence: 100 });
    expect((await refusal(target)).code).toBe('api-refused');
  });

  it('stops when it is told to, and keeps what it has', async () => {
    const stop = new AbortController();
    const target = await cloud(central(undefined, { polls: Infinity }));
    const files: string[] = [];
    const options = { ...target.options, signal: stop.signal };
    const all = read(target.device, SECRET, options, (file) => {
      files.push(file.name);
      stop.abort();
      return Promise.resolve();
    });
    await expect(all).rejects.toThrow();
    expect(files).toEqual(['Stabilimento']);
  });
});

describe('the way in to Aruba Central', () => {
  it('says why it is closed', async () => {
    const wrong = await cloud(central());
    expect((await refusal(wrong, { ...SECRET, password: 'altro' })).code).toBe(
      'application-refused',
    );
    // Only once.
    expect(wrong.fake.asked).toHaveLength(1);
    const nothing = central((path) => (path.includes('/devices?') ? no(403) : undefined));
    expect((await refusal(await cloud(nothing))).code).toBe('api-refused');
    const many = central((path) => (path === CENTRAL_CALLS.token ? no(429) : undefined));
    expect((await refusal(await cloud(many))).code).toBe('too-many-requests');
    const empty = central((path) => (path.includes('/devices?') ? ok({ items: [] }) : undefined));
    expect((await refusal(await cloud(empty))).code).toBe('api-refused');
  });

  it('is trusted only with a certificate of its own', async () => {
    const target = await cloud(central());
    const ca = selfSigned('*.api.central.arubanetworks.com', CENTRAL_CLOUD.token).cert;
    const options = { ...target.options, cloud: { ...target.options.cloud!, ca } };
    expect((await refusal({ ...target, options })).code).toBe('not-trusted');
    expect(target.fake.asked).toEqual([]);
  });

  it('is one of its addresses, with a site when it is needed', () => {
    const file = (device: object) => ({ format: 'ncv-devices', version: 1, devices: [device] });
    const good = { id: 'd1', name: 'Central', port: 443, kind: 'aruba-central' };
    for (const host of CENTRAL_CLOUD.hosts)
      expect(cleanDevices(file({ ...good, host })).devices).toEqual([{ ...good, host }]);
    const one = { ...good, host: CENTRAL_CLOUD.hosts[0], site: 'Stabilimento' };
    expect(cleanDevices(file(one)).devices).toEqual([one]);
    for (const wrong of [{ host: 'central.example.org' }, { port: 8443 }, { console: 'x' }])
      expect(() => cleanDevices(file({ ...one, ...wrong }))).toThrow();
  });
});
