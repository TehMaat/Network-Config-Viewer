// Meraki read with its Dashboard API (#118), with a server that answers as the cloud: what it is
// asked, how often, what is saved, what is refused, and where the key does not go.

import { afterEach, describe, expect, it } from 'vitest';
import { cleanDevices, MERAKI_CLOUD, type Device } from '../src/live/devices.js';
import { MERAKI_CALLS } from '../src/live/meraki.js';
import { read, type LiveFile } from '../src/live/read.js';
import { LiveError, type LiveOptions } from '../src/live/ssh.js';
import { fakeApi, selfSigned, type Answer, type Asked } from './fake-api.js';
import {
  BASE,
  dashboard,
  HUB,
  KEY,
  LOGS,
  MERAKI,
  NETWORKS,
  no,
  ok,
  ORGANIZATION,
  SPOKE,
} from './fake-meraki.js';

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  while (open.length > 0) await open.pop()!.close();
});

async function cloud(
  answer: (asked: Asked) => Answer,
  more: Partial<Device> = {},
  times: LiveOptions['times'] = {},
) {
  const certificate = selfSigned('*.meraki.com');
  const fake = await fakeApi(answer, { certificate });
  open.push(fake);
  const device: Device = {
    id: 'd1',
    name: 'Filiali',
    host: MERAKI_CLOUD.hosts[0]!,
    port: MERAKI_CLOUD.port,
    kind: 'meraki',
    ...more,
  };
  const options: LiveOptions = {
    allowLoopback: true,
    times: { connect: 3000, silence: 1000, total: 20_000, settle: 40, pace: 0, ...times },
    cloud: { address: '127.0.0.1', port: fake.port, ca: certificate.cert },
  };
  return { fake, device, options };
}
type Target = Awaited<ReturnType<typeof cloud>>;

async function reading({ device, options }: Target, password = KEY) {
  const files: LiveFile[] = [];
  const refused = await read(device, { user: '', password }, options, (file) => {
    files.push(file);
    return Promise.resolve();
  });
  const logs = Object.fromEntries(files.map((f) => [f.name, f.data.toString('utf8')]));
  return { files, refused, logs };
}
async function refusal(target: Target, password = KEY): Promise<LiveError> {
  const why = await reading(target, password).then(
    () => null,
    (e: unknown) => e,
  );
  expect(why).toBeInstanceOf(LiveError);
  return why as LiveError;
}

describe('the calls to Meraki', () => {
  it('only read, and are those of the list', async () => {
    const { fake, ...target } = await cloud(dashboard());
    const { logs, refused } = await reading({ fake, ...target });
    expect(fake.asked.every((a) => a.method === 'GET' && a.body === '')).toBe(true);
    const known = Object.values(MERAKI_CALLS)
      .flat()
      .map((call) => {
        const text = call.replace(/[.?*+]/g, '\\$&').replace(/\{\w+\}/g, '[\\w-]+');
        return new RegExp(`^${BASE}/${text}$`);
      });
    for (const { path } of fake.asked)
      expect(
        known.some((k) => k.test(path)),
        path,
      ).toBe(true);
    expect(new Set(fake.asked.map((a) => a.path)).size).toBe(fake.asked.length);
    // The answers are those of the cloud, one file for each network with something to read.
    expect(Object.keys(logs).sort()).toEqual(Object.keys(LOGS));
    expect(logs).toEqual(LOGS);
    expect(refused).toEqual([]);
  });

  it('do not carry the key where it can be read', async () => {
    const target = await cloud(dashboard());
    const { logs } = await reading(target);
    expect(JSON.stringify(logs)).not.toContain(KEY);
    expect(target.fake.asked.map((a) => a.path).join()).not.toContain(KEY);
  });

  it('are not more than those the cloud takes', async () => {
    const at: number[] = [];
    const counted = dashboard(() => {
      at.push(Date.now());
      return undefined;
    });
    await reading(await cloud(counted, { site: 'Filiale 15' }, { pace: 20 }));
    expect(at.at(-1)! - at[0]!).toBeGreaterThanOrEqual((at.length - 1) * 20 - 25);
  });

  it('wait when they are told to', async () => {
    const seen = new Set<string>();
    const busy = dashboard((path) => {
      if (!path.includes('/clients?') || seen.has(path)) return undefined;
      seen.add(path);
      return no(429, 'API rate limit exceeded', { 'retry-after': '0' });
    });
    const { logs, refused } = await reading(await cloud(busy));
    expect(logs).toEqual(LOGS);
    expect(refused).toEqual([]);
  });

  it('go on to the next page', async () => {
    const path = `${BASE}/networks/${SPOKE}/clients?perPage=1000`;
    const next = `${path}&startingAfter=k1`;
    const pages = dashboard((asked) =>
      asked === path
        ? ok([{ id: 'k1' }], {
            link: `<https://api.meraki.com${path}>; rel=first, <https://api.meraki.com${next}>; rel=next`,
          })
        : asked === next
          ? ok([{ id: 'k2' }])
          : undefined,
    );
    const { logs } = await reading(await cloud(pages, { site: SPOKE }));
    expect(logs['Filiale-15']).toContain(`# GET ${next}\n[{"id":"k2"}]`);
  });
});

describe('the cloud of Meraki', () => {
  it('sends to the address of the organization, and nowhere else', async () => {
    const moved = (where: string) =>
      dashboard((path, { headers }) =>
        path === `${BASE}/organizations` && headers.host === 'api.meraki.com'
          ? no(308, '', { location: `${where}${path}` })
          : undefined,
      );
    const good = await cloud(moved('https://n14.meraki.com'));
    expect((await reading(good)).logs).toEqual(LOGS);
    expect(good.fake.asked.slice(1).every((a) => a.headers.host === 'n14.meraki.com')).toBe(true);
    for (const where of [
      'https://meraki.example.org',
      'https://notmeraki.com',
      'http://n14.meraki.com',
      'https://n14.meraki.com:8443',
      'https://n14.meraki.com/altro',
    ]) {
      const bad = await cloud(moved(where));
      expect((await refusal(bad)).code, where).toBe('no-api');
      expect(bad.fake.asked).toHaveLength(1);
    }
    const loop = dashboard((path) => no(302, '', { location: `https://n1.meraki.com${path}` }));
    expect((await refusal(await cloud(loop))).code).toBe('no-api');
  });

  it('is trusted only with a certificate of its own', async () => {
    const target = await cloud(dashboard());
    const ca = selfSigned('*.meraki.com').cert;
    const options = { ...target.options, cloud: { ...target.options.cloud!, ca } };
    expect((await refusal({ ...target, options })).code).toBe('not-trusted');
    expect(target.fake.asked).toEqual([]);
  });

  it('says why it was not read', async () => {
    const wrong = await cloud(dashboard());
    expect((await refusal(wrong, 'altra')).code).toBe('login-refused');
    expect(wrong.fake.asked).toHaveLength(1);
    const nothing = dashboard((path) => (path.includes('/networks?') ? no(403) : undefined));
    expect((await refusal(await cloud(nothing))).code).toBe('api-refused');
    const busy = dashboard(() => no(429, '', { 'retry-after': '0' }));
    expect((await refusal(await cloud(busy))).code).toBe('too-many-requests');
  });

  it('is read for one organization', async () => {
    const two = dashboard((path) =>
      path === `${BASE}/organizations`
        ? ok([
            { id: '7', name: 'Altro cliente' },
            { id: ORGANIZATION, name: 'Azienda Esempio' },
          ])
        : undefined,
    );
    expect(await refusal(await cloud(two))).toMatchObject({
      code: 'organization-needed',
      choices: ['Altro cliente', 'Azienda Esempio'],
    });
    expect(await refusal(await cloud(two, { console: 'Nessuno' }))).toMatchObject({
      code: 'organization-not-found',
    });
    for (const name of ['azienda esempio', ORGANIZATION]) {
      const { logs } = await reading(await cloud(two, { console: name }));
      expect(logs).toEqual(LOGS);
      // The list has the names of the others: it is not kept.
      expect(JSON.stringify(logs)).not.toContain('Altro cliente');
    }
  });

  it('is read for the networks asked for', async () => {
    const one = await cloud(dashboard(), { site: 'filiale 15' });
    expect((await reading(one)).files.map((f) => `${f.name}.${f.extension}`)).toEqual([
      'Filiale-15.txt',
    ]);
    expect(one.fake.asked.some((a) => a.path.includes(HUB))).toBe(false);
    expect(await refusal(await cloud(dashboard(), { site: 'Filiale 12' }))).toMatchObject({
      code: 'network-not-found',
      choices: ['Filiale 14', 'Filiale 15'],
    });
  });

  it('is not asked for what a network does not have', async () => {
    const devices = `${BASE}/organizations/${ORGANIZATION}/devices?networkIds%5B%5D=${HUB}&perPage=1000`;
    const all = JSON.parse(MERAKI.get(devices)!) as { productType: string }[];
    const only = dashboard((path) => {
      if (path.includes('/networks?')) return ok([{ ...NETWORKS[0], productTypes: ['switch'] }]);
      return path === devices ? ok(all.filter((d) => d.productType === 'switch')) : undefined;
    });
    const target = await cloud(only);
    await reading(target);
    expect(target.fake.asked.some((a) => /appliance|wireless|policyObj/.test(a.path))).toBe(false);
  });

  it('says what was refused, and goes on', async () => {
    const some = dashboard((path) =>
      /\/clients\?|switch\/ports$/.test(path) ? no(403, 'Forbidden') : undefined,
    );
    const { refused, logs } = await reading(await cloud(some, { site: 'Filiale 15' }));
    expect(refused).toEqual(['Filiale 15: clients', 'Filiale 15: Q2ES-BR15-0002 switch/ports']);
    expect(logs['Filiale-15']).not.toContain('Forbidden');
  });

  it('asks where each interface of a switch sends who wants an address', async () => {
    const routing = `${BASE}/devices/Q2ES-BR15-0002/switch/routing/interfaces`;
    const routes = (relay: Answer) =>
      dashboard((path) =>
        path === routing
          ? ok([{ interfaceId: '11', vlanId: 10 }, { interfaceId: '12/..' }])
          : path === `${routing}/11/dhcp`
            ? relay
            : undefined,
      );
    const site = { site: 'Filiale 15' };
    const target = await cloud(routes(ok({ dhcpMode: 'dhcpRelay' })), site);
    const { logs, refused } = await reading(target);
    expect(logs['Filiale-15']).toContain(`# GET ${routing}/11/dhcp\n{"dhcpMode":"dhcpRelay"}`);
    // What is not an ID is never put in a call.
    expect(target.fake.asked.filter((a) => a.path.endsWith('/dhcp'))).toHaveLength(1);
    expect(refused).toEqual([]);
    expect((await reading(await cloud(routes(no(404)), site))).refused).toEqual([]);
    expect((await reading(await cloud(routes(no(403)), site))).refused).toEqual([
      'Filiale 15: Q2ES-BR15-0002 switch/routing/interfaces/11/dhcp',
    ]);
  });

  it('keeps the networks already read when it stops', async () => {
    let calls = 0;
    const stops = dashboard((path) => {
      if (!path.includes(HUB)) return undefined;
      // The last network waits for the first to be finished.
      return calls++ > 0 && path.includes('/clients?') ? 'hang' : undefined;
    });
    const target = await cloud(stops, {}, { silence: 700 });
    const files: string[] = [];
    await expect(
      read(target.device, { user: '', password: KEY }, target.options, (file) => {
        files.push(file.name);
        return Promise.resolve();
      }),
    ).rejects.toBeInstanceOf(LiveError);
    expect(files).toEqual(['Filiale-15']);
  });
});

describe('where Meraki is', () => {
  const file = (device: object) => ({ format: 'ncv-devices', version: 1, devices: [device] });
  const good = { id: 'd1', name: 'Filiali', port: 443, kind: 'meraki', host: 'api.meraki.com' };
  it('is one of its addresses, with an organization and a network when they are needed', () => {
    for (const host of MERAKI_CLOUD.hosts)
      expect(cleanDevices(file({ ...good, host })).devices).toEqual([{ ...good, host }]);
    const all = { ...good, console: 'Azienda Esempio', site: 'Filiale 14' };
    expect(cleanDevices(file(all)).devices).toEqual([all]);
    for (const wrong of [{ host: 'meraki.example.org' }, { host: '192.0.2.1' }, { port: 8443 }])
      expect(() => cleanDevices(file({ ...good, ...wrong }))).toThrow();
  });
});
