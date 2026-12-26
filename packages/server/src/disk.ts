// How the archive is read and written on the disk: as it is, or encrypted (#139). Everything
// that belongs to a client goes through here, and nobody else has to know which of the two.
//
//   <data>/encryption.json   only with the encryption: the key of the archive, closed with the
//                            password and with the recovery key
//
// While an archive is being encrypted, or decrypted, it has files of both kinds: what is new is
// written in the new way, and what is there is read as it is.

import { randomUUID } from 'node:crypto';
import { appendFile, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { cleanKeyring, isSealed, seal, SealError, unseal, type Keyring } from './cipher.js';
import { ArchiveError } from './errors.js';

/** "encrypting" and "decrypting" are written before the first file is touched. */
export type Mode = 'off' | 'encrypting' | 'on' | 'decrypting';
const STATE_FILE = 'encryption.json';
/** Only for the user of the app. */
const SECRET = 0o600;
const permissions = async (path: string) => (await stat(path)).mode & 0o777;

export interface EncryptionState {
  mode: Exclude<Mode, 'off'>;
  ring: Keyring;
}

export class Disk {
  private state: EncryptionState | null = null;
  private key: Buffer | null = null;
  private readonly queues = new Map<string, Promise<unknown>>();
  /** Reads and writes in progress. */
  private readonly running = new Set<Promise<unknown>>();

  constructor(readonly root: string) {}

  get mode(): Mode {
    return this.state?.mode ?? 'off';
  }
  get ring(): Keyring | null {
    return this.state?.ring ?? null;
  }
  /** Encrypted, and nobody has given the password since the start. */
  get closed(): boolean {
    return this.state !== null && this.key === null;
  }
  /** The key of the archive, while it is open. */
  get openKey(): Buffer | null {
    return this.key;
  }

  /** What is written on the disk, also by another process. */
  async readState(): Promise<EncryptionState | null> {
    let text: string;
    try {
      text = await readFile(join(this.root, STATE_FILE), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    let file: { format?: unknown; version?: unknown; state?: unknown; ring?: unknown } = {};
    try {
      file = JSON.parse(text) as typeof file;
    } catch {
      // Not JSON: refused below.
    }
    const ring = cleanKeyring(file.ring);
    const mode = file.state;
    if (
      file.format !== 'ncv-encryption' ||
      file.version !== 1 ||
      !ring ||
      (mode !== 'encrypting' && mode !== 'on' && mode !== 'decrypting')
    ) {
      // Never as if there were no encryption: the clients would look gone.
      throw new Error(`${STATE_FILE} is damaged: put it back from a copy of the data.`);
    }
    return { mode, ring };
  }

  async load(): Promise<void> {
    this.state = await this.readState();
  }

  useKey(key: Buffer): void {
    this.key = key;
  }

  /** On the disk for good before anything depends on it: without it nothing opens again. */
  async setState(state: EncryptionState | null, key = this.key): Promise<void> {
    const path = join(this.root, STATE_FILE);
    if (state) {
      const { mode, ring } = state;
      const file = { format: 'ncv-encryption', version: 1, state: mode, ring };
      await this.replace(path, Buffer.from(`${JSON.stringify(file, null, 2)}\n`), true, SECRET);
    } else await rm(path, { force: true });
    const folder = await open(this.root, 'r');
    try {
      await folder.sync();
    } finally {
      await folder.close();
    }
    this.state = state;
    this.key = state ? key : null;
  }

  /** Where something is, for its encryption: a client being restored is already in its place. */
  place(path: string): string {
    const inside = relative(this.root, path).split(sep).join('/');
    return inside.replace(/^restore-[^/]+\//, 'clients/');
  }

  private needKey(): Buffer {
    if (!this.key) throw new ArchiveError(423, 'archive-closed');
    return this.key;
  }

  /** New content is encrypted. */
  get sealing(): boolean {
    return this.mode === 'on' || this.mode === 'encrypting';
  }

  /**
   * The original bytes of what was read from a path. With its size, a file that only looks
   * encrypted is told from one that is, while the archive has both.
   */
  decode(path: string, bytes: Buffer, size?: number): Buffer {
    if (this.mode === 'off') return bytes;
    const key = this.needKey();
    if (this.mode !== 'on' && (!isSealed(bytes) || bytes.length === size)) return bytes;
    try {
      return unseal(key, this.place(path), bytes);
    } catch (error) {
      if (error instanceof SealError) throw new ArchiveError(500, 'damaged');
      throw error;
    }
  }

  private encode(path: string, bytes: Uint8Array): Uint8Array {
    return this.sealing ? seal(this.needKey(), this.place(path), bytes) : bytes;
  }

  read(path: string, size?: number): Promise<Buffer> {
    return this.track(
      (async () => {
        if (this.mode !== 'off') this.needKey();
        return this.decode(path, await readFile(path), size);
      })(),
    );
  }

  /** The bytes, or null when there is no such file. */
  async readIf(path: string): Promise<Buffer | null> {
    try {
      return await this.read(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  /** Written next to its place and then renamed: a file is never seen half-written. */
  write(path: string, bytes: Uint8Array, options: { secret?: boolean } = {}): Promise<void> {
    return this.track(
      this.replace(path, this.encode(path, bytes), false, options.secret ? SECRET : undefined),
    );
  }

  private async replace(path: string, bytes: Uint8Array, sync: boolean, mode = 0o666) {
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, bytes, { flush: sync, mode });
      await rename(temp, path);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  /** Lines of text added at the end of a file; each one is encrypted on its own. */
  async appendLine(path: string, line: string): Promise<void> {
    await this.track(appendFile(path, `${this.encodeLine(path, line)}\n`));
  }

  private encodeLine(path: string, line: string): string {
    return this.sealing
      ? seal(this.needKey(), this.place(path), Buffer.from(line)).toString('base64')
      : line;
  }

  /** The lines as they were written, without those that were cut or changed. */
  decodeLines(path: string, text: string): string[] {
    return text.split('\n').flatMap((line) => {
      if (!line) return [];
      // JSON never looks like base64.
      if (line.startsWith('{')) return this.mode === 'on' ? [] : [line];
      if (this.mode === 'off') return [];
      try {
        const sealed = Buffer.from(line, 'base64');
        return [unseal(this.needKey(), this.place(path), sealed).toString('utf8')];
      } catch (error) {
        if (error instanceof SealError) return [];
        throw error;
      }
    });
  }

  readLines(path: string): Promise<string[]> {
    const read = async () => {
      if (this.mode !== 'off') this.needKey();
      try {
        return this.decodeLines(path, await readFile(path, 'utf8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
    };
    return this.track(read());
  }

  encodeLines(path: string, lines: string[]): Buffer {
    return Buffer.from(lines.map((line) => `${this.encodeLine(path, line)}\n`).join(''));
  }

  /**
   * Writes a file again in the way of now, if it is still in the other one: true when it did.
   * What is damaged stays as it is.
   */
  async convert(path: string, size?: number): Promise<boolean> {
    let bytes: Buffer;
    try {
      bytes = await readFile(path);
    } catch (error) {
      // Deleted meanwhile.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    const sealed = isSealed(bytes) && bytes.length !== size;
    if (sealed === this.sealing) return false;
    let plain: Buffer;
    try {
      plain = this.decode(path, bytes, size);
    } catch (error) {
      if (error instanceof ArchiveError && error.code === 'damaged') return false;
      throw error;
    }
    await this.replace(path, this.encode(path, plain), true, await permissions(path));
    return true;
  }

  async convertLines(path: string): Promise<boolean> {
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    if (text.split('\n').every((line) => !line || line.startsWith('{') !== this.sealing)) {
      return false;
    }
    const lines = this.encodeLines(path, this.decodeLines(path, text));
    await this.replace(path, lines, true, await permissions(path));
    return true;
  }

  /** One at a time on the same file. */
  exclusive<T>(path: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(path) ?? Promise.resolve()).then(fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(path, tail);
    void tail.then(() => {
      if (this.queues.get(path) === tail) this.queues.delete(path);
    });
    return run;
  }

  private track<T>(work: Promise<T>): Promise<T> {
    const done = work.then(
      () => undefined,
      () => undefined,
    );
    this.running.add(done);
    void done.then(() => this.running.delete(done));
    return work;
  }

  /** What was being read or written, perhaps in the old way, is over. */
  async settled(): Promise<void> {
    await Promise.all([...this.running]);
  }
}
