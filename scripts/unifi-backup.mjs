// The UniFi backups of the samples (#61), made from their sources in samples/unifi-sorgenti: a
// .unf file as the UniFi Network application writes it, a zip with the database in BSON, encrypted
// with the key every backup uses. The bytes are always the same for the same source.
//   node scripts/unifi-backup.mjs
// @ts-check

import { createCipheriv } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync, strToU8, zipSync } from 'fflate';

const SAMPLES = fileURLToPath(new URL('../samples/', import.meta.url));
export const SOURCES = join(SAMPLES, 'unifi-sorgenti');
const TARGET = join(SAMPLES, 'ubiquiti');

/** @typedef {null | boolean | number | string | Value[] | { [key: string]: Value }} Value */

/** @param {number} n */
function int32(n) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setInt32(0, n, true);
  return b;
}

/**
 * A document in BSON: "_id" of 24 hexadecimal digits is an ObjectId, integers that fit are
 * int32, the other numbers doubles.
 * @param {{ [key: string]: Value } | Value[]} doc
 * @returns {Uint8Array}
 */
export function bson(doc) {
  /** @type {Uint8Array[]} */
  const body = [];
  const entries = Array.isArray(doc)
    ? doc.map((v, k) => /** @type {const} */ ([String(k), v]))
    : Object.entries(doc);
  for (const [name, value] of entries) {
    /** @param {number} type */
    const head = (type) => body.push(Uint8Array.of(type), strToU8(name), Uint8Array.of(0));
    if (value === null) head(0x0a);
    else if (typeof value === 'boolean') {
      head(0x08);
      body.push(Uint8Array.of(value ? 1 : 0));
    } else if (typeof value === 'number') {
      if (Number.isInteger(value) && value >= -0x80000000 && value <= 0x7fffffff) {
        head(0x10);
        body.push(int32(value));
      } else if (Number.isInteger(value)) {
        head(0x12);
        const b = new Uint8Array(8);
        new DataView(b.buffer).setBigInt64(0, BigInt(value), true);
        body.push(b);
      } else {
        head(0x01);
        const b = new Uint8Array(8);
        new DataView(b.buffer).setFloat64(0, value, true);
        body.push(b);
      }
    } else if (typeof value === 'string') {
      if (name === '_id' && /^[0-9a-f]{24}$/.test(value)) {
        head(0x07);
        body.push(Uint8Array.from(value.match(/../g) ?? [], (h) => parseInt(h, 16)));
      } else {
        head(0x02);
        const s = strToU8(value);
        body.push(int32(s.length + 1), s, Uint8Array.of(0));
      }
    } else {
      head(Array.isArray(value) ? 0x04 : 0x03);
      body.push(bson(value));
    }
  }
  return concat([int32(5 + body.reduce((n, b) => n + b.length, 0)), ...body, Uint8Array.of(0)]);
}

/** @param {Uint8Array[]} parts */
function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** The date written in the zip: fixed, so that the bytes do not change. */
const ZIP_DATE = new Date('2025-11-03T09:00:00');

/**
 * The .unf of a source: { version, collections: { name: [documents] } }.
 * @param {{ version: string, collections: Record<string, { [key: string]: Value }[]> }} source
 */
export function buildBackup(source) {
  /** @type {Uint8Array[]} */
  const stream = [];
  for (const [name, docs] of Object.entries(source.collections)) {
    stream.push(bson({ __cmd: 'select', collection: name }));
    for (const doc of docs) stream.push(bson(doc));
  }
  const db = gzipSync(concat(stream), { level: 9, mtime: 0 });
  const zip = zipSync(
    {
      version: [strToU8(`${source.version}\n`), { level: 0, mtime: ZIP_DATE }],
      format: [strToU8('bson\n'), { level: 0, mtime: ZIP_DATE }],
      'db.gz': [db, { level: 0, mtime: ZIP_DATE }],
    },
    { mtime: ZIP_DATE },
  );
  // A whole number of blocks: the application adds bytes at the end, as here.
  const padded = new Uint8Array(Math.ceil(zip.length / 16) * 16);
  padded.set(zip);
  const cipher = createCipheriv(
    'aes-128-cbc',
    Buffer.from('bcyangkmluohmars'),
    Buffer.from('ubntenterpriseap'),
  );
  cipher.setAutoPadding(false);
  return new Uint8Array(Buffer.concat([cipher.update(padded), cipher.final()]));
}

/** Every source with the file it makes. */
export function backupSources() {
  return readdirSync(SOURCES)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => {
      const source = JSON.parse(readFileSync(join(SOURCES, name), 'utf8'));
      return { source, target: join(TARGET, source.file) };
    });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const { source, target } of backupSources()) {
    writeFileSync(target, buildBackup(source));
    console.log(`Scritto ${target}`);
  }
}
