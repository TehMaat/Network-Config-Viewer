// Addresses, groups and services of the source as FortiOS objects (#69): the names within the
// limits of FortiOS and unique, the objects written inside the rules with a name of their own,
// and the services equal to a predefined one replaced by it.

import { builtinAddresses, builtinServices } from '../drivers/fortios-builtins';
import { intToIp, ipToInt, prefixBounds } from '../model/ip';
import type {
  AddressObject,
  LogicalContext,
  ServiceObject,
  ServicePorts,
  Src,
} from '../model/types';
import type { FgtAddress, FgtAddressGroup, FgtService, FgtServiceGroup } from '../generate/fortios';
import { unique } from './interfaces';
import type { ConversionItem, ItemReason } from './types';

/** FortiOS limit for the names of addresses, groups, services, VIPs and IP pools. */
export const OBJECT_NAME_MAX = 79;

/** A FortiOS object name: without quotes, backslashes and control characters. */
export function cleanName(name: string): string {
  return name.replace(/["\\\r\n\t]/g, '_').trim();
}

const ports = (list: readonly ServicePorts[]) =>
  list
    .map(
      (p) =>
        `${p.dst.low === p.dst.high ? p.dst.low : `${p.dst.low}-${p.dst.high}`}${p.src ? `:${p.src.low === p.src.high ? p.src.low : `${p.src.low}-${p.src.high}`}` : ''}`,
    )
    .sort();

/** What a service matches, to compare it with the predefined ones. */
export function serviceSignature(s: ServiceObject): string {
  const protocol = s.protocol.toUpperCase();
  if (protocol === 'ALL' || (protocol === 'IP' && !s.protocolNumber)) return 'all';
  if (protocol === 'IP') return `ip/${s.protocolNumber}`;
  if (protocol === 'ICMP' || protocol === 'ICMP6')
    return `${protocol.toLowerCase()}/${s.icmpType ?? '*'}/${s.icmpCode ?? '*'}`;
  return `tcp:${ports(s.tcp).join(',')}|udp:${ports(s.udp).join(',')}|sctp:${ports(s.sctp).join(',')}`;
}

/** The name of an object written inside a rule, from its value ("h-192.0.2.1", "TCP-443"). */
function addressValueName(a: AddressObject): string | undefined {
  if (a.subnet) {
    return a.subnet.prefix === 32 ? `h-${a.subnet.ip}` : `n-${a.subnet.ip}_${a.subnet.prefix}`;
  }
  if (a.range) return `r-${a.range.start}-${a.range.end}`;
  if (a.fqdn) return a.fqdn;
  if (a.country) return `geo-${a.country}`;
  return undefined;
}

function serviceValueName(s: ServiceObject): string {
  const protocol = s.protocol.toUpperCase();
  if (protocol === 'IP') return `IP-${s.protocolNumber ?? 0}`;
  if (protocol === 'ICMP' || protocol === 'ICMP6')
    return `${protocol}${s.icmpType !== undefined ? `-${s.icmpType}` : ''}${s.icmpCode !== undefined ? `-${s.icmpCode}` : ''}`;
  const parts: string[] = [];
  const tcp = ports(s.tcp).join('_');
  const udp = ports(s.udp).join('_');
  const sctp = ports(s.sctp).join('_');
  if (tcp && tcp === udp) parts.push(`TCP-UDP-${tcp}`);
  else {
    if (tcp) parts.push(`TCP-${tcp}`);
    if (udp) parts.push(`UDP-${udp}`);
  }
  if (sctp) parts.push(`SCTP-${sctp}`);
  return (parts.join('-') || 'SVC').replace(/:/g, 'from');
}

export interface ObjectsOptions {
  ctx: LogicalContext;
  /** Hostname of the source, in the comments of the renamed objects. */
  sourceHost: string;
  /** Interface of the FortiGate for a name of the source (address of type interface-subnet). */
  interfaceOf: (name: string) => string | undefined;
  skip: ReadonlySet<string>;
}

/** The objects of the FortiGate, made the first time a rule (or the source) needs them. */
export class ObjectBuilder {
  readonly addresses: FgtAddress[] = [];
  readonly addressGroups: FgtAddressGroup[] = [];
  readonly services: FgtService[] = [];
  readonly serviceGroups: FgtServiceGroup[] = [];
  readonly items: ConversionItem[] = [];
  /** Names taken among addresses, groups, VIPs and IP pools; among services and their groups. */
  readonly addressNames = new Set<string>();
  readonly serviceNames = new Set<string>();
  private readonly addressMap = new Map<string, string | null>();
  private readonly serviceMap = new Map<string, string | null>();
  private readonly byValue = new Map<string, string>();
  private readonly builtinBySignature = new Map<string, string>();
  private readonly itemOf = new Map<string, ConversionItem>();

  constructor(private readonly o: ObjectsOptions) {
    for (const a of builtinAddresses()) this.addressNames.add(a.name.toLowerCase());
    for (const s of builtinServices()) {
      this.serviceNames.add(s.name.toLowerCase());
      const sig = serviceSignature(s);
      if (!this.builtinBySignature.has(sig)) this.builtinBySignature.set(sig, s.name);
    }
  }

  private item(
    kind: ConversionItem['kind'],
    source: string,
    src: Src,
    target: string | null,
    reasons: ItemReason[],
    status?: ConversionItem['status'],
  ): ConversionItem {
    const item: ConversionItem = {
      kind,
      source,
      label: source,
      src,
      target: target ? [target] : [],
      status: status ?? (target ? 'translated' : 'unsupported'),
      reasons,
    };
    this.items.push(item);
    this.itemOf.set(`${kind}|${source}`, item);
    return item;
  }

  /** Marks an object the user chose not to carry but a rule needs. */
  private needed(kind: ConversionItem['kind'], name: string) {
    const item = this.itemOf.get(`${kind}|${name}`);
    if (item && item.status === 'skipped') {
      item.status = 'review';
      item.reasons.push({ code: 'object-missing' });
    }
  }

  private name(source: string, taken: Set<string>, reasons: ItemReason[]): string {
    const clean = cleanName(source) || 'object';
    const name = unique(clean, taken, OBJECT_NAME_MAX);
    if (name !== source) reasons.push({ code: 'renamed', names: [source, name] });
    return name;
  }

  /** Every object of the source written on its own, in the order of the source. */
  carryAll() {
    for (const a of this.o.ctx.addresses) if (!a.inline && !a.builtin) this.address(a.name, true);
    for (const g of this.o.ctx.addressGroups) if (!g.builtin) this.address(g.name, true);
    for (const s of this.o.ctx.services) if (!s.inline && !s.builtin) this.service(s.name, true);
    for (const g of this.o.ctx.serviceGroups) if (!g.inline) this.service(g.name, true);
  }

  /** The FortiGate name of an address or group of the source; null when it cannot be made. */
  address(name: string, all = false): string | null {
    if (this.addressMap.has(name)) {
      if (!all) {
        this.needed('address', name);
        this.needed('address-group', name);
      }
      return this.addressMap.get(name)!;
    }
    const ctx = this.o.ctx;
    const object = ctx.addresses.find((a) => a.name === name);
    if (object) return this.addressObject(object, all);
    const group = ctx.addressGroups.find((g) => g.name === name);
    if (!group) {
      this.addressMap.set(name, null);
      return null;
    }
    const reasons: ItemReason[] = [];
    if (all && this.o.skip.has(name)) {
      this.addressMap.set(name, null);
      this.item('address-group', name, group.src, null, [], 'skipped');
      return null;
    }
    // The name first, so that a group that holds itself ends.
    this.addressMap.set(name, null);
    const members: string[] = [];
    for (const m of group.members) {
      const t = this.address(m);
      if (t) {
        if (!members.includes(t)) members.push(t);
      } else reasons.push({ code: 'member-missing', names: [m] });
    }
    const exclude: string[] = [];
    for (const m of group.exclude) {
      const t = this.address(m);
      if (t) exclude.push(t);
      else reasons.push({ code: 'member-missing', names: [m] });
    }
    if (members.length === 0) {
      this.item('address-group', name, group.src, null, [{ code: 'group-empty' }]);
      return null;
    }
    const target = this.name(name, this.addressNames, reasons);
    this.addressGroups.push({
      name: target,
      members,
      ...(exclude.length > 0 ? { exclude } : {}),
      ...(target !== name
        ? { comment: `${this.o.sourceHost}: ${name}` }
        : group.comment
          ? { comment: group.comment }
          : {}),
    });
    this.addressMap.set(name, target);
    const missing = reasons.some((r) => r.code === 'member-missing');
    this.item('address-group', name, group.src, target, reasons, missing ? 'review' : 'translated');
    return target;
  }

  private addressObject(a: AddressObject, all: boolean): string | null {
    const reasons: ItemReason[] = [];
    if (a.subnet && a.subnet.prefix === 0) {
      this.addressMap.set(a.name, 'all');
      if (!a.inline)
        this.item('address', a.name, a.src, 'all', [{ code: 'builtin', names: ['all'] }]);
      return 'all';
    }
    if (all && this.o.skip.has(a.name)) {
      this.addressMap.set(a.name, null);
      this.item('address', a.name, a.src, null, [], 'skipped');
      return null;
    }
    const fgt: Omit<FgtAddress, 'name'> | null = a.subnet
      ? a.type === 'interface-subnet' && a.interface && this.o.interfaceOf(a.interface)
        ? {
            type: 'interface-subnet',
            subnet: a.subnet,
            interface: this.o.interfaceOf(a.interface)!,
          }
        : { type: 'ipmask', subnet: a.subnet }
      : a.range && ipToInt(a.range.start) !== null && ipToInt(a.range.end) !== null
        ? { type: 'iprange', start: a.range.start, end: a.range.end }
        : a.fqdn
          ? { type: 'fqdn', fqdn: a.fqdn }
          : a.country
            ? { type: 'geography', country: a.country }
            : a.type === 'interface-subnet' && a.interface
              ? this.interfaceSubnet(a.interface)
              : null;
    if (!fgt) {
      this.addressMap.set(a.name, null);
      this.item('address', a.name, a.src, null, [{ code: 'object-type', names: [a.type] }]);
      return null;
    }
    if (a.inline) {
      // Written inside the rules: one object for each value.
      const base = addressValueName(a) ?? a.name;
      const key = `a|${base}`;
      let target = this.byValue.get(key);
      if (!target) {
        target = unique(cleanName(base), this.addressNames, OBJECT_NAME_MAX);
        this.byValue.set(key, target);
        this.addresses.push({ name: target, ...fgt });
      }
      this.addressMap.set(a.name, target);
      this.item('address', a.name, a.src, target, [{ code: 'inline-object' }]);
      return target;
    }
    const target = this.name(a.name, this.addressNames, reasons);
    const comment = target !== a.name ? `${this.o.sourceHost}: ${a.name}` : a.comment;
    this.addresses.push({ name: target, ...fgt, ...(comment ? { comment } : {}) });
    this.addressMap.set(a.name, target);
    this.item('address', a.name, a.src, target, reasons);
    return target;
  }

  /** An address of type interface-subnet without its subnet: the one of the interface. */
  private interfaceSubnet(name: string): Omit<FgtAddress, 'name'> | null {
    const target = this.o.interfaceOf(name);
    return target ? { type: 'interface-subnet', interface: target } : null;
  }

  /** The FortiGate name of a service or group of the source; null when it cannot be made. */
  service(name: string, all = false): string | null {
    if (this.serviceMap.has(name)) {
      if (!all) {
        this.needed('service', name);
        this.needed('service-group', name);
      }
      return this.serviceMap.get(name)!;
    }
    const ctx = this.o.ctx;
    const object = ctx.services.find((s) => s.name === name);
    if (object) return this.serviceObject(object, all);
    const group = ctx.serviceGroups.find((g) => g.name === name);
    if (!group) {
      this.serviceMap.set(name, null);
      return null;
    }
    if (all && this.o.skip.has(name)) {
      this.serviceMap.set(name, null);
      this.item('service-group', name, group.src, null, [], 'skipped');
      return null;
    }
    this.serviceMap.set(name, null);
    const reasons: ItemReason[] = [];
    const members: string[] = [];
    for (const m of group.members) {
      const t = this.service(m);
      if (t) {
        if (!members.includes(t)) members.push(t);
      } else reasons.push({ code: 'member-missing', names: [m] });
    }
    if (members.length === 0) {
      this.item('service-group', name, group.src, null, [{ code: 'group-empty' }]);
      return null;
    }
    if (members.includes('ALL')) {
      this.serviceMap.set(name, 'ALL');
      this.item('service-group', name, group.src, 'ALL', [{ code: 'builtin', names: ['ALL'] }]);
      return 'ALL';
    }
    let target: string;
    if (group.inline) {
      target = unique(cleanName(members.join('_')), this.serviceNames, OBJECT_NAME_MAX);
      reasons.push({ code: 'inline-object' });
    } else target = this.name(name, this.serviceNames, reasons);
    this.serviceGroups.push({
      name: target,
      members,
      ...(target !== name && !group.inline
        ? { comment: `${this.o.sourceHost}: ${name}` }
        : group.comment
          ? { comment: group.comment }
          : {}),
    });
    this.serviceMap.set(name, target);
    const missing = reasons.some((r) => r.code === 'member-missing');
    this.item('service-group', name, group.src, target, reasons, missing ? 'review' : 'translated');
    return target;
  }

  private serviceObject(s: ServiceObject, all: boolean): string | null {
    const sig = serviceSignature(s);
    const builtin = sig === 'all' ? 'ALL' : this.builtinBySignature.get(sig);
    if (builtin) {
      this.serviceMap.set(s.name, builtin);
      if (!s.builtin)
        this.item('service', s.name, s.src, builtin, [{ code: 'builtin', names: [builtin] }]);
      return builtin;
    }
    if (all && this.o.skip.has(s.name)) {
      this.serviceMap.set(s.name, null);
      this.item('service', s.name, s.src, null, [], 'skipped');
      return null;
    }
    const protocol = s.protocol.toUpperCase();
    let fgt: Omit<FgtService, 'name'> | null = null;
    if (protocol === 'ICMP') {
      fgt = {
        protocol: 'ICMP',
        ...(s.icmpType !== undefined ? { icmpType: s.icmpType } : {}),
        ...(s.icmpCode !== undefined ? { icmpCode: s.icmpCode } : {}),
      };
    } else if (protocol === 'IP') {
      fgt = { protocol: 'IP', protocolNumber: s.protocolNumber ?? 0 };
    } else if (protocol === 'TCP/UDP/SCTP' || protocol === 'TCP' || protocol === 'UDP') {
      const t = ports(s.tcp);
      const u = ports(s.udp);
      const c = ports(s.sctp);
      if (t.length + u.length + c.length > 0) {
        fgt = {
          protocol: 'TCP/UDP/SCTP',
          ...(t.length ? { tcp: t } : {}),
          ...(u.length ? { udp: u } : {}),
          ...(c.length ? { sctp: c } : {}),
        };
      }
    }
    if (!fgt) {
      this.serviceMap.set(s.name, null);
      this.item('service', s.name, s.src, null, [{ code: 'object-type', names: [s.protocol] }]);
      return null;
    }
    if (s.inline || s.builtin) {
      const base = serviceValueName(s);
      const key = `s|${sig}`;
      let target = this.byValue.get(key);
      if (!target) {
        target = unique(cleanName(base), this.serviceNames, OBJECT_NAME_MAX);
        this.byValue.set(key, target);
        this.services.push({ name: target, ...fgt });
      }
      this.serviceMap.set(s.name, target);
      this.item('service', s.name, s.src, target, [
        { code: s.inline ? 'inline-object' : 'renamed', names: [s.name, target] },
      ]);
      return target;
    }
    const reasons: ItemReason[] = [];
    const target = this.name(s.name, this.serviceNames, reasons);
    const comment = target !== s.name ? `${this.o.sourceHost}: ${s.name}` : s.comment;
    this.services.push({ name: target, ...fgt, ...(comment ? { comment } : {}) });
    this.serviceMap.set(s.name, target);
    this.item('service', s.name, s.src, target, reasons);
    return target;
  }

  /**
   * An address for a range of IPs that the source has no object for (the real addresses of a
   * VIP with central NAT, #71), made once.
   */
  rangeAddress(lo: number, hi: number, comment: string): string {
    const start = intToIp(lo);
    const end = intToIp(hi);
    const found = this.addresses.find(
      (a) =>
        (a.type === 'iprange' && a.start === start && a.end === end) ||
        (lo === hi && a.type === 'ipmask' && a.subnet?.ip === start && a.subnet.prefix === 32),
    );
    if (found) return found.name;
    const name = this.addressLikeName(lo === hi ? `h-${start}` : `r-${start}-${end}`);
    this.addresses.push(
      lo === hi
        ? { name, type: 'ipmask', subnet: { ip: start, prefix: 32 }, comment }
        : { name, type: 'iprange', start, end, comment },
    );
    return name;
  }

  /** A name for a VIP or an IP pool, unique among the addresses. */
  addressLikeName(base: string): string {
    return unique(
      cleanName(base).replace(/\s+/g, '-') || 'object',
      this.addressNames,
      OBJECT_NAME_MAX,
    );
  }
}

/** The addresses of an object as one range, when it is one. */
export function singleRange(a: AddressObject | undefined): [number, number] | null {
  if (!a) return null;
  if (a.subnet) return prefixBounds(a.subnet);
  if (a.range) {
    const lo = ipToInt(a.range.start);
    const hi = ipToInt(a.range.end);
    if (lo !== null && hi !== null && lo <= hi) return [lo, hi];
  }
  return null;
}
