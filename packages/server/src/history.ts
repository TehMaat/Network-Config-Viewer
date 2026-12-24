// Who changed what in a client, and when (#106), on a server for a team: one line of JSON for
// every change, in history.jsonl next to client.json. It holds names, so it stays in this
// archive: it is not in the exported client.

import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const HISTORY_FILE = 'history.jsonl';
export const HISTORY_ACTIONS = [
  'created',
  'imported',
  'restored',
  'renamed',
  'access',
  'file-added',
  'file-removed',
  'file-corrected',
  'file-read',
  'map',
  'rack',
  'migration',
  'device',
  // In the history of the whole archive.
  'deleted',
  'backup',
] as const;
export type HistoryAction = (typeof HISTORY_ACTIONS)[number];

export interface HistoryEntry {
  at: string;
  /** Name of the user, as it was then. */
  by: string;
  action: HistoryAction;
  /** Files, racks, devices or parts of the map changed; the names of clients. */
  what?: string[];
}

/** The documents are written at every change: those of a while are told once. */
const QUIET = 5 * 60 * 1000;
const REPEATED: readonly HistoryAction[] = ['map', 'rack', 'migration', 'device', 'file-corrected'];
const MAX_WHAT = 20;
/** Entries given to the app, from the most recent. */
export const MAX_ENTRIES = 500;

export function parseHistory(text: string): HistoryEntry[] {
  return text.split('\n').flatMap((line) => {
    if (!line) return [];
    try {
      const e = JSON.parse(line) as HistoryEntry;
      const valid =
        typeof e.at === 'string' &&
        typeof e.by === 'string' &&
        HISTORY_ACTIONS.includes(e.action) &&
        (e.what === undefined ||
          (Array.isArray(e.what) && e.what.every((w) => typeof w === 'string')));
      return valid ? [e] : [];
    } catch {
      // A line cut by a sudden stop.
      return [];
    }
  });
}

export class History {
  /** The entries of each folder, read once: this server is the only one that writes them. */
  private readonly entries = new Map<string, HistoryEntry[]>();

  constructor(private readonly now: () => number = Date.now) {}

  async add(dir: string, by: string, action: HistoryAction, what: string[] = []): Promise<void> {
    const entries = await this.read(dir);
    const names = [...new Set(what)].slice(0, MAX_WHAT);
    if (REPEATED.includes(action)) {
      const last = entries.findLast((e) => e.action === action);
      const known =
        last?.by === by &&
        this.now() - Date.parse(last.at) < QUIET &&
        names.every((name) => last.what?.includes(name));
      if (known) return;
    }
    const entry: HistoryEntry = {
      at: new Date(this.now()).toISOString(),
      by,
      action,
      ...(names.length > 0 ? { what: names } : {}),
    };
    entries.push(entry);
    await appendFile(join(dir, HISTORY_FILE), `${JSON.stringify(entry)}\n`);
  }

  /** From the oldest to the most recent. */
  async read(dir: string): Promise<HistoryEntry[]> {
    const known = this.entries.get(dir);
    if (known) return known;
    let text = '';
    try {
      text = await readFile(join(dir, HISTORY_FILE), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    // Read by two calls together: the first one stays.
    const entries = this.entries.get(dir) ?? parseHistory(text);
    this.entries.set(dir, entries);
    return entries;
  }

  forget(dir: string): void {
    this.entries.delete(dir);
  }
}

type Json = Record<string, unknown>;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const keysChanged = (a: Json = {}, b: Json = {}) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !same(a[k], b[k]));

/** What changed in a document: parts of the map, names of racks and devices, conversions. */
export function changedParts(
  kind: 'map' | 'rack' | 'migration' | 'device',
  a: object,
  b: object,
): string[] {
  const [before, after] = [a as Json, b as Json];
  if (kind === 'map') {
    return keysChanged(before, after).filter((k) => k !== 'updatedAt');
  }
  if (kind === 'migration') {
    return ['migrations', 'switches'].flatMap((part) =>
      keysChanged(before[part] as Json, after[part] as Json),
    );
  }
  const items = (doc: Json) =>
    Object.fromEntries(
      ((doc.racks ?? doc.devices ?? []) as { id: string; name: string }[]).map((r) => [r.id, r]),
    );
  const [was, is] = [items(before), items(after)];
  return keysChanged(was, is).map((id) => (is[id] ?? was[id])!.name);
}
