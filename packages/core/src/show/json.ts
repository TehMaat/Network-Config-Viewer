// What the readers of the answers of an API, written as JSON, share (#114, #116).

import type { JsonValue } from '../drivers/json';
import { normalizeMac } from '../model/names';

export type Obj = { [key: string]: JsonValue };

export const object = (v: JsonValue | undefined): Obj | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
export const array = (v: JsonValue | undefined): Obj[] =>
  Array.isArray(v) ? v.flatMap((x) => (object(x) ? [x as Obj] : [])) : [];
export const text = (o: Obj | null | undefined, key: string): string | undefined => {
  const v = o?.[key];
  return typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : undefined;
};
export const number = (o: Obj | null | undefined, key: string): number | undefined => {
  const v = o?.[key];
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};
export const mac = (o: Obj | null | undefined, key: string): string | undefined => {
  const v = text(o, key);
  return v ? (normalizeMac(v) ?? undefined) : undefined;
};
/** Leaves out what the answer does not say. */
export const known = <T extends object>(fields: T): { [K in keyof T]?: Exclude<T[K], undefined> } =>
  Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as never;
