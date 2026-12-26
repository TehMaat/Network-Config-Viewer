// The encryption of the archive with a password (#139), as the server tells it.

import { createPause } from '../session/pause';

export interface EncryptionInfo {
  /** "closed" after a start, until someone gives the password. */
  state: 'off' | 'closed' | 'open' | 'encrypting' | 'decrypting';
  /** Of the key: a backup with the same one asks for no password. */
  id?: string;
  progress?: { done: number; total: number };
  /** The writing of the archive stopped halfway: it can go on. */
  stopped?: true;
  /** The server opens it by itself, with the password in a file. */
  fromFile?: true;
}

/** The server can start again while someone works: the call waits for the archive to be open. */
const opening = createPause();
export const onArchiveClosed = opening.on;
export const openAgain = opening.wait;

const BLOCK = 512;

/**
 * The key of an encrypted backup, by its id, from its first bytes; null when it is not encrypted
 * or is not a backup: the server tells which. It saves sending a large file only to be asked for
 * its password.
 */
export async function backupKeyId(file: Blob): Promise<string | null> {
  try {
    const reader = file.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    let read = new Uint8Array();
    let size = Infinity;
    while (read.length < BLOCK + size) {
      const { done, value } = await reader.read();
      if (done) break;
      const joined = new Uint8Array(read.length + value.length);
      joined.set(read);
      joined.set(value, read.length);
      read = joined;
      if (size === Infinity && read.length >= BLOCK) {
        const text = (from: number, to: number) =>
          new TextDecoder().decode(read.subarray(from, to)).split('\0')[0]!;
        size = Number.parseInt(text(124, 136), 8);
        if (text(0, 100) !== 'backup.json' || !(size < 32 * 1024 * 1024)) return null;
      }
    }
    void reader.cancel().catch(() => undefined);
    const manifest = JSON.parse(new TextDecoder().decode(read.subarray(BLOCK, BLOCK + size))) as {
      encryption?: { id?: string };
    };
    return manifest.encryption?.id ?? null;
  } catch {
    return null;
  }
}
