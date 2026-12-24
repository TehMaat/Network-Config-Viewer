// The sessions of the users (#104), only in memory: a restart of the server closes them all.
// The cookie holds a random value; here there is only its hash.

import { createHash, randomBytes } from 'node:crypto';

export interface Session {
  userId: string;
  /** The stamp of the user when the session was opened: another one ends it. */
  stamp: string;
  createdAt: number;
  lastUsedAt: number;
  /** The secret shown in the QR code, until the first right code confirms it. */
  newSecret?: string;
}

// "__Host-": the browser accepts it only over HTTPS, and only from this very name.
export const COOKIE = '__Host-ncv';
export const IDLE = 2 * 60 * 60 * 1000;
export const LONGEST = 12 * 60 * 60 * 1000;

const digest = (token: string) => createHash('sha256').update(token).digest('base64');

export class Sessions {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly now: () => number = Date.now) {}

  open(userId: string, stamp: string): { token: string; session: Session } {
    for (const [key, session] of this.sessions) if (this.ended(session)) this.sessions.delete(key);
    const token = randomBytes(32).toString('base64url');
    const time = this.now();
    const session = { userId, stamp, createdAt: time, lastUsedAt: time };
    this.sessions.set(digest(token), session);
    return { token, session };
  }

  /** The open session of a cookie; a call that the page makes by itself does not keep it open. */
  find(token: string | undefined, used = true): Session | undefined {
    if (!token) return undefined;
    const key = digest(token);
    const session = this.sessions.get(key);
    if (!session) return undefined;
    if (this.ended(session)) {
      this.sessions.delete(key);
      return undefined;
    }
    if (used) session.lastUsedAt = this.now();
    return session;
  }

  close(token: string | undefined): void {
    if (token) this.sessions.delete(digest(token));
  }

  private ended(session: Session): boolean {
    const time = this.now();
    return time - session.lastUsedAt > IDLE || time - session.createdAt > LONGEST;
  }
}

export function cookieToken(header: string | undefined): string | undefined {
  for (const part of header?.split(';') ?? []) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === COOKIE) return part.slice(at + 1).trim();
  }
  return undefined;
}

const ATTRIBUTES = 'Path=/; Secure; HttpOnly; SameSite=Strict';
// Without a date: the browser forgets it when it closes.
export const sessionCookie = (token: string) => `${COOKIE}=${token}; ${ATTRIBUTES}`;
export const NO_COOKIE = `${COOKIE}=; ${ATTRIBUTES}; Max-Age=0`;
