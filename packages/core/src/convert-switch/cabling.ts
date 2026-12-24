// The new switch in its rack and the cables of the sockets (#98): where each of its members goes,
// the port proposed for every socket of the patch panels, the crossings before and after, and how
// long each cable is. The configuration follows the socket: the port of the new switch takes what
// the old one had. Everything is an estimate from the units and the columns of the fronts; the
// racks of the client are never changed here.

import {
  allItemIds,
  deviceHeight,
  fits,
  itemTop,
  newRackId,
  portKey,
  type PanelSocket,
  type Rack,
  type RackFile,
  type RackItem,
} from '../rack';
import { hostKey } from '../show/assign';
import { layer2 } from './layer2';
import {
  portId,
  type CablingStrategy,
  type NewMember,
  type PortChoice,
  type SourcePort,
  type SwitchPlan,
  type SwitchSource,
  type SwitchTargetInfo,
  type TargetSwitchPort,
} from './types';

// ---- The fronts, in columns -----------------------------------------------------------

/** Extra room every six columns, and before the uplinks, in columns: as the fronts are drawn. */
const GROUP_GAP = 0.375;
const BLOCK_GAP = 0.875;

/** A place on a front: its column, from 0, and its row, 0 on top. */
export interface FrontSpot {
  x: number;
  row: number;
  /** One row, in the middle, or two. */
  rows: 1 | 2;
}

const columnX = (column: number) => column + Math.floor(column / 6) * GROUP_GAP;

/** The place of a socket: a panel of 24 has one row, one of 48 has two. */
export function socketSpot(ports: number, n: number): FrontSpot {
  if (ports <= 24) return { x: columnX(n - 1), row: 0, rows: 1 };
  return { x: columnX(Math.floor((n - 1) / 2)), row: (n - 1) % 2, rows: 2 };
}

/** The places of the ports of a member: odd ones on top, even ones below, the uplinks apart. */
export function portSpots(
  ports: readonly { name: string; index: number; uplink: boolean }[],
): Map<string, FrontSpot> {
  const out = new Map<string, FrontSpot>();
  let from = 0;
  for (const half of [ports.filter((p) => !p.uplink), ports.filter((p) => p.uplink)]) {
    if (half.length === 0) continue;
    // Two line cards have the same numbers: then the order counts.
    const plain = new Set(half.map((p) => p.index)).size === half.length;
    let end = from;
    half.forEach((p, i) => {
      const n = plain ? p.index - 1 : i;
      const x = from + columnX(Math.floor(n / 2));
      out.set(p.name, { x, row: n % 2, rows: 2 });
      end = Math.max(end, x + 1);
    });
    from = end + BLOCK_GAP;
  }
  return out;
}

// ---- The sockets behind the old ports --------------------------------------------------

/** A socket of a patch panel cabled to a port of one of the old switches. */
export interface CabledSocket {
  /** The old port (see portId). */
  id: string;
  device: string;
  port: string;
  rack: string;
  item: string;
  /** Name of the panel. */
  panel?: string;
  n: number;
  label?: string;
  spot: FrontSpot;
  /** Middle of the panel, in units from the bottom of its rack. */
  y: number;
}

const middle = (item: Pick<RackItem, 'unit' | 'height'>) => item.unit + (item.height - 1) / 2;

const hostOf = (s: SwitchSource) => hostKey(s.model.hostname ?? s.key);

/** The sockets of the client on the ports of the old switches: the first one on each port. */
export function cabledSockets(racks: RackFile, sources: readonly SwitchSource[]): CabledSocket[] {
  const ports = new Map<string, { device: string; port: string }>();
  for (const s of sources)
    for (const i of s.model.interfaces)
      if (i.kind === 'physical')
        ports.set(portKey(hostOf(s), i.name), { device: s.key, port: i.name });
  return panelSockets(racks, (s) => ports.get(portKey(s.device, s.port)));
}

/** The sockets on the ports that `portOf` knows, rack by rack and from the top. */
function panelSockets(
  racks: RackFile,
  portOf: (s: { device: string; port: string }) => { device: string; port: string } | undefined,
): CabledSocket[] {
  const out: CabledSocket[] = [];
  const seen = new Set<string>();
  for (const rack of racks.racks ?? [])
    for (const item of [...rack.items].sort((a, b) => b.unit - a.unit))
      for (const s of item.sockets ?? []) {
        const at = s.device && s.port ? portOf({ device: s.device, port: s.port }) : undefined;
        if (!at) continue;
        const id = portId(at.device, at.port);
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({
          id,
          ...at,
          rack: rack.id,
          item: item.id,
          ...(item.label ? { panel: item.label } : {}),
          n: s.n,
          ...(s.label ? { label: s.label } : {}),
          spot: socketSpot(item.ports ?? 24, s.n),
          y: middle(item),
        });
      }
  return out;
}

// ---- The members in the rack ------------------------------------------------------------

/** Where a member of the new switch goes. */
export interface MemberPlace {
  member: number;
  model: string;
  height: number;
  /** Absent: no place known. */
  rack?: string;
  unit?: number;
  /** Chosen by the user, not proposed. */
  chosen: boolean;
  /** The rack is not there any more; the units are out of it, or taken by something else. */
  problem?: 'no-rack' | 'taken';
}

const oldItems = (racks: RackFile, sources: readonly SwitchSource[]) => {
  const hosts = sources.map(hostOf);
  const of = (i: RackItem) =>
    i.kind === 'device' && i.device ? hosts.indexOf(hostKey(i.device)) : -1;
  return (racks.racks ?? [])
    .flatMap((rack) => rack.items.map((item) => ({ rack, item, source: of(item) })))
    .filter((x) => x.source >= 0)
    .sort((a, b) => a.source - b.source || (a.item.member ?? 1) - (b.item.member ?? 1));
};

/** The racks without the old switches: their units are free for the new one. */
function racksWithout(racks: RackFile, sources: readonly SwitchSource[]): Rack[] {
  const out = new Set(oldItems(racks, sources).map((o) => o.item.id));
  return (racks.racks ?? []).map((r) => ({
    ...r,
    items: r.items.filter((i) => !out.has(i.id)),
  }));
}

const placed = (p: MemberPlace): RackItem => ({
  id: `new-${p.member}`,
  kind: 'device',
  unit: p.unit!,
  height: p.height,
});

/**
 * Where the members go: what the user chose, or the place of the old switches in their order, or
 * the nearest free unit of the same rack.
 */
export function memberPlaces(
  racks: RackFile,
  sources: readonly SwitchSource[],
  members: readonly NewMember[],
): MemberPlace[] {
  const free = racksWithout(racks, sources);
  const old = oldItems(racks, sources);
  const out: MemberPlace[] = members.map((m, i) => ({
    member: i + 1,
    model: m.model,
    height: deviceHeight(m.model) ?? 1,
    chosen: false,
  }));
  const put = (place: MemberPlace, rack: Rack, unit: number) => {
    place.rack = rack.id;
    place.unit = unit;
    rack.items.push(placed(place));
  };
  members.forEach((m, i) => {
    if (!m.rack || !m.unit) return;
    const place = out[i]!;
    place.chosen = true;
    const rack = free.find((r) => r.id === m.rack);
    if (!rack) {
      place.problem = 'no-rack';
      return;
    }
    if (!fits(rack, m.unit, place.height)) place.problem = 'taken';
    put(place, rack, m.unit);
  });
  const spots = [...old];
  let last: { rack: string; unit: number } | undefined;
  for (const place of out) {
    if (place.chosen) {
      if (place.unit !== undefined) last = { rack: place.rack!, unit: place.unit };
      continue;
    }
    for (let spot = spots.shift(); spot; spot = spots.shift()) {
      const rack = free.find((r) => r.id === spot!.rack.id)!;
      // Aligned on top, where the old one was.
      const unit = [itemTop(spot.item) - place.height + 1, spot.item.unit].find((u) =>
        fits(rack, u, place.height),
      );
      if (unit === undefined) continue;
      put(place, rack, unit);
      break;
    }
    if (place.unit === undefined) {
      const near = last ?? (old[0] && { rack: old[0].rack.id, unit: old[0].item.unit });
      const rack = near && free.find((r) => r.id === near.rack);
      const unit =
        rack &&
        Array.from({ length: rack.units }, (_, i) => i + 1)
          .filter((u) => fits(rack, u, place.height))
          .sort((a, b) => Math.abs(a - near.unit) - Math.abs(b - near.unit) || b - a)[0];
      if (rack && unit) put(place, rack, unit);
    }
    if (place.unit !== undefined) last = { rack: place.rack!, unit: place.unit };
  }
  return out;
}

/** The units a member can go in: the old switches are out of the rack, the other members not. */
export function freePlaces(
  racks: RackFile,
  sources: readonly SwitchSource[],
  places: readonly MemberPlace[],
  member: number,
): { rack: Rack; units: number[] }[] {
  const own = places.find((p) => p.member === member);
  const height = own?.height ?? 1;
  return racksWithout(racks, sources).map((rack) => {
    for (const p of places)
      if (p.member !== member && p.rack === rack.id && p.unit !== undefined)
        rack.items.push(placed(p));
    return {
      rack,
      units: Array.from({ length: rack.units }, (_, i) => rack.units - i).filter((u) =>
        fits(rack, u, height),
      ),
    };
  });
}

// ---- The ports proposed -------------------------------------------------------------------

/** What a wrong port costs: more than any distance in a rack. */
const WRONG = 1e5;
const NO_PLACE = 1e7;
/** A unit up or down is worth less than two columns: a straight cable is better than a near one. */
const PER_UNIT = 3;

/**
 * The assignment of least cost: for every row its column (Hungarian algorithm, with potentials).
 * There are at least as many columns as rows.
 */
function assignment(cost: readonly (readonly number[])[], columns: number): number[] {
  const n = cost.length;
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(columns + 1).fill(0);
  const match = new Array<number>(columns + 1).fill(0);
  const way = new Array<number>(columns + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    match[0] = i;
    let j0 = 0;
    const min = new Array<number>(columns + 1).fill(Infinity);
    const used = new Array<boolean>(columns + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = match[j0]!;
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= columns; j++) {
        if (used[j]) continue;
        const value = cost[i0 - 1]![j - 1]! - u[i0]! - v[j]!;
        if (value < min[j]!) {
          min[j] = value;
          way[j] = j0;
        }
        if (min[j]! < delta) {
          delta = min[j]!;
          j1 = j;
        }
      }
      for (let j = 0; j <= columns; j++)
        if (used[j]) {
          u[match[j]!]! += delta;
          v[j]! -= delta;
        } else min[j]! -= delta;
      j0 = j1;
    } while (match[j0] !== 0);
    do {
      const j1 = way[j0]!;
      match[j0] = match[j1]!;
      j0 = j1;
    } while (j0);
  }
  const out = new Array<number>(n).fill(-1);
  for (let j = 1; j <= columns; j++) if (match[j]) out[match[j]! - 1] = j - 1;
  return out;
}

/** The VLAN a port is grouped by: the one without a tag; a trunk has none. */
function groupVlan(sources: readonly SwitchSource[], port: SourcePort): number {
  const model = sources.find((s) => s.key === port.device)?.model;
  const i = model?.interfaces.find((x) => x.name === port.port);
  const l2 = model && i && layer2(model, i);
  return l2?.untagged ?? Infinity;
}

/** The port that does not have what the old one needs: PoE, copper or fibre, front or uplink. */
const wrong = (from: SourcePort, to: TargetSwitchPort) =>
  Number(from.uplink !== to.uplink) +
  Number(from.poe && !to.poe) +
  Number(!!from.medium && from.medium !== to.medium);

/**
 * The port of the new switch proposed for every socket, by the old port: on the same column, or
 * the nearest one without crossings; or one VLAN after the other. The ports the user chose, and
 * those not to carry, are left as they are.
 */
export function cablePorts(
  strategy: CablingStrategy,
  sockets: readonly CabledSocket[],
  sources: readonly SwitchSource[],
  ports: readonly SourcePort[],
  target: SwitchTargetInfo,
  places: readonly MemberPlace[],
  chosen: SwitchPlan['ports'],
): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set(
    ports.flatMap((p) => {
      const c = chosen[p.device]?.[p.port];
      return c?.port && !c.skip ? [c.port] : [];
    }),
  );
  const byId = new Map(ports.map((p) => [portId(p.device, p.port), p]));
  const wanted = sockets.flatMap((socket) => {
    const port = byId.get(socket.id);
    const choice = port && chosen[port.device]?.[port.port];
    return !port || port.internal || choice?.port || choice?.skip ? [] : [{ socket, port }];
  });
  const free = target.ports.filter((p) => !p.mgmt && !taken.has(p.name));
  if (wanted.length === 0 || free.length === 0) return out;

  if (strategy === 'vlan') {
    const open = new Set(free);
    const vlans = new Map(wanted.map((w) => [w.socket.id, groupVlan(sources, w.port)]));
    // The order of the sockets is that of the racks, of the panels from the top, of the numbers.
    const order = [...wanted].sort((a, b) => {
      const [x, y] = [vlans.get(a.socket.id)!, vlans.get(b.socket.id)!];
      return x === y ? 0 : x - y;
    });
    for (const { socket, port } of order) {
      let best: TargetSwitchPort | undefined;
      for (const p of open) if (!best || wrong(port, p) < wrong(port, best)) best = p;
      if (!best) break;
      open.delete(best);
      out.set(socket.id, best.name);
    }
    return out;
  }

  const spots = targetSpots(target);
  const where = new Map(places.map((p) => [p.member, p]));
  const cost = wanted.map(({ socket, port }) => {
    const row = free.map((p) => {
      const spot = spots.get(p.name)!;
      const place = where.get(p.member);
      const dx = spot.x - socket.spot.x;
      let value = dx * dx + wrong(port, p) * WRONG;
      if (place?.rack === socket.rack && place.unit !== undefined) {
        const dy = socket.y - middle({ unit: place.unit, height: place.height });
        value += Math.abs(dy) * PER_UNIT;
        // From above on the upper row, from below on the lower one; of two that come from the
        // side to the same column, the one from further away goes past the other.
        if (dy > 0 !== (spot.row === 0)) value += 0.5 - Math.abs(dx) * 0.01;
      } else {
        value += p.member * PER_UNIT + spot.row * 0.5;
      }
      return value;
    });
    // More sockets than ports: some stay without one.
    while (row.length < wanted.length) row.push(NO_PLACE);
    return row;
  });
  assignment(cost, Math.max(free.length, wanted.length)).forEach((column, i) => {
    const port = free[column];
    if (port) out.set(wanted[i]!.socket.id, port.name);
  });
  return out;
}

const targetSpots = (target: SwitchTargetInfo): Map<string, FrontSpot> => {
  const out = new Map<string, FrontSpot>();
  for (const m of target.members)
    for (const [name, spot] of portSpots(
      target.ports.filter((p) => p.member === m.member && !p.mgmt),
    ))
      out.set(name, spot);
  return out;
};

// ---- The cables -----------------------------------------------------------------------------

/** The lengths patch cords are sold in, in metres. */
export const CABLE_LENGTHS = [0.5, 1, 1.5, 2, 3, 5] as const;
const UNIT_CM = 4.45;
const COLUMN_CM = 1.7;
/** For the bends and the plugs, at both ends. */
const SLACK_CM = 30;

/** The cord for a distance in units and columns. */
export function cableLength(units: number, columns: number): number {
  const cm = Math.abs(units) * UNIT_CM + Math.abs(columns) * COLUMN_CM + SLACK_CM;
  return CABLE_LENGTHS.find((l) => l * 100 >= cm) ?? CABLE_LENGTHS.at(-1)!;
}

/** The end of a cable on a switch in a rack. */
export interface CableEnd {
  rack: string;
  /** Middle of the switch, in units from the bottom. */
  y: number;
  spot: FrontSpot;
  /** In metres; absent when the panel is in another rack. */
  length?: number;
}

export interface PlannedCable extends CabledSocket {
  /** VLAN without a tag; absent for a trunk. */
  vlan?: number;
  /** The port of the new switch; absent when the socket stays without one. */
  target?: string;
  /** Absent when the switch is not in a rack. */
  before?: CableEnd;
  after?: CableEnd;
}

export interface SwitchCabling {
  strategy: CablingStrategy;
  places: MemberPlace[];
  cables: PlannedCable[];
  /** Cables that cross another one, pair by pair, inside each rack. */
  crossings: { before: number; after: number };
  /** The racks with the panels, the old switches or the new one, in the order of the file. */
  racks: string[];
}

interface Segment {
  rack: string;
  a: readonly [number, number];
  b: readonly [number, number];
}

const EPSILON = 1e-9;
const side = (p: Segment['a'], q: Segment['a'], r: Segment['a']) => {
  const v = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return Math.abs(v) < EPSILON ? 0 : Math.sign(v);
};
/** The two cross in the middle; ends that touch, or one along the other, do not count. */
const crosses = (s: Segment, t: Segment) =>
  s.rack === t.rack &&
  side(s.a, s.b, t.a) * side(s.a, s.b, t.b) < 0 &&
  side(t.a, t.b, s.a) * side(t.a, t.b, s.b) < 0;

/**
 * The rows do not count: two cables to the same column, or to the same port, do not cross.
 */
function crossings(cables: readonly PlannedCable[], when: 'before' | 'after'): number {
  const lines = cables.flatMap((c): Segment[] => {
    const end = c[when];
    return end && end.rack === c.rack
      ? [
          {
            rack: c.rack,
            a: [c.spot.x, c.y],
            b: [end.spot.x, end.y],
          },
        ]
      : [];
  });
  let count = 0;
  for (let i = 0; i < lines.length; i++)
    for (let j = i + 1; j < lines.length; j++) if (crosses(lines[i]!, lines[j]!)) count++;
  return count;
}

/** The cables of the sockets, today and after the change, for the ports as they are chosen. */
export function planCabling(
  strategy: CablingStrategy,
  racks: RackFile,
  sockets: readonly CabledSocket[],
  sources: readonly SwitchSource[],
  ports: readonly SourcePort[],
  target: SwitchTargetInfo,
  places: MemberPlace[],
  choices: Readonly<Record<string, PortChoice>>,
): SwitchCabling {
  const byId = new Map(ports.map((p) => [portId(p.device, p.port), p]));
  const oldSpots = new Map<string, FrontSpot>();
  const members = new Map<string, SourcePort[]>();
  for (const p of ports) {
    const key = portId(p.device, String(p.member));
    members.set(key, [...(members.get(key) ?? []), p]);
  }
  for (const list of members.values())
    for (const [name, spot] of portSpots(
      list.map((p) => ({ name: portId(p.device, p.port), index: p.index, uplink: p.uplink })),
    ))
      oldSpots.set(name, spot);
  const old = oldItems(racks, sources);
  const newSpots = targetSpots(target);
  const targets = new Map(target.ports.map((p) => [p.name, p]));

  const end = (c: CabledSocket, rack: string, y: number, spot: FrontSpot): CableEnd => ({
    rack,
    y,
    spot,
    ...(rack === c.rack ? { length: cableLength(c.y - y, c.spot.x - spot.x) } : {}),
  });
  const cables = sockets.flatMap((c): PlannedCable[] => {
    const port = byId.get(c.id);
    if (!port) return [];
    const at = old.find(
      (o) => sources[o.source]!.key === c.device && (o.item.member ?? 1) === port.member,
    );
    const choice = choices[c.id];
    const to = choice?.port && !choice.skip ? targets.get(choice.port) : undefined;
    const place = to && places.find((p) => p.member === to.member);
    const vlan = groupVlan(sources, port);
    return [
      {
        ...c,
        ...(Number.isFinite(vlan) ? { vlan } : {}),
        ...(to ? { target: to.name } : {}),
        ...(at ? { before: end(c, at.rack.id, middle(at.item), oldSpots.get(c.id)!) } : {}),
        ...(to && place?.rack && place.unit !== undefined
          ? {
              after: end(
                c,
                place.rack,
                middle({ unit: place.unit, height: place.height }),
                newSpots.get(to.name)!,
              ),
            }
          : {}),
      },
    ];
  });
  const seen = new Set([
    ...cables.map((c) => c.rack),
    ...old.map((o) => o.rack.id),
    ...places.flatMap((p) => (p.rack ? [p.rack] : [])),
  ]);
  return {
    strategy,
    places,
    cables,
    crossings: { before: crossings(cables, 'before'), after: crossings(cables, 'after') },
    racks: (racks.racks ?? []).map((r) => r.id).filter((id) => seen.has(id)),
  };
}

/**
 * The cabling once the racks of the client have the new switch (#100): the sockets are on its
 * ports, and the choices say which old port each one had. There is no "before" any more.
 */
export function doneCabling(
  racks: RackFile,
  target: SwitchTargetInfo,
  members: readonly NewMember[],
  sources: readonly SwitchSource[],
  ports: readonly SourcePort[],
  choices: SwitchPlan['ports'],
): SwitchCabling {
  const places = members.map((m, i): MemberPlace => ({
    member: i + 1,
    model: m.model,
    height: deviceHeight(m.model) ?? 1,
    chosen: true,
    ...(m.rack && m.unit ? { rack: m.rack, unit: m.unit } : {}),
  }));
  const origin = new Map<string, SourcePort>();
  for (const p of ports) {
    const choice = choices[p.device]?.[p.port];
    if (choice?.port && !choice.skip) origin.set(portKey(target.hostname, choice.port), p);
  }
  const targets = new Map(target.ports.map((p) => [portKey(target.hostname, p.name), p]));
  const spots = targetSpots(target);
  const cables = panelSockets(racks, (s) => {
    const p = origin.get(portKey(s.device, s.port));
    return p && { device: p.device, port: p.port };
  }).map((c): PlannedCable => {
    const p = ports.find((x) => x.device === c.device && x.port === c.port)!;
    const to = targets.get(portKey(target.hostname, choices[p.device]![p.port]!.port!));
    const place = to && places.find((x) => x.member === to.member);
    const vlan = groupVlan(sources, p);
    const y = place?.unit !== undefined && middle({ unit: place.unit, height: place.height });
    const spot = to && spots.get(to.name);
    return {
      ...c,
      ...(Number.isFinite(vlan) ? { vlan } : {}),
      ...(to ? { target: to.name } : {}),
      ...(spot && place?.rack && y !== undefined && y !== false
        ? {
            after: {
              rack: place.rack,
              y,
              spot,
              ...(place.rack === c.rack ? { length: cableLength(c.y - y, c.spot.x - spot.x) } : {}),
            },
          }
        : {}),
    };
  });
  const seen = new Set([
    ...cables.map((c) => c.rack),
    ...places.flatMap((p) => (p.rack ? [p.rack] : [])),
  ]);
  return {
    strategy: 'number',
    places,
    cables,
    crossings: { before: 0, after: crossings(cables, 'after') },
    racks: (racks.racks ?? []).map((r) => r.id).filter((id) => seen.has(id)),
  };
}

/** How many cables of each length: 0.5 m first. */
export function cableTotals(
  cables: readonly PlannedCable[],
  when: 'before' | 'after',
): { length: number; count: number }[] {
  return CABLE_LENGTHS.map((length) => ({
    length,
    count: cables.filter((c) => c[when]?.length === length).length,
  })).filter((t) => t.count > 0);
}

/**
 * The racks after the change: the new switch in its units in place of the old ones, and the
 * sockets on its ports. A copy: the racks of the client stay as they are.
 */
export function racksAfter(
  racks: RackFile,
  sources: readonly SwitchSource[],
  target: SwitchTargetInfo,
  cabling: SwitchCabling,
): RackFile {
  const out = new Set(oldItems(racks, sources).map((o) => o.item.id));
  const to = new Map(cabling.cables.map((c) => [`${c.item}|${c.n}`, c.target]));
  const ids = new Set(allItemIds(racks));
  const added = (rack: string): RackItem[] =>
    cabling.places.flatMap((p) => {
      if (p.rack !== rack || p.unit === undefined) return [];
      const id = newRackId('i', ids);
      ids.add(id);
      return [
        {
          id,
          kind: 'device',
          unit: p.unit,
          height: p.height,
          device: target.hostname,
          ...(cabling.places.length > 1 ? { member: p.member } : {}),
        },
      ];
    });
  const moved = (item: RackItem, s: PanelSocket): PanelSocket => {
    const key = `${item.id}|${s.n}`;
    if (!to.has(key)) return s;
    const { device: _device, port: _port, ...rest } = s;
    const port = to.get(key);
    return port ? { ...rest, device: target.hostname, port } : rest;
  };
  return {
    ...racks,
    racks: (racks.racks ?? []).map((r) => ({
      ...r,
      items: [
        ...r.items
          .filter((i) => !out.has(i.id))
          .map((i) => (i.sockets ? { ...i, sockets: i.sockets.map((s) => moved(i, s)) } : i)),
        ...added(r.id),
      ],
    })),
  };
}
