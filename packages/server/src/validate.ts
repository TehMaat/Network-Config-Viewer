// Checks of the files written by hand in the archive of a client (map.json, rack.json): what is
// not expected, or is too long, too many or not a value of the right kind, is refused with the
// error of the file.

import { ArchiveError } from './archive.js';

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
/** Names that would change an object instead of being a key of it. */
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);

type Plain = Record<string, unknown>;

export function checker(code: string) {
  const fail = (): never => {
    throw new ArchiveError(400, code);
  };

  function object(value: unknown, keys: readonly string[]): Plain {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return fail();
    for (const key of Object.keys(value)) if (!keys.includes(key)) fail();
    return value as Plain;
  }

  function text(value: unknown, max: number): string {
    if (typeof value !== 'string') return fail();
    const clean = value.trim();
    if (clean.length === 0 || clean.length > max || CONTROL.test(clean)) fail();
    return clean;
  }

  const optional = <T>(value: unknown, read: (v: unknown) => T): T | undefined =>
    value === undefined ? undefined : read(value);

  function id(value: unknown): string {
    if (typeof value !== 'string' || !ID.test(value)) return fail();
    return value;
  }

  /** A whole number between two limits. */
  function integer(value: unknown, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isInteger(value)) return fail();
    if (value < min || value > max) fail();
    return value;
  }

  /** An object used as a map from a name to a value, with a limit on how many. */
  function record<T>(
    value: unknown,
    limit: number,
    readKey: (k: string) => string,
    readValue: (v: unknown) => T,
  ): Record<string, T> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return fail();
    const entries = Object.entries(value);
    if (entries.length > limit) fail();
    return Object.fromEntries(
      entries.map(([k, v]) => {
        if (RESERVED.has(k)) fail();
        return [readKey(k), readValue(v)];
      }),
    );
  }

  function list<T>(value: unknown, limit: number, read: (v: unknown) => T): T[] {
    if (!Array.isArray(value) || value.length > limit) return fail();
    return value.map(read);
  }

  function unique<T extends { id: string }>(items: T[]): T[] {
    if (new Set(items.map((i) => i.id)).size !== items.length) fail();
    return items;
  }

  return { fail, object, text, optional, id, integer, record, list, unique };
}
