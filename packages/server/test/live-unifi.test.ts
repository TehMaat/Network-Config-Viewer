// UniFi read with its API (#114), with servers that answer as a console, as the application on a
// server of its own and as the cloud: what they are asked, what is saved, what is refused, and where
// the keys and the passwords do not go.

import { afterEach, describe, expect, it } from 'vitest';
import { cleanDevices, UNIFI_CLOUD, type Device } from '../src/live/devices.js';
import { read, type LiveFile } from '../src/live/read.js';
import { LiveError, type Credentials, type LiveOptions } from '../src/live/ssh.js';
import { UNIFI_CALLS } from '../src/live/unifi.js';
import { fakeApi, selfSigned, type Answer, type Asked } from './fake-api.js';
import {
  CONSOLES,
  KEY,
  LOG,
  ok,
  reader,
  UNIFI,
  unifiCloud,
  unifiConsole,
  unifiServer,
  withKey,
} from './fake-unifi.js';

const OPTIONS: LiveOptions = {
  allowLoopback: true,
  times: { connect: 3000, silence: 1000, total: 20_000, settle: 40 },
};
const ALL = UNIFI_CALLS.site.length;

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  while (open.length > 0) await open.pop()!.close();
});

/** A controller on the network, and how to reach it. */
async function local(answer: (asked: Asked) => Answer, more: Partial<Device> = {}) {
  const fake = await fakeApi(answer);
  open.push(fake);
  const device: Device = {
    id: 'd1',
    name: 'Controller',
    host: '127.0.0.1',
    port: fake.port,
    kind: 'unifi-api',
    hostKey: fake.fingerprint,
    ...more,
  };
  return { fake, device, options: OPTIONS };
}
/** The cloud, signed by who the reading trusts. */
async function cloud(answer: (asked: Asked) => Answer, more: Partial<Device> = {}) {
  const certificate = selfSigned(UNIFI_CLOUD.host);
  const fake = await fakeApi(answer, { certificate });
  open.push(fake);
  const device: Device = {
    id: 'd2',
    name: 'Filiale 11',
    ...UNIFI_CLOUD,
    kind: 'unifi-cloud',
    ...more,
  };
  const { port } = fake;
  const options = { ...OPTIONS, cloud: { address: '127.0.0.1', port, ca: certificate.cert } };
  return { fake, device, options };
}
type Target = Awaited<ReturnType<typeof local>>;

async function reading({ device, options }: Target, credentials: Credentials) {
  const files: LiveFile[] = [];
  const refused = await read(device, credentials, options, (file) => {
    files.push(file);
    return Promise.resolve();
  });
  return { files, refused, log: files[0]!.data.toString('utf8') };
}
async function refusal(target: Target, credentials: Credentials): Promise<LiveError> {
  const why = await reading(target, credentials).then(
    () => null,
    (e: unknown) => e,
  );
  expect(why).toBeInstanceOf(LiveError);
  return why as LiveError;
}
const code = async (target: Target, credentials: Credentials = withKey) =>
  (await refusal(target, credentials)).code;

describe('the calls to UniFi', () => {
  it('only read, but for the way in and out', async () => {
    const { fake, device, options } = await local(unifiConsole());
    await reading({ fake, device, options }, reader);
    const posts = fake.asked.filter((a) => a.method !== 'GET').map((a) => `${a.method} ${a.path}`);
    expect(posts).toEqual(['POST /api/auth/login', 'POST /api/auth/logout']);
    for (const call of UNIFI_CALLS.site) {
      expect(call).toMatch(/^\/api\/s\/\{site\}\/(stat|rest)\/[a-z]+$|^\/v2\/api\/site\/\{site\}/);
      expect(call).not.toMatch(/cmd|setting/);
    }
    const known = new Set<string>([
      ...UNIFI_CALLS.site.map((c) => `/proxy/network${c.replace('{site}', 'default')}`),
      '/proxy/network/api/self/sites',
      '/',
    ]);
    const others = fake.asked.filter((a) => a.method === 'GET' && !known.has(a.path));
    expect(others).toEqual([]);
  });
});

describe('a controller', () => {
  it('on a console is read with a user, and the session is closed', async () => {
    const target = await local(unifiConsole());
    const { files, refused, log } = await reading(target, reader);
    expect(files.map((f) => `${f.name}.${f.extension}`)).toEqual(['UCG-BR11.txt']);
    // Every answer as it arrived, with the site in the prompt.
    const parts = (text: string) => text.trimEnd().split(/^(?=UCG-BR11 \(Filiale 11\) # )/m);
    expect(new Set(parts(log).map((p) => p.trimEnd()))).toEqual(
      new Set(parts(LOG).map((p) => p.trimEnd())),
    );
    expect(refused).toEqual([]);
    expect(target.fake.asked.at(-1)).toMatchObject({ path: '/api/auth/logout', method: 'POST' });
    for (const secret of [reader.password, 'sessione-1', 'csrf-1']) {
      expect(log).not.toContain(secret);
      expect(target.fake.asked.map((a) => a.path).join()).not.toContain(secret);
    }
  });

  it('on a console is read with a key, without a session', async () => {
    const target = await local(unifiConsole());
    const { log } = await reading(target, withKey);
    expect(log).toContain(`# GET /proxy/network/api/s/default/stat/device\n`);
    expect(log).not.toContain(KEY);
    expect(target.fake.asked.every((a) => a.method === 'GET')).toBe(true);
    // The front page is for everybody: the key is not for it.
    expect(target.fake.asked[0]!.headers['x-api-key']).toBeUndefined();
  });

  it('on a server of its own has other paths', async () => {
    const target = await local(unifiServer());
    const { log } = await reading(target, reader);
    expect(log).toContain('UCG-BR11 (Filiale 11) # GET /api/s/default/rest/networkconf\n');
    expect(log).not.toContain('/proxy/network');
    expect(target.fake.asked.at(-1)!.path).toBe('/api/logout');
  });

  it('without the firewall of the zones is read all the same', async () => {
    const target = await local(
      unifiConsole((path) => {
        if (path.startsWith('/v2/')) return { status: 404, body: '' };
        return path.endsWith('/rest/wlanconf') ? { status: 403, body: '{}' } : undefined;
      }),
    );
    const { refused, log } = await reading(target, withKey);
    expect(refused).toEqual(['/api/s/default/rest/wlanconf']);
    expect(log).not.toContain('/v2/');
  });

  it('is read for the sites asked for', async () => {
    const two = unifiConsole((path) => {
      if (path === '/api/self/sites') {
        return ok([
          { name: 'default', desc: 'Filiale 11' },
          { name: 'k3x9', desc: 'Altro cliente' },
          { name: '../admin', desc: 'Non un sito' },
        ]);
      }
      const body = path.includes('/k3x9/') && UNIFI.get(path.replace('/k3x9/', '/default/'));
      return body ? { body } : undefined;
    });
    const every = await reading(await local(two), withKey);
    expect(every.log).toContain('UCG-BR11 (Altro cliente) # GET /proxy/network/api/s/k3x9/');
    expect(every.log).toContain('UCG-BR11 (Filiale 11) # GET /proxy/network/api/s/default/');

    const one = await local(two, { site: 'filiale 11' });
    const { log } = await reading(one, withKey);
    expect(log).not.toContain('Altro cliente');
    expect(one.fake.asked.some((a) => a.path.includes('k3x9'))).toBe(false);

    const none = await refusal(await local(two, { site: 'Filiale 12' }), withKey);
    expect(none).toMatchObject({
      code: 'site-not-found',
      choices: ['Altro cliente', 'Filiale 11'],
    });
  });

  it('receives the password only with the certificate that was confirmed', async () => {
    const target = await local(unifiConsole(), { hostKey: selfSigned().fingerprint });
    expect(await code(target, reader)).toBe('host-key-changed');
    expect(target.fake.asked).toEqual([]);
  });

  it('says why it was not read, and does not try again', async () => {
    const wrong = { ...reader, password: 'altra' };
    const console = await local(unifiConsole());
    expect(await code(console, wrong)).toBe('login-refused');
    expect(console.fake.asked.filter((a) => a.method === 'POST')).toHaveLength(1);
    expect(await code(await local(unifiServer()), wrong)).toBe('login-refused');
    expect(await code(console, { user: '', password: 'altra' })).toBe('key-refused');

    const login = (answer: Answer) =>
      local(unifiConsole((path) => (path === '/api/auth/login' ? answer : undefined)));
    expect(await code(await login({ status: 499, body: '{}' }), reader)).toBe('second-factor');
    expect(await code(await login({ status: 429, body: '' }), reader)).toBe('too-many-requests');
    expect(await code(await login({ status: 404, body: '' }), reader)).toBe('no-api');
    expect(await code(await login({ status: 403, body: '<html>' }), reader)).toBe('no-api');
    expect(await code(await local(() => ({ body: '<html>' })))).toBe('no-api');

    const nothing = unifiConsole((path) =>
      path.includes('/default/') ? { status: 403, body: '' } : undefined,
    );
    const closed = await local(nothing);
    expect(await code(closed, reader)).toBe('api-refused');
    expect(closed.fake.asked.at(-1)!.path).toBe('/api/auth/logout');
  });
});

describe('the cloud of UniFi', () => {
  it('reads the console it is asked for', async () => {
    for (const console of ['ucg-br11', CONSOLES[0]!.id]) {
      const target = await cloud(unifiCloud(), { console });
      const { log, files, refused } = await reading(target, withKey);
      expect(files[0]!.name).toBe('UCG-BR11');
      expect(refused).toEqual([]);
      expect(log).toContain(
        `# GET /v1/connector/consoles/${CONSOLES[0]!.id}/proxy/network/api/s/default/stat/sta\n`,
      );
      expect(log).not.toContain(KEY);
      expect(log).not.toContain('UDM-BR12');
      expect(target.fake.asked).toHaveLength(3 + ALL);
    }
  });

  it('asks which one, when the key opens more', async () => {
    const any = await refusal(await cloud(unifiCloud()), withKey);
    expect(any).toMatchObject({ code: 'console-needed', choices: ['UCG-BR11', 'UDM-BR12'] });
    const other = await refusal(await cloud(unifiCloud(), { console: 'BR13' }), withKey);
    expect(other).toMatchObject({ code: 'console-not-found', choices: ['UCG-BR11', 'UDM-BR12'] });
    const only = await cloud(unifiCloud(undefined, CONSOLES.slice(0, 1)));
    expect((await reading(only, withKey)).files).toHaveLength(1);
    const twins = CONSOLES.map((c) => ({ ...c, reportedState: { hostname: 'UCG' } }));
    const same = await refusal(
      await cloud(unifiCloud(undefined, twins), { console: 'UCG' }),
      withKey,
    );
    expect(same).toMatchObject({ code: 'console-needed', choices: CONSOLES.map((c) => c.id) });
  });

  it('is trusted only with a certificate of its own', async () => {
    const target = await cloud(unifiCloud());
    const ca = selfSigned(UNIFI_CLOUD.host).cert;
    const options = { ...target.options, cloud: { ...target.options.cloud, ca } };
    expect(await code({ ...target, options })).toBe('not-trusted');
    const { cert, key, fingerprint } = selfSigned('altro.example.org');
    const other = await fakeApi(unifiCloud(), { certificate: { cert, key, fingerprint } });
    open.push(other);
    const elsewhere = {
      ...target.options,
      cloud: { address: '127.0.0.1', port: other.port, ca: cert },
    };
    expect(await code({ ...target, options: elsewhere })).toBe('not-trusted');
    expect([...target.fake.asked, ...other.asked]).toEqual([]);
  });

  it('waits when it is asked to, and says when a console does not answer', async () => {
    let busy = 2;
    const wait = (seconds: string) =>
      unifiCloud((path) =>
        path.endsWith('/stat/device') && busy-- > 0
          ? { status: 429, headers: { 'retry-after': seconds }, body: '' }
          : undefined,
      );
    const target = await cloud(wait('0'), { console: 'UCG-BR11' });
    expect((await reading(target, withKey)).refused).toEqual([]);
    busy = 1;
    expect(await code(await cloud(wait('600'), { console: 'UCG-BR11' }))).toBe('too-many-requests');
    const off = unifiCloud((path) =>
      path === '/api/self/sites' ? { status: 502, body: '' } : undefined,
    );
    expect(await code(await cloud(off, { console: 'UCG-BR11' }))).toBe('console-offline');
    expect(await code(await cloud(unifiCloud()), { user: '', password: 'altra' })).toBe(
      'login-refused',
    );
  });
});

describe('where UniFi is', () => {
  const file = (device: object) => ({ format: 'ncv-devices', version: 1, devices: [device] });
  const base = { id: 'd1', name: 'Filiale 11' };
  it('has a console only in the cloud, which has one address', () => {
    const good = {
      ...base,
      ...UNIFI_CLOUD,
      kind: 'unifi-cloud',
      console: 'UCG-BR11',
      site: 'BR11',
    };
    expect(cleanDevices(file(good)).devices).toEqual([good]);
    const home = { ...base, host: '192.0.2.1', port: 443, kind: 'unifi-api', site: 'Filiale 11' };
    expect(cleanDevices(file(home)).devices).toEqual([home]);
    for (const wrong of [
      { ...good, host: 'api.example.org' },
      { ...good, port: 8443 },
      { ...home, console: 'UCG-BR11' },
      { ...home, kind: 'fortigate-api' },
    ]) {
      expect(() => cleanDevices(file(wrong))).toThrow();
    }
  });
});
