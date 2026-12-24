// The backup of the whole archive (#106): a .tar.gz with every client as it is on disk, written
// while it is sent. From the command line of the container it has the users too, with their
// passwords (hashed) and the secrets of their codes; the one downloaded from the app does not.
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

async function* entries(archive: Archive, withUsers: boolean): AsyncGenerator<Uint8Array> {
  const clients = await archive.list();
  const manifest = {
    format: BACKUP_FORMAT,
    version: 1,
    createdAt: new Date().toISOString(),
    clients: clients.map(({ id, name, files }) => ({ id, name, files })),
  };
  yield* small(MANIFEST, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));
  if (withUsers) {
    const users = await readIf(join(archive.root, USERS));
    if (users) yield* small(USERS, users);
  }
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
  const gzip = createGzip({ level: 6 });
  pipeline(Readable.from(entries(archive, options.users)), gzip).catch((error: Error) =>
    gzip.destroy(error),
  );
  return gzip;
}

const FILE = new RegExp(
  `^clients/(${CLIENT_ID})/(client\\.json|${[...DOCUMENT_FILES, HISTORY_FILE]
    .map((f) => f.replace('.', '\\.'))
    .join('|')}|files/${CLIENT_ID})$`,
);

export async function restore(
  archive: Archive,
  input: Readable,
  options: { users: boolean },
): Promise<RestoreResult> {
  const temp = join(archive.root, `restore-${randomUUID()}`);
  const result: RestoreResult = { restored: [], kept: [], damaged: [], users: false };
  const present = new Set((await archive.list()).map((c) => c.id));
  const names = new Map<string, string>();
  const hashes = new Map<string, Map<string, { size: number; sha256: string }>>();
  let users: Buffer | null = null;
  let writing: FileHandle | null = null;
  try {
    await mkdir(temp, { recursive: true });
    const gunzip = createGunzip();
    let first = true;
    const reading = readTarStream(gunzip as AsyncIterable<Buffer>, async ({ name, size }) => {
      const at = FILE.exec(name);
      const content = at?.[2]?.startsWith('files/');
      if (size > (content ? archive.limits.maxFileBytes : MAX_SMALL_BYTES)) {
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
            else for (const c of readManifest(bytes)) names.set(c.id, c.name);
          },
        };
      }
      if (!at) throw new TarError('not a backup');
      const [, id, file] = at as unknown as [string, string, string];
      if (present.has(id)) return null;
      const path = join(temp, id, file);
      await mkdir(dirname(path), { recursive: true });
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
          const known = hashes.get(id) ?? new Map<string, { size: number; sha256: string }>();
          known.set(file, { size, sha256: hash.digest('hex') });
          hashes.set(id, known);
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
    for (const [id, name] of names) {
      if (present.has(id)) result.kept.push(name);
      else if (await archive.adopt(id, join(temp, id), hashes.get(id) ?? new Map())) {
        result.restored.push(name);
      } else result.damaged.push(name);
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

function readManifest(bytes: Buffer): { id: string; name: string }[] {
  try {
    const manifest = JSON.parse(bytes.toString('utf8')) as {
      format?: unknown;
      version?: unknown;
      clients?: { id: unknown; name: unknown }[];
    };
    if (manifest.format === BACKUP_FORMAT && manifest.version === 1) {
      const id = new RegExp(`^${CLIENT_ID}$`);
      return manifest.clients!.flatMap((c) =>
        typeof c.id === 'string' && id.test(c.id) && typeof c.name === 'string'
          ? [{ id: c.id, name: c.name }]
          : [],
      );
    }
  } catch {
    // Not a manifest.
  }
  throw new ArchiveError(400, 'invalid-backup');
}
