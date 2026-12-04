// The racks of a client (#31), in rack.json next to client.json: for every site one rack or
// more, with the devices of the client (by hostname) and generic items in their units. It is
// checked field by field before it is written, like map.json: what is not expected, or is too
// long, too many, not a value of the right kind, outside the rack or on top of another item, is
// refused. The original files of the client are never touched.
//
// The same shape is described for the app by RackFile in packages/core/src/rack/index.ts: the
// racks of the example client (samples/rack-esempio.json) are checked by the tests of both.

import { checker } from './validate.js';

export const RACK_FORMAT = 'ncv-rack';
/** Largest rack.json accepted: far more than the racks of a large client. */
export const MAX_RACK_BYTES = 1024 * 1024;

export const ITEM_KINDS = [
  'device',
  'patch-panel',
  'cable-manager',
  'shelf',
  'ups',
  'pdu',
  'blank',
] as const;
export const PATCH_PANEL_PORTS = [24, 48] as const;

export interface PanelSocket {
  n: number;
  label?: string;
  device?: string;
  port?: string;
  free?: true;
  note?: string;
}

export interface RackItem {
  id: string;
  kind: (typeof ITEM_KINDS)[number];
  unit: number;
  height: number;
  device?: string;
  member?: number;
  ports?: (typeof PATCH_PANEL_PORTS)[number];
  label?: string;
  note?: string;
  sockets?: PanelSocket[];
}

export interface Rack {
  id: string;
  site: string;
  name: string;
  units: number;
  items: RackItem[];
}

export interface RackFile {
  format: typeof RACK_FORMAT;
  version: 1;
  updatedAt?: string;
  racks?: Rack[];
}

const LIMITS = { racks: 500, items: 120, units: 60, height: 20, member: 16 };

const { fail, object, text, optional, id, integer, list, unique } = checker('invalid-rack');

/**
 * A socket of a patch panel (#32): its number on the panel, and a label, the port behind it (a
 * device and an interface together) or "free", and a note. Never empty, never both a port and
 * free.
 */
function socket(value: unknown, ports: number): PanelSocket {
  const s = object(value, ['n', 'label', 'device', 'port', 'free', 'note']);
  const out: PanelSocket = { n: integer(s.n, 1, ports) };
  const label = optional(s.label, (v) => text(v, 100));
  const note = optional(s.note, (v) => text(v, 500));
  if (label) out.label = label;
  if (s.device !== undefined || s.port !== undefined) {
    out.device = text(s.device, 100);
    out.port = text(s.port, 100);
    if (s.free !== undefined) fail();
  } else if (s.free !== undefined) {
    if (s.free !== true) fail();
    out.free = true;
  }
  if (note) out.note = note;
  if (Object.keys(out).length === 1) fail();
  return out;
}

function item(value: unknown): RackItem {
  const i = object(value, [
    'id',
    'kind',
    'unit',
    'height',
    'device',
    'member',
    'ports',
    'label',
    'note',
    'sockets',
  ]);
  if (!(ITEM_KINDS as readonly unknown[]).includes(i.kind)) fail();
  const kind = i.kind as RackItem['kind'];
  const label = optional(i.label, (v) => text(v, 100));
  const note = optional(i.note, (v) => text(v, 500));
  const out: RackItem = {
    id: id(i.id),
    kind,
    unit: integer(i.unit, 1, LIMITS.units),
    height: integer(i.height, 1, LIMITS.height),
  };
  if (kind === 'device') {
    out.device = text(i.device, 100);
    const member = optional(i.member, (v) => integer(v, 1, LIMITS.member));
    if (member !== undefined) out.member = member;
  } else if (i.device !== undefined || i.member !== undefined) {
    fail();
  }
  if (kind === 'patch-panel') {
    if (!(PATCH_PANEL_PORTS as readonly unknown[]).includes(i.ports)) fail();
    const ports = i.ports as number;
    out.ports = ports as RackItem['ports'];
    if (i.sockets !== undefined) {
      const sockets = list(i.sockets, ports, (v) => socket(v, ports));
      if (new Set(sockets.map((s) => s.n)).size !== sockets.length) fail();
      if (sockets.length > 0) out.sockets = sockets.sort((a, b) => a.n - b.n);
    }
  } else if (i.ports !== undefined || i.sockets !== undefined) {
    fail();
  }
  if (label) out.label = label;
  if (note) out.note = note;
  return out;
}

function rack(value: unknown): Rack {
  const r = object(value, ['id', 'site', 'name', 'units', 'items']);
  const units = integer(r.units, 1, LIMITS.units);
  const items = unique(list(r.items, LIMITS.items, item));
  // Every item inside the rack, and never two in the same unit.
  const taken = new Set<number>();
  for (const i of items) {
    if (i.unit + i.height - 1 > units) fail();
    for (let u = i.unit; u < i.unit + i.height; u++) {
      if (taken.has(u)) fail();
      taken.add(u);
    }
  }
  return { id: id(r.id), site: text(r.site, 100), name: text(r.name, 100), units, items };
}

/** The racks as the app sends them, checked and cleaned; anything else is refused. */
export function cleanRacks(value: unknown): RackFile {
  const f = object(value, ['format', 'version', 'updatedAt', 'racks']);
  if (f.format !== RACK_FORMAT || f.version !== 1) fail();
  const out: RackFile = { format: RACK_FORMAT, version: 1 };
  if (f.racks !== undefined) out.racks = unique(list(f.racks, LIMITS.racks, rack));
  return out;
}

export const EMPTY_RACKS: RackFile = { format: RACK_FORMAT, version: 1 };
