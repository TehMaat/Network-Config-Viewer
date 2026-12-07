// What a rule matches, as sets that can be compared (#20, part 2): ranges of addresses,
// services as protocol and ports, interfaces. The cleanup asks whether a rule holds another
// one (shadowed, redundant) or overlaps it. What cannot be known offline is kept by name:
// two rules with the same FQDN hold each other, but an FQDN is never inside a subnet.

import { ipToInt, maskToPrefix, prefixBounds, wildcardToPrefix } from '../model/ip';
import type {
  AddressMatch,
  DeviceModel,
  LogicalContext,
  ObjectGroup,
  PortMatch,
  ServiceObject,
} from '../model/types';
import { expandObjectGroup } from '../query/acl';
import { portNumber, protocolNumber } from './flow';

// ---- Ranges --------------------------------------------------------------------------

/** Sorted, merged, inclusive ranges of numbers. */
export type Ranges = readonly (readonly [number, number])[];

export const ALL_IPS: Ranges = [[0, 0xffffffff]];
export const ALL_PORTS: Ranges = [[0, 65535]];

export function normalize(list: Iterable<readonly [number, number]>): Ranges {
  const sorted = [...list].filter(([a, b]) => a <= b).sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const [a, b] of sorted) {
    const last = out.at(-1);
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

export const union = (a: Ranges, b: Ranges): Ranges => normalize([...a, ...b]);

export function subtract(a: Ranges, b: Ranges): Ranges {
  let out: [number, number][] = a.map(([x, y]) => [x, y]);
  for (const [lo, hi] of b) {
    const next: [number, number][] = [];
    for (const [x, y] of out) {
      if (hi < x || lo > y) next.push([x, y]);
      else {
        if (lo > x) next.push([x, lo - 1]);
        if (hi < y) next.push([hi + 1, y]);
      }
    }
    out = next;
  }
  return out;
}

/** Whether a holds every number of b. */
export const covers = (a: Ranges, b: Ranges): boolean => subtract(b, a).length === 0;

export function intersects(a: Ranges, b: Ranges): boolean {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const [x1, y1] = a[i]!;
    const [x2, y2] = b[j]!;
    if (x1 <= y2 && x2 <= y1) return true;
    if (y1 < y2) i++;
    else j++;
  }
  return false;
}

const isAll = (r: Ranges, all: Ranges) => covers(r, all);

// ---- Addresses -----------------------------------------------------------------------

/** The addresses a side of a rule matches. */
export interface AddressSet {
  ranges: Ranges;
  /** VIPs: they only match the flows they translate. */
  vips: string[];
  /** Objects whose addresses cannot be known offline (FQDN, geography, Internet Service...). */
  unknown: string[];
  /** A negation or an exclusion of something unknown: nothing can be said. */
  opaque: boolean;
}

export const EMPTY_ADDRESSES: AddressSet = { ranges: [], vips: [], unknown: [], opaque: false };

export function addressUnion(a: AddressSet, b: AddressSet): AddressSet {
  return {
    ranges: union(a.ranges, b.ranges),
    vips: [...new Set([...a.vips, ...b.vips])],
    unknown: [...new Set([...a.unknown, ...b.unknown])],
    opaque: a.opaque || b.opaque,
  };
}

/** Whether every address of b is in a. */
export function addressCovers(a: AddressSet, b: AddressSet): boolean {
  if (b.opaque) return isAll(a.ranges, ALL_IPS) && !a.opaque && b.vips.length === 0;
  if (a.opaque && !isAll(a.ranges, ALL_IPS)) return false;
  if (!covers(a.ranges, b.ranges)) return false;
  if (!b.vips.every((v) => a.vips.includes(v))) return false;
  return b.unknown.every((u) => a.unknown.includes(u) || isAll(a.ranges, ALL_IPS));
}

/** Whether some address is surely in both: unknown objects never make it sure. */
export function addressOverlaps(a: AddressSet, b: AddressSet): boolean {
  if (a.opaque || b.opaque) return false;
  return (
    intersects(a.ranges, b.ranges) ||
    a.vips.some((v) => b.vips.includes(v)) ||
    a.unknown.some((u) => b.unknown.includes(u))
  );
}

/** Whether the two could share an address, if what cannot be known allowed it. */
export function addressMayOverlap(a: AddressSet, b: AddressSet): boolean {
  if (addressOverlaps(a, b)) return true;
  return a.opaque || b.opaque || a.unknown.length > 0 || b.unknown.length > 0;
}

function negateAddresses(set: AddressSet): AddressSet {
  if (set.opaque || set.unknown.length > 0 || set.vips.length > 0) {
    return { ...EMPTY_ADDRESSES, opaque: true };
  }
  return { ...EMPTY_ADDRESSES, ranges: subtract(ALL_IPS, set.ranges) };
}

/** The addresses of a FortiOS address, group (with exclusions) or VIP, each group once. */
function fortiosAddress(
  name: string,
  ctx: LogicalContext,
  model: DeviceModel,
  seen: Set<string>,
): AddressSet {
  if (seen.has(name)) return EMPTY_ADDRESSES;
  seen.add(name);
  const address = ctx.addresses.find((a) => a.name === name);
  if (address) {
    if (address.subnet) {
      const [a, b] = prefixBounds(address.subnet);
      return { ...EMPTY_ADDRESSES, ranges: [[a, b]] };
    }
    if (address.range) {
      const a = ipToInt(address.range.start);
      const b = ipToInt(address.range.end);
      if (a !== null && b !== null) return { ...EMPTY_ADDRESSES, ranges: normalize([[a, b]]) };
    }
    if (address.wildcard) {
      // FortiOS writes the bits to match as 1, like a netmask.
      const prefix = maskToPrefix(address.wildcard.wildcard);
      if (prefix !== null) {
        const [a, b] = prefixBounds({ ip: address.wildcard.ip, prefix });
        return { ...EMPTY_ADDRESSES, ranges: [[a, b]] };
      }
    }
    if (address.type === 'interface-subnet' && address.interface) {
      const iface = model.interfaces.find((i) => i.name === address.interface);
      const ranges = (iface?.ipv4 ?? []).map((p) => prefixBounds(p));
      if (ranges.length > 0) return { ...EMPTY_ADDRESSES, ranges: normalize(ranges) };
    }
    return { ...EMPTY_ADDRESSES, unknown: [name] };
  }
  if (ctx.vips.some((v) => v.name === name)) return { ...EMPTY_ADDRESSES, vips: [name] };
  const group = ctx.addressGroups.find((g) => g.name === name);
  if (!group) return { ...EMPTY_ADDRESSES, unknown: [name] };
  let set = EMPTY_ADDRESSES;
  for (const member of group.members) {
    set = addressUnion(set, fortiosAddress(member, ctx, model, seen));
  }
  if (group.exclude.length > 0) {
    let excluded = EMPTY_ADDRESSES;
    for (const member of group.exclude) {
      excluded = addressUnion(excluded, fortiosAddress(member, ctx, model, new Set()));
    }
    if (excluded.opaque || excluded.unknown.length > 0 || set.unknown.length > 0)
      return { ...EMPTY_ADDRESSES, opaque: true };
    set = { ...set, ranges: subtract(set.ranges, excluded.ranges) };
  }
  return set;
}

/** The addresses of a side of a FortiOS policy (srcaddr, dstaddr), with its negation. */
export function fortiosAddresses(
  names: readonly string[],
  negated: boolean,
  ctx: LogicalContext,
  model: DeviceModel,
): AddressSet {
  let set = EMPTY_ADDRESSES;
  for (const name of names) set = addressUnion(set, fortiosAddress(name, ctx, model, new Set()));
  return negated ? negateAddresses(set) : set;
}

/** The addresses of a side of an ACL entry; missing means any. */
export function aclAddresses(
  match: AddressMatch | undefined,
  groups: readonly ObjectGroup[],
): AddressSet {
  if (!match || match.kind === 'any') return { ...EMPTY_ADDRESSES, ranges: ALL_IPS };
  const single = (ip: string): AddressSet => {
    const v = ipToInt(ip);
    return v === null
      ? { ...EMPTY_ADDRESSES, unknown: [ip] }
      : { ...EMPTY_ADDRESSES, ranges: [[v, v]] };
  };
  switch (match.kind) {
    case 'host':
      return single(match.ip);
    case 'subnet':
      return { ...EMPTY_ADDRESSES, ranges: [prefixBounds(match)] };
    case 'wildcard': {
      const prefix = wildcardToPrefix(match.wildcard);
      if (prefix === null)
        return { ...EMPTY_ADDRESSES, unknown: [`${match.ip} ${match.wildcard}`] };
      return { ...EMPTY_ADDRESSES, ranges: [prefixBounds({ ip: match.ip, prefix })] };
    }
    case 'object-group': {
      if (!groups.some((g) => g.name === match.name))
        return { ...EMPTY_ADDRESSES, unknown: [match.name] };
      let set = EMPTY_ADDRESSES;
      for (const e of expandObjectGroup(match.name, groups)) {
        if (e.kind === 'host') set = addressUnion(set, single(e.ip));
        else if (e.kind === 'subnet')
          set = addressUnion(set, { ...EMPTY_ADDRESSES, ranges: [prefixBounds(e)] });
        else if (e.kind === 'range') {
          const a = ipToInt(e.from);
          const b = ipToInt(e.to);
          set =
            a !== null && b !== null
              ? addressUnion(set, { ...EMPTY_ADDRESSES, ranges: normalize([[a, b]]) })
              : addressUnion(set, { ...EMPTY_ADDRESSES, unknown: [match.name] });
        } else set = addressUnion(set, { ...EMPTY_ADDRESSES, unknown: [match.name] });
      }
      return set;
    }
    case 'other':
      return { ...EMPTY_ADDRESSES, unknown: [match.text] };
  }
}

// ---- Services ------------------------------------------------------------------------

/** A protocol with source and destination ports (ICMP: the destination is the type). */
export interface ServiceTuple {
  /** IP protocol number; -1 is any protocol. */
  protocol: number;
  src: Ranges;
  dst: Ranges;
}

export interface ServiceSet {
  tuples: ServiceTuple[];
  /** Services that cannot be compared (unknown names, other protocols). */
  unknown: string[];
  opaque: boolean;
}

export const EMPTY_SERVICES: ServiceSet = { tuples: [], unknown: [], opaque: false };
export const ANY_SERVICE: ServiceSet = {
  tuples: [{ protocol: -1, src: ALL_PORTS, dst: ALL_PORTS }],
  unknown: [],
  opaque: false,
};

export const serviceUnion = (a: ServiceSet, b: ServiceSet): ServiceSet => ({
  tuples: [...a.tuples, ...b.tuples],
  unknown: [...new Set([...a.unknown, ...b.unknown])],
  opaque: a.opaque || b.opaque,
});

const hasAny = (s: ServiceSet) => s.tuples.some((t) => t.protocol === -1);

/** Whether every flow of b is in a. */
export function serviceCovers(a: ServiceSet, b: ServiceSet): boolean {
  if (hasAny(a) && !a.opaque) return true;
  if (a.opaque || b.opaque) return false;
  if (!b.unknown.every((u) => a.unknown.includes(u))) return false;
  return b.tuples.every((t) => {
    if (t.protocol === -1) return false;
    const same = a.tuples.filter((u) => u.protocol === t.protocol && covers(u.src, t.src));
    return covers(
      same.reduce<Ranges>((r, u) => union(r, u.dst), []),
      t.dst,
    );
  });
}

/** Whether some flow is surely in both. */
export function serviceOverlaps(a: ServiceSet, b: ServiceSet): boolean {
  if (a.opaque || b.opaque) return false;
  if (a.unknown.some((u) => b.unknown.includes(u))) return true;
  return a.tuples.some((t) =>
    b.tuples.some(
      (u) =>
        t.protocol === -1 ||
        u.protocol === -1 ||
        (t.protocol === u.protocol && intersects(t.src, u.src) && intersects(t.dst, u.dst)),
    ),
  );
}

export function serviceMayOverlap(a: ServiceSet, b: ServiceSet): boolean {
  if (serviceOverlaps(a, b)) return true;
  return a.opaque || b.opaque || a.unknown.length > 0 || b.unknown.length > 0;
}

/** The flows of a FortiOS service. */
export function fortiosServiceSet(service: ServiceObject): ServiceSet {
  const ports = (protocol: number, list: ServiceObject['tcp']): ServiceTuple[] =>
    list.map((p) => ({
      protocol,
      src: p.src ? normalize([[p.src.low, p.src.high]]) : ALL_PORTS,
      dst: normalize([[p.dst.low, p.dst.high]]),
    }));
  switch (service.protocol.toUpperCase()) {
    case 'IP':
      return service.protocolNumber
        ? {
            ...EMPTY_SERVICES,
            tuples: [{ protocol: service.protocolNumber, src: ALL_PORTS, dst: ALL_PORTS }],
          }
        : ANY_SERVICE;
    case 'ALL':
      return ANY_SERVICE;
    case 'ICMP':
    case 'ICMP6': {
      const protocol = service.protocol.toUpperCase() === 'ICMP' ? 1 : 58;
      const dst: Ranges =
        service.icmpType === undefined ? [[0, 255]] : [[service.icmpType, service.icmpType]];
      return { ...EMPTY_SERVICES, tuples: [{ protocol, src: ALL_PORTS, dst }] };
    }
    case 'TCP/UDP/SCTP':
      return {
        ...EMPTY_SERVICES,
        tuples: [...ports(6, service.tcp), ...ports(17, service.udp), ...ports(132, service.sctp)],
      };
    default:
      return { ...EMPTY_SERVICES, unknown: [service.name] };
  }
}

function portRanges(match: PortMatch | undefined): Ranges | null {
  if (!match) return ALL_PORTS;
  const values = match.ports.map(portNumber);
  if (values.some((v) => v === undefined)) return null;
  const v = values as number[];
  switch (match.op) {
    case 'eq':
      return normalize(v.map((p) => [p, p] as const));
    case 'neq':
      return subtract(ALL_PORTS, normalize(v.map((p) => [p, p] as const)));
    case 'lt':
      return normalize([[0, v[0]! - 1]]);
    case 'gt':
      return normalize([[v[0]! + 1, 65535]]);
    case 'range':
      return normalize([[v[0]!, v[1]!]]);
  }
}

/** The flows of an access list entry: protocol (or service object group) and ports. */
export function aclServices(
  protocol: string | undefined,
  sourcePort: PortMatch | undefined,
  destinationPort: PortMatch | undefined,
  groups: readonly ObjectGroup[],
): ServiceSet {
  const p = (protocol ?? 'ip').toLowerCase();
  if (p.startsWith('object-group:')) {
    const name = protocol!.slice('object-group:'.length);
    if (!groups.some((g) => g.name === name)) return { ...EMPTY_SERVICES, unknown: [name] };
    let set = EMPTY_SERVICES;
    for (const e of expandObjectGroup(name, groups)) {
      set =
        e.kind === 'service'
          ? serviceUnion(set, aclServices(e.protocol, undefined, e.port, groups))
          : serviceUnion(set, { ...EMPTY_SERVICES, unknown: [name] });
    }
    return set;
  }
  if (p === 'ip' || p === 'ipv4') return ANY_SERVICE;
  const numbers = p === 'tcp-udp' ? [6, 17] : [protocolNumber(p)];
  if (numbers.some((n) => n === undefined)) return { ...EMPTY_SERVICES, unknown: [p] };
  if (numbers[0] === 0) return ANY_SERVICE;
  const src = portRanges(sourcePort);
  const dst = portRanges(destinationPort);
  if (!src || !dst) return { ...EMPTY_SERVICES, unknown: [p] };
  return {
    ...EMPTY_SERVICES,
    tuples: (numbers as number[]).map((protocol) => ({ protocol, src, dst })),
  };
}

// ---- Interfaces ----------------------------------------------------------------------

/** Interfaces of a policy side; null means any. */
export type InterfaceSet = ReadonlySet<string> | null;

/** The interfaces behind the names of a policy side: zones and SD-WAN zones expanded. */
export function fortiosInterfaces(names: readonly string[], ctx: LogicalContext): InterfaceSet {
  // No interface in the rule (ASA global rules): any.
  if (names.length === 0 || names.includes('any')) return null;
  const out = new Set<string>();
  for (const name of names) {
    const zone = ctx.zones.find((z) => z.name === name);
    const members = (ctx.sdwan?.members ?? []).filter(
      (m) => (m.zone ?? 'virtual-wan-link') === name,
    );
    if (zone) for (const i of zone.interfaces) out.add(i);
    else if (members.length > 0) for (const m of members) out.add(m.interface);
    else out.add(name);
  }
  return out;
}

export const interfaceCovers = (a: InterfaceSet, b: InterfaceSet): boolean =>
  a === null || (b !== null && [...b].every((i) => a.has(i)));

export const interfaceOverlaps = (a: InterfaceSet, b: InterfaceSet): boolean =>
  a === null || b === null || [...b].some((i) => a.has(i));

export function interfaceUnion(a: InterfaceSet, b: InterfaceSet): InterfaceSet {
  if (a === null || b === null) return null;
  return new Set([...a, ...b]);
}
