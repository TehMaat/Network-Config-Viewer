// The backup of a UniFi Network application (#61): a .unf file, a zip encrypted with AES-128-CBC
// with a key and an IV that are the same for every backup and publicly known. In the zip, db.gz
// is the database of the application: a gzipped stream of BSON documents where a document
// {"__cmd": "select", "collection": name} starts the documents of a collection.
//
// The file the user loads stays as it is: the app shows a JSON text made from it, every time the
// same, with one array of documents for each collection. The format of the backup is not
// documented: it comes from public sources and is to be checked on real backups.

import { gunzipSync, inflateSync, unzipSync } from 'fflate';
import { aes128CbcDecrypt } from './aes';
import { readBsonStream, type BsonDocument } from './bson';

const KEY = new TextEncoder().encode('bcyangkmluohmars');
const IV = new TextEncoder().encode('ubntenterpriseap');

export interface UnifiBackup {
  /** The version of the Network application that wrote the backup, from the "version" file. */
  version?: string;
  /** The collections of the database in the order of the backup, each with its documents. */
  collections: [name: string, documents: BsonDocument[]][];
}

export class UnifiBackupError extends Error {}

/** The first block decrypts to the header of a zip: an encrypted UniFi backup. */
export function looksLikeUnifiBackup(bytes: Uint8Array): boolean {
  if (bytes.length < 64 || bytes.length % 16 !== 0) return false;
  const first = aes128CbcDecrypt(bytes.subarray(0, 16), KEY, IV);
  return first[0] === 0x50 && first[1] === 0x4b && first[2] === 3 && first[3] === 4;
}

/** The zip inside a backup, decrypted. */
export function decryptUnifiBackup(bytes: Uint8Array): Uint8Array {
  return aes128CbcDecrypt(bytes, KEY, IV);
}

/** Reads a .unf backup; throws UnifiBackupError when it cannot be read. */
export function readUnifiBackup(bytes: Uint8Array): UnifiBackup {
  if (!looksLikeUnifiBackup(bytes)) throw new UnifiBackupError('not a UniFi backup');
  const zip = decryptUnifiBackup(bytes);
  const entries = zipEntries(zip, new Set(['db.gz', 'version']));
  const db = entries.get('db.gz');
  if (!db) throw new UnifiBackupError('no database in the backup');
  let raw: Uint8Array;
  try {
    raw = gunzipSync(db);
  } catch {
    throw new UnifiBackupError('the database cannot be decompressed');
  }
  let documents: BsonDocument[];
  try {
    documents = readBsonStream(raw);
  } catch (e) {
    throw new UnifiBackupError(`the database cannot be read: ${String(e)}`);
  }
  const collections: UnifiBackup['collections'] = [];
  let current: BsonDocument[] | null = null;
  for (const doc of documents) {
    if (doc['__cmd'] === 'select' && typeof doc['collection'] === 'string') {
      const name = doc['collection'];
      const known = collections.find(([n]) => n === name);
      current = known ? known[1] : [];
      if (!known) collections.push([name, current]);
      continue;
    }
    if (!current) {
      current = [];
      collections.push(['', current]);
    }
    current.push(doc);
  }
  const versionBytes = entries.get('version');
  const version = versionBytes ? new TextDecoder().decode(versionBytes).trim() : '';
  return { ...(version ? { version } : {}), collections };
}

/**
 * The text the app shows for a backup: a JSON object with the version and, for each
 * collection, the array of its documents, two spaces of indentation, one value per line.
 */
export function renderUnifiBackup(backup: UnifiBackup): string {
  const collections: Record<string, BsonDocument[]> = {};
  for (const [name, docs] of backup.collections) collections[name] = docs;
  const head = backup.version ? { version: backup.version } : {};
  return `${JSON.stringify({ unifiBackup: head, collections }, null, 2)}\n`;
}

/**
 * The entries of the zip that are wanted. The zip of a backup can have bytes of padding after
 * its end: the central directory is looked for from the end, and when it cannot be read the
 * local headers are read one after the other.
 */
function zipEntries(zip: Uint8Array, wanted: Set<string>): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  try {
    const files = unzipSync(zip, { filter: (info) => wanted.has(info.name) });
    for (const [name, data] of Object.entries(files)) out.set(name, data);
    if (out.size > 0) return out;
  } catch {
    // Read the local headers below.
  }
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let offset = 0;
  while (offset + 30 <= zip.length && view.getUint32(offset, true) === 0x04034b50) {
    const method = view.getUint16(offset + 8, true);
    const compressed = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const name = new TextDecoder().decode(zip.subarray(nameStart, nameStart + nameLength));
    const dataStart = nameStart + nameLength + extraLength;
    if (compressed === 0 || dataStart + compressed > zip.length) break;
    const data = zip.subarray(dataStart, dataStart + compressed);
    if (wanted.has(name)) {
      try {
        out.set(name, method === 0 ? data : inflateSync(data));
      } catch {
        throw new UnifiBackupError(`the entry ${name} cannot be read`);
      }
    }
    offset = dataStart + compressed;
  }
  if (out.size === 0) throw new UnifiBackupError('the zip of the backup cannot be read');
  return out;
}
