// Two people on the same client (#106): the changes of one put together with those of the other,
// starting from the document both had read. What only one of them changed is kept; what both
// changed in a different way is a conflict, and "prefer" says whose change stays.

import type { MapEdits } from './correlate/edits';
import { migrationFile, type MigrationFile } from './convert/plan';
import { deviceFile, type DeviceFile, type LiveDevice } from './live';
import { rackFile, type Rack, type RackFile, type RackItem } from './rack';

export type Side = 'mine' | 'theirs';

/** Something both changed: the part of the document, and the name of what it is about. */
export interface MergeConflict {
  section: string;
  name: string;
}

export interface Merged<T> {
  doc: T;
  conflicts: MergeConflict[];
}

/** How a value is put together: without a shape it is one thing, and only one side can win. */
type Shape =
  | { fields: Record<string, Shape> }
  /** A record: every key on its own. */
  | { each: Shape }
  /** A list of objects known by a key. */
  | { by: string; of: Shape }
  /** A list of strings without an order. */
  | { set: true }
  | null;

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** The same value; the coordinates of the map are rounded to a tenth when they are saved. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 0.06;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  }
  if (!isObject(a) || !isObject(b)) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => sameValue(a[k], b[k]));
}

/** A part that is not there, or with nothing inside, is the same to who reads the document. */
function blank(value: unknown): boolean {
  if (value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  return isObject(value) && Object.values(value).every(blank);
}

class Merge {
  readonly conflicts: string[][] = [];

  constructor(private readonly prefer: Side) {}

  value(base: unknown, mine: unknown, theirs: unknown, shape: Shape, path: string[]): unknown {
    if (sameValue(mine, theirs)) return theirs;
    if (sameValue(base, mine)) return theirs;
    if (sameValue(base, theirs)) return mine;
    if (shape) {
      if ('fields' in shape) return this.fields(base, mine, theirs, shape.fields, path);
      if ('each' in shape) {
        if (mine !== undefined && theirs !== undefined) {
          return this.record(base, mine, theirs, () => shape.each, path);
        }
      } else if ('by' in shape) return this.list(base, mine, theirs, shape, path);
      else return this.set(base, mine, theirs);
    }
    this.conflicts.push(path);
    return this.prefer === 'mine' ? mine : theirs;
  }

  private fields(
    base: unknown,
    mine: unknown,
    theirs: unknown,
    fields: Record<string, Shape>,
    path: string[],
  ): unknown {
    // Deleted by one and changed by the other.
    if (path.length > 0 && (mine === undefined || theirs === undefined)) {
      this.conflicts.push(path);
      return this.prefer === 'mine' ? mine : theirs;
    }
    return this.record(base, mine, theirs, (key) => fields[key] ?? null, path);
  }

  private record(
    base: unknown,
    mine: unknown,
    theirs: unknown,
    shape: (key: string) => Shape,
    path: string[],
  ): Json {
    const [b, m, t] = [base, mine, theirs].map((v) => (isObject(v) ? v : {})) as [Json, Json, Json];
    const out: Json = {};
    // The order of theirs, already saved, then what is only in mine.
    for (const key of new Set([...Object.keys(t), ...Object.keys(m)])) {
      const value = this.value(b[key], m[key], t[key], shape(key), [...path, key]);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }

  private list(
    base: unknown,
    mine: unknown,
    theirs: unknown,
    shape: { by: string; of: Shape },
    path: string[],
  ): unknown[] {
    const keyed = (list: unknown): Json =>
      Object.fromEntries(
        (Array.isArray(list) ? (list as Json[]) : []).map((v) => [`${String(v[shape.by])}`, v]),
      );
    const [b, m, t] = [keyed(base), keyed(mine), keyed(theirs)];
    const merged = this.record(b, m, t, () => shape.of, path);
    // Keys that look like numbers would come first in an object: the order is that of the lists.
    const order = (list: unknown) =>
      (Array.isArray(list) ? (list as Json[]) : []).map((v) => String(v[shape.by]));
    return [...new Set([...order(theirs), ...order(mine)])].flatMap((key) =>
      merged[key] === undefined ? [] : [merged[key]],
    );
  }

  private set(base: unknown, mine: unknown, theirs: unknown): unknown[] {
    const [b, m, t] = [base, mine, theirs].map((v) => new Set(Array.isArray(v) ? v : [])) as [
      Set<unknown>,
      Set<unknown>,
      Set<unknown>,
    ];
    // In both, or added by one of the two: what one took away goes.
    return [...new Set([...t, ...m])].filter((v) => (m.has(v) && t.has(v)) || !b.has(v));
  }
}

const WHOLE: Shape = null;
const ITEM: Shape = { fields: {} };

const MAP_SHAPE: Shape = {
  fields: {
    sites: { each: WHOLE },
    deviceSites: { each: WHOLE },
    externals: { by: 'id', of: ITEM },
    links: { by: 'id', of: ITEM },
    decisions: { each: WHOLE },
    positions: { fields: { devices: { each: WHOLE }, externals: { each: WHOLE } } },
  },
};

/** Without the empty parts, and without what the server writes by itself. */
function content(doc: object): Json {
  const { format: _format, version: _version, updatedAt: _updatedAt, ...rest } = doc as Json;
  return Object.fromEntries(Object.entries(rest).filter(([, v]) => !blank(v)));
}

/** The name of the thing at a path: the label of an item of a list, or the key itself. */
function nameOf(path: string[], docs: Json[]): string {
  const [section, key = '', inner] = path;
  for (const doc of docs) {
    const part = doc[section!];
    if (!Array.isArray(part)) continue;
    const item = (part as Json[]).find((v) => v.id === key);
    if (!item) continue;
    const label = item.name ?? item.label ?? item.device;
    if (typeof label === 'string') return label;
    const end = (v: unknown) => (isObject(v) ? (v.device ?? v.external) : undefined);
    const ends = [end(item.a), end(item.b)].filter((v) => typeof v === 'string');
    if (ends.length > 0) return ends.join(' – ');
    if (typeof item.kind === 'string') return item.kind;
  }
  return section === 'positions' ? (inner ?? '') : key;
}

function named(paths: string[][], docs: Json[]): MergeConflict[] {
  const out = new Map<string, MergeConflict>();
  for (const path of paths) {
    const conflict = { section: path[0] ?? '', name: nameOf(path, docs) };
    out.set(`${conflict.section}\n${conflict.name}`, conflict);
  }
  return [...out.values()];
}

function merge<T extends object>(
  shape: Shape,
  base: T,
  mine: T,
  theirs: T,
  prefer: Side,
): Merged<Json> {
  const [b, m, t] = [content(base), content(mine), content(theirs)];
  const run = new Merge(prefer);
  const doc = run.value(b, m, t, shape, []) as Json;
  return { doc, conflicts: named(run.conflicts, [m, t, b]) };
}

export function mergeMaps(
  base: MapEdits,
  mine: MapEdits,
  theirs: MapEdits,
  prefer: Side = 'theirs',
): Merged<MapEdits> {
  const { doc, conflicts } = merge(MAP_SHAPE, base, mine, theirs, prefer);
  return { doc: doc as MapEdits, conflicts };
}

const MIGRATION_SHAPE: Shape = {
  fields: {
    migrations: {
      each: {
        fields: {
          interfaces: { each: WHOLE },
          skip: { fields: { policies: { set: true }, objects: { set: true } } },
        },
      },
    },
    switches: { each: { fields: { with: { set: true }, ports: { each: { each: WHOLE } } } } },
  },
};

export function mergeMigrationFiles(
  base: MigrationFile,
  mine: MigrationFile,
  theirs: MigrationFile,
  prefer: Side = 'theirs',
): Merged<MigrationFile> {
  const { doc, conflicts } = merge(MIGRATION_SHAPE, base, mine, theirs, prefer);
  return { doc: migrationFile(doc as unknown as MigrationFile), conflicts };
}

// The items of the racks are put together apart from the racks: one moved from a rack to another
// is the same item in another place, and its place (rack, unit and height) is one thing.
interface Place {
  rack: string;
  unit: number;
  height: number;
}
type PlacedItem = Omit<RackItem, 'unit' | 'height'> & { place: Place };

const DEVICE_SHAPE: Shape = { fields: { devices: { by: 'id', of: ITEM } } };

export function mergeDeviceFiles(
  base: DeviceFile,
  mine: DeviceFile,
  theirs: DeviceFile,
  prefer: Side = 'theirs',
): Merged<DeviceFile> {
  const { doc, conflicts } = merge(DEVICE_SHAPE, base, mine, theirs, prefer);
  return { doc: deviceFile((doc.devices ?? []) as unknown as LiveDevice[]), conflicts };
}

const RACK_SHAPE: Shape = {
  fields: {
    racks: { by: 'id', of: ITEM },
    items: { by: 'id', of: { fields: { sockets: { by: 'n', of: WHOLE } } } },
  },
};

const spread = (file: RackFile) => ({
  racks: (file.racks ?? []).map(({ items: _items, ...rack }) => rack),
  items: (file.racks ?? []).flatMap((rack) =>
    rack.items.map(({ unit, height, ...item }): PlacedItem => ({
      ...item,
      place: { rack: rack.id, unit, height },
    })),
  ),
});

export function mergeRackFiles(
  base: RackFile,
  mine: RackFile,
  theirs: RackFile,
  prefer: Side = 'theirs',
): Merged<RackFile> {
  const { doc, conflicts } = merge(RACK_SHAPE, spread(base), spread(mine), spread(theirs), prefer);
  const { items, moved } = settle(
    (doc.items ?? []) as PlacedItem[],
    spread(prefer === 'mine' ? mine : theirs).items,
  );
  const racks = [...((doc.racks ?? []) as Omit<Rack, 'items'>[])];
  // A rack deleted by one while the other put something in it comes back with what is new.
  for (const { place } of items) {
    if (racks.some((r) => r.id === place.rack)) continue;
    const lost = [theirs, mine, base]
      .flatMap((f) => f.racks ?? [])
      .find((r) => r.id === place.rack);
    if (!lost) continue;
    const { items: _items, ...rack } = lost;
    racks.push(rack);
  }
  return {
    doc: rackFile({
      racks: racks.map((rack): Rack => ({
        ...rack,
        items: items
          .filter((i) => i.place.rack === rack.id)
          .map(({ place, ...item }) => ({ ...item, unit: place.unit, height: place.height })),
      })),
    }),
    conflicts: [...conflicts, ...moved],
  };
}

/**
 * Two items that ended in the same units, each free for who used it: the side preferred keeps
 * its places, and what the other put there goes back where it was, or goes away if it is new.
 */
function settle(items: PlacedItem[], preferred: PlacedItem[]) {
  const moved = new Map<string, MergeConflict>();
  const right = new Map(preferred.map((i) => [i.id, i]));
  const settled = (i: PlacedItem) => sameValue(right.get(i.id)?.place, i.place);
  const clash = (a: PlacedItem, b: PlacedItem) =>
    a.id !== b.id &&
    a.place.rack === b.place.rack &&
    a.place.unit < b.place.unit + b.place.height &&
    b.place.unit < a.place.unit + a.place.height;
  let out = items;
  // The places preferred never clash with each other: every round settles at least one item.
  for (;;) {
    const lost = out.find((a) => !settled(a) && out.some((b) => clash(a, b)));
    if (!lost) return { items: out, moved: [...moved.values()] };
    moved.set(lost.id, { section: 'items', name: lost.label ?? lost.device ?? lost.kind });
    const place = right.get(lost.id)?.place;
    out = out.flatMap((i) => (i !== lost ? [i] : place ? [{ ...i, place }] : []));
  }
}
