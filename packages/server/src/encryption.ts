// Turning the encryption of the archive on and off, and opening it (#139). An archive that is
// there already is written again one file at a time, while it is used; if that stops halfway it
// goes on from there, once the archive is open again.

import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DOCUMENT_FILES, type Archive } from './archive.js';
import { newKeyring, openKeyring, withPassword, withRecovery } from './cipher.js';
import { ArchiveError } from './errors.js';
import { HISTORY_FILE } from './history.js';
import { CREDENTIALS_FILE } from './live/credentials.js';
import { cleanNewPassword } from './password.js';

export interface EncryptionInfo {
  state: 'off' | 'closed' | 'open' | 'encrypting' | 'decrypting';
  /** Of the key: a backup with the same one asks for no password. */
  id?: string;
  /** While the archive is being written again: files done, and all of them. */
  progress?: { done: number; total: number };
  /** It stopped halfway, for example because the disk is full: it can go on. */
  stopped?: true;
  /** The server opens it by itself at the start, with the password in a file. */
  fromFile?: true;
}

const text = (value: unknown) => (typeof value === 'string' && value.length <= 1000 ? value : '');

/** A folder that may be gone. */
const listing = async (path: string) => {
  try {
    return await readdir(path);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT') return [];
    throw error;
  }
};

export class Encryption {
  private work: Promise<void> | null = null;
  private progress = { done: 0, total: 0 };
  private stopped = false;
  private closing = false;
  /** The password in a file opened the archive. */
  private fromFile = false;
  /** Backups and restores in progress: the archive is not written again under them. */
  private users = 0;
  private locked = false;

  constructor(
    private readonly archive: Archive,
    private readonly onError: (error: unknown) => void = () => undefined,
  ) {}

  private get disk() {
    return this.archive.disk;
  }

  info(): EncryptionInfo {
    const { mode, ring, closed } = this.disk;
    if (mode === 'off' || !ring) return { state: 'off' };
    const converting = mode !== 'on';
    return {
      state: closed ? 'closed' : converting ? mode : 'open',
      id: ring.id,
      ...(converting && !closed ? { progress: { ...this.progress } } : {}),
      ...(converting && !closed && this.stopped ? { stopped: true as const } : {}),
      ...(this.fromFile ? { fromFile: true as const } : {}),
    };
  }

  /** The key, if the password or the recovery key is right. */
  private async keyWith(secret: unknown): Promise<{ key: Buffer; id: string }> {
    const { ring } = this.disk;
    if (!ring) throw new ArchiveError(409, 'not-encrypted');
    const key = await openKeyring(ring, text(secret));
    if (!key) throw new ArchiveError(400, 'wrong-password');
    return { key, id: ring.id };
  }

  /** Opens the archive after a start; what was left halfway goes on. */
  async open(secret: unknown, fromFile = false): Promise<void> {
    const { key } = await this.keyWith(secret);
    if (!this.disk.closed) return;
    this.disk.useKey(key);
    this.fromFile = fromFile;
    if (this.disk.mode !== 'on') this.convert();
  }

  /** Encrypts the archive; the recovery key is given only here. */
  async turnOn(password: unknown): Promise<{ recovery: string }> {
    const clean = cleanNewPassword(password);
    if (this.disk.mode !== 'off') throw new ArchiveError(409, 'already-encrypted');
    const { key, ring, recovery } = await newKeyring(clean);
    await this.alone(async () => {
      if (this.disk.mode !== 'off') throw new ArchiveError(409, 'already-encrypted');
      await this.disk.setState({ mode: 'encrypting', ring }, key);
    });
    this.convert();
    return { recovery };
  }

  /** Back to an archive that anyone who has the disk can read. */
  async turnOff(secret: unknown): Promise<void> {
    const { key, id } = await this.keyWith(secret);
    await this.alone(async () => {
      const { ring } = this.ringNow(id);
      await this.disk.setState({ mode: 'decrypting', ring }, key);
    });
    this.convert();
  }

  /** Only what closes the key changes: the backups made before keep their password. */
  async changePassword(secret: unknown, password: unknown): Promise<void> {
    const clean = cleanNewPassword(password);
    const { key, id } = await this.keyWith(secret);
    if (clean === secret) throw new ArchiveError(400, 'same-password');
    await this.alone(async () => {
      const { mode, ring } = this.ringNow(id);
      const closed = await withPassword(ring, key, clean);
      await this.disk.setState({ mode, ring: { ...ring, password: closed } });
    });
  }

  /** A new recovery key: the one before no longer opens this archive. */
  async newRecovery(secret: unknown): Promise<{ recovery: string }> {
    const { key, id } = await this.keyWith(secret);
    return this.alone(async () => {
      const { mode, ring } = this.ringNow(id);
      const { recovery, closed } = withRecovery(ring, key);
      await this.disk.setState({ mode, ring: { ...ring, recovery: closed } });
      return { recovery };
    });
  }

  /** After it stopped halfway. */
  resume(): void {
    if (this.disk.closed) throw new ArchiveError(423, 'archive-closed');
    if (this.disk.mode === 'encrypting' || this.disk.mode === 'decrypting') this.convert();
  }

  /** A backup or a restore: the archive is not written again until the end. */
  hold(): () => void {
    if (this.changing) throw new ArchiveError(409, 'archive-busy');
    this.users++;
    let held = true;
    return () => {
      if (held) this.users--;
      held = false;
    };
  }

  /** Waits for the work in progress (when the server stops: it goes on at the next start). */
  async close(): Promise<void> {
    this.closing = true;
    await this.work;
  }

  /** The end of the work in progress (tests). */
  async finished(): Promise<void> {
    await this.work;
  }

  private ringNow(id = this.disk.ring?.id) {
    const { mode, ring } = this.disk;
    if (mode === 'off' || !ring || ring.id !== id) throw new ArchiveError(409, 'not-encrypted');
    return { mode, ring };
  }

  /** The archive is being written again, or its key is. */
  private get changing(): boolean {
    const { mode } = this.disk;
    return this.locked || this.work !== null || mode === 'encrypting' || mode === 'decrypting';
  }

  /** A change of the state, one at a time and never during a backup. */
  private async alone<T>(fn: () => Promise<T>): Promise<T> {
    if (this.changing || this.users > 0) throw new ArchiveError(409, 'archive-busy');
    this.locked = true;
    try {
      return await fn();
    } finally {
      this.locked = false;
    }
  }

  private convert(): void {
    if (this.work) return;
    this.stopped = false;
    this.work = this.convertAll()
      .catch((error: unknown) => {
        this.stopped = true;
        this.onError(error);
      })
      .finally(() => {
        this.work = null;
      });
  }

  private async convertAll(): Promise<void> {
    const { disk, archive } = this;
    // What was being written in the old way when the state changed.
    await disk.settled();
    const folders = await archive.folders();
    const contents = new Map<string, string[]>();
    for (const id of folders) {
      contents.set(id, await listing(join(archive.clientDir(id), 'files')));
    }
    const others = [...DOCUMENT_FILES, CREDENTIALS_FILE, HISTORY_FILE, 'client.json'];
    const files = [...contents.values()].reduce((total, names) => total + names.length, 0);
    this.progress = { done: 0, total: files + folders.length * others.length + 1 };

    const root = join(archive.root, HISTORY_FILE);
    await disk.exclusive(root, () => disk.convertLines(root));
    this.progress.done++;
    for (const [id, names] of contents) {
      const dir = archive.clientDir(id);
      const sizes = await archive.get(id).then(
        (index) => new Map(index.files.map((f) => [f.id, f.size])),
        // Half-written or damaged: encrypted as it is.
        () => new Map<string, number>(),
      );
      for (const name of names) {
        if (this.closing) return;
        const path = join(dir, 'files', name);
        await archive.withLock(id, async () => {
          // Left by a sudden stop: nothing refers to it.
          if (name.endsWith('.tmp')) await rm(path, { force: true });
          else await disk.convert(path, sizes.get(name));
        });
        this.progress.done++;
      }
      for (const name of others) {
        if (this.closing) return;
        const path = join(dir, name);
        await archive.withLock(id, () =>
          disk.exclusive(path, () =>
            name === HISTORY_FILE ? disk.convertLines(path) : disk.convert(path),
          ),
        );
        this.progress.done++;
      }
      await archive.withLock(id, async () => {
        // The saved passwords are written outside the lock of the client.
        await disk.exclusive(join(dir, CREDENTIALS_FILE), async () => {
          for (const name of await listing(dir)) {
            if (name.endsWith('.tmp')) await rm(join(dir, name), { force: true });
          }
        });
      });
    }
    // Restores cut by a sudden stop: those in progress hold the archive.
    for (const name of await listing(archive.root)) {
      if (name.startsWith('restore-')) {
        await rm(join(archive.root, name), { recursive: true, force: true });
      }
    }
    // What was read in the old way before its turn.
    await disk.settled();
    const { mode, ring } = this.ringNow();
    await disk.setState(mode === 'encrypting' ? { mode: 'on', ring } : null);
    if (mode === 'decrypting') this.fromFile = false;
  }
}
