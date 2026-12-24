// A server for a team with users who are already in, for the tests.

import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp, PATH_HEADER, type AppOptions } from '../src/app.js';
import { hashPassword } from '../src/password.js';
import type { ServerSettings } from '../src/settings.js';
import { codeAt, newSecret, stepAt } from '../src/totp.js';
import { Users, type Role, type User } from '../src/users.js';

export const NAME = 'ncv.example.org';
const SETTINGS: ServerSettings = { name: NAME, proxy: true };
export const CHANGE = { host: NAME, 'x-forwarded-proto': 'https', 'x-ncv-request': '1' };
export const PASSWORD = 'corretto cavallo graffetta';
export const folder = () => mkdtempSync(join(tmpdir(), 'ncv-team-'));

export async function start(dataDir = folder(), more: Partial<AppOptions> = {}) {
  const clock = { time: Date.parse('2026-12-24T09:00:00Z') };
  const app = await buildApp({ dataDir, server: SETTINGS, now: () => clock.time, ...more });
  return { app, clock, dataDir, users: new Users(dataDir) };
}
export type Server = Awaited<ReturnType<typeof start>>;

/** Someone who has finished the first access and has just logged in: the headers of their calls. */
export async function enter(server: Server, name: string, role: Role) {
  const secret = newSecret();
  const user: User = {
    id: randomUUID(),
    name,
    role,
    createdAt: new Date(server.clock.time).toISOString(),
    // A light hash: the real one is slow on purpose.
    password: await hashPassword(PASSWORD, { n: 1024, r: 8, p: 1 }),
    totp: { secret, lastStep: 0 },
    stamp: randomUUID(),
  };
  writeFileSync(
    join(server.dataDir, 'users.json'),
    JSON.stringify({
      format: 'ncv-users',
      version: 1,
      users: [...(await server.users.list()), user],
    }),
  );
  const response = await server.app.inject({
    method: 'POST',
    url: '/api/session',
    headers: CHANGE,
    payload: { name, password: PASSWORD, code: codeAt(secret, stepAt(server.clock.time)) },
  });
  const cookie = String(response.headers['set-cookie']).split(';')[0]!;
  return { ...CHANGE, cookie };
}
export type Headers = Record<string, string>;

export const error = (response: LightMyRequestResponse) => response.json<{ error: string }>().error;

export const upload = (
  app: FastifyInstance,
  headers: Headers,
  client: string,
  name: string,
  content: string | Buffer,
) =>
  app.inject({
    method: 'POST',
    url: `/api/clients/${client}/files`,
    headers: {
      ...headers,
      'content-type': 'application/octet-stream',
      [PATH_HEADER]: encodeURIComponent(JSON.stringify([name])),
    },
    payload: Buffer.from(content),
  });
