// The backup of the whole archive (#106): a .tar.gz with every client as it is on disk, written
// while it is sent. From the command line of the container it has the users too, with their
// passwords (hashed) and the secrets of their codes; the one downloaded from the app does not.
//
// With the encryption (#139) the backup has the files as they are on the disk, encrypted, and the
// key closed as in the archive: it is made also while the archive is closed, and is opened by the
// password, or by the recovery key, of when it was made.
//
// A restore only brings back what is missing: a client still in the archive is not touched, and
// nothing comes in that is not the same, byte for byte, as when it was saved.

import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
  type FileHandle,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import {
  ArchiveError,
  CLIENT_ID,
  DOCUMENT_FILES,
  type Archive,
  type ClientIndex,
} from './archive.js';
import {
  cleanKeyring,
  isSealed,
  openKeyring,
  SEAL_BYTES,
  SealError,
  unseal,
  type Keyring,
} from './cipher.js';
import { HISTORY_FILE } from './history.js';
import { readTarStream, TAR_END, TarError, tarHeader, tarPadding } from './tar.js';

export const BACKUP_FORMAT = 'ncv-backup';
const MANIFEST = 'backup.json';
const USERS = 'users.json';
/** Larger than any index or document: only the files of the clients can be larger. */
const MAX_SMALL_BYTES = 32 * 1024 * 1024;

export interface RestoreResult {
  /** Names of the clients brought back. */
  restored: string[];
  /** Clients of the backup that are still in the archive, left as they are. */
  kept: string[];
  /** Clients of the backup that are not whole, and were not brought back. */
  damaged: string[];
  /** The users came back too. */
  users: boolean;
}

export interface RestoreOptions {
  users: boolean;
  /**
   * The password or the recovery key of an encrypted backup, asked only when its key is not the
   * one of the archive.
   */
  secret?: () => Promise<string>;
}

function* small(name: string, bytes: Uint8Array, mtime = new Date()): Generator<Uint8Array> {
  yield tarHeader(name, bytes.length, mtime);
  yield bytes;
  yield tarPadding(bytes.length);
}

const readIf = (path: string) =>
  readFile(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });

async function* usersEntry(archive: Archive): AsyncGenerator<Uint8Array> {
  const users = await readIf(join(archive.root, USERS));
  if (users) yield* small(USERS, users);
}

/** An encrypted archive, with nothing opened. */
async function* sealedEntries(
  archive: Archive,
  ring: Keyring,
  withUsers: boolean,
): AsyncGenerator<Uint8Array> {
  const ids = await archive.folders();
  const manifest = {
    format: BACKUP_FORMAT,
    // The versions of the app without the encryption refuse it.
    version: 2,
    createdAt: new Date().toISOString(),
    clients: ids.map((id) => ({ id })),
    encryption: ring,
  };
  yield* small(MANIFEST, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));
  if (withUsers) yield* usersEntry(archive);
  for (const id of ids) {
    const dir = archive.clientDir(id);
    const sealed = async (path: string) => {
      const bytes = await readIf(path);
      // Nothing in the clear goes out in an encrypted backup.
      return bytes && isSealed(bytes) ? bytes : null;
    };
    // A file is written before the index that has it: when the index is still the same after the
    // files, they are all there. Those deleted meanwhile are only one file too many.
    const sent = new Set<string>();
    let index = await sealed(join(dir, 'client.json'));
    for (;;) {
      if (!index) break;
      for (const name of await readdir(join(dir, 'files')).catch(() => [])) {
        if (sent.has(name) || !UUID.test(name)) continue;
        const bytes = await sealed(join(dir, 'files', name));
        if (!bytes) continue;
        yield* small(`clients/${id}/files/${name}`, bytes);
        sent.add(name);
      }
      const after = await sealed(join(dir, 'client.json'));
      if (after?.equals(index)) break;
      index = after;
    }
    // Deleted while the backup was being made.
    if (!index) continue;
    for (const name of DOCUMENT_FILES) {
      const bytes = await sealed(join(dir, name));
      if (bytes) yield* small(`clients/${id}/${name}`, bytes);
    }
    const history = await readIf(join(dir, HISTORY_FILE));
    if (history) {
      const lines = history.toString('utf8').split('\n');
      const text = lines.filter((line) => line && !line.startsWith('{')).join('\n');
      yield* small(`clients/${id}/${HISTORY_FILE}`, Buffer.from(`${text}\n`));
    }
    yield* small(`clients/${id}/client.json`, index);
  }
  yield TAR_END;
}

async function* entries(archive: Archive, withUsers: boolean): AsyncGenerator<Uint8Array> {
  const clients = await archive.list();
  const manifest = {
    format: BACKUP_FORMAT,
    version: 1,
    createdAt: new Date().toISOString(),
    clients: clients.map(({ id, name, files }) => ({ id, name, files })),
  };
  yield* small(MANIFEST, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));
  if (withUsers) yield* usersEntry(archive);
  for (const { id } of clients) {
    // The index and what goes with it are read together; the files never change once saved.
    const snapshot = await archive.snapshot(id).catch((error: unknown) => {
      // Deleted while the backup was being made.
      if (error instanceof ArchiveError && error.status === 404) return null;
      throw error;
    });
    if (!snapshot) continue;
    const { index, others } = snapshot;
    const saved: ClientIndex['files'] = [];
    for (const record of index.files) {
      const path = join(archive.root, 'clients', id, 'files', record.id);
      const info = await stat(path).catch(() => null);
      // Deleted meanwhile: the index of the backup does not have it either.
      if (!info || info.size !== record.size) continue;
      yield tarHeader(`clients/${id}/files/${record.id}`, info.size, new Date(record.addedAt));
      yield* createReadStream(path) as AsyncIterable<Uint8Array>;
      yield tarPadding(info.size);
      saved.push(record);
    }
    for (const [name, bytes] of others) yield* small(`clients/${id}/${name}`, bytes);
    yield* small(
      `clients/${id}/client.json`,
      Buffer.from(`${JSON.stringify({ ...index, files: saved }, null, 2)}\n`),
    );
  }
  yield TAR_END;
}

/** The backup as a stream of bytes, ready to be written or sent. */
export function backup(archive: Archive, options: { users: boolean }): Readable {
  const { mode, ring } = archive.disk;
  // Some files are encrypted and some are not.
  if (mode !== 'off' && mode !== 'on') throw new ArchiveError(409, 'archive-busy');
  // What is encrypted does not get smaller.
  const gzip = createGzip({ level: ring ? 1 : 6 });
  const source = ring
    ? sealedEntries(archive, ring, options.users)
    : entries(archive, options.users);
  pipeline(Readable.from(source), gzip).catch((error: Error) => gzip.destroy(error));
  return gzip;
}

const UUID = new RegExp(`^${CLIENT_ID}$`);
const FILE = new RegExp(
  `^clients/(${CLIENT_ID})/(client\\.json|${[...DOCUMENT_FILES, HISTORY_FILE]
    .map((f) => f.replace('.', '\\.'))
    .join('|')}|files/${CLIENT_ID})$`,
);

export async function restore(
  archive: Archive,
  input: Readable,
  options: RestoreOptions,
): Promise<RestoreResult> {
  const { disk } = archive;
  const state = disk.mode;
  if (state !== 'off' && state !== 'on') throw new ArchiveError(409, 'archive-busy');
  const temp = join(archive.root, `restore-${randomUUID()}`);
  const result: RestoreResult = { restored: [], kept: [], damaged: [], users: false };
  const present = new Map((await archive.list()).map((c) => [c.id, c.name]));
  /** The clients of the backup; the names are in their indexes when it is encrypted. */
  const names = new Map<string, string | null>();
  /** The key of an encrypted backup. */
  let backupKey: Buffer | null = null;
  const broken = new Set<string>();
  /** Without its key: read to the end all the same, so that the answer gets to who sends it. */
  let refused: ArchiveError | null = null;
  const hashes = new Map<string, Map<string, { size: number; sha256: string }>>();
  let users: Buffer | null = null;
  let writing: FileHandle | null = null;
  try {
    await mkdir(temp, { recursive: true });
    const gunzip = createGunzip();
    let first = true;
    const reading = readTarStream(gunzip as AsyncIterable<Buffer>, async ({ name, size }) => {
      if (refused) return null;
      const at = FILE.exec(name);
      const content = at?.[2]?.startsWith('files/');
      const most = content ? archive.limits.maxFileBytes : MAX_SMALL_BYTES;
      if (size > most + (backupKey ? SEAL_BYTES : 0)) {
        throw new ArchiveError(413, 'too-large');
      }
      if (first !== (name === MANIFEST)) throw new TarError('not a backup');
      first = false;
      if (name === MANIFEST || name === USERS) {
        const parts: Buffer[] = [];
        return {
          write: async (bytes) => void parts.push(Buffer.from(bytes)),
          end: async () => {
            const bytes = Buffer.concat(parts);
            if (name === USERS) users = bytes;
            else {
              const { clients, ring } = readManifest(bytes);
              for (const c of clients) names.set(c.id, c.name);
              if (!ring) return;
              try {
                backupKey = await keyOf(archive, ring, options.secret);
              } catch (error) {
                if (!(error instanceof ArchiveError)) throw error;
                refused = error;
              }
            }
          },
        };
      }
      if (!at) throw new TarError('not a backup');
      const [, id, file] = at as unknown as [string, string, string];
      if (present.has(id)) return null;
      const path = join(temp, id, file);
      await mkdir(dirname(path), { recursive: true });
      const know = (size: number, sha256: string) => {
        const known = hashes.get(id) ?? new Map<string, { size: number; sha256: string }>();
        known.set(file, { size, sha256 });
        hashes.set(id, known);
      };
      const opened = backupKey;
      if (opened || disk.sealing) {
        // Never in the clear on the disk of an encrypted archive, not even for a moment.
        const parts: Buffer[] = [];
        return {
          write: async (bytes) => void parts.push(Buffer.from(bytes)),
          end: async () => {
            const raw = Buffer.concat(parts);
            if (file === HISTORY_FILE) {
              const lines = raw.toString('utf8').split('\n');
              const plain = opened ? unsealLines(opened, disk.place(path), lines) : lines;
              await writeFile(path, disk.encodeLines(path, plain.filter(Boolean)));
              return;
            }
            let plain: Buffer = raw;
            if (opened) {
              try {
                plain = unseal(opened, disk.place(path), raw);
              } catch (error) {
                if (!(error instanceof SealError)) throw error;
                broken.add(id);
                return;
              }
            }
            await disk.write(path, plain);
            know(plain.length, createHash('sha256').update(plain).digest('hex'));
          },
        };
      }
      const handle = (writing = await open(path, 'wx'));
      const hash = createHash('sha256');
      return {
        write: async (bytes) => {
          hash.update(bytes);
          await handle.write(bytes);
        },
        end: async () => {
          await handle.close();
          writing = null;
          know(size, hash.digest('hex'));
        },
      };
    });
    await Promise.all([pipeline(input, gunzip), reading]).catch((error: unknown) => {
      gunzip.destroy();
      if (error instanceof ArchiveError) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      // Out of disk and the like are not the fault of the file.
      if (code && !code.startsWith('Z_') && !code.startsWith('ERR_STREAM')) throw error;
      throw new ArchiveError(400, 'invalid-backup');
    });
    // Not even the manifest: only zeros.
    if (first) throw new ArchiveError(400, 'invalid-backup');
    if (refused) throw refused as ArchiveError;
    // Changed by the server while this was running from the command line.
    if (((await disk.readState())?.mode ?? 'off') !== state) {
      throw new ArchiveError(409, 'archive-busy');
    }
    for (const [id, known] of names) {
      const files = hashes.get(id);
      const there = present.get(id);
      if (there !== undefined) {
        result.kept.push(known ?? there);
        continue;
      }
      // Deleted while the backup was being made: it has no name to tell.
      if (known === null && !files && !broken.has(id)) continue;
      const name = known ?? (await nameIn(archive, join(temp, id))) ?? id;
      const whole =
        !broken.has(id) && (await archive.adopt(id, join(temp, id), files ?? new Map()));
      (whole ? result.restored : result.damaged).push(name);
    }
    if (options.users && users && !(await readIf(join(archive.root, USERS)))) {
      const path = join(temp, USERS);
      const handle = await open(path, 'wx', 0o600);
      await handle.write(users);
      await handle.close();
      await rename(path, join(archive.root, USERS));
      result.users = true;
    }
    return result;
  } finally {
    // A backup that was cut leaves its last file open.
    await (writing as FileHandle | null)?.close();
    await rm(temp, { recursive: true, force: true });
  }
}

/** A restore stopped halfway, a day ago or more: never one still running from the command line. */
export async function removeLeftovers(root: string): Promise<void> {
  for (const name of await readdir(root)) {
    if (!name.startsWith('restore-')) continue;
    const path = join(root, name);
    const info = await stat(path).catch(() => null);
    if (info && Date.now() - info.mtimeMs > 24 * 60 * 60 * 1000) {
      await rm(path, { recursive: true, force: true });
    }
  }
}

/** The key of an encrypted backup: the one of the archive, or with its password. */
async function keyOf(
  archive: Archive,
  ring: Keyring,
  secret: RestoreOptions['secret'],
): Promise<Buffer> {
  const { disk } = archive;
  if (disk.ring?.id === ring.id && disk.openKey) return disk.openKey;
  const text = await secret?.();
  if (!text) throw new ArchiveError(400, 'key-needed');
  const key = await openKeyring(ring, text);
  if (!key) throw new ArchiveError(400, 'wrong-password');
  return key;
}

function unsealLines(key: Buffer, place: string, lines: string[]): string[] {
  return lines.flatMap((line) => {
    try {
      return line ? [unseal(key, place, Buffer.from(line, 'base64')).toString('utf8')] : [];
    } catch (error) {
      if (error instanceof SealError) return [];
      throw error;
    }
  });
}

async function nameIn(archive: Archive, dir: string): Promise<string | null> {
  try {
    const index = JSON.parse(
      (await archive.disk.read(join(dir, 'client.json'))).toString('utf8'),
    ) as { name?: unknown };
    return typeof index.name === 'string' ? index.name : null;
  } catch {
    return null;
  }
}

interface Manifest {
  clients: { id: string; name: string | null }[];
  ring: Keyring | null;
}

function readManifest(bytes: Buffer): Manifest {
  try {
    const manifest = JSON.parse(bytes.toString('utf8')) as {
      format?: unknown;
      version?: unknown;
      clients?: { id: unknown; name?: unknown }[];
      encryption?: unknown;
    };
    const ring = manifest.version === 2 ? cleanKeyring(manifest.encryption) : null;
    if (manifest.format === BACKUP_FORMAT && (manifest.version === 1 || ring)) {
      return {
        clients: manifest.clients!.flatMap(({ id, name }): Manifest['clients'] => {
          if (typeof id !== 'string' || !UUID.test(id)) return [];
          if (ring) return [{ id, name: null }];
          return typeof name === 'string' ? [{ id, name }] : [];
        }),
        ring,
      };
    }
  } catch {
    // Not a manifest.
  }
  throw new ArchiveError(400, 'invalid-backup');
}
