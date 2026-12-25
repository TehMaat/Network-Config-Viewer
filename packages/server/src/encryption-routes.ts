// The encryption of the archive for the app (#139): how it is, and what the administrators can
// do with it. While the archive is closed, every other call about the clients is refused here.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ArchiveError, type Archive } from './archive.js';
import type { Encryption } from './encryption.js';
import type { HistoryAction } from './history.js';
import { Limiter, type Limit } from './limiter.js';

/** Only what says so works with the archive closed. */
export function requireOpen(app: FastifyInstance, archive: Archive): void {
  app.addHook('onRequest', async (request) => {
    const { access, closed } = request.routeOptions.config ?? {};
    if (!access || access === 'anyone' || access === 'signed-in' || closed) return;
    if (archive.disk.closed) throw new ArchiveError(423, 'archive-closed');
  });
}

export interface Tries {
  /** Runs what needs a password: after too many wrong ones, it waits. */
  guard<T>(request: FastifyRequest, reply: FastifyReply, check: () => Promise<T>): Promise<T>;
}

/** The wrong passwords of the archive, all counted together. */
export function tries(now?: () => number): Tries {
  const limiter = new Limiter(now);
  return {
    async guard(request, reply, check) {
      const limits: Limit[] = [
        { key: `ip ${request.ip}`, max: 5 },
        { key: 'all', max: 30 },
      ];
      const wait = limiter.take(limits);
      if (wait !== null) {
        reply.header('retry-after', String(wait));
        throw new ArchiveError(429, 'too-many-tries');
      }
      try {
        const result = await check();
        limiter.giveBack(limits);
        return result;
      } catch (error) {
        if (!(error instanceof ArchiveError && error.code === 'wrong-password')) {
          limiter.giveBack(limits);
        } else request.log.warn({ ip: request.ip }, 'wrong password of the archive');
        throw error;
      }
    },
  };
}

export function encryptionRoutes(
  app: FastifyInstance,
  deps: {
    encryption: Encryption;
    tries: Tries;
    record(request: FastifyRequest, action: HistoryAction): Promise<void>;
  },
) {
  const { encryption, record } = deps;
  const admin = { config: { access: 'admin' as const, closed: true as const } };
  const open = { config: { access: 'admin' as const } };
  interface Body {
    Body: { secret?: unknown; password?: unknown } | null;
  }

  // The page asks it while it waits, like the state of a client.
  app.get(
    '/api/encryption',
    { config: { access: 'viewer', closed: true, onItsOwn: true } },
    async () => encryption.info(),
  );

  app.post<Body>('/api/encryption/open', admin, async (request, reply) => {
    await deps.tries.guard(request, reply, () => encryption.open(request.body?.secret));
    return encryption.info();
  });

  app.post<Body>('/api/encryption', open, async (request) => {
    const { recovery } = await encryption.turnOn(request.body?.password);
    await record(request, 'encrypted');
    return { ...encryption.info(), recovery };
  });

  app.put<Body>('/api/encryption/password', open, async (request, reply) => {
    const { secret, password } = request.body ?? {};
    await deps.tries.guard(request, reply, () => encryption.changePassword(secret, password));
    await record(request, 'archive-password');
    return encryption.info();
  });

  app.post<Body>('/api/encryption/recovery', open, async (request, reply) => {
    const given = await deps.tries.guard(request, reply, () =>
      encryption.newRecovery(request.body?.secret),
    );
    await record(request, 'recovery-key');
    return given;
  });

  app.post<Body>('/api/encryption/off', open, async (request, reply) => {
    await deps.tries.guard(request, reply, () => encryption.turnOff(request.body?.secret));
    await record(request, 'decrypted');
    return encryption.info();
  });

  app.post('/api/encryption/resume', open, async () => {
    encryption.resume();
    return encryption.info();
  });

  app.addHook('onClose', () => encryption.close());
}
