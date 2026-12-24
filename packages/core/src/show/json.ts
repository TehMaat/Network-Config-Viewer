// What the readers of the answers of an API, written as JSON, share (#114, #116, #118).

import type { JsonValue } from '../drivers/json';
import { normalizeMac } from '../model/names';
import type { ShowCommandId, ShowOutput } from './types';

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

/** The answers in "state", where they are in the text; those with nothing are left out. */
export function stateOutputs(
  lines: readonly string[],
  commands: readonly ShowCommandId[],
): ShowOutput[] {
  const state = lines.lastIndexOf('  "state": {');
  if (state < 0) return [];
  return commands.flatMap((command) => {
    const start = lines.indexOf(`    ${JSON.stringify(command.slice(4))}: [`, state);
    if (start < 0) return [];
    let end = start + 1;
    while (end < lines.length && !/^ {4}\]/.test(lines[end]!)) end++;
    return [
      {
        command,
        id: command,
        typed: false,
        line: start + 1,
        from: start + 1,
        to: end + 1,
        read: false,
      },
    ];
  });
}
