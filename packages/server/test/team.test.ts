// The server for a team (#104): settings, access, users, roles and the clients they see.

import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, PATH_HEADER } from '../src/app.js';
import type { ClientSummary } from '../src/archive.js';
import { Limiter } from '../src/limiter.js';
import { checkPassword, hashPassword, temporaryPassword } from '../src/password.js';
import { COOKIE, IDLE, LONGEST, NO_COOKIE } from '../src/sessions.js';
import { serverSettings, SettingsError, type ServerSettings } from '../src/settings.js';
import { base32, checkCode, codeAt, newSecret, stepAt, totpUri } from '../src/totp.js';
import { Users, type Role, type User } from '../src/users.js';
import { run } from '../src/users-cli.js';

const NAME = 'ncv.example.org';
const BEHIND: ServerSettings = { name: NAME, proxy: true };
const HEADERS = { host: NAME, 'x-forwarded-proto': 'https' };
const CHANGE = { ...HEADERS, 'x-ncv-request': '1' };
const PASSWORD = 'corretto cavallo graffetta';
const folder = () => mkdtempSync(join(tmpdir(), 'ncv-team-'));

const apps: FastifyInstance[] = [];
afterEach(async () => {
  while (apps.length > 0) await apps.pop()!.close();
});

/** A server with its clock, that the tests move. */
async function start(dataDir = folder()) {
  const clock = { time: Date.parse('2026-12-24T09:00:00Z') };
  const app = await buildApp({ dataDir, server: BEHIND, now: () => clock.time });
  apps.push(app);
  return { app, clock, dataDir, users: new Users(dataDir) };
}
type Server = Awaited<ReturnType<typeof start>>;

// The check of a password is slow on purpose: the users of most tests have a lighter hash.
let hash: User['password'];
beforeAll(async () => {
  hash = await hashPassword(PASSWORD, { n: 1024, r: 8, p: 1 });
});

/** A user who has finished the first access. */
async function person(server: Server, name: string, role: Role) {
  const secret = newSecret();
  const id = randomUUID();
  const user: User = {
    id,
    name,
    role,
    createdAt: new Date(server.clock.time).toISOString(),
    password: hash,
    totp: { secret, lastStep: 0 },
    stamp: randomUUID(),
  };
  const users = [...(await server.users.list()), user];
  writeFileSync(
    join(server.dataDir, 'users.json'),
    JSON.stringify({ format: 'ncv-users', version: 1, users }),
  );
  return { id, name, secret };
}

const login = (server: Server, body: object, headers: Record<string, string> = {}) =>
  server.app.inject({
    method: 'POST',
    url: '/api/session',
    headers: { ...CHANGE, ...headers },
    payload: body,
  });

const cookieOf = (response: LightMyRequestResponse) =>
  String(response.headers['set-cookie']).split(';')[0]!;

/** Logs in and gives the headers of the calls of that user. */
async function enter(server: Server, name: string, role: Role) {
  const who = await person(server, name, role);
  const response = await login(server, {
    name,
    password: PASSWORD,
    code: codeAt(who.secret, stepAt(server.clock.time)),
  });
  expect(response.statusCode).toBe(200);
  return { ...who, headers: { ...CHANGE, cookie: cookieOf(response) } };
}

const error = (response: LightMyRequestResponse) => response.json<{ error: string }>().error;

describe('settings', () => {
  const cert = join(folder(), 'cert.pem');
  writeFileSync(cert, 'synthetic');

  it('without settings the app is the one of this computer', () => {
    expect(serverSettings({})).toBeNull();
    expect(serverSettings({ NCV_SERVER_NAME: ' ' })).toBeNull();
  });

  it('knows the server, with its certificate or behind a proxy', () => {
    expect(serverSettings({ NCV_SERVER_NAME: 'NCV.example.org', NCV_PROXY: '1' })).toEqual(BEHIND);
    const own = serverSettings({ NCV_SERVER_NAME: NAME, NCV_TLS_CERT: cert, NCV_TLS_KEY: cert });
    expect(own).toMatchObject({ name: NAME, proxy: false });
    expect(own?.tls?.cert.toString()).toBe('synthetic');
  });

  it.each([
    ['no HTTPS', { NCV_SERVER_NAME: NAME }, /HTTPS/],
    ['no name', { NCV_PROXY: '1' }, /NCV_SERVER_NAME/],
    ['no name with a certificate', { NCV_TLS_CERT: cert, NCV_TLS_KEY: cert }, /NCV_SERVER_NAME/],
    ['no key', { NCV_SERVER_NAME: NAME, NCV_TLS_CERT: cert }, /together/],
    ['a whole address', { NCV_SERVER_NAME: 'https://ncv.example.org', NCV_PROXY: '1' }, /only/],
    ['a port', { NCV_SERVER_NAME: 'ncv.example.org:8443', NCV_PROXY: '1' }, /port/],
    ['a wrong proxy', { NCV_SERVER_NAME: NAME, NCV_PROXY: 'yes' }, /NCV_PROXY/],
    [
      'a file that is not there',
      { NCV_SERVER_NAME: NAME, NCV_TLS_CERT: '/none.pem', NCV_TLS_KEY: cert },
      /none\.pem/,
    ],
  ])('does not start with %s', (_what, env, message) => {
    expect(() => serverSettings(env)).toThrow(SettingsError);
    expect(() => serverSettings(env)).toThrow(message);
  });
});

describe('passwords and codes', () => {
  it('checks a password against its hash', async () => {
    const real = await hashPassword(PASSWORD);
    expect(real).toMatchObject({ n: 2 ** 16, r: 8, p: 2 });
    expect(await checkPassword(PASSWORD, real)).toBe(true);
    expect(await checkPassword(`${PASSWORD}.`, real)).toBe(false);
    expect(await checkPassword(PASSWORD, undefined)).toBe(false);
    expect(temporaryPassword()).toMatch(/^([a-z2-9]{5}-){3}[a-z2-9]{5}$/);
  });

  it('makes the codes of RFC 6238', () => {
    const secret = base32(Buffer.from('12345678901234567890'));
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    // The last 6 digits of the values of the appendix B.
    for (const [time, code] of [
      [59, '287082'],
      [1111111109, '081804'],
      [1111111111, '050471'],
      [1234567890, '005924'],
      [2000000000, '279037'],
      [20000000000, '353130'],
    ] as const) {
      expect(codeAt(secret, stepAt(time * 1000))).toBe(code);
    }
  });

  it('accepts a clock a little off, and a code only once', () => {
    const secret = newSecret();
    const time = Date.parse('2026-12-24T09:00:00Z');
    const now = stepAt(time);
    expect(checkCode(secret, codeAt(secret, now), time)).toBe(now);
    expect(checkCode(secret, codeAt(secret, now - 1), time)).toBe(now - 1);
    expect(checkCode(secret, codeAt(secret, now + 1), time)).toBe(now + 1);
    expect(checkCode(secret, codeAt(secret, now), time, now)).toBeNull();
    expect(checkCode(secret, codeAt(secret, now - 1), time, now)).toBeNull();
    expect(checkCode(secret, 'abcdef', time)).toBeNull();
    expect(checkCode(secret, '', time)).toBeNull();
    expect(totpUri('ABC', 'anna', NAME)).toBe(
      'otpauth://totp/Network%20Config%20Viewer%20(ncv.example.org):anna?secret=ABC&issuer=Network%20Config%20Viewer%20(ncv.example.org)',
    );
  });

  it('makes who gets it wrong wait', () => {
    let time = 0;
    const limiter = new Limiter(() => time);
    const limits = [{ key: 'a', max: 2 }];
    expect(limiter.take(limits)).toBeNull();
    limiter.giveBack(limits);
    expect(limiter.take(limits)).toBeNull();
    expect(limiter.take(limits)).toBeNull();
    expect(limiter.take(limits)).toBe(900);
    expect(limiter.take([{ key: 'b', max: 2 }])).toBeNull();
    time += 900_000;
    expect(limiter.take(limits)).toBeNull();
  });
});

describe('protections of the server', () => {
  it('answers only to its name, over HTTPS', async () => {
    const { app } = await start();
    const get = (headers: Record<string, string>) =>
      app.inject({ method: 'GET', url: '/api/health', headers });
    expect((await get(HEADERS)).statusCode).toBe(200);
    expect((await get({ ...HEADERS, host: `${NAME}:8443` })).statusCode).toBe(200);
    expect((await get({ ...HEADERS, host: 'localhost' })).statusCode).toBe(403);
    expect((await get({ ...HEADERS, host: 'evil.example' })).statusCode).toBe(403);
    expect((await get({ host: NAME })).statusCode).toBe(403);
    expect((await get({ host: NAME, 'x-forwarded-proto': 'https, http' })).statusCode).toBe(403);
  });

  it('refuses changes from other sites, also with a session', async () => {
    const server = await start();
    const anna = await enter(server, 'anna', 'editor');
    for (const headers of [
      { ...HEADERS, cookie: anna.headers.cookie },
      { ...anna.headers, origin: 'https://evil.example' },
      { ...anna.headers, 'sec-fetch-site': 'cross-site' },
    ]) {
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/clients',
        headers,
        payload: { name: 'Cliente di prova' },
      });
      expect(response.statusCode).toBe(403);
    }
  });

  it('on this computer there are no users, and nothing asks for them', async () => {
    const app = await buildApp({ dataDir: folder() });
    apps.push(app);
    const headers = { host: 'localhost', 'x-ncv-request': '1' };
    const session = await app.inject({ method: 'GET', url: '/api/session', headers });
    expect(session.json()).toEqual({ mode: 'local' });
    expect((await app.inject({ method: 'GET', url: '/api/clients', headers })).statusCode).toBe(
      200,
    );
    expect((await app.inject({ method: 'GET', url: '/api/users', headers })).statusCode).toBe(404);
  });
});

describe('access', () => {
  it('the first access changes the password and confirms the code, then opens the archive', async () => {
    const server = await start();
    const { app, clock, users } = server;
    const info = (headers: Record<string, string> = HEADERS) =>
      app.inject({ method: 'GET', url: '/api/session', headers });
    expect((await info()).json()).toEqual({
      mode: 'server',
      user: null,
      pending: [],
      noUsers: true,
    });

    const { password } = await users.add('Anna', 'editor');
    const first = await login(server, { name: ' ANNA ', password });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      user: { name: 'anna', role: 'editor' },
      pending: ['password', 'code'],
    });
    expect(first.headers['set-cookie']).toMatch(
      new RegExp(`^${COOKIE}=[\\w-]{43}; Path=/; Secure; HttpOnly; SameSite=Strict$`),
    );
    const headers = { ...CHANGE, cookie: cookieOf(first) };
    const clients = () => app.inject({ method: 'GET', url: '/api/clients', headers });
    expect(error(await clients())).toBe('setup-needed');

    const change = (payload: object) =>
      app.inject({ method: 'POST', url: '/api/session/password', headers, payload });
    expect(error(await change({ current: 'x', password: PASSWORD }))).toBe('wrong-password');
    for (const weak of ['short', 'aaaaaaaaaaaaaaaa', 'anna anna 123456', 42]) {
      expect(error(await change({ current: password, password: weak }))).toBe('weak-password');
    }
    expect(error(await change({ current: password, password }))).toBe('same-password');
    expect((await change({ current: password, password: PASSWORD })).json()).toMatchObject({
      pending: ['code'],
    });
    expect(error(await clients())).toBe('setup-needed');

    const code = (method: 'POST' | 'PUT', payload: object = {}) =>
      app.inject({ method, url: '/api/session/code', headers, payload });
    expect(error(await code('PUT', { code: '000000' }))).toBe('no-secret');
    const { secret, uri } = (await code('POST')).json<{ secret: string; uri: string }>();
    expect(uri).toContain(secret);
    // Asked again, as when the page is loaded again: the same QR code.
    expect((await code('POST')).json()).toMatchObject({ secret });
    const right = codeAt(secret, stepAt(clock.time));
    const wrong = right === '000000' ? '000001' : '000000';
    expect(error(await code('PUT', { code: wrong }))).toBe('wrong-code');
    expect((await code('PUT', { code: right })).json()).toMatchObject({ pending: [] });
    expect((await clients()).statusCode).toBe(200);
    expect(error(await code('POST'))).toBe('code-exists');

    // From now on the code is needed, and the one just used is worth nothing.
    const again = { name: 'anna', password: PASSWORD };
    expect(error(await login(server, again))).toBe('code-needed');
    expect(error(await login(server, { ...again, code: right }))).toBe('wrong-code');
    clock.time += 30_000;
    const next = codeAt(secret, stepAt(clock.time));
    expect((await login(server, { ...again, code: next })).statusCode).toBe(200);
  });

  it('the file of the users holds no password, and only the server reads it', async () => {
    const { users, dataDir } = await start();
    const { password } = await users.add('anna', 'admin');
    const path = join(dataDir, 'users.json');
    expect(readFileSync(path, 'utf8')).not.toContain(password);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('a password given by an administrator does not last', async () => {
    const server = await start();
    server.clock.time = Date.now();
    const { password } = await server.users.add('anna', 'viewer');
    server.clock.time += 8 * 24 * 60 * 60 * 1000;
    expect(error(await login(server, { name: 'anna', password }))).toBe('wrong-login');
  });

  it('says the same for a wrong password and for a user who is not there', async () => {
    const server = await start();
    await person(server, 'anna', 'viewer');
    const known = await login(server, { name: 'anna', password: 'sbagliata' });
    const unknown = await login(server, { name: 'nessuno', password: 'sbagliata' });
    expect([known.statusCode, known.body]).toEqual([unknown.statusCode, unknown.body]);
    expect((await login(server, {})).statusCode).toBe(401);
    expect((await login(server, { name: ['anna'], password: { a: 1 } })).statusCode).toBe(401);
  });

  it('after five mistakes makes wait, only from that address', async () => {
    const server = await start();
    const anna = await person(server, 'anna', 'viewer');
    const from = (ip: string) => ({ 'x-forwarded-for': ip });
    const good = () => ({
      name: 'anna',
      password: PASSWORD,
      code: codeAt(anna.secret, stepAt(server.clock.time)),
    });
    const wrong = { name: 'anna', password: PASSWORD, code: '000000' };
    const tries = await Promise.all(
      Array.from({ length: 6 }, () => login(server, wrong, from('192.0.2.1'))),
    );
    expect(tries.map((r) => r.statusCode).sort()).toEqual([401, 401, 401, 401, 401, 429]);
    const blocked = await login(server, good(), from('192.0.2.1'));
    expect(error(blocked)).toBe('too-many-tries');
    expect(blocked.headers['retry-after']).toBe('900');
    // An address written by who calls, before the one added by the proxy, does not count.
    expect((await login(server, good(), from('198.51.100.9, 192.0.2.1'))).statusCode).toBe(429);
    expect((await login(server, good(), from('192.0.2.2'))).statusCode).toBe(200);
    server.clock.time += 15 * 60 * 1000;
    expect((await login(server, good(), from('192.0.2.1'))).statusCode).toBe(200);
  });

  it('a session ends when it is closed, not used, too old, or the server restarts', async () => {
    const server = await start();
    const { app, clock } = server;
    const status = async (headers: Record<string, string>) =>
      (await app.inject({ method: 'GET', url: '/api/clients', headers })).statusCode;
    const anna = await enter(server, 'anna', 'viewer');
    expect(await status(HEADERS)).toBe(401);
    expect(await status({ ...HEADERS, cookie: `${COOKIE}=${'x'.repeat(43)}` })).toBe(401);
    expect(await status(anna.headers)).toBe(200);

    const other = await start(server.dataDir);
    const elsewhere = await other.app.inject({
      method: 'GET',
      url: '/api/clients',
      headers: anna.headers,
    });
    expect(elsewhere.statusCode).toBe(401);

    const out = await app.inject({
      method: 'DELETE',
      url: '/api/session',
      headers: anna.headers,
    });
    expect(out.headers['set-cookie']).toBe(NO_COOKIE);
    expect(await status(anna.headers)).toBe(401);

    const bruno = await enter(server, 'bruno', 'viewer');
    clock.time += IDLE;
    expect(await status(bruno.headers)).toBe(200);
    clock.time += IDLE + 1;
    expect(await status(bruno.headers)).toBe(401);

    const carla = await enter(server, 'carla', 'viewer');
    for (let used = 0; used < LONGEST; used += IDLE) {
      expect(await status(carla.headers)).toBe(200);
      clock.time += IDLE;
    }
    clock.time += 1;
    expect(await status(carla.headers)).toBe(401);
  });
});

describe('users', () => {
  it('the administrators manage them, and see no secret', async () => {
    const server = await start();
    const admin = await enter(server, 'anna', 'admin');
    const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
      server.app.inject({
        method,
        url,
        headers: admin.headers,
        ...(payload ? { payload } : {}),
      });
    const added = await call('POST', '/api/users', { name: 'bruno', role: 'viewer' });
    expect(added.statusCode).toBe(201);
    const { user, password } = added.json<{ user: { id: string }; password: string }>();
    expect(user).toMatchObject({ name: 'bruno', role: 'viewer', pending: true });
    expect(error(await call('POST', '/api/users', { name: 'BRUNO', role: 'viewer' }))).toBe(
      'user-exists',
    );
    expect(error(await call('POST', '/api/users', { name: 'a b', role: 'viewer' }))).toBe(
      'invalid-user-name',
    );
    expect(error(await call('POST', '/api/users', { name: 'carla', role: 'root' }))).toBe(
      'invalid-role',
    );
    const list = await call('GET', '/api/users');
    expect(list.body).not.toMatch(/hash|salt|secret|stamp/);
    expect(list.json<{ users: unknown[] }>().users).toHaveLength(2);

    expect((await login(server, { name: 'bruno', password })).statusCode).toBe(200);
    const reset = await call('POST', `/api/users/${user.id}/reset`);
    expect((await login(server, { name: 'bruno', password })).statusCode).toBe(401);
    const second = reset.json<{ password: string }>().password;
    expect((await login(server, { name: 'bruno', password: second })).statusCode).toBe(200);

    // Nobody closes the door behind them.
    const own = `/api/users/${admin.id}`;
    expect(error(await call('DELETE', own))).toBe('own-user');
    expect(error(await call('POST', `${own}/reset`))).toBe('own-user');
    expect(error(await call('PATCH', own, { role: 'viewer' }))).toBe('last-admin');
    expect(error(await call('PATCH', own, { disabled: true }))).toBe('last-admin');
    expect((await call('DELETE', `/api/users/${user.id}`)).statusCode).toBe(204);
    expect((await call('DELETE', `/api/users/${user.id}`)).statusCode).toBe(404);
  });

  it('a change of a user counts at once, for the sessions open too', async () => {
    const server = await start();
    const anna = await enter(server, 'anna', 'editor');
    const create = () =>
      server.app.inject({
        method: 'POST',
        url: '/api/clients',
        headers: anna.headers,
        payload: { name: 'Cliente di prova' },
      });
    expect((await create()).statusCode).toBe(201);
    await server.users.edit(anna.id, { role: 'viewer' });
    expect(error(await create())).toBe('not-allowed');
    await server.users.edit(anna.id, { role: 'editor', disabled: true });
    expect(error(await create())).toBe('login-needed');
    await server.users.edit(anna.id, { disabled: false });
    // The session of before stays closed.
    expect(error(await create())).toBe('login-needed');
  });

  it('the command line adds the first administrator and gives a new access', async () => {
    const server = await start();
    const lines: string[] = [];
    const cli = (...args: string[]) => {
      lines.length = 0;
      return run(args, server.users, (line) => lines.push(line));
    };
    expect(await cli('add', 'anna')).toBe(0);
    const password = lines[1]!.replace('Password: ', '');
    expect(lines[0]).toBe('User: anna (admin)');
    expect((await login(server, { name: 'anna', password })).json()).toMatchObject({
      user: { role: 'admin' },
    });
    expect(await cli('list')).toBe(0);
    expect(lines).toEqual(['anna\tadmin']);
    expect(await cli('reset', 'anna')).toBe(0);
    expect((await login(server, { name: 'anna', password })).statusCode).toBe(401);
    expect(await cli('add', 'anna')).toBe(1);
    expect(await cli('add', 'bruno', 'capo')).toBe(1);
    expect(await cli('reset', 'nessuno')).toBe(1);
    expect(await cli('remove', 'anna')).toBe(2);
    expect(await cli()).toBe(2);
  });
});

describe('roles', () => {
  const FILE = '00000000-0000-4000-8000-000000000000';
  /** Every call of the archive, and who may make it. */
  const CALLS: [string, string, Role][] = [
    ['GET', '/api/clients', 'viewer'],
    ['GET', '/api/clients/:id', 'viewer'],
    ['GET', `/api/clients/:id/files/${FILE}`, 'viewer'],
    ['GET', '/api/clients/:id/map', 'viewer'],
    ['GET', '/api/clients/:id/racks', 'viewer'],
    ['GET', '/api/clients/:id/migrations', 'viewer'],
    ['GET', '/api/clients/:id/export', 'viewer'],
    ['POST', '/api/clients', 'editor'],
    ['PATCH', '/api/clients/:id', 'editor'],
    ['POST', '/api/clients/:id/files', 'editor'],
    ['PATCH', `/api/clients/:id/files/${FILE}`, 'editor'],
    ['DELETE', `/api/clients/:id/files/${FILE}`, 'editor'],
    ['PUT', '/api/clients/:id/map', 'editor'],
    ['PUT', '/api/clients/:id/racks', 'editor'],
    ['PUT', '/api/clients/:id/migrations', 'editor'],
    ['POST', '/api/import', 'editor'],
    ['PUT', '/api/clients/:id/access', 'admin'],
    ['GET', '/api/users', 'admin'],
    ['POST', '/api/users', 'admin'],
    ['PATCH', `/api/users/${FILE}`, 'admin'],
    ['POST', `/api/users/${FILE}/reset`, 'admin'],
    ['DELETE', `/api/users/${FILE}`, 'admin'],
    ['DELETE', '/api/clients/:id', 'admin'],
  ];
  const ORDER: Role[] = ['viewer', 'editor', 'admin'];

  it('count for every call, on the server', async () => {
    const server = await start();
    const { app } = server;
    const people = {
      viewer: await enter(server, 'vera', 'viewer'),
      editor: await enter(server, 'elio', 'editor'),
      admin: await enter(server, 'anna', 'admin'),
    };
    const made = await app.inject({
      method: 'POST',
      url: '/api/clients',
      headers: people.admin.headers,
      payload: { name: 'Cliente di prova' },
    });
    const { id } = made.json<ClientSummary>();
    for (const [method, path, needed] of CALLS) {
      const call = async (headers: Record<string, string>) => {
        const response = await app.inject({
          method: method as 'GET',
          url: path.replace(':id', id),
          headers,
          ...(method === 'GET' || method === 'DELETE' ? {} : { payload: {} }),
        });
        return response.statusCode < 400 || response.headers['content-type']?.includes('json')
          ? { status: response.statusCode, code: response.statusCode < 400 ? '' : error(response) }
          : { status: response.statusCode, code: '' };
      };
      expect(await call(CHANGE), `${method} ${path}`).toEqual({
        status: 401,
        code: 'login-needed',
      });
      for (const role of ORDER) {
        const { status, code } = await call(people[role].headers);
        const may = ORDER.indexOf(role) >= ORDER.indexOf(needed);
        expect(code === 'not-allowed' && status === 403, `${role}: ${method} ${path}`).toBe(!may);
      }
    }
  });

  it('no route can forget to say who may call it', async () => {
    // The app does not even start with a route that does not say it.
    const { requireAccess } = await import('../src/auth.js');
    const { default: Fastify } = await import('fastify');
    const open = Fastify();
    requireAccess(open);
    expect(() => open.get('/api/forgotten', () => 'x')).toThrow(/who may call it/);
  });

  it('a client can be reserved to some users: for the others it does not exist', async () => {
    const server = await start();
    const { app } = server;
    const admin = await enter(server, 'anna', 'admin');
    const elio = await enter(server, 'elio', 'editor');
    const vera = await enter(server, 'vera', 'viewer');
    const made = await app.inject({
      method: 'POST',
      url: '/api/clients',
      headers: elio.headers,
      payload: { name: 'Cliente riservato' },
    });
    const { id } = made.json<ClientSummary>();
    const get = (url: string, who: { headers: Record<string, string> }) =>
      app.inject({ method: 'GET', url, headers: who.headers });
    const names = async (who: { headers: Record<string, string> }) =>
      (await get('/api/clients', who))
        .json<{ clients: ClientSummary[] }>()
        .clients.map((c) => c.name);
    const reserve = (users: unknown) =>
      app.inject({
        method: 'PUT',
        url: `/api/clients/${id}/access`,
        headers: admin.headers,
        payload: { users },
      });
    expect(await names(vera)).toEqual(['Cliente riservato']);
    expect((await reserve([elio.id])).json()).toMatchObject({ restricted: true });
    expect(await names(vera)).toEqual([]);
    expect(await names(elio)).toEqual(['Cliente riservato']);
    expect(await names(admin)).toEqual(['Cliente riservato']);
    for (const path of ['', '/map', '/racks', '/migrations', '/export', `/files/${FILE}`]) {
      const hidden = await get(`/api/clients/${id}${path}`, vera);
      expect([hidden.statusCode, error(hidden)], path).toEqual([404, 'not-found']);
    }
    // Who sees it is for the administrators only, and does not leave with the export.
    expect((await get(`/api/clients/${id}`, elio)).json()).not.toHaveProperty('access');
    expect((await get(`/api/clients/${id}`, admin)).json()).toMatchObject({ access: [elio.id] });
    const zip = await get(`/api/clients/${id}/export`, elio);
    const back = await app.inject({
      method: 'POST',
      url: '/api/import',
      headers: { ...elio.headers, 'content-type': 'application/zip' },
      payload: zip.rawPayload,
    });
    expect(back.json()).not.toHaveProperty('restricted');

    for (const wrong of [undefined, 'tutti', ['anna'], [1]]) {
      expect((await reserve(wrong)).statusCode).toBe(400);
    }
    expect((await reserve(null)).json()).not.toHaveProperty('restricted');
    expect(await names(vera)).toHaveLength(2);
    // A viewer reads the bytes of a file as they are.
    const config = Buffer.from('hostname SW-ESEMPIO\r\n');
    const sent = await app.inject({
      method: 'POST',
      url: `/api/clients/${id}/files`,
      headers: {
        ...elio.headers,
        'content-type': 'application/octet-stream',
        [PATH_HEADER]: encodeURIComponent(JSON.stringify(['sw.txt'])),
      },
      payload: config,
    });
    const file = sent.json<{ record: { id: string } }>().record.id;
    expect((await get(`/api/clients/${id}/files/${file}`, vera)).rawPayload.equals(config)).toBe(
      true,
    );
  });
});
