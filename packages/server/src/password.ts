// Passwords of the users (#104): kept only as scrypt hashes, with the parameters next to the
// hash so that they can grow without touching the users.

import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';

export interface PasswordHash {
  salt: string;
  hash: string;
  n: number;
  r: number;
  p: number;
}

// One of the settings recommended by OWASP: 64 MB for every check.
const COST = { n: 2 ** 16, r: 8, p: 2 };
const LENGTH = 32;
export const MIN_PASSWORD = 12;
export const MAX_PASSWORD = 200;

/** One at a time: many checks together would use all the memory of the server. */
let queue: Promise<unknown> = Promise.resolve();

function derive(password: string, salt: Buffer, cost: typeof COST): Promise<Buffer> {
  const run = () =>
    new Promise<Buffer>((resolve, reject) => {
      scrypt(
        // The same password typed on another keyboard can have other bytes for the same letters.
        password.normalize('NFKC'),
        salt,
        LENGTH,
        { N: cost.n, r: cost.r, p: cost.p, maxmem: 256 * cost.n * cost.r },
        (error, key) => (error ? reject(error) : resolve(key)),
      );
    });
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
}

export async function hashPassword(password: string, cost = COST): Promise<PasswordHash> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, cost);
  return { salt: salt.toString('base64'), hash: key.toString('base64'), ...cost };
}

const NOBODY: PasswordHash = {
  salt: Buffer.alloc(16).toString('base64'),
  hash: Buffer.alloc(LENGTH).toString('base64'),
  ...COST,
};

/** Without a user the time is the same: the answer does not say which names exist. */
export async function checkPassword(
  password: string,
  stored: PasswordHash | undefined,
): Promise<boolean> {
  const { salt, hash, n, r, p } = stored ?? NOBODY;
  const key = await derive(password, Buffer.from(salt, 'base64'), { n, r, p });
  const expected = Buffer.from(hash, 'base64');
  return key.length === expected.length && timingSafeEqual(key, expected) && stored !== undefined;
}

// Without the letters and digits that look alike.
const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';

/** A password to give to a user, who changes it at the first access: "k3vm-…", 99 bits. */
export function temporaryPassword(): string {
  const group = () => Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
  return Array.from({ length: 4 }, group).join('-');
}
