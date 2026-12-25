// Archive of the clients on disk: one folder per client, with the original files exactly as
// they were loaded and an index in JSON that can also be read by hand.
//
//   <data>/clients/<client id>/client.json
//   <data>/clients/<client id>/files/<file id>
//   <data>/clients/<client id>/map.json        the map changed by hand, when there is one
//   <data>/clients/<client id>/rack.json       the racks of the client, when there are some
//   <data>/clients/<client id>/migration.json  the choices of the conversions
//   <data>/clients/<client id>/devices.json    the devices read over SSH, without passwords
//   <data>/clients/<client id>/credentials.json their passwords, encrypted, for who saves them
//   <data>/clients/<client id>/history.jsonl   who changed what, on a server for a team
//
// With the encryption (#139) the same files, encrypted: see disk.ts.
//
// File names on disk are chosen here, never by who uploads: the names and paths given by the
// user are kept only in the index, so no file can end up outside the archive.

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import { Disk } from './disk.js';
import { ArchiveError } from './errors.js';
import { cleanMap, EMPTY_MAP, type MapFile } from './map.js';
import { HISTORY_FILE } from './history.js';
import { cleanDevices, DEVICES_FORMAT, type DeviceFile } from './live/devices.js';
import { cleanMigration, EMPTY_MIGRATION, type MigrationFile } from './migration.js';
import { cleanRacks, EMPTY_RACKS, type RackFile } from './rack.js';

/**
 * The files written by hand next to the index of a client: the map changed by hand (#15, part
 * 3), the racks (#31), the choices of the conversions to FortiGate (#69) and the devices to read
 * over SSH (#108). Each is checked field by field when written and when imported, and goes in
 * the exported client with its size and sha256.
 */
const DOCUMENTS = {
  map: { file: 'map.json', clean: cleanMap, empty: EMPTY_MAP, error: 'invalid-map' },
  rack: { file: 'rack.json', clean: cleanRacks, empty: EMPTY_RACKS, error: 'invalid-rack' },
  migration: {
    file: 'migration.json',
    clean: cleanMigration,
    empty: EMPTY_MIGRATION,
    error: 'invalid-migration',
  },
  device: {
    file: 'devices.json',
    clean: cleanDevices,
    empty: { format: DEVICES_FORMAT, version: 1 } satisfies DeviceFile as DeviceFile,
    error: 'invalid-devices',
  },
} as const;
export type DocumentKind = keyof typeof DOCUMENTS;
export const DOCUMENT_KINDS = Object.keys(DOCUMENTS) as DocumentKind[];
export const DOCUMENT_FILES = Object.values(DOCUMENTS).map((d) => d.file);
export type DocumentOf<K extends DocumentKind> = K extends 'map'
  ? MapFile
  : K extends 'rack'
    ? RackFile
    : K extends 'migration'
      ? MigrationFile
      : DeviceFile;

/** Corrections of the recognition typed by the user, as the app sends them. */
export type Overrides = Partial<Record<(typeof OVERRIDE_KEYS)[number], string>>;

export interface FileRecord {
  id: string;
  /** Where the file was: ["backup.zip", "sede/fgt.conf"], or just ["fgt.conf"]. */
  path: string[];
  size: number;
  sha256: string;
  addedAt: string;
  /** Date of the file on the user's computer, when the browser gave it. */
  modifiedAt?: string;
  overrides: Overrides;
  /** When the user chose this file as the current configuration of its device. */
  pinnedAt?: string;
  /**
   * A configuration made by the app (#69), a proposal: never the current one of its device
   * unless the user chooses it.
   */
  proposed?: true;
  /** The device it was read from over SSH (#108), by its id in devices.json. */
  device?: string;
}

export interface ClientIndex {
  format: 'ncv-client';
  version: 1;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  /**
   * On a server for a team (#104), the only users who see the client besides the administrators;
   * without it, everyone does. It belongs to this archive: it is not exported.
   */
  access?: string[];
  files: FileRecord[];
}

export interface ClientSummary {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  files: number;
  size: number;
  /** Only some users see it. */
  restricted?: true;
}

export interface ArchiveLimits {
  /** Largest single file, as in the reading of the app. */
  maxFileBytes: number;
  /** Files in a client, as the entries of the archives read by the app. */
  maxFiles: number;
  /** Total bytes of the files of a client imported from a zip file. */
  maxImportBytes: number;
}

export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
  maxFileBytes: 256 * 1024 * 1024,
  maxFiles: 10_000,
  maxImportBytes: 1024 * 1024 * 1024,
};

/** Format of the zip file of an exported client. */
export const EXPORT_FORMAT = 'ncv-client-export';

export { ArchiveError };

const OVERRIDE_KEYS = ['kind', 'os', 'version', 'model', 'hostname'] as const;
export const CLIENT_ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ID = new RegExp(`^${CLIENT_ID}$`);
// Control characters have no place in names, paths and corrections.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

const now = () => new Date().toISOString();
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** The version of a document (#106): another one means that someone has changed it. */
export const NO_DOCUMENT = 'none';
const tagOf = (bytes: Uint8Array | null) => (bytes ? sha256(bytes).slice(0, 32) : NO_DOCUMENT);

/** A document with its version. */
export interface Tagged<T> {
  doc: T;
  tag: string;
}

function assertId(id: string): void {
  if (!ID.test(id)) throw new ArchiveError(404, 'not-found');
}

function cleanText(value: unknown, max: number, code: string): string {
  if (typeof value !== 'string') throw new ArchiveError(400, code);
  const text = value.trim();
  if (text.length === 0 || text.length > max || CONTROL.test(text)) {
    throw new ArchiveError(400, code);
  }
  return text;
}

export const cleanName = (value: unknown) => cleanText(value, 100, 'invalid-name');

export function cleanPath(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 16) {
    throw new ArchiveError(400, 'invalid-path');
  }
  return value.map((part) => cleanText(part, 1000, 'invalid-path'));
}

export function cleanOverrides(value: unknown): Overrides {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ArchiveError(400, 'invalid-overrides');
  }
  const out: Overrides = {};
  for (const [key, item] of Object.entries(value)) {
    if (!(OVERRIDE_KEYS as readonly string[]).includes(key)) {
      throw new ArchiveError(400, 'invalid-overrides');
    }
    // An empty string is a correction too: it clears a recognised value.
    if (typeof item !== 'string' || item.length > 200 || CONTROL.test(item)) {
      throw new ArchiveError(400, 'invalid-overrides');
    }
    out[key as keyof Overrides] = item;
  }
  return out;
}

function cleanDate(value: unknown, code: string): string {
  if (typeof value !== 'string' || value.length > 40 || Number.isNaN(Date.parse(value))) {
    throw new ArchiveError(400, code);
  }
  return new Date(value).toISOString();
}

function cleanAccess(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 500 ||
    !value.every((id): id is string => typeof id === 'string' && ID.test(id))
  ) {
    throw new ArchiveError(400, 'invalid-access');
  }
  return [...new Set(value)];
}

function parseDocument<K extends DocumentKind>(kind: K, bytes: Uint8Array | null): DocumentOf<K> {
  if (!bytes) return { ...DOCUMENTS[kind].empty } as DocumentOf<K>;
  try {
    return JSON.parse(strFromU8(bytes)) as DocumentOf<K>;
  } catch {
    throw new ArchiveError(500, 'damaged');
  }
}

const summary = (index: ClientIndex): ClientSummary => ({
  id: index.id,
  name: index.name,
  createdAt: index.createdAt,
  updatedAt: index.updatedAt,
  files: index.files.length,
  size: index.files.reduce((total, f) => total + f.size, 0),
  ...(index.access ? { restricted: true as const } : {}),
});

/** A short, safe name for a file inside the exported zip. */
function entryName(n: number, path: string[]): string {
  const last = path[path.length - 1]!.split(/[\\/]/).pop() ?? 'file';
  const safe = last.replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 100) || 'file';
  return `files/${String(n).padStart(4, '0')}-${safe}`;
}

export class Archive {
  private readonly queues = new Map<string, Promise<unknown>>();
  readonly disk: Disk;

  constructor(
    readonly root: string,
    readonly limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS,
  ) {
    this.disk = new Disk(root);
  }

  private get clientsDir() {
    return join(this.root, 'clients');
  }

  clientDir(id: string) {
    assertId(id);
    return join(this.clientsDir, id);
  }

  async init(): Promise<void> {
    await mkdir(this.clientsDir, { recursive: true });
    await this.disk.load();
  }

  /** The folders of the clients, also of those that cannot be read. */
  async folders(): Promise<string[]> {
    const entries = await readdir(this.clientsDir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory() && ID.test(e.name)).map((e) => e.name);
  }

  /** All the clients that can be seen, by name. A folder without a valid index is not a client. */
  async list(visible: (index: ClientIndex) => boolean = () => true): Promise<ClientSummary[]> {
    const out: ClientSummary[] = [];
    for (const id of await this.folders()) {
      try {
        const index = await this.readIndex(id);
        if (visible(index)) out.push(summary(index));
      } catch (error) {
        if (error instanceof ArchiveError && error.status === 423) throw error;
        // Half-written or damaged: left alone, not shown.
      }
    }
    return out.sort(
      (a, b) => a.name.localeCompare(b.name) || a.createdAt.localeCompare(b.createdAt),
    );
  }

  async create(name: unknown): Promise<ClientSummary> {
    const index: ClientIndex = {
      format: 'ncv-client',
      version: 1,
      id: randomUUID(),
      name: cleanName(name),
      createdAt: now(),
      updatedAt: now(),
      files: [],
    };
    await mkdir(join(this.clientDir(index.id), 'files'), { recursive: true });
    await this.writeIndex(index);
    return summary(index);
  }

  get(id: string): Promise<ClientIndex> {
    return this.readIndex(id);
  }

  rename(id: string, name: unknown): Promise<ClientSummary> {
    const clean = cleanName(name);
    return this.change(id, (index) => {
      index.name = clean;
      return summary(index);
    });
  }

  /** Who sees the client: some users, or everyone with null (#104). */
  setAccess(id: string, value: unknown): Promise<ClientSummary> {
    const users = value === null ? null : cleanAccess(value);
    return this.change(id, (index) => {
      if (users) index.access = users;
      else delete index.access;
      return summary(index);
    });
  }

  async remove(id: string): Promise<void> {
    await this.withLock(id, async () => {
      await this.readIndex(id);
      await rm(this.clientDir(id), { recursive: true, force: true });
    });
  }

  /**
   * Saves a file exactly as it is. A file already in the client, byte for byte, is not
   * saved twice: the existing one is returned.
   */
  async addFile(
    id: string,
    bytes: Uint8Array,
    path: unknown,
    modifiedAt?: unknown,
    device?: string,
  ): Promise<{ record: FileRecord; duplicate: boolean }> {
    const cleanedPath = cleanPath(path);
    const modified = modifiedAt === undefined ? undefined : cleanDate(modifiedAt, 'invalid-date');
    if (bytes.length > this.limits.maxFileBytes) throw new ArchiveError(413, 'too-large');
    const hash = sha256(bytes);
    return this.withLock(id, async () => {
      const index = await this.readIndex(id);
      const existing = index.files.find((f) => f.sha256 === hash && f.size === bytes.length);
      if (existing) return { record: existing, duplicate: true };
      if (index.files.length >= this.limits.maxFiles) throw new ArchiveError(413, 'too-many-files');
      const record: FileRecord = {
        id: randomUUID(),
        path: cleanedPath,
        size: bytes.length,
        sha256: hash,
        addedAt: now(),
        ...(modified ? { modifiedAt: modified } : {}),
        overrides: {},
        ...(device ? { device } : {}),
      };
      await this.disk.write(join(this.clientDir(id), 'files', record.id), bytes);
      index.files.push(record);
      index.updatedAt = now();
      await this.writeIndex(index);
      return { record, duplicate: false };
    });
  }

  /** The original bytes of a file. */
  async readFileBytes(id: string, fileId: string): Promise<Uint8Array> {
    assertId(fileId);
    const index = await this.readIndex(id);
    const record = index.files.find((f) => f.id === fileId);
    if (!record) throw new ArchiveError(404, 'not-found');
    return new Uint8Array(await this.readContent(id, record));
  }

  private readContent(id: string, record: FileRecord): Promise<Buffer> {
    return this.disk.read(join(this.clientDir(id), 'files', record.id), record.size);
  }

  /** Corrections of a file: recognition, and the choice of the current configuration. */
  updateFile(
    id: string,
    fileId: string,
    changes: { overrides?: unknown; pinnedAt?: unknown; proposed?: unknown },
  ): Promise<FileRecord> {
    assertId(fileId);
    const overrides =
      changes.overrides === undefined ? undefined : cleanOverrides(changes.overrides);
    const pinnedAt =
      changes.pinnedAt === undefined || changes.pinnedAt === null
        ? changes.pinnedAt
        : cleanDate(changes.pinnedAt, 'invalid-date');
    const proposed = changes.proposed;
    if (proposed !== undefined && proposed !== true && proposed !== null) {
      throw new ArchiveError(400, 'invalid-proposed');
    }
    return this.change(id, (index) => {
      const record = index.files.find((f) => f.id === fileId);
      if (!record) throw new ArchiveError(404, 'not-found');
      if (overrides !== undefined) record.overrides = overrides;
      if (pinnedAt === null) delete record.pinnedAt;
      else if (pinnedAt !== undefined) record.pinnedAt = pinnedAt;
      if (proposed === null) delete record.proposed;
      else if (proposed === true) record.proposed = true;
      return { ...record };
    });
  }

  async removeFile(id: string, fileId: string): Promise<FileRecord> {
    assertId(fileId);
    return this.withLock(id, async () => {
      const index = await this.readIndex(id);
      const at = index.files.findIndex((f) => f.id === fileId);
      if (at < 0) throw new ArchiveError(404, 'not-found');
      const [removed] = index.files.splice(at, 1);
      index.updatedAt = now();
      await this.writeIndex(index);
      await rm(join(this.clientDir(id), 'files', fileId), { force: true });
      return removed!;
    });
  }

  /**
   * The map changed by hand (#15), the racks (#31) or the choices of the conversions (#69) of the
   * client, or an empty document.
   */
  async readDocument<K extends DocumentKind>(id: string, kind: K): Promise<Tagged<DocumentOf<K>>> {
    const bytes = await this.documentBytes(id, kind);
    return { doc: parseDocument(kind, bytes), tag: tagOf(bytes) };
  }

  /**
   * Saves a document, checked field by field and written in one go. With the version it starts
   * from (#106), only if nobody has changed it since.
   */
  async writeDocument<K extends DocumentKind>(
    id: string,
    kind: K,
    value: unknown,
    expected?: string,
  ): Promise<Tagged<DocumentOf<K>> & { before: DocumentOf<K> }> {
    const { format, version, ...rest } = DOCUMENTS[kind].clean(value);
    return this.withLock(id, async () => {
      const index = await this.readIndex(id);
      const old = await this.documentBytes(id, kind);
      if (expected !== undefined && expected !== tagOf(old)) throw new ArchiveError(409, 'changed');
      const doc = { format, version, updatedAt: now(), ...rest } as DocumentOf<K>;
      const bytes = strToU8(`${JSON.stringify(doc, null, 2)}\n`);
      await this.disk.write(this.documentPath(id, kind), bytes);
      index.updatedAt = now();
      await this.writeIndex(index);
      return { doc, tag: tagOf(bytes), before: parseDocument(kind, old) };
    });
  }

  /** The versions of the documents of a client, to know what someone else has changed. */
  async tags(id: string): Promise<Record<DocumentKind, string>> {
    const tags = await Promise.all(
      DOCUMENT_KINDS.map(async (kind) => [kind, tagOf(await this.documentBytes(id, kind))]),
    );
    return Object.fromEntries(tags) as Record<DocumentKind, string>;
  }

  /** The index of a client and what is next to it, as they are in one moment (#106). */
  snapshot(id: string): Promise<{ index: ClientIndex; others: [string, Uint8Array][] }> {
    return this.withLock(id, async () => {
      const index = await this.readIndex(id);
      const others: [string, Uint8Array][] = [];
      for (const name of [...DOCUMENT_FILES, HISTORY_FILE]) {
        const bytes = await this.disk.readIf(join(this.clientDir(id), name));
        // The client does not have it.
        if (bytes) others.push([name, new Uint8Array(bytes)]);
      }
      return { index, others };
    });
  }

  /**
   * A client of a backup (#106), already unpacked in a folder of this archive, takes its place
   * if it is whole: every file as the index says, every field as this app writes it.
   */
  async adopt(
    id: string,
    dir: string,
    files: ReadonlyMap<string, { size: number; sha256: string }>,
  ): Promise<boolean> {
    assertId(id);
    try {
      const read = async (file: string): Promise<unknown> =>
        JSON.parse((await this.disk.read(join(dir, file))).toString('utf8'));
      const index = (await read('client.json')) as ClientIndex;
      if (index.format !== 'ncv-client' || index.version !== 1 || index.id !== id) return false;
      if (!Array.isArray(index.files) || index.files.length > this.limits.maxFiles) return false;
      cleanName(index.name);
      cleanDate(index.createdAt, 'damaged');
      cleanDate(index.updatedAt, 'damaged');
      if (index.access !== undefined) cleanAccess(index.access);
      for (const record of index.files) {
        assertId(record.id);
        cleanPath(record.path);
        cleanOverrides(record.overrides);
        cleanDate(record.addedAt, 'damaged');
        if (record.modifiedAt !== undefined) cleanDate(record.modifiedAt, 'damaged');
        if (record.pinnedAt !== undefined) cleanDate(record.pinnedAt, 'damaged');
        const file = files.get(`files/${record.id}`);
        if (!file || file.size !== record.size || file.sha256 !== record.sha256) return false;
      }
      for (const kind of DOCUMENT_KINDS) {
        const { file, clean } = DOCUMENTS[kind];
        if (files.has(file)) clean(await read(file));
      }
    } catch {
      return false;
    }
    await mkdir(join(dir, 'files'), { recursive: true });
    await rename(dir, this.clientDir(id));
    return true;
  }

  private documentPath(id: string, kind: DocumentKind) {
    return join(this.clientDir(id), DOCUMENTS[kind].file);
  }

  /** The bytes of a document, or null when the client has none; the client must exist. */
  private async documentBytes(id: string, kind: DocumentKind): Promise<Uint8Array | null> {
    await this.readIndex(id);
    const bytes = await this.disk.readIf(this.documentPath(id, kind));
    return bytes && new Uint8Array(bytes);
  }

  /** The client in a single zip file: the original files and an index with the corrections. */
  async exportZip(id: string): Promise<{ name: string; zip: Uint8Array }> {
    const index = await this.readIndex(id);
    const entries: Zippable = {};
    const files = [];
    let n = 0;
    for (const record of index.files) {
      const entry = entryName(++n, record.path);
      const bytes = new Uint8Array(await this.readContent(id, record));
      const mtime = new Date(record.modifiedAt ?? record.addedAt);
      entries[entry] = [bytes, { mtime }];
      // File ids belong to this archive: a new one is given on import.
      const { id: _id, ...rest } = record;
      files.push({ entry, ...rest });
    }
    // The map changed by hand (#15, part 3) and the racks (#31), checked like the files.
    const documents: Partial<
      Record<DocumentKind, { entry: string; size: number; sha256: string }>
    > = {};
    for (const kind of DOCUMENT_KINDS) {
      const bytes = await this.documentBytes(id, kind);
      if (!bytes) continue;
      const entry = DOCUMENTS[kind].file;
      entries[entry] = [bytes, { mtime: new Date(index.updatedAt) }];
      documents[kind] = { entry, size: bytes.length, sha256: sha256(bytes) };
    }
    const manifest = {
      format: EXPORT_FORMAT,
      version: 1,
      name: index.name,
      createdAt: index.createdAt,
      exportedAt: now(),
      files,
      ...documents,
    };
    entries['client.json'] = strToU8(`${JSON.stringify(manifest, null, 2)}\n`);
    return { name: index.name, zip: zipSync(entries, { level: 6 }) };
  }

  /** A client exported by this app, as a new client. Every file is checked byte for byte. */
  async importZip(zip: Uint8Array): Promise<ClientSummary> {
    let total = 0;
    let unpacked: Record<string, Uint8Array>;
    try {
      unpacked = unzipSync(zip, {
        filter: (file) => {
          total += file.originalSize;
          if (file.originalSize > this.limits.maxFileBytes || total > this.limits.maxImportBytes) {
            throw new ArchiveError(413, 'too-large');
          }
          return (
            file.name === 'client.json' ||
            DOCUMENT_KINDS.some((kind) => DOCUMENTS[kind].file === file.name) ||
            file.name.startsWith('files/')
          );
        },
      });
    } catch (error) {
      if (error instanceof ArchiveError) throw error;
      throw new ArchiveError(400, 'invalid-zip');
    }
    const manifestBytes = unpacked['client.json'];
    if (!manifestBytes) throw new ArchiveError(400, 'invalid-zip');
    let manifest: {
      format?: unknown;
      version?: unknown;
      name?: unknown;
      createdAt?: unknown;
      files?: unknown;
      map?: unknown;
      rack?: unknown;
      migration?: unknown;
      device?: unknown;
    };
    try {
      manifest = JSON.parse(strFromU8(manifestBytes)) as typeof manifest;
    } catch {
      throw new ArchiveError(400, 'invalid-zip');
    }
    if (manifest.format !== EXPORT_FORMAT || manifest.version !== 1) {
      throw new ArchiveError(400, 'invalid-zip');
    }
    if (!Array.isArray(manifest.files) || manifest.files.length > this.limits.maxFiles) {
      throw new ArchiveError(400, 'invalid-zip');
    }
    const name = cleanName(manifest.name);
    const createdAt =
      manifest.createdAt === undefined ? now() : cleanDate(manifest.createdAt, 'invalid-zip');
    const files: { record: FileRecord; bytes: Uint8Array }[] = [];
    for (const item of manifest.files as Record<string, unknown>[]) {
      const bytes = typeof item.entry === 'string' ? unpacked[item.entry] : undefined;
      // The same bytes as when exported, or nothing is imported.
      if (!bytes || bytes.length !== item.size || sha256(bytes) !== item.sha256) {
        throw new ArchiveError(400, 'corrupt-file');
      }
      files.push({
        bytes,
        record: {
          id: randomUUID(),
          path: cleanPath(item.path),
          size: bytes.length,
          sha256: item.sha256 as string,
          addedAt: item.addedAt === undefined ? now() : cleanDate(item.addedAt, 'invalid-zip'),
          ...(item.modifiedAt !== undefined
            ? { modifiedAt: cleanDate(item.modifiedAt, 'invalid-zip') }
            : {}),
          overrides: item.overrides === undefined ? {} : cleanOverrides(item.overrides),
          ...(item.pinnedAt !== undefined
            ? { pinnedAt: cleanDate(item.pinnedAt, 'invalid-zip') }
            : {}),
          ...(item.proposed === true ? { proposed: true as const } : {}),
          ...(item.device !== undefined
            ? { device: cleanText(item.device, 64, 'invalid-zip') }
            : {}),
        },
      });
    }
    // The map changed by hand, in the clients exported from 0.4.0 on, the racks, from 0.10.0 on,
    // the conversions, from 0.23.0 on, and the devices, from 0.40.0 on: checked byte for byte and field by field. The clients
    // exported before have none.
    const documents: { kind: DocumentKind; doc: DocumentOf<DocumentKind> }[] = [];
    for (const kind of DOCUMENT_KINDS) {
      if (manifest[kind] === undefined) continue;
      const item = (manifest[kind] ?? {}) as Record<string, unknown>;
      const bytes = typeof item.entry === 'string' ? unpacked[item.entry] : undefined;
      if (!bytes || bytes.length !== item.size || sha256(bytes) !== item.sha256) {
        throw new ArchiveError(400, 'corrupt-file');
      }
      const error = DOCUMENTS[kind].error;
      let parsed: { updatedAt?: unknown };
      try {
        parsed = JSON.parse(strFromU8(bytes)) as typeof parsed;
      } catch {
        throw new ArchiveError(400, error);
      }
      const { format, version, ...rest } = DOCUMENTS[kind].clean(parsed);
      const updatedAt = parsed.updatedAt === undefined ? now() : cleanDate(parsed.updatedAt, error);
      documents.push({
        kind,
        doc: { format, version, updatedAt, ...rest } as DocumentOf<DocumentKind>,
      });
    }
    const index: ClientIndex = {
      format: 'ncv-client',
      version: 1,
      id: randomUUID(),
      name,
      createdAt,
      updatedAt: now(),
      files: files.map((f) => f.record),
    };
    const dir = this.clientDir(index.id);
    try {
      await mkdir(join(dir, 'files'), { recursive: true });
      for (const { record, bytes } of files) {
        await this.disk.write(join(dir, 'files', record.id), bytes);
      }
      for (const { kind, doc } of documents) {
        await this.disk.write(
          join(dir, DOCUMENTS[kind].file),
          strToU8(`${JSON.stringify(doc, null, 2)}\n`),
        );
      }
      // The index comes last: until it is written, the client does not exist.
      await this.writeIndex(index);
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
    return summary(index);
  }

  private async readIndex(id: string): Promise<ClientIndex> {
    const bytes = await this.disk.readIf(join(this.clientDir(id), 'client.json'));
    if (!bytes) throw new ArchiveError(404, 'not-found');
    const index = JSON.parse(bytes.toString('utf8')) as ClientIndex;
    if (index.format !== 'ncv-client' || index.id !== id) throw new ArchiveError(500, 'damaged');
    return index;
  }

  private async writeIndex(index: ClientIndex): Promise<void> {
    await this.disk.write(
      join(this.clientDir(index.id), 'client.json'),
      strToU8(`${JSON.stringify(index, null, 2)}\n`),
    );
  }

  /** Reads the index, changes it and writes it back, one change at a time per client. */
  private change<T>(id: string, fn: (index: ClientIndex) => T): Promise<T> {
    return this.withLock(id, async () => {
      const index = await this.readIndex(id);
      const result = fn(index);
      index.updatedAt = now();
      await this.writeIndex(index);
      return result;
    });
  }

  /** One at a time on the same client. */
  async withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    assertId(id);
    const previous = this.queues.get(id) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const tail = run.catch(() => undefined);
    this.queues.set(id, tail);
    try {
      return await run;
    } finally {
      if (this.queues.get(id) === tail) this.queues.delete(id);
    }
  }
}
