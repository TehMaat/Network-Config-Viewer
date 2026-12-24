// The users of the server for a team (#104), in <data>/users.json: written in one go and
// readable only by the server. The file is read at every request, so that a user changed from
// the command line of the container counts at once.

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ArchiveError } from './archive.js';
import {
  hashPassword,
  MAX_PASSWORD,
  MIN_PASSWORD,
  temporaryPassword,
  type PasswordHash,
} from './password.js';

/** From the one that can do less to the one that can do everything. */
export const ROLES = ['viewer', 'editor', 'admin'] as const;
export type Role = (typeof ROLES)[number];
export const allows = (role: Role, needed: Role) => ROLES.indexOf(role) >= ROLES.indexOf(needed);

export interface User {
  id: string;
  name: string;
  role: Role;
  createdAt: string;
  disabled?: true;
  password: PasswordHash;
  /** The password was given by an administrator: to change at the first access, until then. */
  temporaryUntil?: string;
  /** The secret of the authenticator app, and the last code used. */
  totp?: { secret: string; lastStep: number };
  /** Changes with the password and the code: the sessions opened before end. */
  stamp: string;
  lastLoginAt?: string;
}

/** A user as the administrators see it: never the password and the secret. */
export interface UserSummary {
  id: string;
  name: string;
  role: Role;
  createdAt: string;
  lastLoginAt?: string;
  disabled?: true;
  /** Has not finished the first access yet. */
  pending?: true;
}

interface UsersFile {
  format: 'ncv-users';
  version: 1;
  users: User[];
}

const TEMPORARY_DAYS = 7;
export const MAX_USERS = 500;
const NAME = /^[a-z0-9](?:[a-z0-9._@-]{0,62}[a-z0-9])?$/;

export const userSummary = (user: User): UserSummary => ({
  id: user.id,
  name: user.name,
  role: user.role,
  createdAt: user.createdAt,
  ...(user.lastLoginAt ? { lastLoginAt: user.lastLoginAt } : {}),
  ...(user.disabled ? { disabled: true as const } : {}),
  ...(user.temporaryUntil || !user.totp ? { pending: true as const } : {}),
});

/** Names are written in lower case: "Mario" and "mario" are the same person. */
export function cleanUserName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!NAME.test(name)) throw new ArchiveError(400, 'invalid-user-name');
  return name;
}

export function cleanRole(value: unknown): Role {
  if (!(ROLES as readonly unknown[]).includes(value)) throw new ArchiveError(400, 'invalid-role');
  return value as Role;
}

export function cleanNewPassword(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length < MIN_PASSWORD || value.length > MAX_PASSWORD) {
    throw new ArchiveError(400, 'weak-password');
  }
  const lower = value.toLowerCase();
  if (lower.includes(name) || new Set(lower).size < 5) throw new ArchiveError(400, 'weak-password');
  return value;
}

export class Users {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly root: string) {}

  private get path() {
    return join(this.root, 'users.json');
  }

  async list(): Promise<User[]> {
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const file = JSON.parse(text) as UsersFile;
    if (file.format !== 'ncv-users' || !Array.isArray(file.users)) {
      throw new ArchiveError(500, 'damaged');
    }
    return file.users;
  }

  async byId(id: string): Promise<User | undefined> {
    return (await this.list()).find((u) => u.id === id);
  }

  async byName(name: string): Promise<User | undefined> {
    return (await this.list()).find((u) => u.name === name);
  }

  /** A new user with a password to give them, shown only now. */
  async add(nameValue: unknown, roleValue: unknown): Promise<{ user: User; password: string }> {
    const name = cleanUserName(nameValue);
    const role = cleanRole(roleValue);
    const password = temporaryPassword();
    const hash = await hashPassword(password);
    return this.change((users) => {
      if (users.some((u) => u.name === name)) throw new ArchiveError(409, 'user-exists');
      if (users.length >= MAX_USERS) throw new ArchiveError(413, 'too-many-users');
      const user: User = {
        id: randomUUID(),
        name,
        role,
        createdAt: new Date().toISOString(),
        password: hash,
        temporaryUntil: temporaryUntil(),
        stamp: randomUUID(),
      };
      users.push(user);
      return { user, password };
    });
  }

  /** A new password to give to the user, and a new first access: for who lost the phone too. */
  async reset(id: string): Promise<{ user: User; password: string }> {
    const password = temporaryPassword();
    const hash = await hashPassword(password);
    return this.update(id, (user) => {
      user.password = hash;
      user.temporaryUntil = temporaryUntil();
      delete user.totp;
      user.stamp = randomUUID();
      return { user, password };
    });
  }

  edit(id: string, changes: { role?: unknown; disabled?: unknown }): Promise<User> {
    const role = changes.role === undefined ? undefined : cleanRole(changes.role);
    const { disabled } = changes;
    if (disabled !== undefined && typeof disabled !== 'boolean') {
      throw new ArchiveError(400, 'bad-request');
    }
    return this.update(id, (user) => {
      if (role !== undefined) user.role = role;
      if (disabled === true) {
        user.disabled = true;
        user.stamp = randomUUID();
      } else if (disabled === false) delete user.disabled;
      return user;
    });
  }

  async remove(id: string): Promise<void> {
    await this.change((users) => {
      const at = users.findIndex((u) => u.id === id);
      if (at < 0) throw new ArchiveError(404, 'not-found');
      users.splice(at, 1);
    });
  }

  /** Changes a user; the change is not written when it throws. */
  update<T>(id: string, fn: (user: User) => T): Promise<T> {
    return this.change((users) => {
      const user = users.find((u) => u.id === id);
      if (!user) throw new ArchiveError(404, 'not-found');
      return fn(user);
    });
  }

  private change<T>(fn: (users: User[]) => T): Promise<T> {
    const run = async () => {
      const users = await this.list();
      const admins = users.some(activeAdmin);
      const result = fn(users);
      // There is always someone who can manage the users.
      if (admins && !users.some(activeAdmin)) throw new ArchiveError(409, 'last-admin');
      const file: UsersFile = { format: 'ncv-users', version: 1, users };
      await mkdir(this.root, { recursive: true });
      const temp = `${this.path}.${randomUUID()}.tmp`;
      await writeFile(temp, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
      await rename(temp, this.path);
      return result;
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }
}

const activeAdmin = (user: User) => user.role === 'admin' && !user.disabled;

const temporaryUntil = () =>
  new Date(Date.now() + TEMPORARY_DAYS * 24 * 60 * 60 * 1000).toISOString();
