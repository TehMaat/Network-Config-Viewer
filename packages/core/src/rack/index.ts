// The racks of a client (#31): for every site one rack or more, with the devices of the client
// and generic items (patch panels, cable managers, shelves, UPS, PDU, blank panels) in their
// units. They are kept in rack.json, in the archive of the client next to map.json, and refer to
// the devices by hostname, never by file: a new version of a configuration keeps them. The
// original files are never touched.

import { hostKey } from '../show/assign';
import { isFirewall, type DeviceModel, type Interface } from '../model/types';
import {
  deviceType,
  frontMember,
  typedPorts,
  type HardwareType,
  type PortMedium,
} from './devicetypes';

export const RACK_FORMAT = 'ncv-rack';

/** What a rack holds: a device of the client, or a generic item. */
export const RACK_ITEM_KINDS = [
  'device',
  'patch-panel',
  'cable-manager',
  'shelf',
  'ups',
  'pdu',
  'blank',
] as const;
export type RackItemKind = (typeof RACK_ITEM_KINDS)[number];

/** Ports of a patch panel. */
export const PATCH_PANEL_PORTS = [24, 48] as const;

/** Heights a rack can have, and an item, in units. */
export const RACK_UNITS = { min: 1, max: 60 } as const;
export const ITEM_UNITS = { min: 1, max: 20 } as const;

export interface RackItem {
  /** Chosen by the app: letters, digits and hyphens. */
  id: string;
  kind: RackItemKind;
  /** The lowest unit the item takes, counted from 1 at the bottom of the rack. */
  unit: number;
  /** Units the item takes. */
  height: number;
  /** The device of the client, by hostname. */
  device?: string;
  /** The member of a stack in this unit; without it, the first one. */
  member?: number;
  /** Ports of a patch panel. */
  ports?: (typeof PATCH_PANEL_PORTS)[number];
  /** Name written on the item: "PP-A", "UPS 1500 VA". */
  label?: string;
  note?: string;
  /** The sockets of a patch panel surveyed or labelled (#32), in the order of their numbers. */
  sockets?: PanelSocket[];
}

/** A socket of a patch panel (#32): its label, and the port behind it or nothing. */
export interface PanelSocket {
  /** Number on the panel, from 1. */
  n: number;
  /** Written on the socket and at the desk: "PDL-101", "Ufficio 2 - presa 4". */
  label?: string;
  /** The port of a device of the client the socket is cabled to: hostname and interface. */
  device?: string;
  port?: string;
  /** Surveyed: nothing is cabled behind it. */
  free?: true;
  note?: string;
}

export interface Rack {
  id: string;
  /** Name of its site, as the map shows it. */
  site: string;
  name: string;
  /** Height in units. */
  units: number;
  items: RackItem[];
}

export interface RackFile {
  format?: typeof RACK_FORMAT;
  version?: 1;
  updatedAt?: string;
  racks?: Rack[];
}

export const EMPTY_RACKS: RackFile = {};

/** True when there is no rack. */
export function isEmptyRacks(file: RackFile | null | undefined): boolean {
  return (file?.racks ?? []).length === 0;
}

/** The racks as they are written in rack.json: only what is there. */
export function rackFile(file: RackFile): RackFile {
  const racks = file.racks ?? [];
  return { format: RACK_FORMAT, version: 1, ...(racks.length > 0 ? { racks } : {}) };
}

/** The racks of the tab added to those of a client: the same id keeps the one of the tab. */
export function mergeRacks(base: RackFile, extra: RackFile): RackFile {
  const added = extra.racks ?? [];
  return {
    racks: [...(base.racks ?? []).filter((r) => !added.some((a) => a.id === r.id)), ...added],
  };
}

// Heights.

/**
 * Units of the devices that the examples and the typical clients have. Desktop FortiGates
 * (40F to 90G) take a unit on their rack mount tray. Unknown models are asked by hand.
 */
const HEIGHTS: [RegExp, number][] = [
  // FortiGate: up to the 900 series one unit, from 1000 two, from 3000 the larger chassis.
  [/^FortiGate[- ]?(\d+)[A-Z]/i, 0],
  [/^FG-?(\d+)[A-Z]/i, 0],
  // FortiSwitch: one unit, also the 3000 series.
  [/^(FortiSwitch|FS-?)\s*\d+/i, 1],
  // Catalyst: 9300, 9200, 3850, 3650, 2960, 1000, 1200 and 1300; the 9500 too.
  [/^(WS-)?C(9[235]\d\d|3[86]50|2960|1000)/i, 1],
  [/^Catalyst\s+(1[0-3]00|9[235]00)/i, 1],
  // Cisco Small Business: SG, SF, SX and CBS.
  [/^(S[GFX]\d{3}|CBS\d{3}|Sx\d{3})/i, 1],
  // Juniper SRX for the branches: 300, 320, 340, 345 and 380.
  [/^SRX3[0-8]\d(?!\d)/i, 1],
];

function fortigateHeight(series: number): number {
  if (series < 1000) return 1;
  if (series < 3000) return 2;
  if (series < 4000) return 3;
  return 4;
}

/**
 * Units a device takes, from its model: the NetBox devicetype-library first (#43), then the
 * table above; undefined when the model is not known.
 */
export function deviceHeight(model: string | undefined): number | undefined {
  const m = model?.trim();
  if (!m) return undefined;
  const typed = deviceType(m)?.height;
  if (typed) return typed;
  for (const [pattern, height] of HEIGHTS) {
    const found = pattern.exec(m);
    if (!found) continue;
    return height === 0 ? fortigateHeight(Number(found[1])) : height;
  }
  return undefined;
}

/** Units of a generic item when it is added. */
export function defaultItemHeight(kind: RackItemKind, ports?: number): number {
  switch (kind) {
    case 'patch-panel':
      return ports === 48 ? 2 : 1;
    case 'ups':
      return 2;
    case 'shelf':
      return 2;
    default:
      return 1;
  }
}

// The front of a device.

/** A port of the front of a device, in the order it is drawn. */
export interface FrontPort {
  name: string;
  /** The port as the configuration has it; undefined for a port only named as a member, or
   * a port of the model that the configuration does not have. */
  interface?: Interface;
  /** Drawn apart, on the right: uplinks of a switch, SFP and HA ports of a FortiGate. */
  uplink: boolean;
  /** Number written on the port. */
  label: string;
  /** From the device type (#43): copper, SFP or QSFP. */
  medium?: PortMedium;
  /** Management port of the device type. */
  mgmt?: boolean;
}

/** The front of a device, or of a member of its stack. */
export interface DeviceFront {
  ports: FrontPort[];
  /** Console ports of the device type, drawn apart and not clickable. */
  consoles: number;
  /** The model in the NetBox devicetype-library, when it is there (#43). */
  type?: HardwareType;
  /** Ports of the configuration that the model does not have, out of its network modules. */
  notInType: string[];
}

const natural = (a: string, b: string) =>
  a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

/** FortiGate ports drawn apart: SFP (x1, a), HA and management. */
const FORTIGATE_APART = /^(x\d+|[ab]|ha\d*|mgmt\d*)$/i;

/** The ports on the front of a device, or of a member of its stack. */
export function frontPorts(model: DeviceModel, member = 1): FrontPort[] {
  return deviceFront(model, member).ports;
}

/**
 * The front of a device: from its model in the NetBox devicetype-library when it is there
 * (#43), with every port of the model, its medium and the ports of the configuration behind
 * them; otherwise from the ports of the configuration only.
 */
export function deviceFront(model: DeviceModel, member = 1): DeviceFront {
  const type = deviceType(model.model);
  if (!type) return { ports: configFront(model, member), consoles: 0, notInType: [] };
  const firewall = isFirewall(model);
  const { ports, left } = typedPorts(type, model, member);
  // The medium of most ports is the front; the others, and management, go apart.
  const counts = new Map<PortMedium, number>();
  for (const p of ports) {
    if (!p.type.mgmt) counts.set(p.type.medium, (counts.get(p.type.medium) ?? 0) + 1);
  }
  const main = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'copper';
  const front: FrontPort[] = ports.map((p) => ({
    name: p.name,
    ...(p.interface ? { interface: p.interface } : {}),
    uplink:
      p.type.mgmt ||
      p.type.medium !== main ||
      (firewall && FORTIGATE_APART.test(p.name)) ||
      (!firewall && !!p.interface?.position?.uplink && p.interface.position.slot >= 1),
    label: p.type.mgmt ? 'M' : portLabel(p.name, p.interface, firewall),
    medium: p.type.medium,
    ...(p.type.mgmt ? { mgmt: true } : {}),
  }));
  // Ports of the configuration the model does not list: those of a network module, or a
  // model read wrong. They are drawn apart all the same.
  const extra = [...left].sort(
    (a, b) =>
      (a.position?.slot ?? 0) - (b.position?.slot ?? 0) ||
      (a.position?.port ?? 0) - (b.position?.port ?? 0) ||
      natural(a.name, b.name),
  );
  const inModule = (i: Interface) => type.modules && (i.position?.slot ?? 0) >= 1;
  for (const i of extra) {
    front.push({
      name: i.name,
      interface: i,
      uplink: true,
      label: portLabel(i.name, i, firewall),
    });
  }
  return {
    ports: front,
    consoles: type.consoles,
    type,
    notInType: extra
      .filter((i) => !inModule(i) && !(i.kind === 'management' && /^mgmt/i.test(i.name)))
      .map((i) => i.name),
  };
}

function portLabel(name: string, iface: Interface | undefined, firewall: boolean): string {
  if (iface?.position) return String(iface.position.port);
  if (firewall || /^(port|wan|x|ha|dmz|internal|lan|mgmt)\d*$/i.test(name)) {
    return fortigateLabel(name);
  }
  return /(\d+)$/.exec(name)?.[1] ?? name.slice(0, 3);
}

/** The front from the ports of the configuration alone (#31). */
function configFront(model: DeviceModel, member: number): FrontPort[] {
  const placed = model.interfaces.filter((i) => i.kind === 'physical' && i.position);
  if (placed.length > 0) {
    return placed
      .filter((i) => frontMember(model, i) === member)
      .sort(
        (a, b) =>
          a.position!.member - b.position!.member ||
          a.position!.slot - b.position!.slot ||
          a.position!.port - b.position!.port,
      )
      .map((i) => ({
        name: i.name,
        interface: i,
        uplink: i.position!.uplink,
        label: String(i.position!.port),
      }));
  }
  // FortiGate: the physical ports of the configuration, with those only named as members of an
  // aggregate or of a hardware switch.
  const byName = new Map<string, Interface | undefined>();
  for (const i of model.interfaces) {
    if (i.kind === 'physical' || i.kind === 'management') byName.set(i.name, i);
  }
  for (const i of model.interfaces) {
    if (i.kind !== 'lag' && i.kind !== 'hard-switch') continue;
    for (const m of i.members ?? []) if (!byName.has(m)) byName.set(m, undefined);
  }
  return [...byName.keys()].sort(natural).map((name) => ({
    name,
    ...(byName.get(name) ? { interface: byName.get(name)! } : {}),
    uplink: FORTIGATE_APART.test(name),
    label: fortigateLabel(name),
  }));
}

/** At most three characters on a port: "10", "W1" for wan1, "H1" for ha1, "M" for mgmt. */
function fortigateLabel(name: string): string {
  const short = name
    .replace(/^(port|internal|lan)(?=\d)/i, '')
    .replace(/^wan/i, 'W')
    .replace(/^ha/i, 'H')
    .replace(/^mgmt/i, 'M')
    .replace(/^dmz/i, 'D');
  return short.toUpperCase().slice(0, 3);
}

/**
 * How a port of a FortiGate is used, for its colour: the VLANs on it (directly, through its
 * aggregate or its hardware switch), an address of its own, or nothing.
 */
export function fortigatePortUse(
  model: DeviceModel,
  port: string,
): { vlans: number[]; l3: boolean; lag?: string; shutdown: boolean } {
  const self = model.interfaces.find((i) => i.name === port);
  const groups = model.interfaces.filter(
    (i) => (i.kind === 'lag' || i.kind === 'hard-switch') && (i.members ?? []).includes(port),
  );
  const carriers = [port, ...groups.map((g) => g.name)];
  const vlans = model.interfaces
    .filter((i) => i.parent && carriers.includes(i.parent) && i.vlanId !== undefined)
    .map((i) => i.vlanId!);
  const l3 = [self, ...groups].some((i) => i && (i.ipv4.length > 0 || i.dhcpClient));
  const lag = groups.find((g) => g.kind === 'lag')?.name;
  return {
    vlans: [...new Set(vlans)].sort((a, b) => a - b),
    l3,
    ...(lag ? { lag } : {}),
    shutdown: self?.shutdown ?? false,
  };
}

// Changes.

/** Units taken by an item: from its lowest unit up. */
export const itemTop = (item: Pick<RackItem, 'unit' | 'height'>) => item.unit + item.height - 1;

/** True when the units fit in the rack and no other item takes them. */
export function fits(
  rack: Pick<Rack, 'units' | 'items'>,
  unit: number,
  height: number,
  ignore?: string,
): boolean {
  if (!Number.isInteger(unit) || !Number.isInteger(height)) return false;
  if (unit < 1 || height < 1 || unit + height - 1 > rack.units) return false;
  return rack.items.every(
    (i) => i.id === ignore || itemTop(i) < unit || i.unit > unit + height - 1,
  );
}

/** The highest free place for an item of that height, or null when there is none. */
export function freeUnit(rack: Pick<Rack, 'units' | 'items'>, height: number): number | null {
  for (let unit = rack.units - height + 1; unit >= 1; unit--) {
    if (fits(rack, unit, height)) return unit;
  }
  return null;
}

/** What does not add up in a rack: items out of it, or on top of each other. */
export interface RackProblem {
  kind: 'outside' | 'overlap' | 'missing-device' | 'not-in-type' | 'other-site';
  items: string[];
  /** The ports of the configuration that the model of the device does not have (#43). */
  ports?: string[];
  /** The site the device is in now, when it is not the site of the rack (#56). */
  site?: string;
}

/**
 * What does not add up in a rack. With `notInType`, also the devices whose configuration has
 * ports that their model does not have: usually a model read or chosen wrong (#43).
 */
export function rackProblems(
  rack: Rack,
  hostnames?: readonly string[],
  notInType?: (item: RackItem) => string[],
  siteOf?: (hostname: string) => string | undefined,
): RackProblem[] {
  const out: RackProblem[] = [];
  for (const i of rack.items) {
    if (i.unit < 1 || itemTop(i) > rack.units) out.push({ kind: 'outside', items: [i.id] });
  }
  for (let a = 0; a < rack.items.length; a++) {
    for (let b = a + 1; b < rack.items.length; b++) {
      const x = rack.items[a]!;
      const y = rack.items[b]!;
      if (!(itemTop(x) < y.unit || x.unit > itemTop(y))) {
        out.push({ kind: 'overlap', items: [x.id, y.id] });
      }
    }
  }
  if (hostnames) {
    const known = new Set(hostnames.map(hostKey));
    for (const i of rack.items) {
      if (i.kind === 'device' && i.device && !known.has(hostKey(i.device))) {
        out.push({ kind: 'missing-device', items: [i.id] });
      }
    }
  }
  if (notInType) {
    for (const i of rack.items) {
      if (i.kind !== 'device') continue;
      const ports = notInType(i);
      if (ports.length > 0) out.push({ kind: 'not-in-type', items: [i.id], ports });
    }
  }
  if (siteOf) {
    for (const i of rack.items) {
      const site = i.kind === 'device' && i.device ? siteOf(i.device) : undefined;
      if (site !== undefined && site !== rack.site) {
        out.push({ kind: 'other-site', items: [i.id], site });
      }
    }
  }
  return out;
}

/**
 * The devices in a rack of a site they are not in any more (#56): moved to another site on the
 * map, they are still in the rack of the site they were in. `siteOf` gives the name of the site
 * of a device as the racks have it, or undefined for a device that is not in the client.
 */
export function devicesInOtherSites(
  file: RackFile,
  siteOf: (hostname: string) => string | undefined,
): { rack: Rack; item: RackItem; site: string }[] {
  return (file.racks ?? []).flatMap((rack) =>
    rack.items.flatMap((item) => {
      const site = item.kind === 'device' && item.device ? siteOf(item.device) : undefined;
      return site !== undefined && site !== rack.site ? [{ rack, item, site }] : [];
    }),
  );
}

/** An item taken out of its rack. */
export function withoutItem(file: RackFile, rackId: string, itemId: string): RackFile {
  return withRack(file, rackId, (r) => ({ ...r, items: r.items.filter((i) => i.id !== itemId) }));
}

/** The items of a device of the client in all the racks: a stack has one per member. */
export function placementsOf(file: RackFile, hostname: string): { rack: Rack; item: RackItem }[] {
  const key = hostKey(hostname);
  return (file.racks ?? []).flatMap((rack) =>
    rack.items
      .filter((i) => i.kind === 'device' && i.device && hostKey(i.device) === key)
      .map((item) => ({ rack, item })),
  );
}

/** A new id for a rack or an item, not used yet. */
export function newRackId(prefix: string, used: Iterable<string>): string {
  const taken = new Set(used);
  for (let n = 1; ; n++) {
    const id = `${prefix}${n}`;
    if (!taken.has(id)) return id;
  }
}

export const allItemIds = (file: RackFile) =>
  (file.racks ?? []).flatMap((r) => r.items.map((i) => i.id));

/** A rack changed: the others stay as they are. */
export function withRack(
  file: RackFile,
  id: string,
  change: (rack: Rack) => Rack | null,
): RackFile {
  const racks = (file.racks ?? []).flatMap((r) => {
    if (r.id !== id) return [r];
    const next = change(r);
    return next ? [next] : [];
  });
  return { ...file, racks };
}

/** An item moved to another unit, when it fits there; otherwise nothing changes. */
export function moveItem(file: RackFile, rackId: string, itemId: string, unit: number): RackFile {
  return withRack(file, rackId, (rack) => {
    const item = rack.items.find((i) => i.id === itemId);
    if (!item || !fits(rack, unit, item.height, itemId)) return rack;
    return { ...rack, items: rack.items.map((i) => (i.id === itemId ? { ...i, unit } : i)) };
  });
}

export * from './devicetypes';
export * from './sockets';
export {
  SOCKET_COLUMNS,
  applySocketImport,
  findPort,
  importedRows,
  panelRef,
  parseCsv,
  planSocketImport,
  readSocketTables,
  socketTemplate,
  type ImportContext,
  type ImportPlan,
  type ImportProblem,
  type ImportProblemKind,
  type ImportRow,
  type ImportSource,
  type ImportSourceKind,
  type ImportStatus,
  type ImportTable,
  type OtherRow,
  type SocketColumn,
  type SocketEntry,
  type SocketTables,
  type TableRow,
  type TemplateRow,
} from './import';
export * from './netbox';
export * from './watch';
