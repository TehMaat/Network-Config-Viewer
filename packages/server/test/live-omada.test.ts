// TP-Link Omada read with its Open API (#116), with servers that answer as a controller and as the
// cloud: what they are asked, what is saved, what is refused, and where the secret does not go.

import { afterEach, describe, expect, it } from 'vitest';
import { cleanDevices, OMADA_CLOUD, type Device } from '../src/live/devices.js';
import { OMADA_CALLS } from '../src/live/omada.js';
import { read, type LiveFile } from '../src/live/read.js';
import { LiveError, type LiveOptions } from '../src/live/ssh.js';
import { fakeApi, selfSigned, type Answer, type Asked } from './fake-api.js';
import {
  application,
  BASE,
  LOG,
  no,
  ok,
  OMADA,
  OMADA_ID,
  omadaCloud,
  omadaController,
  page,
  SITE,
} from './fake-omada.js';

const OPTIONS: LiveOptions = {
  allowLoopback: true,
  times: { connect: 3000, silence: 1000, total: 20_000, settle: 40 },
};
const HERE = `${BASE}/sites/${SITE}`;

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  while (open.length > 0) await open.pop()!.close();
});

async function local(answer: (asked: Asked) => Answer, more: Partial<Device> = {}) {
  const fake = await fakeApi(answer);
  open.push(fake);
  const device: Device = {
    id: 'd1',
    name: 'Controller',
    host: '127.0.0.1',
    port: fake.port,
    kind: 'omada-api',
    hostKey: fake.fingerprint,
    ...more,
  };
  return { fake, device, options: OPTIONS };
}
async function cloud(answer: (asked: Asked) => Answer, more: Partial<Device> = {}) {
  const host = OMADA_CLOUD.hosts[0];
  const certificate = selfSigned(host);
  const fake = await fakeApi(answer, { certificate });
  open.push(fake);
  const device: Device = {
    id: 'd2',
    name: 'Filiale 13',
    host,
    port: OMADA_CLOUD.port,
    kind: 'omada-cloud',
    console: OMADA_ID,
    ...more,
  };
  const options = {
    ...OPTIONS,
    cloud: { address: '127.0.0.1', port: fake.port, ca: certificate.cert },
  };
  return { fake, device, options };
}
type Target = Awaited<ReturnType<typeof local>>;

async function reading({ device, options }: Target, credentials = application) {
  const files: LiveFile[] = [];
  const refused = await read(device, credentials, options, (file) => {
    files.push(file);
    return Promise.resolve();
  });
  return { files, refused, log: files[0]!.data.toString('utf8') };
}
async function refusal(target: Target, credentials = application): Promise<LiveError> {
  const why = await reading(target, credentials).then(
    () => null,
    (e: unknown) => e,
  );
  expect(why).toBeInstanceOf(LiveError);
  return why as LiveError;
}
const code = async (target: Target, credentials = application) =>
  (await refusal(target, credentials)).code;

const LISTS = Object.values(OMADA_CALLS).flatMap((c) =>
  typeof c === 'string' ? [] : c.map(([versions, path]) => ({ versions, path })),
);

describe('the calls to Omada', () => {
  it('only read, but for the token', async () => {
    const { fake, ...target } = await local(omadaController());
    await reading({ fake, ...target });
    const others = fake.asked.filter((a) => a.method !== 'GET').map((a) => `${a.method} ${a.path}`);
    expect(others).toEqual([`POST ${OMADA_CALLS.token}`]);
    // Every GET is one of the list, with the IDs in their places.
    const known = LISTS.map(
      ({ versions, path }) =>
        new RegExp(
          `^/openapi/(${versions.replaceAll(' ', '|')})/${OMADA_ID}/sites/${SITE}/${path.replace(/\{\w+\}/g, '[\\w-]+')}(\\?page=\\d+&pageSize=100)?$`,
        ),
    );
    const asked = fake.asked.filter((a) => a.method === 'GET').map((a) => a.path);
    expect(asked[0]).toBe(OMADA_CALLS.info);
    expect(asked[1]).toBe(`${BASE}/sites?page=1&pageSize=100`);
    for (const path of asked.slice(2))
      expect(
        known.some((k) => k.test(path)),
        path,
      ).toBe(true);
    // The details of the Wi-Fi networks have the passwords.
    for (const { path } of LISTS) expect(path).not.toMatch(/ssids\/|wlans|cmd|setting/);
  });
});

describe('a controller of Omada', () => {
  it('is read with an application', async () => {
    const target = await local(omadaController());
    const { files, refused, log } = await reading(target);
    expect(files.map((f) => `${f.name}.${f.extension}`)).toEqual(['ER-BR13.txt']);
    const parts = (text: string) => text.trimEnd().split(/^(?=ER-BR13 \(Filiale 13\) # )/m);
    expect(parts(log).map((p) => p.trimEnd())).toEqual(parts(LOG).map((p) => p.trimEnd()));
    expect(refused).toEqual([]);
    for (const secret of [application.password, application.user, 'AT-inventato', 'RT-inventato']) {
      expect(log).not.toContain(secret);
      expect(target.fake.asked.map((a) => a.path).join()).not.toContain(secret);
    }
  });

  it('is asked for the older calls, when it does not have the newer', async () => {
    const old = omadaController((path, asked) => {
      if (/\/v[23]\//.test(path)) return no(-1600);
      if (!path.includes('/lan-networks?')) return undefined;
      expect(asked.headers['api-version']).toBe(path.includes('/v3/') ? undefined : 'v3');
      return { body: OMADA.get(path.replace('/v1/', '/v3/'))! };
    });
    const { refused, log } = await reading(await local(old));
    expect(log).toContain(`# GET ${HERE}/lan-networks?page=1&pageSize=100\n`);
    expect(refused).toEqual([]);
  });

  it('gives the lists in pages', async () => {
    const clients = Array.from({ length: 230 }, (_, n) => ({ mac: `${n}`, name: `pc-${n}` }));
    const many = omadaController((path) =>
      path.startsWith(`${HERE}/clients?`) ? page(path, clients) : undefined,
    );
    const { log } = await reading(await local(many));
    expect(log.match(/\/clients\?page=\d+/g)).toEqual([1, 2, 3].map((n) => `/clients?page=${n}`));
    expect(log).toContain('"pc-229"');
  });

  it('without a gateway is not asked for one', async () => {
    const all = JSON.parse(OMADA.get(`${HERE}/devices?page=1&pageSize=100`)!) as {
      result: { data: { type: string }[] };
    };
    const rest = all.result.data.filter((d) => d.type !== 'gateway');
    const target = await local(
      omadaController((path) =>
        path.startsWith(`${HERE}/devices?`) ? page(path, rest) : undefined,
      ),
    );
    const { files } = await reading(target);
    // Nobody has the name: the one it was given here.
    expect(files[0]!.name).toBe('Controller');
    expect(target.fake.asked.some((a) => /osg|gateways|internet|nat\//.test(a.path))).toBe(false);
  });

  it('says what was refused, and goes on', async () => {
    const some = omadaController((path) =>
      path.includes('/clients?') ? no(-1005, 'Operation forbidden.') : undefined,
    );
    const { refused, log } = await reading(await local(some));
    expect(refused).toEqual(['Filiale 13: clients']);
    expect(log).toContain('/devices?');
    expect(log).not.toContain('forbidden');
  });

  it('is read for the sites asked for', async () => {
    const two = omadaController((path) => {
      if (path.startsWith(`${BASE}/sites?`)) {
        return page(path, [
          { siteId: SITE, name: 'Filiale 13' },
          { siteId: 'abc', name: 'Altro cliente' },
          { siteId: '../admin', name: 'Non un sito' },
        ]);
      }
      const body = path.includes('/sites/abc/') && OMADA.get(path.replace('/abc/', `/${SITE}/`));
      return body ? { body } : undefined;
    });
    const every = await reading(await local(two));
    expect(every.log).toContain('ER-BR13 (Altro cliente) # GET ');
    expect(every.log).toContain('ER-BR13 (Filiale 13) # GET ');
    const one = await local(two, { site: 'filiale 13' });
    expect((await reading(one)).log).not.toContain('Altro cliente');
    expect(one.fake.asked.some((a) => a.path.includes('/sites/abc/'))).toBe(false);
    const none = await refusal(await local(two, { site: 'Filiale 12' }));
    expect(none).toMatchObject({
      code: 'site-not-found',
      choices: ['Altro cliente', 'Filiale 13'],
    });
  });

  it('receives the secret only with the certificate that was confirmed', async () => {
    const target = await local(omadaController(), { hostKey: selfSigned().fingerprint });
    expect(await code(target)).toBe('host-key-changed');
    expect(target.fake.asked).toEqual([]);
  });

  it('says why it was not read, and does not try again', async () => {
    const wrong = await local(omadaController());
    expect(await code(wrong, { ...application, password: 'altro' })).toBe('application-refused');
    expect(wrong.fake.asked.filter((a) => a.method === 'POST')).toHaveLength(1);
    const token = (answer: Answer) =>
      local(omadaController((path) => (path === OMADA_CALLS.token ? answer : undefined)));
    expect(await code(await token(no(-1600)))).toBe('no-open-api');
    expect(await code(await token({ status: 404, body: '' }))).toBe('no-open-api');
    expect(await code(await token({ status: 429, body: '' }))).toBe('too-many-requests');
    expect(await code(await local(() => ({ body: '<html>' })))).toBe('no-api');
    const nothing = omadaController((path) =>
      path.startsWith(`${BASE}/sites`) ? no(-1005) : undefined,
    );
    expect(await code(await local(nothing))).toBe('api-refused');
    const empty = omadaController((path) =>
      path.includes(`/sites/${SITE}/`) ? ok([]) : undefined,
    );
    expect(await code(await local(empty))).toBe('api-refused');
  });
});

describe('the cloud of Omada', () => {
  it('reads the controller with that ID', async () => {
    const target = await cloud(omadaCloud());
    const { log, refused } = await reading(target);
    expect(log.trimEnd()).toBe(LOG.trimEnd());
    expect(refused).toEqual([]);
    // Nobody is asked who the controller is.
    expect(target.fake.asked[0]!.path).toBe(OMADA_CALLS.token);
    const other = await cloud(omadaCloud(), { console: 'ffffffffffffffff' });
    expect(await code(other)).toBe('application-refused');
  });

  it('is trusted only with a certificate of its own', async () => {
    const target = await cloud(omadaCloud());
    const ca = selfSigned(OMADA_CLOUD.hosts[0]).cert;
    const options = { ...target.options, cloud: { ...target.options.cloud, ca } };
    expect(await code({ ...target, options })).toBe('not-trusted');
    expect(target.fake.asked).toEqual([]);
  });
});

describe('where Omada is', () => {
  const file = (device: object) => ({ format: 'ncv-devices', version: 1, devices: [device] });
  const base = { id: 'd1', name: 'Filiale 13', site: 'Filiale 13' };
  it('has an ID in the cloud, which has three addresses', () => {
    const good = { ...base, port: 443, kind: 'omada-cloud', console: OMADA_ID };
    for (const host of OMADA_CLOUD.hosts) {
      expect(cleanDevices(file({ ...good, host })).devices).toEqual([{ ...good, host }]);
    }
    const home = { ...base, host: '192.0.2.1', port: 8043, kind: 'omada-api' };
    expect(cleanDevices(file(home)).devices).toEqual([home]);
    const host = OMADA_CLOUD.hosts[0];
    for (const wrong of [
      { ...good, host: 'omada.example.org' },
      { ...good, host, port: 8043 },
      { ...good, host, console: undefined },
      { ...good, host, console: '../../v1' },
      { ...home, console: OMADA_ID },
    ]) {
      expect(() => cleanDevices(file(wrong))).toThrow();
    }
  });
});
