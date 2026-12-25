// The sockets of the patch panels read from a file (#94), when somebody has already written them
// down: a CSV or an Excel of the installer, with the columns of the template of the app, or the
// CSV that NetBox exports of its front ports, rear ports and cables. The file only proposes: what
// changes, what stays and what does not add up is shown row by row before anything is kept.

import { hostKey } from '../show/assign';
import {
  aoscxInterfaceName,
  arubaosInterfaceName,
  comwareInterfaceName,
  edgeswitchInterfaceName,
  jetstreamInterfaceName,
  normalizeInterfaceName,
} from '../model/names';
import type { PanelSocket, Rack, RackFile, RackItem } from './index';
import { portKey, socketOf, withSockets } from './sockets';

// Tables.

/** A row of a file, with the line (or the row of the sheet) it is on. */
export interface TableRow {
  line: number;
  cells: string[];
}

/** A table read from a CSV, or a sheet of an Excel file. */
export interface ImportTable {
  file: string;
  sheet?: string;
  rows: TableRow[];
}

const DELIMITERS = [';', ',', '\t'] as const;

/** The separator of a CSV: the one its first line has most of, out of the quotes. */
function delimiterOf(text: string): string {
  const counts = new Map<string, number>(DELIMITERS.map((d) => [d, 0]));
  let quoted = false;
  let seen = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === '\n' || c === '\r')) {
      if (seen) break;
    } else {
      seen = true;
      if (!quoted && counts.has(c)) counts.set(c, counts.get(c)! + 1);
    }
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]![0];
}

/** A CSV with commas, semicolons or tabs; quoted cells can have the separator and new lines. */
export function parseCsv(text: string): TableRow[] {
  const source = text.replace(/^\uFEFF/, '');
  // Excel writes "sep=;" at the top of some files: it is not a row.
  const sep = /^sep=(.)\r?\n/i.exec(source);
  const delimiter = sep?.[1] ?? delimiterOf(source);
  const rows: TableRow[] = [];
  let line = sep ? 2 : 1;
  let start = line;
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  const endRow = () => {
    cells.push(cell);
    if (cells.some((c) => c.trim() !== '')) rows.push({ line: start, cells });
    cells = [];
    cell = '';
  };
  for (let i = sep ? sep[0].length : 0; i < source.length; i++) {
    const c = source[i]!;
    if (c === '\n') line++;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (source[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (c === delimiter) {
      cells.push(cell);
      cell = '';
    } else if (c === '\n') {
      endRow();
      start = line;
    } else if (c !== '\r') {
      cell += c;
    }
  }
  if (cell !== '' || cells.length > 0) endRow();
  return rows;
}

// Columns.

/** Columns of the template, in its order. */
export const SOCKET_COLUMNS = [
  'site',
  'rack',
  'panel',
  'socket',
  'label',
  'device',
  'port',
  'free',
  'note',
] as const;
export type SocketColumn = (typeof SOCKET_COLUMNS)[number];

/** Letters and digits only, without accents and without regard to case. */
export const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

type Names<K extends string> = Record<K, readonly string[]>;

/** The names a column can have, in Italian and in English, as `plain` writes them. */
const TEMPLATE_NAMES: Names<SocketColumn> = {
  site: ['sito', 'sede', 'site'],
  rack: ['rack', 'armadio', 'cabinet'],
  panel: ['patchpanel', 'pannello', 'panel', 'permutatore'],
  socket: ['presa', 'npresa', 'numeropresa', 'socket', 'socketnumber', 'numero', 'number'],
  label: ['nome', 'nomepresa', 'nomedellapresa', 'etichetta', 'name', 'socketname', 'label'],
  device: ['apparato', 'switch', 'dispositivo', 'device'],
  port: ['porta', 'interfaccia', 'port', 'interface'],
  free: ['libera', 'libero', 'free'],
  note: ['nota', 'note', 'notes'],
};

type PortColumn = 'device' | 'name' | 'label' | 'rear' | 'positions' | 'description' | 'peers';

/** NetBox front and rear ports: the headers of its tables, in English and in Italian. */
const PORT_NAMES: Names<PortColumn> = {
  device: ['device', 'dispositivo'],
  name: ['name', 'nome'],
  label: ['label', 'etichetta'],
  // "Rear Port" up to 4.4, then "Mappings"; only the front ports have the first.
  rear: ['rearport', 'portaposteriore', 'mappings', 'mappature'],
  positions: ['positions', 'posizioni'],
  description: ['description', 'descrizione'],
  peers: ['linkpeers', 'linkpeer', 'collegamentotracolleghi'],
};

type CableColumn = 'deviceA' | 'portA' | 'deviceB' | 'portB';

/** NetBox cables: the headers of its table, or the fields of its import. */
const CABLE_NAMES: Names<CableColumn> = {
  deviceA: ['devicea', 'dispositivoa', 'sideadevice'],
  portA: ['terminationa', 'terminazionea', 'sideaname'],
  deviceB: ['deviceb', 'dispositivob', 'sidebdevice'],
  portB: ['terminationb', 'terminazioneb', 'sidebname'],
};

type Columns<K extends string> = Partial<Record<K, number>>;

function columnsOf<K extends string>(header: readonly string[], names: Names<K>): Columns<K> {
  const cells = header.map(plain);
  const out: Columns<K> = {};
  for (const key of Object.keys(names) as K[]) {
    for (const name of names[key]) {
      const at = cells.indexOf(name);
      if (at !== -1) {
        out[key] = at;
        break;
      }
    }
  }
  return out;
}

/** What a table is, from its header. */
export type ImportSourceKind = 'sockets' | 'front-ports' | 'rear-ports' | 'cables' | 'unknown';

export interface ImportSource {
  file: string;
  sheet?: string;
  kind: ImportSourceKind;
  /** Rows after the header. */
  rows: number;
  /** Columns that are needed and are not there. */
  missing: string[];
}

/** A socket as a file says it: where it is, as it is written, and what is behind it. */
export interface SocketEntry {
  source: number;
  line: number;
  site?: string;
  rack?: string;
  panel: string;
  socket: string;
  label?: string;
  device?: string;
  port?: string;
  free?: true;
  note?: string;
  /** Several ports of the client at the other end, and nothing that tells which one. */
  ends?: string[];
}

/** A row that has nothing to do with the patch panels: a cable between two other things. */
export interface OtherRow {
  source: number;
  line: number;
  text: string;
}

export interface SocketTables {
  sources: ImportSource[];
  entries: SocketEntry[];
  /** Rows of NetBox that are not about a patch panel of the racks, or have no cable to use. */
  others: OtherRow[];
}

const oneLine = (text: string | undefined) => text?.replace(/\s+/g, ' ').trim() ?? '';

const YES = new Set(['si', 's', 'x', 'yes', 'y', '1', 'true', 'vero', 'libera', 'libero', 'free']);

/** "PP-01 (A0012)" → "PP-01": the label or the asset tag NetBox adds between brackets. */
export const bare = (text: string) => text.replace(/\s*\([^()]*\)\s*$/, '').trim();

/**
 * The ends NetBox writes in "Link Peers": "SW-01 > Gi1/0/1, SW-02 > Gi1/0/1"; up to 3.4 the
 * device and the port are on two lines.
 */
function linkPeers(text: string | undefined): { device: string; port: string }[] {
  if (!text?.trim()) return [];
  if (text.includes(' > ')) {
    // A comma can be in a name too: a piece without ">" belongs to the one before.
    const pieces: string[] = [];
    for (const piece of text.split(', ')) {
      if (piece.includes(' > ') || pieces.length === 0) pieces.push(piece);
      else pieces[pieces.length - 1] += `, ${piece}`;
    }
    return pieces.flatMap((p) => {
      const at = p.indexOf(' > ');
      return at === -1 ? [] : [{ device: oneLine(p.slice(0, at)), port: oneLine(p.slice(at + 3)) }];
    });
  }
  const lines = text.split(/\r?\n/).map(oneLine).filter(Boolean);
  const out: { device: string; port: string }[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2)
    out.push({ device: lines[i]!, port: lines[i + 1]! });
  return out;
}

/** The patch panels of the racks, and the ports of the client, to read the files with. */
export interface ImportContext {
  racks: RackFile;
  /** The hostnames of the devices of the client, with the names of their physical ports. */
  devices: readonly { hostname: string; ports: readonly string[] }[];
}

interface PanelPlace {
  rack: Rack;
  item: RackItem;
}

const panelsOf = (racks: RackFile): PanelPlace[] =>
  (racks.racks ?? []).flatMap((rack) =>
    rack.items.filter((i) => i.kind === 'patch-panel').map((item) => ({ rack, item })),
  );

/** How the template names a panel: its label, or its unit when it has none. */
export const panelRef = (item: RackItem) => item.label ?? `U${item.unit}`;

const isPanel = (place: PanelPlace, name: string) =>
  [name, bare(name)].some((n) => {
    const key = plain(n);
    return key !== '' && (plain(place.item.label ?? '') === key || `u${place.item.unit}` === key);
  });

/** Finds a device of the client by its name, with or without what NetBox adds to it. */
export function deviceFinder(devices: ImportContext['devices']) {
  const byKey = new Map(devices.map((d) => [hostKey(d.hostname), d]));
  return (name: string) =>
    byKey.get(hostKey(name)) ??
    byKey.get(hostKey(bare(name))) ??
    // The member of a virtual chassis without a name of its own: "SW-01:2 (A0012)".
    byKey.get(hostKey(bare(name).replace(/:\d+$/, '')));
}

/** The readings of a port name, from the one as it is written. */
const PORT_FORMS: ((name: string) => string)[] = [
  (n) => n,
  bare,
  normalizeInterfaceName,
  (n) => normalizeInterfaceName(bare(n)),
  comwareInterfaceName,
  jetstreamInterfaceName,
  aoscxInterfaceName,
  arubaosInterfaceName,
  edgeswitchInterfaceName,
];

/** The port of a device a file means: "Gi1/0/5" for GigabitEthernet1/0/5. */
export function findPort(ports: readonly string[], name: string): string | undefined {
  for (const form of PORT_FORMS) {
    const wanted = form(name).toLowerCase().replace(/\s+/g, '');
    const found = ports.find((p) => p.toLowerCase().replace(/\s+/g, '') === wanted);
    if (found) return found;
  }
  return undefined;
}

/** The number of a NetBox port: "1", "Port 01", "F12", "1/3" is the third of a module. */
export const numberOf = (name: string) =>
  /(\d+)\D*$/.exec(bare(name))?.[1]?.replace(/^0+(?=\d)/, '');

export interface End {
  device: string;
  port: string;
  /** The number of the device in NetBox, when its API says it (#129). */
  id?: number;
}

/** A front or a rear port of NetBox. */
export interface NetboxPort {
  source: number;
  line: number;
  device: string;
  name: string;
  label: string;
  description: string;
  /** The rear port behind a front one. */
  rear: string;
  peers: End[];
}

interface NetboxCable {
  source: number;
  line: number;
  a: End[];
  b: End[];
}

/** What the tables have, before it is put together. */
interface Collected {
  sources: ImportSource[];
  entries: SocketEntry[];
  front: NetboxPort[];
  rear: NetboxPort[];
  cables: NetboxCable[];
}

/** The rows of a title above the header: an installer often writes one. */
const HEADER_WITHIN = 10;

type Header =
  | { kind: 'cables'; at: number; columns: Columns<CableColumn> }
  | { kind: 'sockets'; at: number; columns: Columns<SocketColumn> }
  | { kind: 'ports'; at: number; columns: Columns<PortColumn> };

function headerOf(rows: readonly TableRow[]): Header | null {
  for (let at = 0; at < Math.min(rows.length, HEADER_WITHIN); at++) {
    const cells = rows[at]!.cells;
    const cable = columnsOf(cells, CABLE_NAMES);
    if (cable.portA !== undefined || cable.portB !== undefined)
      return { kind: 'cables', at, columns: cable };
    const template = columnsOf(cells, TEMPLATE_NAMES);
    if (template.panel !== undefined && Object.keys(template).length > 1)
      return { kind: 'sockets', at, columns: template };
    const port = columnsOf(cells, PORT_NAMES);
    if (port.name !== undefined && (port.rear !== undefined || port.positions !== undefined))
      return { kind: 'ports', at, columns: port };
  }
  return null;
}

/** The names of the columns of NetBox, for those that are missing. */
const CABLE_TITLES: Record<CableColumn, string> = {
  deviceA: 'Device A',
  portA: 'Termination A',
  deviceB: 'Device B',
  portB: 'Termination B',
};

function collect(tables: readonly ImportTable[]): Collected {
  const out: Collected = { sources: [], entries: [], front: [], rear: [], cables: [] };
  for (const table of tables) {
    const header = headerOf(table.rows);
    const source = out.sources.length;
    const place = { file: table.file, ...(table.sheet ? { sheet: table.sheet } : {}) };
    const rows = header ? table.rows.slice(header.at + 1) : table.rows;
    const add = (kind: ImportSourceKind, missing: string[] = []) => {
      out.sources.push({ ...place, kind, rows: rows.length, missing });
      return missing.length === 0;
    };
    if (!header) {
      add('unknown');
      continue;
    }
    const cell = (row: TableRow, column: number | undefined) =>
      column === undefined ? '' : (row.cells[column] ?? '');

    if (header.kind === 'cables') {
      const { columns } = header;
      const keys = Object.keys(CABLE_TITLES) as CableColumn[];
      if (
        !add(
          'cables',
          keys.filter((k) => columns[k] === undefined).map((k) => CABLE_TITLES[k]),
        )
      )
        continue;
      // A cable with several terminations has them all in the cell, in order.
      const ends = (row: TableRow, device: CableColumn, port: CableColumn): End[] => {
        const split = (c: CableColumn) =>
          cell(row, columns[c]).split(',').map(oneLine).filter(Boolean);
        const devices = split(device);
        return split(port).map((p, i) => ({ device: devices[i] ?? devices[0] ?? '', port: p }));
      };
      for (const row of rows) {
        out.cables.push({
          source,
          line: row.line,
          a: ends(row, 'deviceA', 'portA'),
          b: ends(row, 'deviceB', 'portB'),
        });
      }
    } else if (header.kind === 'sockets') {
      const { columns } = header;
      if (!add('sockets', columns.socket === undefined ? ['socket'] : [])) continue;
      for (const row of rows) {
        const get = (k: SocketColumn) => oneLine(cell(row, columns[k]));
        const entry: SocketEntry = {
          source,
          line: row.line,
          panel: get('panel'),
          socket: get('socket'),
        };
        for (const k of ['site', 'rack', 'label', 'device', 'port', 'note'] as const) {
          const value = get(k);
          if (value) entry[k] = value;
        }
        if (YES.has(plain(get('free')))) entry.free = true;
        // "libera" is often written where the port goes.
        for (const k of ['device', 'port'] as const) {
          if (!/^(libera|libero|free)$/i.test(entry[k] ?? '')) continue;
          delete entry[k];
          entry.free = true;
        }
        out.entries.push(entry);
      }
    } else {
      const { columns } = header;
      // From 4.5 both kinds have "Positions" and "Mappings": the name NetBox gives to the file
      // tells them apart. Before, only the front ports have the "Rear Port".
      const isRear =
        columns.rear === undefined ||
        (columns.positions !== undefined &&
          /rear|posterior/i.test(`${table.file} ${table.sheet ?? ''}`));
      if (
        !add(isRear ? 'rear-ports' : 'front-ports', columns.device === undefined ? ['Device'] : [])
      )
        continue;
      for (const row of rows) {
        const get = (k: PortColumn) => oneLine(cell(row, columns[k]));
        (isRear ? out.rear : out.front).push({
          source,
          line: row.line,
          device: get('device'),
          name: get('name'),
          label: get('label'),
          description: get('description'),
          rear: get('rear').split(',')[0]!.replace(/:\d+$/, ''),
          peers: linkPeers(cell(row, columns.peers)),
        });
      }
    }
  }
  return out;
}

const deviceKey = (name: string) => plain(bare(name));
const portId = (e: End) => `${deviceKey(e.device)}|${plain(bare(e.port))}`;

/** The socket of a port of NetBox, with what is at the other end of its cable. */
function portEntry(
  row: { source: number; line: number },
  end: End,
  links: readonly End[],
  label = '',
  note = '',
): SocketEntry {
  const distinct = [...new Map(links.map((l) => [portId(l), l])).values()];
  const link = distinct.length === 1 ? distinct[0]! : undefined;
  return {
    source: row.source,
    line: row.line,
    panel: end.device,
    socket: numberOf(end.port) ?? end.port,
    ...(label ? { label } : {}),
    ...(link ? { device: link.device, port: link.port } : {}),
    ...(distinct.length > 1 ? { ends: distinct.map((l) => `${l.device} ${l.port}`) } : {}),
    ...(note ? { note } : {}),
  };
}

/** The sockets of the front ports of NetBox, each with its rear port, or of the rear ports alone. */
export function portEntries(
  front: readonly NetboxPort[],
  rear: readonly NetboxPort[],
  deviceOf: (name: string) => unknown,
  /** What the file of the cables says, by port. */
  cabled: ReadonlyMap<string, End[]> = new Map(),
): { entries: SocketEntry[]; seen: Set<string> } {
  const entries: SocketEntry[] = [];
  const known = (ends: readonly End[]) => ends.filter((e) => deviceOf(e.device));
  // A rear port is the one of a single socket only when one front port is mapped to it: the rear
  // port of a trunk cable has many, and its label is not theirs.
  const endOf = (p: NetboxPort): End => ({ device: p.device, port: p.name });
  const rearOf = (p: NetboxPort): End => ({ device: p.device, port: p.rear || p.name });
  const mapped = new Map<string, number>();
  for (const p of front) {
    const id = portId(rearOf(p));
    mapped.set(id, (mapped.get(id) ?? 0) + 1);
  }
  const rears = new Map(rear.map((p) => [portId(endOf(p)), p]));
  const withFront = new Set(front.map((p) => deviceKey(p.device)));
  const seen = new Set<string>();
  for (const p of front) {
    const id = portId(endOf(p));
    seen.add(id);
    const rearId = portId(rearOf(p));
    const behind = mapped.get(rearId) === 1 ? rears.get(rearId) : undefined;
    const links = [known(p.peers), cabled.get(id) ?? [], known(behind?.peers ?? []), p.peers].find(
      (l) => l.length > 0,
    );
    const label = p.label || behind?.label;
    const note = p.description || behind?.description;
    entries.push(portEntry(p, endOf(p), links ?? [], label, note));
  }
  for (const p of rear) {
    if (withFront.has(deviceKey(p.device))) continue;
    const id = portId(endOf(p));
    seen.add(id);
    const links = [known(p.peers), cabled.get(id) ?? []].find((l) => l.length > 0);
    entries.push(portEntry(p, endOf(p), links ?? [], p.label, p.description));
  }
  return { entries, seen };
}

/**
 * The sockets in the files of one import. Every table is told by its header: the columns of the
 * template, or those of NetBox, whose front ports, rear ports and cables are put together. The
 * port of the switch is at the other end of the cable of the front port, where the patch cord
 * goes; the end of the rear port counts only when it is a port of the client and the front one
 * has none.
 */
export function readSocketTables(
  tables: readonly ImportTable[],
  context: ImportContext,
): SocketTables {
  const { sources, entries, front, rear, cables } = collect(tables);
  const others: OtherRow[] = [];
  const panels = panelsOf(context.racks);
  const deviceOf = deviceFinder(context.devices);
  const inRacks = (e: End) => panels.some((p) => isPanel(p, e.device));

  // The ports of the client at the other end of the cables, by port of a panel.
  const cabled = new Map<string, End[]>();
  const fromCables = new Map<string, { cable: NetboxCable; end: End }>();
  for (const cable of cables) {
    let used = false;
    const pair = (from: End[], to: End[]) =>
      from.forEach((end, i) => {
        // As many ends on both sides: one to one. Otherwise all of them, if one side is single.
        const target = to.length === 1 ? to[0] : from.length === to.length ? to[i] : undefined;
        if (!inRacks(end) || !target || inRacks(target) || !deviceOf(target.device)) return;
        used = true;
        const id = portId(end);
        cabled.set(id, [...(cabled.get(id) ?? []), target]);
        if (!fromCables.has(id)) fromCables.set(id, { cable, end });
      });
    pair(cable.a, cable.b);
    pair(cable.b, cable.a);
    if (used) continue;
    const text = [cable.a, cable.b]
      .map((side) => side.map((e) => `${e.device} ${e.port}`.trim()).join(', '))
      .join(' – ');
    others.push({ source: cable.source, line: cable.line, text });
  }

  const ports = portEntries(front, rear, deviceOf, cabled);
  entries.push(...ports.entries);
  for (const [id, { cable, end }] of fromCables) {
    if (!ports.seen.has(id)) entries.push(portEntry(cable, end, cabled.get(id)!));
  }
  return { sources, entries, others };
}

// What the import would change.

export type ImportProblemKind =
  // The socket is not found: nothing of the row is kept.
  | 'unknown-rack'
  | 'unknown-panel'
  | 'ambiguous-panel'
  | 'bad-socket'
  | 'socket-twice'
  // The port is not taken; the name and the note of the socket are.
  | 'half-port'
  | 'port-and-free'
  | 'ambiguous-port'
  | 'unknown-device'
  | 'unknown-port'
  | 'port-date'
  | 'port-twice'
  | 'port-taken'
  // The text is longer than the racks can keep.
  | 'long-label'
  | 'long-note';

export interface ImportProblem {
  kind: ImportProblemKind;
  /** What is written in the file, or the other socket on the same port. */
  detail: string;
}

/**
 * What becomes of a row: a socket filled where it was empty, a socket whose data change, one that
 * already has something else and is left alone, one that is already like that, a row without
 * data, a row that cannot be placed.
 */
export type ImportStatus = 'new' | 'changed' | 'kept' | 'same' | 'empty' | 'skipped';

export interface ImportRow {
  entry: SocketEntry;
  status: ImportStatus;
  problems: ImportProblem[];
  /** The rack, the panel and the socket, when they are found. */
  rack?: Rack;
  item?: RackItem;
  n?: number;
  before?: PanelSocket;
  after?: PanelSocket;
}

export interface ImportPlan extends Omit<SocketTables, 'entries'> {
  rows: ImportRow[];
}

/** The longest texts rack.json accepts. */
const MAX = { label: 100, note: 500 } as const;

const sameSocket = (a: PanelSocket, b: PanelSocket) =>
  a.label === b.label &&
  a.note === b.note &&
  a.free === b.free &&
  a.device === b.device &&
  a.port === b.port;

const linkOf = (s: PanelSocket | undefined) =>
  s?.device && s.port ? portKey(s.device, s.port) : undefined;

/** A socket with the port, or the lack of one, of another. */
function withLink(socket: PanelSocket, from: PanelSocket): PanelSocket {
  const { device: _d, port: _p, free: _f, ...rest } = socket;
  if (from.device && from.port) return { ...rest, device: from.device, port: from.port };
  return from.free ? { ...rest, free: true } : rest;
}

/**
 * What the files would change in the racks, row by row, with what does not add up. An empty cell
 * never clears what is there. Without `overwrite` what a socket already has stays, and only what
 * it does not have is added.
 */
export function planSocketImport(
  tables: readonly ImportTable[],
  context: ImportContext,
  overwrite = true,
): ImportPlan {
  return planSockets(readSocketTables(tables, context), context, overwrite);
}

/** The same, for sockets already read, whatever they come from. */
export function planSockets(
  { sources, entries, others }: SocketTables,
  context: ImportContext,
  overwrite = true,
): ImportPlan {
  const panels = panelsOf(context.racks);
  const deviceOf = deviceFinder(context.devices);

  const rows = entries.map((entry): ImportRow => {
    const skip = (kind: ImportProblemKind, detail: string): ImportRow => ({
      entry,
      status: 'skipped',
      problems: [{ kind, detail }],
    });
    const inRack = panels.filter(
      (p) =>
        (!entry.site || plain(p.rack.site) === plain(entry.site)) &&
        (!entry.rack || plain(p.rack.name) === plain(entry.rack)),
    );
    const rackExists = (context.racks.racks ?? []).some(
      (r) =>
        (!entry.site || plain(r.site) === plain(entry.site)) &&
        (!entry.rack || plain(r.name) === plain(entry.rack)),
    );
    if (!rackExists)
      return skip('unknown-rack', [entry.site, entry.rack].filter(Boolean).join(' · '));
    const found = inRack.filter((p) => isPanel(p, entry.panel));
    if (found.length === 0) return skip('unknown-panel', entry.panel);
    if (found.length > 1)
      return skip(
        'ambiguous-panel',
        found.map((p) => `${p.rack.site} · ${p.rack.name}`).join(', '),
      );
    const { rack, item } = found[0]!;
    const n = Number(/^\D{0,10}?(\d+)$/.exec(entry.socket)?.[1] ?? 0);
    if (n < 1 || n > (item.ports ?? 24)) return skip('bad-socket', entry.socket);

    const problems: ImportProblem[] = [];
    const before: PanelSocket = socketOf(item, n) ?? { n };
    // What the file says of the socket.
    const said: PanelSocket = { n };
    for (const k of ['label', 'note'] as const) {
      const text = entry[k];
      if (!text) continue;
      if (text.length > MAX[k]) problems.push({ kind: `long-${k}`, detail: text });
      else said[k] = text;
    }
    if (entry.ends) problems.push({ kind: 'ambiguous-port', detail: entry.ends.join(', ') });
    else if (entry.device || entry.port) {
      const written = [entry.device, entry.port].filter(Boolean).join(' ');
      if (entry.free) problems.push({ kind: 'port-and-free', detail: written });
      else if (!entry.device || !entry.port) problems.push({ kind: 'half-port', detail: written });
      else {
        const device = deviceOf(entry.device);
        const port = device ? findPort(device.ports, entry.port) : undefined;
        if (!device) problems.push({ kind: 'unknown-device', detail: entry.device });
        else if (port) Object.assign(said, { device: device.hostname, port });
        else {
          // Excel turns "1/1/2" into a day.
          const kind = /^\d{4}-\d{2}-\d{2}$/.test(entry.port) ? 'port-date' : 'unknown-port';
          problems.push({ kind, detail: written });
        }
      }
    } else if (entry.free) said.free = true;

    let after: PanelSocket = { ...before };
    let filled = false;
    let differs = false;
    for (const k of ['label', 'note'] as const) {
      if (!said[k] || said[k] === before[k]) continue;
      if (before[k]) differs = true;
      else filled = true;
      if (!before[k] || overwrite) after[k] = said[k];
    }
    if ((said.free || linkOf(said)) && !sameLink(said, before)) {
      const had = !!before.free || !!linkOf(before);
      if (had) differs = true;
      else filled = true;
      if (!had || overwrite) after = withLink(after, said);
    }
    const data = Object.keys(said).length > 1;
    const status: ImportStatus =
      differs && overwrite
        ? 'changed'
        : filled
          ? 'new'
          : differs
            ? 'kept'
            : data || problems.length > 0
              ? 'same'
              : 'empty';
    return { entry, status, problems, rack, item, n, before, after };
  });

  // The same socket on two rows: none of them is taken, unless they say the same.
  const bySocket = new Map<string, ImportRow[]>();
  for (const row of rows) {
    if (!row.item || row.status === 'empty') continue;
    const key = `${row.item.id}|${row.n}`;
    bySocket.set(key, [...(bySocket.get(key) ?? []), row]);
  }
  for (const list of bySocket.values()) {
    if (list.length < 2 || list.every((r) => sameSocket(r.after!, list[0]!.after!))) continue;
    for (const row of list) {
      const lines = list.filter((r) => r !== row).map((r) => r.entry.line);
      Object.assign(row, { status: 'skipped', after: row.before });
      row.problems = [{ kind: 'socket-twice', detail: lines.join(', ') }];
    }
  }

  // The same port on two sockets, once everything is in its place. A row refused leaves its
  // socket as it was, which can clash with another one: again, until nothing changes.
  for (let again = true; again;) {
    again = false;
    const links = new Map<string, { place: string; name: string; row?: ImportRow }[]>();
    const planned = new Map(
      rows.filter((r) => r.item && r.after).map((r) => [`${r.item!.id}|${r.n}`, r]),
    );
    for (const { rack, item } of panels) {
      for (let n = 1; n <= (item.ports ?? 24); n++) {
        const place = `${item.id}|${n}`;
        const row = planned.get(place);
        const link = linkOf(row ? row.after : socketOf(item, n));
        if (!link) continue;
        const name = `${rack.name} · ${panelRef(item)} · ${n}`;
        links.set(link, [...(links.get(link) ?? []), { place, name, ...(row ? { row } : {}) }]);
      }
    }
    for (const [link, places] of links) {
      if (places.length < 2) continue;
      const sets = places.filter((p) => p.row && linkOf(p.row.before) !== link);
      for (const p of sets) {
        const row = p.row!;
        const rest = places.filter((x) => x !== p);
        row.problems.push({
          kind: rest.every((x) => sets.includes(x)) ? 'port-twice' : 'port-taken',
          detail: `${row.after!.device} ${row.after!.port} (${rest.map((x) => x.name).join(', ')})`,
        });
        row.after = withLink(row.after!, row.before!);
        if (sameSocket(row.after, row.before!)) row.status = 'same';
        again = true;
      }
    }
  }
  return { sources, others, rows };
}

const sameLink = (a: PanelSocket, b: PanelSocket) =>
  linkOf(a) === linkOf(b) && !!a.free === !!b.free;

/** The rows that change something. */
export const importedRows = (plan: ImportPlan) =>
  plan.rows.filter((r) => r.status === 'new' || r.status === 'changed');

/** The racks with the sockets of the plan: everything else stays as it is. */
export function applySocketImport(file: RackFile, plan: ImportPlan): RackFile {
  const byPanel = new Map<string, ImportRow[]>();
  for (const row of importedRows(plan))
    byPanel.set(row.item!.id, [...(byPanel.get(row.item!.id) ?? []), row]);
  let out = file;
  for (const [itemId, rows] of byPanel) {
    out = withSockets(out, rows[0]!.rack!.id, itemId, (sockets) => [
      ...sockets.filter((s) => !rows.some((r) => r.n === s.n)),
      ...new Map(rows.map((r) => [r.n, r.after!])).values(),
    ]);
  }
  return out;
}

/** A row of the template: a socket of a patch panel of the racks, with what is known of it. */
export type TemplateRow = Omit<PanelSocket, 'n'> & {
  site: string;
  rack: string;
  panel: string;
  socket: number;
};

/** The template to fill in: every socket of the patch panels, from the top of every rack. */
export function socketTemplate(racks: readonly Rack[]): TemplateRow[] {
  return racks.flatMap((rack) =>
    rack.items
      .filter((i) => i.kind === 'patch-panel')
      .sort((a, b) => b.unit - a.unit)
      .flatMap((item) =>
        Array.from({ length: item.ports ?? 24 }, (_, i) => {
          const { n, ...known } = socketOf(item, i + 1) ?? { n: i + 1 };
          return { site: rack.site, rack: rack.name, panel: panelRef(item), socket: n, ...known };
        }),
      ),
  );
}
