// Who may do what (#104). Every route of the API says who may call it, and the app does not
// start with one that does not. On this computer everything is allowed, as before; on a server
// for a team every call needs a user who has finished the access with password and code.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ArchiveError } from './archive.js';
import { Limiter, type Limit } from './limiter.js';
import { checkPassword, cleanNewPassword, hashPassword } from './password.js';
import { cookieToken, NO_COOKIE, sessionCookie, Sessions, type Session } from './sessions.js';
import type { ServerSettings } from './settings.js';
import { checkCode, newSecret, totpUri } from './totp.js';
import type { Users } from './users.js';
import { allows, userSummary, type Role, type User } from './users.js';

/**
 * Who may call a route: anyone, a user also in the middle of the first access, or a user with at
 * least a role.
 */
export type Access = 'anyone' | 'signed-in' | Role;

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: Access;
    /** Called by the page on its own (#106): it does not count as using the app. */
    onItsOwn?: true;
    /** It works also while the encrypted archive is closed (#139). */
    closed?: true;
  }
  interface FastifyRequest {
    /** The user of the call; undefined on this computer, where there are none. */
    user?: User;
    session?: Session;
  }
}

/** What is missing to finish the first access. */
export type Pending = 'password' | 'code';

export type SessionInfo =
  | { mode: 'local' }
  | {
      mode: 'server';
      user: { id: string; name: string; role: Role } | null;
      pending: Pending[];
      /** Nobody can enter yet: the first administrator comes from the command line. */
      noUsers?: true;
    };

export interface AuthOptions {
  settings: ServerSettings;
  users: Users;
  now?: () => number;
}

const pendingOf = (user: User): Pending[] => [
  ...(user.temporaryUntil ? (['password'] as const) : []),
  ...(user.totp ? [] : (['code'] as const)),
];

/** Every route of the API must say who may call it. */
export function requireAccess(app: FastifyInstance): void {
  app.addHook('onRoute', (route) => {
    if (route.url.startsWith('/api/') && !route.config?.access) {
      throw new Error(`${String(route.method)} ${route.url}: who may call it?`);
    }
  });
}

export function localSession(app: FastifyInstance): void {
  app.get('/api/session', { config: { access: 'anyone' } }, (): SessionInfo => ({ mode: 'local' }));
}

export function serverAuth(app: FastifyInstance, { settings, users, now = Date.now }: AuthOptions) {
  const sessions = new Sessions(now);
  const limiter = new Limiter(now);

  const info = async (user: User | undefined): Promise<SessionInfo> => ({
    mode: 'server',
    user: user ? { id: user.id, name: user.name, role: user.role } : null,
    pending: user ? pendingOf(user) : [],
    ...(!user && (await users.list()).length === 0 ? { noUsers: true as const } : {}),
  });

  // Before the body is read: a file is not even received from who may not send it.
  app.addHook('onRequest', async (request) => {
    const access = request.routeOptions.config?.access;
    // The files of the app are public, and hold nothing of the clients.
    if (!access) return;
    const session = sessions.find(
      cookieToken(request.headers.cookie),
      !request.routeOptions.config?.onItsOwn,
    );
    const user = session && (await users.byId(session.userId));
    if (session && user && !user.disabled && user.stamp === session.stamp) {
      request.session = session;
      request.user = user;
    }
    if (access === 'anyone') return;
    if (!request.user) throw new ArchiveError(401, 'login-needed');
    if (access === 'signed-in') return;
    if (pendingOf(request.user).length > 0) throw new ArchiveError(403, 'setup-needed');
    if (!allows(request.user.role, access)) throw new ArchiveError(403, 'not-allowed');
  });

  app.get('/api/session', { config: { access: 'anyone' } }, (request) => info(request.user));

  const limitsOf = (name: string, request: FastifyRequest): Limit[] => [
    { key: `both ${name} ${request.ip}`, max: 5 },
    // Many addresses on one name, or many names from one address.
    { key: `name ${name}`, max: 50 },
    { key: `ip ${request.ip}`, max: 30 },
  ];

  const take = (limits: Limit[], reply: FastifyReply) => {
    const wait = limiter.take(limits);
    if (wait === null) return;
    reply.header('retry-after', String(wait));
    throw new ArchiveError(429, 'too-many-tries');
  };

  const text = (value: unknown, max: number) =>
    typeof value === 'string' && value.length <= max ? value : '';

  app.post<{ Body: { name?: unknown; password?: unknown; code?: unknown } }>(
    '/api/session',
    { config: { access: 'anyone' } },
    async (request, reply) => {
      const name = text(request.body?.name, 100).trim().toLowerCase();
      const password = text(request.body?.password, 1000);
      const code = text(request.body?.code, 20);
      const limits = limitsOf(name, request);
      take(limits, reply);
      const user = await users.byName(name);
      const right = await checkPassword(password, user?.password);
      const expired = user?.temporaryUntil !== undefined && Date.parse(user.temporaryUntil) < now();
      if (!right || !user || user.disabled || expired) {
        // Only the names of real users: people type the password in the wrong field.
        if (user) request.log.warn({ user: user.name, ip: request.ip }, 'login refused');
        throw new ArchiveError(401, 'wrong-login');
      }
      if (user.totp && !code) {
        limiter.giveBack(limits);
        throw new ArchiveError(401, 'code-needed');
      }
      const fresh = await users.update(user.id, (u) => {
        // Changed while the password was being checked.
        if (u.stamp !== user.stamp || u.disabled) throw new ArchiveError(401, 'wrong-login');
        if (u.totp) {
          const step = checkCode(u.totp.secret, code, now(), u.totp.lastStep);
          if (step === null) throw new ArchiveError(401, 'wrong-code');
          u.totp.lastStep = step;
        }
        u.lastLoginAt = new Date(now()).toISOString();
        return u;
      });
      limiter.giveBack(limits);
      limiter.forget(limits[0]!.key);
      sessions.close(cookieToken(request.headers.cookie));
      const { token } = sessions.open(fresh.id, fresh.stamp);
      reply.header('set-cookie', sessionCookie(token));
      return info(fresh);
    },
  );

  app.delete('/api/session', { config: { access: 'anyone' } }, async (request, reply) => {
    sessions.close(cookieToken(request.headers.cookie));
    reply.header('set-cookie', NO_COOKIE);
    return reply.code(204).send();
  });

  /** Password and code changed: this session goes on, the others of the user end. */
  const renew = (request: FastifyRequest, user: User) => {
    user.stamp = crypto.randomUUID();
    request.session!.stamp = user.stamp;
  };

  app.post<{ Body: { current?: unknown; password?: unknown } }>(
    '/api/session/password',
    { config: { access: 'signed-in' } },
    async (request, reply) => {
      const user = request.user!;
      const limits = limitsOf(user.name, request);
      take(limits, reply);
      if (!(await checkPassword(text(request.body?.current, 1000), user.password))) {
        throw new ArchiveError(400, 'wrong-password');
      }
      limiter.giveBack(limits);
      const password = cleanNewPassword(request.body?.password, user.name);
      if (password === request.body?.current) throw new ArchiveError(400, 'same-password');
      const hash = await hashPassword(password);
      const changed = await users.update(user.id, (u) => {
        if (u.stamp !== request.session!.stamp) throw new ArchiveError(401, 'login-needed');
        u.password = hash;
        delete u.temporaryUntil;
        renew(request, u);
        return u;
      });
      return info(changed);
    },
  );

  // Only during the first access: a new phone needs an administrator.
  const noCodeYet = (user: User) => {
    if (user.totp) throw new ArchiveError(409, 'code-exists');
  };

  app.post('/api/session/code', { config: { access: 'signed-in' } }, async (request) => {
    noCodeYet(request.user!);
    const secret = (request.session!.newSecret ??= newSecret());
    return { secret, uri: totpUri(secret, request.user!.name, settings.name) };
  });

  app.put<{ Body: { code?: unknown } }>(
    '/api/session/code',
    { config: { access: 'signed-in' } },
    async (request, reply) => {
      const user = request.user!;
      noCodeYet(user);
      const secret = request.session!.newSecret;
      if (!secret) throw new ArchiveError(409, 'no-secret');
      const limits = limitsOf(user.name, request);
      take(limits, reply);
      const step = checkCode(secret, text(request.body?.code, 20), now());
      if (step === null) throw new ArchiveError(400, 'wrong-code');
      limiter.giveBack(limits);
      const changed = await users.update(user.id, (u) => {
        if (u.stamp !== request.session!.stamp) throw new ArchiveError(401, 'login-needed');
        u.totp = { secret, lastStep: step };
        renew(request, u);
        return u;
      });
      delete request.session!.newSecret;
      return info(changed);
    },
  );

  // The users, for the administrators.
  const admin = { config: { access: 'admin' as const, closed: true as const } };

  app.get('/api/users', admin, async () => ({ users: (await users.list()).map(userSummary) }));

  app.post<{ Body: { name?: unknown; role?: unknown } }>(
    '/api/users',
    admin,
    async (request, reply) => {
      const { user, password } = await users.add(request.body?.name, request.body?.role);
      reply.code(201);
      return { user: userSummary(user), password };
    },
  );

  app.patch<{ Params: { user: string }; Body: { role?: unknown; disabled?: unknown } }>(
    '/api/users/:user',
    admin,
    async (request) => userSummary(await users.edit(request.params.user, request.body ?? {})),
  );

  app.post<{ Params: { user: string } }>('/api/users/:user/reset', admin, async (request) => {
    // Their own access would end here, with the new password lost.
    if (request.params.user === request.user!.id) throw new ArchiveError(409, 'own-user');
    const { user, password } = await users.reset(request.params.user);
    return { user: userSummary(user), password };
  });

  app.delete<{ Params: { user: string } }>('/api/users/:user', admin, async (request, reply) => {
    if (request.params.user === request.user!.id) throw new ArchiveError(409, 'own-user');
    await users.remove(request.params.user);
    return reply.code(204).send();
  });
}
