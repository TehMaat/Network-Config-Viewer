// The racks, the patch panels and their sockets from the API of NetBox (#129). The server reads
// it; here the answers become what the racks of the client would be. As with the files (#94),
// NetBox only proposes: what is new, what changes and what does not add up is shown before
// anything is kept, and nothing that is only in the app is ever taken away.

import { hostKey } from '../show/assign';
import {
  allItemIds,
  fits,
  itemTop,
  newRackId,
  RACK_UNITS,
  type Rack,
  type RackFile,
  type RackItem,
  type RackItemKind,
} from './index';
import {
  applySocketImport,
  bare,
  deviceFinder,
  numberOf,
  panelRef,
  plain,
  planSockets,
  portEntries,
  type ImportContext,
  type ImportPlan,
  type NetboxPort,
  type SocketEntry,
} from './import';

/** The answers the server gives back: the lists of NetBox, with only the fields that are used. */
export interface NetboxAnswers {
  version?: string;
  racks?: unknown;
  devices?: unknown;
  types?: unknown;
  front?: unknown;
  rear?: unknown;
}

type Json = Record<string, unknown>;
const record = (value: unknown): Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(record) : []);
const text = (value: unknown): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
/** A number, also written as a string: the units have a decimal. */
const number = (value: unknown): number | undefined => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};

/** The longest name rack.json accepts. */
const MAX_NAME = 100;
const MAX_MEMBER = 16;
const MAX_HEIGHT = 20;

// What NetBox has.

interface Chassis {
  id: number;
  name: string;
  master?: { id: number; name: string };
}

interface NetboxDevice {
  id: number;
  name: string;
  rack: number;
  /** The lowest number of the units it takes; none for what is not in a unit. */
  position?: number;
  rear: boolean;
  height: number;
  model: string;
  /** Its role and its model, that say what it is. */
  about: string;
  chassis?: Chassis;
  member?: number;
  front: NetboxPort[];
  back: NetboxPort[];
}

interface NetboxRack {
  id: number;
  name: string;
  location: string;
  site: number;
  units: number;
  /** The number of the first unit, nearly always 1. */
  start: number;
  /** Numbered from the top. */
  descending: boolean;
  devices: NetboxDevice[];
}

export interface NetboxSite {
  id: number;
  name: string;
  racks: NetboxRack[];
}

/** NetBox has numbers for everything: those of its lists are put together. */
export function readNetbox(answers: NetboxAnswers): NetboxSite[] {
  const types = new Map(
    list(answers.types).map((t) => [number(t.id), { height: number(t.u_height) ?? 1 }]),
  );
  const devices = new Map<number, NetboxDevice>();
  for (const d of list(answers.devices)) {
    const id = number(d.id);
    const rack = number(record(d.rack).id);
    if (id === undefined || rack === undefined) continue;
    const type = record(d.device_type);
    const role = record(d.role);
    const model = text(type.model) || text(type.display);
    const vc = record(d.virtual_chassis);
    const master = record(vc.master);
    const position = number(d.position);
    const member = number(d.vc_position);
    const chassis = number(vc.id);
    const masterId = number(master.id);
    devices.set(id, {
      id,
      name: text(d.name),
      rack,
      ...(position !== undefined && position > 0 ? { position } : {}),
      rear: text(record(d.face).value) === 'rear',
      height: types.get(number(type.id))?.height ?? 1,
      model,
      about: [role.name, role.slug, model].map(text).join(' '),
      ...(chassis !== undefined
        ? {
            chassis: {
              id: chassis,
              name: text(vc.name),
              ...(masterId !== undefined
                ? { master: { id: masterId, name: text(master.name) } }
                : {}),
            },
          }
        : {}),
      ...(member !== undefined ? { member } : {}),
      front: [],
      back: [],
    });
  }

  const rearNames = new Map(list(answers.rear).map((p) => [number(p.id), text(p.name)]));
  const port = (p: Json): NetboxPort => {
    // Up to 4.4 a front port has one rear port; then a list, with the numbers only.
    const mapping = list(p.rear_ports)[0];
    const rear = mapping
      ? rearNames.get(number(mapping.rear_port))
      : text(record(p.rear_port).name);
    return {
      source: 0,
      line: 0,
      device: '',
      name: text(p.name),
      label: text(p.label),
      description: text(p.description),
      rear: rear ?? '',
      // The other end can be another panel, or a wall socket: only the port of a device is behind it.
      peers:
        text(p.link_peers_type) === 'dcim.interface'
          ? list(p.link_peers).map((peer) => {
              const device = record(peer.device);
              const id = number(device.id);
              return {
                device: text(device.name) || text(device.display),
                port: text(peer.name),
                ...(id !== undefined ? { id } : {}),
              };
            })
          : [],
    };
  };
  for (const [answer, side] of [
    [answers.front, 'front'],
    [answers.rear, 'back'],
  ] as const) {
    for (const p of list(answer)) {
      devices.get(number(record(p.device).id) ?? -1)?.[side].push(port(p));
    }
  }

  const sites = new Map<number, NetboxSite>();
  for (const r of list(answers.racks)) {
    const id = number(r.id);
    const at = record(r.site);
    const site = number(at.id);
    if (id === undefined || site === undefined) continue;
    const known = sites.get(site) ?? { id: site, name: text(at.name), racks: [] };
    sites.set(site, known);
    known.racks.push({
      id,
      name: text(r.name) || `#${id}`,
      location: text(record(r.location).name),
      site,
      units: number(r.u_height) ?? 42,
      start: number(r.starting_unit) ?? 1,
      descending: r.desc_units === true,
      devices: [...devices.values()].filter((d) => d.rack === id),
    });
  }
  return [...sites.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
}

// Who a device is in the client.

export interface NetboxContext extends ImportContext {
  devices: readonly {
    hostname: string;
    ports: readonly string[];
    /** Its configuration is of a whole stack. */
    stacked?: boolean;
  }[];
  /** The name of the site of a device of the client, as the racks have it. */
  siteOf(hostname: string): string | undefined;
}

interface Identity {
  /** The hostname of the device of the client. */
  host?: string;
  member?: number;
  /** What it is called in the app. */
  name: string;
}

function identities(sites: readonly NetboxSite[], context: NetboxContext) {
  const find = deviceFinder(context.devices);
  const deviceOf = (name: string) => (name ? find(name) : undefined);
  const stacked = new Set(context.devices.filter((d) => d.stacked).map((d) => d.hostname));
  const all = sites.flatMap((s) => s.racks.flatMap((r) => r.devices));
  // Some start from 0, as Juniper does: in the app the first member is 1.
  const fromZero = new Set(all.filter((d) => d.member === 0).map((d) => d.chassis?.id));
  const out = new Map<number, Identity>();
  for (const d of all) {
    const own = deviceOf(d.name)?.hostname;
    const { chassis } = d;
    const at =
      chassis && d.member !== undefined ? d.member + (fromZero.has(chassis.id) ? 1 : 0) : undefined;
    const whole =
      chassis && (deviceOf(chassis.master?.name ?? '') ?? deviceOf(chassis.name))?.hostname;
    // A member with a configuration of its own is not a member of a stack: a pair of firewalls.
    const host = own ?? whole;
    const member =
      at !== undefined && at <= MAX_MEMBER && (host === undefined || host === whole)
        ? at
        : undefined;
    const label = chassis?.name || chassis?.master?.name;
    const name = d.name || (label && at !== undefined ? `${label}:${at}` : '') || d.model;
    out.set(d.id, {
      ...(host ? { host } : {}),
      // Of a stack every member has its number; elsewhere the first one goes without.
      ...(host && member && (member > 1 || stacked.has(host)) ? { member } : {}),
      name: (name || `NetBox #${d.id}`).slice(0, MAX_NAME),
    });
  }
  return out;
}

/** What an item of NetBox is, when it is not a device of the client. */
const KINDS: [RegExp, RackItemKind][] = [
  [/patch[- ]?panel|permutat/i, 'patch-panel'],
  [/\br?pdu\b|power[- ](distribution|strip)|multipresa/i, 'pdu'],
  [/\bups\b|uninterruptible|gruppo di continuit/i, 'ups'],
  [/(cable|wire)[- ]?(manag|organi)|passacav/i, 'cable-manager'],
  [/(?<!(disk|drive|storage|expansion)[- ])\bshelf\b|mensola|ripiano/i, 'shelf'],
  [/\bblank|filler[- ]panel|\bciec[oh]/i, 'blank'],
];
const kindOf = (d: NetboxDevice, host: string | undefined): RackItemKind =>
  host !== undefined
    ? 'device'
    : d.front.length + d.back.length > 0
      ? 'patch-panel'
      : (KINDS.find(([about]) => about.test(d.about))?.[1] ?? 'device');

/** For every site of NetBox the site of the app it is, or null when nothing says it. */
export function proposedSites(
  sites: readonly NetboxSite[],
  context: NetboxContext,
  names: readonly string[],
): Map<number, string | null> {
  const who = identities(sites, context);
  return new Map(
    sites.map((site): [number, string | null] => {
      const same = names.find((n) => plain(n) === plain(site.name));
      if (same !== undefined) return [site.id, same];
      // Where the devices of the client in its racks are.
      const votes = new Map<string, number>();
      for (const { id } of site.racks.flatMap((r) => r.devices)) {
        const host = who.get(id)?.host;
        const at = host === undefined ? undefined : context.siteOf(host);
        if (at !== undefined) votes.set(at, (votes.get(at) ?? 0) + 1);
      }
      return [site.id, [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null];
    }),
  );
}

// What the import would change.

export type NetboxProblemKind =
  /** Not in a unit of the rack: beside it, or inside another device. */
  | 'no-unit'
  /** Out of the rack, that in the app is not that tall. */
  | 'outside'
  /** Something else is in its units: the detail says what. */
  | 'taken'
  /** Already in the racks, from another device of NetBox. */
  | 'twice'
  /** The patch panel has more sockets than one of the app can have. */
  | 'many-sockets'
  /** Left out, because it is not a device of the client. */
  | 'not-client';

/** 'same' and 'kept' change nothing: already so, or different and left as it is. */
export type NetboxStatus = 'new' | 'changed' | 'kept' | 'same' | 'skipped';

export interface NetboxPlace {
  site: string;
  rack: string;
  unit: number;
  height: number;
}

export interface NetboxItemRow {
  status: NetboxStatus;
  kind: RackItemKind;
  name: string;
  site: string;
  rack: string;
  before?: NetboxPlace;
  after?: NetboxPlace;
  /** What it did not have: its name, or the second half of its sockets. */
  fills?: ('name' | 'sockets')[];
  problems: { kind: NetboxProblemKind; detail: string }[];
}

export interface NetboxRackRow {
  status: Exclude<NetboxStatus, 'skipped'>;
  site: string;
  name: string;
  before?: number;
  after: number;
}

export interface NetboxPlan {
  racks: NetboxRackRow[];
  items: NetboxItemRow[];
  sockets: ImportPlan;
  /** The racks as they would be, without the sockets. */
  file: RackFile;
}

export interface NetboxOptions {
  /** Also what already has something else. */
  overwrite: boolean;
  /** Also the devices that are not of the client. */
  others: boolean;
}

/** The units of a device, counted from 1 at the bottom as the app does. Half a unit takes a whole one. */
function unitsOf(rack: NetboxRack, d: NetboxDevice): { unit: number; height: number } | undefined {
  if (d.position === undefined || d.height <= 0) return undefined;
  const from = d.position - rack.start;
  const bottom = rack.descending ? rack.units - from - d.height : from;
  const unit = Math.floor(bottom) + 1;
  return { unit, height: Math.ceil(bottom + d.height) - unit + 1 };
}

interface Candidate {
  row: NetboxItemRow;
  device: NetboxDevice;
  rackId: string;
  /** As it would be. */
  item: RackItem;
  /** The item it is already. */
  known?: RackItem;
}

const natural = (a: NetboxPort, b: NetboxPort) =>
  a.name.localeCompare(b.name, 'en', { numeric: true });

/** The number of every socket: the one of its port, or its place when two would have the same. */
function socketNumbers(ports: readonly NetboxPort[]): number[] {
  const own = ports.map((p) => Number(numberOf(p.name) ?? 0));
  return own.every((n) => n > 0) && new Set(own).size === own.length
    ? own
    : ports.map((_, i) => i + 1);
}

export function planNetboxImport(
  sites: readonly NetboxSite[],
  /** The site of the app for each one of NetBox; without one, it is not imported. */
  choice: ReadonlyMap<number, string | null>,
  context: NetboxContext,
  { overwrite, others }: NetboxOptions,
): NetboxPlan {
  const who = identities(sites, context);
  const chosen = sites.flatMap((s) => {
    const site = choice.get(s.id);
    return site ? s.racks.map((rack) => ({ rack, site, from: s.name })) : [];
  });

  // The names of the racks: two with the same one in a site have also where they are.
  const nameOf = new Map(chosen.map(({ rack }) => [rack.id, rack.name]));
  const clearer: ((c: (typeof chosen)[number]) => string)[] = [
    ({ rack, from }) => `${rack.name} · ${rack.location || from}`,
    ({ rack }) => `${rack.name} · #${rack.id}`,
  ];
  for (const name of clearer) {
    const key = (c: (typeof chosen)[number]) => `${c.site}|${plain(nameOf.get(c.rack.id)!)}`;
    const count = new Map<string, number>();
    for (const c of chosen) count.set(key(c), (count.get(key(c)) ?? 0) + 1);
    const again = chosen.filter((c) => count.get(key(c))! > 1);
    for (const c of again) nameOf.set(c.rack.id, name(c));
  }

  // The racks.
  const racks: Rack[] = (context.racks.racks ?? []).map((r) => ({ ...r }));
  const rackRows: NetboxRackRow[] = [];
  const target = new Map<number, Rack>();
  for (const { rack, site } of chosen) {
    const name = nameOf.get(rack.id)!.slice(0, MAX_NAME);
    const units = Math.min(rack.units, RACK_UNITS.max);
    const known = racks.find((r) => r.site === site && plain(r.name) === plain(name));
    if (!known) {
      const id = newRackId(
        'r',
        racks.map((r) => r.id),
      );
      const created: Rack = { id, site, name, units, items: [] };
      racks.push(created);
      target.set(rack.id, created);
      rackRows.push({ status: 'new', site, name, after: units });
      continue;
    }
    target.set(rack.id, known);
    const before = known.units;
    const change = before !== units && overwrite && known.items.every((i) => itemTop(i) <= units);
    if (change) known.units = units;
    const status = change ? 'changed' : before === units ? 'same' : 'kept';
    rackRows.push({ status, site, name: known.name, before, after: units });
  }

  // The items: which ones are already there, and where each one goes.
  const items: NetboxItemRow[] = [];
  const candidates: Candidate[] = [];
  /** The item of every patch panel, to give it its sockets. */
  const panels: { device: NetboxDevice; itemId: string }[] = [];
  const used = new Set<string>();
  const devices = new Set<string>();
  const ids = new Set(allItemIds({ racks }));
  const placeOf = (rack: Rack, { unit, height }: RackItem): NetboxPlace => ({
    site: rack.site,
    rack: rack.name,
    unit,
    height,
  });
  // Those in front come first: the app draws only that side.
  const ordered = chosen
    .flatMap(({ rack }) => rack.devices.map((device) => ({ rack, device })))
    .sort((a, b) => Number(a.device.rear) - Number(b.device.rear));
  for (const { rack, device } of ordered) {
    const to = target.get(rack.id)!;
    const { host, member, name } = who.get(device.id)!;
    const kind = kindOf(device, host);
    const row: NetboxItemRow = {
      status: 'skipped',
      kind,
      name: host ? (member ? `${host} · ${member}` : host) : name,
      site: to.site,
      rack: to.name,
      problems: [],
    };
    items.push(row);
    const ports = device.front.length > 0 ? device.front : device.back;
    const size = kind === 'patch-panel' ? Math.max(0, ports.length, ...socketNumbers(ports)) : 0;
    if (size > 48) row.problems.push({ kind: 'many-sockets', detail: String(size) });
    if (kind === 'device' && !host && !others) {
      row.problems.push({ kind: 'not-client', detail: name });
      continue;
    }

    // A device of the client is one, and so is each member of a stack.
    const one = host && `${hostKey(host)}|${member ?? 1}`;
    if (one && devices.has(one)) {
      row.problems.push({ kind: 'twice', detail: row.name });
      continue;
    }
    if (one) devices.add(one);

    const isIt = (i: RackItem) => {
      if (i.kind !== kind) return false;
      if (kind !== 'device') return !!i.label && plain(i.label) === plain(bare(name));
      return (
        (host
          ? hostKey(i.device ?? '') === hostKey(host)
          : plain(i.device ?? '') === plain(name)) && (i.member ?? 1) === (member ?? 1)
      );
    };
    const units = unitsOf(rack, device);
    const everywhere = [to, ...racks.filter((r) => r !== to)];
    // A device is one; a patch panel can have changed rack, but the names of the rest are common.
    const within =
      kind === 'device'
        ? everywhere
        : kind === 'patch-panel'
          ? everywhere.filter((r) => r.site === to.site)
          : [to];
    const free = (r: Rack, is: (i: RackItem) => boolean) =>
      r.items.filter((i) => !used.has(i.id) && is(i)).map((item) => ({ rack: r, item }));
    const same = within.flatMap((r) => free(r, isIt));
    const found =
      // Things without a name have the one of their model: first the one that is there already.
      same.find((s) => s.rack === to && s.item.unit === units?.unit) ??
      same[0] ??
      // One that has no name in the app is the one of the same kind in the same place.
      free(
        to,
        (i) => kind !== 'device' && i.kind === kind && !i.label && i.unit === units?.unit,
      )[0];
    if (found) used.add(found.item.id);

    // Without a place in NetBox, what is already in the rack stays where it is.
    if (!units && !found) {
      row.problems.push({ kind: 'no-unit', detail: row.name });
      continue;
    }
    const label =
      device.name || (kind === 'cable-manager' || kind === 'blank' ? '' : name.slice(0, MAX_NAME));
    const known = found?.item;
    const item: RackItem = known
      ? { ...known }
      : {
          id: newRackId('i', ids),
          kind,
          ...units!,
          ...(kind === 'device' ? { device: host ?? name, ...(member ? { member } : {}) } : {}),
          ...(kind === 'patch-panel' ? { ports: size > 24 ? 48 : 24 } : {}),
        };
    ids.add(item.id);
    used.add(item.id);
    // What it does not have is added; what it has changes only when it is wanted.
    if (kind !== 'device' && !item.label && label) item.label = bare(label);
    if (kind === 'patch-panel' && size > (item.ports ?? 24)) item.ports = 48;
    let differs = false;
    if (known && units) {
      differs = found.rack !== to || known.unit !== units.unit || known.height !== units.height;
      if (differs && overwrite) Object.assign(item, units);
    }
    const moves = differs && overwrite;
    const goes = moves || !known ? to : found!.rack;
    if (known) row.before = placeOf(found!.rack, known);
    row.after = placeOf(goes, item);
    const fills = [
      ...(known && known.label !== item.label ? (['name'] as const) : []),
      ...(known && known.ports !== item.ports ? (['sockets'] as const) : []),
    ];
    const filled = fills.length > 0;
    if (filled) row.fills = fills;
    row.status = !known ? 'new' : moves || filled ? 'changed' : differs ? 'kept' : 'same';
    if (kind === 'patch-panel') panels.push({ device, itemId: item.id });
    if (!known || moves) {
      candidates.push({ row, device, rackId: to.id, item, ...(known ? { known } : {}) });
    } else if (filled) {
      found!.rack.items = found!.rack.items.map((i) => (i.id === item.id ? item : i));
    }
  }

  // Everything goes to its place at once, so that two items can exchange theirs. One that finds
  // something else there stays where it was, which can be the place of another: again, until
  // nothing changes.
  let going = candidates;
  for (;;) {
    const moved = new Set(going.map((c) => c.item.id));
    const layout = new Map(
      racks.map((r) => [r.id, { ...r, items: r.items.filter((i) => !moved.has(i.id)) }]),
    );
    const refused = going.find((c) => {
      const rack = layout.get(c.rackId)!;
      const { unit, height } = c.item;
      if (unit < 1 || height > MAX_HEIGHT || itemTop(c.item) > rack.units) {
        c.row.problems.push({ kind: 'outside', detail: String(rack.units) });
        return true;
      }
      if (!fits(rack, unit, height)) {
        const there = rack.items.filter((i) => itemTop(i) >= unit && i.unit <= itemTop(c.item));
        const names = there.map((i) => i.label ?? i.device ?? panelRef(i));
        c.row.problems.push({ kind: 'taken', detail: names.join(', ') });
        return true;
      }
      rack.items = [...rack.items, c.item];
      return false;
    });
    if (!refused) {
      for (const r of racks) r.items = layout.get(r.id)!.items;
      break;
    }
    going = going.filter((c) => c !== refused);
    refused.row.status = refused.known ? 'kept' : 'skipped';
    if (!refused.known) delete refused.row.after;
  }

  // The sockets, once the panels are in their places.
  const file: RackFile = { ...context.racks, racks };
  const place = new Map(
    racks.flatMap((rack) => rack.items.map((item) => [item.id, { rack, item }])),
  );
  const deviceOf = deviceFinder(context.devices);
  const entries = panels.flatMap(({ device, itemId }): SocketEntry[] => {
    const at = place.get(itemId);
    if (!at) return [];
    const named = (p: NetboxPort): NetboxPort => ({
      ...p,
      device: device.name || `#${device.id}`,
      peers: p.peers.map((peer) => ({
        ...peer,
        device: who.get(peer.id ?? -1)?.host ?? peer.device,
      })),
    });
    const front = device.front.map(named).sort(natural);
    const rear = device.back.map(named).sort(natural);
    const numbers = socketNumbers(front.length > 0 ? front : rear);
    return portEntries(front, rear, deviceOf).entries.flatMap((entry, i) => {
      const n = numbers[i]!;
      if (n > (at.item.ports ?? 24)) return [];
      return {
        ...entry,
        line: n,
        site: at.rack.site,
        rack: at.rack.name,
        panel: panelRef(at.item),
        socket: String(n),
      };
    });
  });
  const source = { file: 'NetBox', kind: 'sockets', rows: entries.length, missing: [] } as const;
  const sockets = planSockets(
    { sources: [{ ...source, missing: [] }], entries, others: [] },
    { ...context, racks: file },
    overwrite,
  );
  return { racks: rackRows, items, sockets, file };
}

const changes = (rows: readonly { status: NetboxStatus }[]) =>
  rows.filter((r) => r.status === 'new' || r.status === 'changed').length;

/** How many racks, items and sockets the plan changes. */
export const netboxChanges = (plan: NetboxPlan) => ({
  racks: changes(plan.racks),
  items: changes(plan.items),
  sockets: plan.sockets.rows.filter((r) => r.status === 'new' || r.status === 'changed').length,
});

/** The racks with everything the plan has: the rest stays as it is. */
export const applyNetboxImport = (plan: NetboxPlan): RackFile =>
  applySocketImport(plan.file, plan.sockets);
