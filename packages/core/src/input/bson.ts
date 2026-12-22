// A small BSON reader (#61): the database of a UniFi Network backup is a stream of
// BSON documents. Values become plain JSON values: an ObjectId its 24 hexadecimal digits, a date
// its ISO text, a 64-bit integer a number (a string when it does not fit), binary data base64.

export type BsonValue =
  null | boolean | number | string | BsonValue[] | { [key: string]: BsonValue };

export type BsonDocument = { [key: string]: BsonValue };

export class BsonError extends Error {}

const utf8 = new TextDecoder('utf-8');

/** Reads every document of a stream of BSON documents, one after the other. */
export function readBsonStream(bytes: Uint8Array): BsonDocument[] {
  const out: BsonDocument[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  while (offset + 5 <= bytes.length) {
    const size = view.getInt32(offset, true);
    if (size < 5 || offset + size > bytes.length) throw new BsonError(`bad document at ${offset}`);
    out.push(readDocument(bytes, view, offset, size));
    offset += size;
  }
  if (offset !== bytes.length) throw new BsonError('trailing bytes');
  return out;
}

function readDocument(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  size: number,
): BsonDocument {
  const end = start + size - 1;
  if (bytes[end] !== 0) throw new BsonError(`unterminated document at ${start}`);
  const doc: BsonDocument = {};
  let i = start + 4;
  while (i < end) {
    const type = bytes[i++]!;
    const nameEnd = bytes.indexOf(0, i);
    if (nameEnd < 0 || nameEnd >= end) throw new BsonError(`bad name at ${i}`);
    const name = utf8.decode(bytes.subarray(i, nameEnd));
    i = nameEnd + 1;
    const [value, next] = readValue(bytes, view, type, i);
    doc[name] = value;
    i = next;
  }
  return doc;
}

function readString(bytes: Uint8Array, view: DataView, i: number): [string, number] {
  const length = view.getInt32(i, true);
  if (length < 1 || i + 4 + length > bytes.length) throw new BsonError(`bad string at ${i}`);
  return [utf8.decode(bytes.subarray(i + 4, i + 4 + length - 1)), i + 4 + length];
}

function hex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function base64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!;
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63]! : '=';
    out += i + 2 < bytes.length ? B64[n & 63]! : '=';
  }
  return out;
}

function readValue(
  bytes: Uint8Array,
  view: DataView,
  type: number,
  i: number,
): [BsonValue, number] {
  switch (type) {
    case 0x01:
      return [view.getFloat64(i, true), i + 8];
    case 0x02:
    case 0x0d:
    case 0x0e:
      return readString(bytes, view, i);
    case 0x03:
    case 0x04: {
      const size = view.getInt32(i, true);
      const doc = readDocument(bytes, view, i, size);
      return [type === 0x04 ? Object.values(doc) : doc, i + size];
    }
    case 0x05: {
      const size = view.getInt32(i, true);
      return [base64(bytes.subarray(i + 5, i + 5 + size)), i + 5 + size];
    }
    case 0x06:
    case 0x0a:
    case 0x7f:
    case 0xff:
      return [null, i];
    case 0x07:
      return [hex(bytes.subarray(i, i + 12)), i + 12];
    case 0x08:
      return [bytes[i] !== 0, i + 1];
    case 0x09: {
      const ms = Number(view.getBigInt64(i, true));
      const date = new Date(ms);
      return [Number.isNaN(date.getTime()) ? ms : date.toISOString(), i + 8];
    }
    case 0x0b: {
      const p = bytes.indexOf(0, i);
      const f = bytes.indexOf(0, p + 1);
      const pattern = utf8.decode(bytes.subarray(i, p));
      const flags = utf8.decode(bytes.subarray(p + 1, f));
      return [`/${pattern}/${flags}`, f + 1];
    }
    case 0x10:
      return [view.getInt32(i, true), i + 4];
    case 0x11:
      return [Number(view.getBigUint64(i, true)), i + 8];
    case 0x12: {
      const big = view.getBigInt64(i, true);
      const n = Number(big);
      return [Number.isSafeInteger(n) ? n : big.toString(), i + 8];
    }
    case 0x13:
      return [hex(bytes.subarray(i, i + 16)), i + 16];
    default:
      throw new BsonError(`unknown type ${type} at ${i}`);
  }
}
