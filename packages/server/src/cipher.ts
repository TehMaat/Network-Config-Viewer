// The encryption of the archive (#139). A random key encrypts what is on the disk (AES-256-GCM);
// the password and the recovery key only open that key, so changing the password does not write
// the archive again. The key in the clear is never written anywhere.

import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  randomUUID,
  type CipherGCM,
} from 'node:crypto';
import { COST, derive, LETTERS, randomGroups } from './password.js';

/** What an encrypted file starts with: "NCVSEAL1". */
const MAGIC = Buffer.from('NCVSEAL1');
const IV = 12;
const TAG = 16;
/** How many bytes an encrypted file has more than the original. */
export const SEAL_BYTES = MAGIC.length + IV + TAG;

/** Something encrypted that was changed, moved, or closed with another key. */
export class SealError extends Error {}

export const isSealed = (bytes: Uint8Array) =>
  bytes.length >= SEAL_BYTES && MAGIC.equals(bytes.subarray(0, MAGIC.length));

const end = (cipher: CipherGCM, bytes: Uint8Array) =>
  Buffer.concat([cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);

/** Encrypts bytes for one place of the archive: anywhere else they do not open. */
export function seal(key: Buffer, place: string, bytes: Uint8Array): Buffer {
  const iv = randomBytes(IV);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG });
  cipher.setAAD(Buffer.from(place));
  return Buffer.concat([MAGIC, iv, end(cipher, bytes)]);
}

export function unseal(key: Buffer, place: string, sealed: Uint8Array): Buffer {
  if (!isSealed(sealed)) throw new SealError('not encrypted');
  const iv = sealed.subarray(MAGIC.length, MAGIC.length + IV);
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG });
  decipher.setAAD(Buffer.from(place));
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG));
  try {
    const data = sealed.subarray(MAGIC.length + IV, sealed.length - TAG);
    return Buffer.concat([decipher.update(data), decipher.final()]);
  } catch {
    throw new SealError('damaged');
  }
}

/** The key of the archive as it is written: closed with the password, and with the recovery key. */
export interface Keyring {
  /** Of the key: a backup with the same one opens without asking for anything. */
  id: string;
  password: { salt: string; n: number; r: number; p: number; key: string };
  recovery: { salt: string; key: string };
}

const RECOVERY_GROUPS = 8;
const RECOVERY = new RegExp(`^[${LETTERS}]{${RECOVERY_GROUPS * 5}}$`);
/** As it is copied by hand: capitals, spaces and dashes do not matter. */
const plainRecovery = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

const place = (id: string, what: 'password' | 'recovery') => `key/${id}/${what}`;
const fromRecovery = (text: string, salt: Buffer) =>
  // It is random already: it needs no slow function.
  Buffer.from(hkdfSync('sha256', plainRecovery(text), salt, 'ncv-recovery', 32));

export async function withPassword(
  { id }: Pick<Keyring, 'id'>,
  key: Buffer,
  password: string,
): Promise<Keyring['password']> {
  const salt = randomBytes(16);
  const wrap = await derive(password, salt, COST);
  const sealed = seal(wrap, place(id, 'password'), key).toString('base64');
  return { salt: salt.toString('base64'), ...COST, key: sealed };
}

/** A new recovery key, to be shown once: only what it closes is kept. */
export function withRecovery({ id }: Pick<Keyring, 'id'>, key: Buffer) {
  const recovery = randomGroups(RECOVERY_GROUPS);
  const salt = randomBytes(16);
  const sealed = seal(fromRecovery(recovery, salt), place(id, 'recovery'), key).toString('base64');
  return { recovery, closed: { salt: salt.toString('base64'), key: sealed } };
}

export async function newKeyring(password: string) {
  const key = randomBytes(32);
  const id = randomUUID();
  const { recovery, closed } = withRecovery({ id }, key);
  const ring: Keyring = {
    id,
    password: await withPassword({ id }, key, password),
    recovery: closed,
  };
  return { key, ring, recovery };
}

/** The key of the archive, with the password or with the recovery key; null when it is neither. */
export async function openKeyring(ring: Keyring, secret: string): Promise<Buffer | null> {
  const open = (wrap: Buffer, what: 'password' | 'recovery') => {
    try {
      return unseal(wrap, place(ring.id, what), Buffer.from(ring[what].key, 'base64'));
    } catch (error) {
      if (error instanceof SealError) return null;
      throw error;
    }
  };
  if (RECOVERY.test(plainRecovery(secret))) {
    const key = open(fromRecovery(secret, Buffer.from(ring.recovery.salt, 'base64')), 'recovery');
    if (key) return key;
  }
  const { salt, n, r, p } = ring.password;
  return open(await derive(secret, Buffer.from(salt, 'base64'), { n, r, p }), 'password');
}

/** A keyring read from the disk or from a backup, or null: its costs cannot ask for any memory. */
export function cleanKeyring(value: unknown): Keyring | null {
  const ring = value as Partial<Keyring> | null | undefined;
  const text = (v: unknown): v is string =>
    typeof v === 'string' && v.length <= 200 && /^[A-Za-z0-9+/]+=*$/.test(v);
  const { password, recovery, id } = ring ?? {};
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id) || !password || !recovery) return null;
  const { n, r, p } = password;
  const cost =
    [n, r, p].every(Number.isSafeInteger) &&
    n >= 1024 &&
    n <= 2 ** 18 &&
    (n & (n - 1)) === 0 &&
    r === 8 &&
    p >= 1 &&
    p <= 4;
  if (!cost || ![password.salt, password.key, recovery.salt, recovery.key].every(text)) return null;
  return {
    id,
    password: { salt: password.salt, n, r, p, key: password.key },
    recovery: { salt: recovery.salt, key: recovery.key },
  };
}
