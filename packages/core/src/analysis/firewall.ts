// Policy lookup on a FortiGate (#20, part 1): which policy of a VDOM handles a flow, and why
// the policies before it do not. The steps follow FortiOS: the interface the flow comes in
// from (given, or the reverse path of the source), the VIP that changes the destination, the
// interface it goes out of (policy routes, SD-WAN rules, routing table), then the policies in
// their real order. What cannot be known offline (FQDN, geography, Internet Service, users,
// schedules) never decides: the policy is "maybe", and the answer says so.

import { intToIp, ipToInt, parsePrefix, prefixContains } from '../model/ip';
import type {
  AddressObject,
  DeviceModel,
  FirewallPolicy,
  LogicalContext,
  NatRule,
  NatSide,
  PolicyLayer,
  PolicyRoute,
  SdwanRule,
  ServiceObject,
  Vip,
} from '../model/types';
import type { DeviceState } from '../show/types';
import type { IpMatch } from '../query/acl';
import { addressObjectMatchesIp, resolveAddress, resolveService } from '../query/policies';
import { allOf, anyOf, negate, type Flow, type Tri } from './flow';
import { ownAddress, routeLookup, type RouteResult } from './route';

/** Why an address, a service or an interface matches, or why it cannot be known. */
export type CheckWhy =
  | IpMatch
  | 'fqdn'
  | 'geography'
  | 'dynamic'
  | 'other-type'
  | 'unknown-object'
  | 'empty'
  | 'vip-mapped'
  | 'internet-service'
  | 'interface'
  | 'zone'
  | 'several'
  | 'unknown-interface'
  | 'port-missing'
  | 'source-port-missing'
  | 'icmp-type-missing'
  | 'schedule'
  | 'users'
  | 'vpn'
  | 'applied-to';

export type PolicyField =
  | 'status'
  | 'srcintf'
  | 'dstintf'
  | 'srcaddr'
  | 'dstaddr'
  | 'service'
  | 'schedule'
  | 'users'
  | 'vpn'
  /** The states of the connection the rule matches (EdgeOS "state", #63). */
  | 'state'
  /** The NAT rule that must have translated the flow (EdgeOS port forward, #63). */
  | 'translated'
  /** Only on some ports, or on an SSID (Omada, #116). */
  | 'appliedTo';

export interface PolicyCheck {
  field: PolicyField;
  result: Tri;
  why: CheckWhy[];
  /** Objects or interfaces the answer depends on. */
  names: string[];
}

export interface PolicyStep {
  policy: FirewallPolicy;
  result: Tri;
  checks: PolicyCheck[];
}

export type LookupNoteCode =
  | 'central-nat'
  | 'dynamic-routing'
  | 'ingress-several'
  | 'ingress-unknown'
  | 'ingress-other-context'
  | 'egress-several'
  | 'policy-route-maybe'
  | 'sdwan-rule-maybe'
  | 'sdwan-choice'
  | 'vip-port'
  | 'nat-port';

export interface LookupNote {
  code: LookupNoteCode;
  names?: string[];
}

export type FirewallDecision =
  | { kind: 'policy'; policy: FirewallPolicy }
  | { kind: 'implicit-deny' }
  /**
   * No rule matches and the default policy permits everything (Junos "permit-all"); with
   * "noRuleset", the interface has no rules at all and lets everything through (EdgeOS).
   */
  | { kind: 'implicit-accept'; noRuleset?: boolean }
  | { kind: 'intrazone'; zone: string }
  /**
   * The flow is for the device itself; with "noRuleset", the interface has no rules for the
   * device (EdgeOS "local") and lets it through.
   */
  | { kind: 'local-in'; interface: string; noRuleset?: boolean }
  | { kind: 'local-out'; interface: string }
  | { kind: 'no-route' }
  | { kind: 'blackhole' }
  /**
   * No rule applies to the interface the flow comes in from: the security levels decide (ASA),
   * from a higher to a lower level the flow passes. "pass" is null when a level is not known.
   */
  | { kind: 'security-level'; from?: number; to?: number; pass: boolean | null }
  /** No rule of a layer matches (Check Point): its implicit cleanup action decides. */
  | { kind: 'layer-cleanup'; layer: string; action: 'accept' | 'deny' };

export type Verdict = 'accept' | 'deny' | 'unknown';

export interface InterfaceChoice {
  interfaces: string[];
  how: 'given' | 'route' | 'policy-route' | 'sdwan-rule' | 'none';
  route?: RouteResult;
  policyRoute?: PolicyRoute;
  sdwanRule?: SdwanRule;
}

export interface FirewallLookup {
  context: string;
  flow: Flow;
  ingress: InterfaceChoice;
  egress: InterfaceChoice;
  /** The VIP that changes the destination of the flow, before the policies. */
  vip?: { vip: Vip; destination: string; port?: number };
  /**
   * The NAT rules of a firewall with a NAT table (ASA): the one that changes the destination
   * before the rules ("un-NAT"), and the one that translates the source of an accepted flow.
   * "identity" when the rule keeps the address as it is.
   */
  nat?: {
    destination?: { rule: NatRule; destination: string; identity?: boolean; port?: number };
    source?: { rule: NatRule; address?: string; identity?: boolean };
  };
  /** The policies evaluated, in order, up to the one that decides. */
  steps: PolicyStep[];
  decision: FirewallDecision;
  verdict: Verdict;
  /** Policies before the decision that could match, if what cannot be known offline did. */
  uncertain: FirewallPolicy[];
  notes: LookupNote[];
}

// ---- Interfaces ----------------------------------------------------------------------

/** The names an interface answers to in a policy: itself, its zones, its SD-WAN zone. */
function aliases(ctx: LogicalContext, name: string): Set<string> {
  const out = new Set([name]);
  for (const z of ctx.zones) if (z.interfaces.includes(name)) out.add(z.name);
  for (const m of ctx.sdwan?.members ?? []) {
    if (m.interface === name) out.add(m.zone ?? 'virtual-wan-link');
  }
  return out;
}

function interfaceCheck(
  field: 'srcintf' | 'dstintf',
  names: readonly string[],
  candidates: readonly string[],
  ctx: LogicalContext,
): PolicyCheck {
  // No interface in the rule: it applies to all of them (ASA global rules, outbound ACLs).
  if (names.length === 0 || names.includes('any'))
    return { field, result: 'yes', why: ['any'], names: [] };
  if (candidates.length === 0)
    return { field, result: 'maybe', why: ['unknown-interface'], names: [] };
  const results = candidates.map((c) => {
    const a = aliases(ctx, c);
    const hit = names.find((n) => a.has(n));
    return { c, result: hit ? ('yes' as const) : ('no' as const), zone: hit && hit !== c };
  });
  const yes = results.filter((r) => r.result === 'yes');
  if (yes.length === results.length) {
    return {
      field,
      result: 'yes',
      why: [yes.some((r) => r.zone) ? 'zone' : 'interface'],
      names: [...candidates],
    };
  }
  if (yes.length === 0) return { field, result: 'no', why: [], names: [...candidates] };
  return { field, result: 'maybe', why: ['several'], names: yes.map((r) => r.c) };
}

// ---- Addresses -----------------------------------------------------------------------

const RANK: Record<IpMatch, number> = { host: 4, subnet: 3, group: 2, vip: 2, any: 1, negated: 0 };

function objectTri(
  address: AddressObject,
  ip: number,
  model: DeviceModel,
): { result: Tri; why: CheckWhy } {
  const known =
    address.subnet || address.range || address.wildcard || address.type === 'interface-subnet';
  if (known) {
    const m = addressObjectMatchesIp(address, ip, model);
    return m ? { result: 'yes', why: m } : { result: 'no', why: 'host' };
  }
  const why: CheckWhy =
    address.type === 'fqdn'
      ? 'fqdn'
      : address.type === 'geography'
        ? 'geography'
        : address.type === 'dynamic'
          ? 'dynamic'
          : 'other-type';
  return { result: 'maybe', why };
}

interface AddressAnswer {
  result: Tri;
  why: CheckWhy[];
  names: string[];
}

/**
 * Whether a list of address names (a side of a policy, of a policy route, of an SD-WAN rule)
 * contains an IP. With a VIP, the VIP itself matches; an address that holds the mapped IP may
 * or may not, depending on the version and on "match-vip".
 */
function addressList(
  names: readonly string[],
  ip: number,
  ctx: LogicalContext,
  model: DeviceModel,
  vip?: { vip: Vip; mapped: number; matchVip: boolean },
): AddressAnswer {
  if (names.length === 0) return { result: 'maybe', why: ['empty'], names: [] };
  let result: Tri = 'no';
  let best: IpMatch | null = null;
  const why = new Set<CheckWhy>();
  const unknownNames: string[] = [];
  for (const name of names) {
    const r = resolveAddress(name, ctx);
    const group = ctx.addressGroups.some((g) => g.name === name);
    const target = vip ? vip.mapped : ip;
    // An excluded address that holds the IP takes the whole name out.
    const excluded = r.excluded.map((a) => objectTri(a, target, model));
    if (excluded.some((e) => e.result === 'yes')) continue;
    let own: Tri = 'no';
    let ownMatch: IpMatch | null = null;
    for (const a of r.addresses) {
      const o = objectTri(a, target, model);
      if (o.result === 'yes') {
        if (vip && !vip.matchVip) {
          own = anyOf([own, 'maybe']);
          why.add('vip-mapped');
        } else {
          own = 'yes';
          const m = o.why as IpMatch;
          if (ownMatch === null || RANK[m] > RANK[ownMatch]) ownMatch = m;
        }
      } else if (o.result === 'maybe') {
        own = anyOf([own, 'maybe']);
        why.add(o.why);
        unknownNames.push(a.name);
      }
    }
    if (vip && r.vips.some((v) => v.name === vip.vip.name)) {
      own = 'yes';
      ownMatch = 'vip';
    }
    if (r.unknown.length > 0) {
      own = anyOf([own, 'maybe']);
      why.add('unknown-object');
      unknownNames.push(...r.unknown);
    }
    if (excluded.some((e) => e.result === 'maybe')) own = own === 'yes' ? 'maybe' : own;
    if (own === 'yes' && ownMatch && group && ownMatch !== 'any' && ownMatch !== 'vip')
      ownMatch = 'group';
    if (own === 'yes' && ownMatch && (best === null || RANK[ownMatch] > RANK[best]))
      best = ownMatch;
    result = anyOf([result, own]);
  }
  if (result === 'yes') return { result, why: best ? [best] : [], names: [] };
  return { result, why: result === 'maybe' ? [...why] : [], names: unknownNames };
}

function addressCheck(
  field: 'srcaddr' | 'dstaddr',
  names: readonly string[],
  negated: boolean,
  ip: number,
  ctx: LogicalContext,
  model: DeviceModel,
  vip?: { vip: Vip; mapped: number; matchVip: boolean },
): PolicyCheck {
  const a = addressList(names, ip, ctx, model, vip);
  if (!negated) return { field, ...a };
  const result = negate(a.result);
  return { field, result, why: result === 'yes' ? ['negated'] : a.why, names: a.names };
}

// ---- Services ------------------------------------------------------------------------

function portIn(range: { low: number; high: number }, port: number | undefined): Tri {
  if (range.low <= 1 && range.high >= 65535) return 'yes';
  if (port === undefined) return 'maybe';
  return port >= range.low && port <= range.high ? 'yes' : 'no';
}

function serviceTri(
  service: ServiceObject,
  protocol: number,
  port: number | undefined,
  sourcePort: number | undefined,
): { result: Tri; why?: CheckWhy } {
  switch (service.protocol.toUpperCase()) {
    case 'IP':
      if (!service.protocolNumber) return { result: 'yes' };
      return { result: service.protocolNumber === protocol ? 'yes' : 'no' };
    case 'ALL':
      return { result: 'yes' };
    case 'ICMP':
      if (protocol !== 1) return { result: 'no' };
      if (service.icmpType === undefined) return { result: 'yes' };
      if (port === undefined) return { result: 'maybe', why: 'icmp-type-missing' };
      return { result: service.icmpType === port ? 'yes' : 'no' };
    case 'ICMP6':
      return { result: 'no' };
    case 'TCP/UDP/SCTP': {
      const list =
        protocol === 6
          ? service.tcp
          : protocol === 17
            ? service.udp
            : protocol === 132
              ? service.sctp
              : [];
      const results = list.map((p) => {
        const dst = portIn(p.dst, port);
        const src = p.src ? portIn(p.src, sourcePort) : 'yes';
        return allOf([dst, src]);
      });
      const result = anyOf(results);
      if (result !== 'maybe') return { result };
      return {
        result,
        why: list.some((p) => p.src && portIn(p.src, sourcePort) === 'maybe')
          ? 'source-port-missing'
          : 'port-missing',
      };
    }
    default:
      return { result: 'maybe', why: 'other-type' };
  }
}

function serviceCheck(
  policy: FirewallPolicy,
  ctx: LogicalContext,
  protocol: number,
  port: number | undefined,
  sourcePort: number | undefined,
): PolicyCheck {
  if (policy.service.length === 0)
    return { field: 'service', result: 'maybe', why: ['empty'], names: [] };
  let result: Tri = 'no';
  const why = new Set<CheckWhy>();
  const names: string[] = [];
  for (const name of policy.service) {
    const services = resolveService(name, ctx);
    if (services.length === 0) {
      result = anyOf([result, 'maybe']);
      why.add('unknown-object');
      names.push(name);
      continue;
    }
    for (const s of services) {
      const r = serviceTri(s, protocol, port, sourcePort);
      if (r.result === 'maybe') {
        why.add(r.why ?? 'other-type');
        names.push(s.name);
      }
      result = anyOf([result, r.result]);
    }
  }
  if (policy.serviceNegate) result = negate(result);
  return {
    field: 'service',
    result,
    why: result === 'maybe' ? [...why] : [],
    names: result === 'maybe' ? names : [],
  };
}

// ---- Policies ------------------------------------------------------------------------

function evaluatePolicy(
  policy: FirewallPolicy,
  ctx: LogicalContext,
  model: DeviceModel,
  flow: {
    source: number;
    destination: number;
    protocol: number;
    port?: number;
    sourcePort?: number;
    reply?: boolean;
    /** The NAT rule that translated the destination. */
    natRule?: string;
  },
  ingress: readonly string[],
  egress: readonly string[],
  vip?: { vip: Vip; mapped: number },
): PolicyStep {
  const checks: PolicyCheck[] = [];
  checks.push({
    field: 'status',
    result: policy.enabled ? 'yes' : 'no',
    why: [],
    names: [],
  });
  checks.push(interfaceCheck('srcintf', policy.srcintf, ingress, ctx));
  checks.push(interfaceCheck('dstintf', policy.dstintf, egress, ctx));
  checks.push(
    addressCheck('srcaddr', policy.srcaddr, policy.srcaddrNegate, flow.source, ctx, model),
  );
  if (policy.internetService.length > 0) {
    checks.push({
      field: 'dstaddr',
      result: 'maybe',
      why: ['internet-service'],
      names: [...policy.internetService],
    });
  } else {
    // Central NAT: the policies see the destination after the VIP (#71).
    const matchVip =
      ctx.centralNat === true || (policy.matchVip === true && policy.action === 'deny');
    checks.push(
      addressCheck(
        'dstaddr',
        policy.dstaddr,
        policy.dstaddrNegate,
        flow.destination,
        ctx,
        model,
        vip ? { ...vip, matchVip } : undefined,
      ),
    );
  }
  checks.push(serviceCheck(policy, ctx, flow.protocol, flow.port, flow.sourcePort));
  if (policy.schedule && policy.schedule !== 'always') {
    checks.push({
      field: 'schedule',
      result: 'maybe',
      why: ['schedule'],
      names: [policy.schedule],
    });
  }
  const users = [...policy.users, ...policy.groups];
  if (users.length > 0)
    checks.push({ field: 'users', result: 'maybe', why: ['users'], names: users });
  if (policy.vpn && policy.vpn.length > 0) checks.push(vpnCheck(policy.vpn, ctx, flow));
  if (policy.appliedTo) {
    checks.push({
      field: 'appliedTo',
      result: 'maybe',
      why: ['applied-to'],
      names: [...policy.appliedTo],
    });
  }
  if (policy.natRule) {
    checks.push({
      field: 'translated',
      result: flow.natRule === policy.natRule ? 'yes' : 'no',
      why: [],
      names: [policy.natRule],
    });
  }
  if (policy.state && policy.state.length > 0) {
    // A new connection, or the answer of one already open.
    const wanted = flow.reply ? 'established' : 'new';
    checks.push({
      field: 'state',
      result: policy.state.includes(wanted) ? 'yes' : 'no',
      why: [],
      names: [...policy.state],
    });
  }
  return { policy, result: allOf(checks.map((c) => c.result)), checks };
}

/**
 * Check Point "VPN" column: the flow is encrypted in one of the communities when the tunnels of
 * the community carry it (their selectors hold source and destination, in one direction or the
 * other). Communities without tunnels in the model cannot be judged.
 */
function vpnCheck(
  communities: readonly string[],
  ctx: LogicalContext,
  flow: { source: number; destination: number },
): PolicyCheck {
  const holds = (subnet: string | undefined, ip: number) => {
    if (!subnet) return true;
    const p = parsePrefix(subnet);
    return p ? prefixContains(p, ip) : false;
  };
  let result: Tri = 'no';
  const unknown: string[] = [];
  for (const name of communities) {
    const tunnels = ctx.ipsec.filter((t) => t.community === name);
    if (tunnels.length === 0) {
      result = anyOf([result, 'maybe']);
      unknown.push(name);
      continue;
    }
    const carried = tunnels.some((t) =>
      t.phase2.some(
        (p) =>
          (holds(p.srcSubnet, flow.source) && holds(p.dstSubnet, flow.destination)) ||
          (holds(p.srcSubnet, flow.destination) && holds(p.dstSubnet, flow.source)),
      ),
    );
    if (carried) result = 'yes';
  }
  if (result === 'yes') return { field: 'vpn', result, why: [], names: [] };
  return {
    field: 'vpn',
    result,
    why: result === 'maybe' ? ['vpn'] : [],
    names: result === 'maybe' ? unknown : [...communities],
  };
}

// ---- VIPs ----------------------------------------------------------------------------

function rangeOf(text: string): [number, number] | null {
  const [a, b] = text.split('-');
  const first = ipToInt(a!.trim());
  const last = b === undefined ? first : ipToInt(b.trim());
  return first === null || last === null ? null : [first, last];
}

function portRangeOf(text: string | undefined): [number, number] | null {
  if (!text) return null;
  const [a, b] = text.split('-');
  const first = Number(a);
  const last = b === undefined ? first : Number(b);
  return Number.isInteger(first) && Number.isInteger(last) ? [first, last] : null;
}

const VIP_PROTOCOLS: Record<string, number> = { tcp: 6, udp: 17, sctp: 132, icmp: 1 };

/** The VIP of a VDOM that changes the destination of a flow, and the new destination. */
export function findVip(
  ctx: LogicalContext,
  destination: number,
  protocol: number,
  port: number | undefined,
  ingress: readonly string[],
): { vip: Vip; mapped: number; port?: number; portUnknown?: boolean } | null {
  for (const vip of ctx.vips) {
    if (!vip.extip) continue;
    const ext = rangeOf(vip.extip);
    if (!ext || destination < ext[0] || destination > ext[1]) continue;
    if (vip.extintf && vip.extintf !== 'any' && ingress.length > 0) {
      if (!ingress.includes(vip.extintf)) continue;
    }
    let mappedPort: number | undefined;
    let portUnknown = false;
    if (vip.portforward) {
      if ((VIP_PROTOCOLS[vip.protocol ?? 'tcp'] ?? 6) !== protocol) continue;
      const extPorts = portRangeOf(vip.extport);
      if (extPorts) {
        if (port === undefined) portUnknown = true;
        else if (port < extPorts[0] || port > extPorts[1]) continue;
      }
      const mappedPorts = portRangeOf(vip.mappedport) ?? extPorts;
      if (port !== undefined && extPorts && mappedPorts) {
        mappedPort = mappedPorts[0] + (port - extPorts[0]);
      }
    }
    const mappedRange = vip.mappedip[0] ? rangeOf(vip.mappedip[0]) : null;
    if (!mappedRange) continue;
    const mapped = mappedRange[0] + (destination - ext[0]);
    return {
      vip,
      mapped,
      ...(mappedPort !== undefined ? { port: mappedPort } : {}),
      ...(portUnknown ? { portUnknown } : {}),
    };
  }
  return null;
}

// ---- Policy routes and SD-WAN rules --------------------------------------------------

/** "10.10.50.0/255.255.255.0", "10.10.50.0/24" or the name of an address. */
function routeAddressList(
  values: readonly string[],
  ip: number,
  ctx: LogicalContext,
  model: DeviceModel,
): Tri {
  if (values.length === 0) return 'yes';
  const results = values.map((v) => {
    const text = /\/\d+\.\d+\.\d+\.\d+$/.test(v) ? v.replace('/', ' ') : v;
    const prefix = parsePrefix(text);
    if (prefix) return prefixContains(prefix, ip) ? ('yes' as Tri) : ('no' as Tri);
    return addressList([v], ip, ctx, model).result;
  });
  return anyOf(results);
}

function policyRouteTri(
  route: PolicyRoute,
  ctx: LogicalContext,
  model: DeviceModel,
  source: number,
  destination: number,
  protocol: number,
  ingress: readonly string[],
): Tri {
  if (route.enabled === false || route.routeMap) return 'no';
  const input: Tri =
    route.inputDevices.length === 0
      ? 'yes'
      : ingress.length === 0
        ? 'maybe'
        : allOf(ingress.map((i) => (route.inputDevices.includes(i) ? 'yes' : 'no')));
  const proto: Tri = !route.protocol || route.protocol === protocol ? 'yes' : 'no';
  return allOf([
    input,
    proto,
    routeAddressList(route.srcaddr, source, ctx, model),
    routeAddressList(route.dstaddr, destination, ctx, model),
  ]);
}

function sdwanRuleTri(
  rule: SdwanRule,
  ctx: LogicalContext,
  model: DeviceModel,
  source: number,
  destination: number,
): Tri {
  if (!rule.enabled) return 'no';
  const special: Tri =
    rule.internetService.length > 0 || rule.application.length > 0 ? 'maybe' : 'yes';
  const side = (names: string[], ip: number): Tri =>
    names.length === 0 ? 'yes' : addressList(names, ip, ctx, model).result;
  return allOf([
    special,
    side(rule.srcaddr, source),
    rule.internetService.length > 0 && rule.dstaddr.length === 0
      ? 'yes'
      : side(rule.dstaddr, destination),
  ]);
}

function ruleInterfaces(rule: SdwanRule, ctx: LogicalContext): string[] {
  const members = ctx.sdwan?.members ?? [];
  const out = new Set<string>();
  for (const seq of rule.priorityMembers) {
    const m = members.find((x) => x.seq === seq);
    if (m && m.enabled) out.add(m.interface);
  }
  for (const zone of rule.priorityZones) {
    for (const m of members) if (m.enabled && m.zone === zone) out.add(m.interface);
  }
  return [...out];
}

// ---- NAT rules (ASA) -----------------------------------------------------------------

/** Whether a side of a NAT rule holds an IP: no names is any. */
function natSideHas(
  side: NatSide | undefined,
  ip: number,
  ctx: LogicalContext,
  model: DeviceModel,
): boolean {
  if (!side || side.interface) return false;
  if (side.names.length === 0) return !side.negate;
  const hit = addressList(side.names, ip, ctx, model).result === 'yes';
  return side.negate ? !hit : hit;
}

/** The first address of a side: the base of a one to one translation. */
function natSideBase(side: NatSide | undefined, ctx: LogicalContext): number | null {
  if (!side || side.names.length === 0) return null;
  // FortiOS central NAT: an IP pool.
  const pool = ctx.ippools.find((p) => p.name === side.names[0]);
  if (pool?.startip) return ipToInt(pool.startip);
  const a = resolveAddress(side.names[0]!, ctx).addresses[0];
  if (a?.subnet) return ipToInt(a.subnet.ip);
  if (a?.range) return ipToInt(a.range.start);
  return null;
}

/** Whether the interfaces of the flow are the one of the rule (a zone or nameif); none: any. */
function natInterface(
  name: string | undefined,
  candidates: readonly string[],
  ctx: LogicalContext,
): boolean {
  if (!name || candidates.length === 0) return true;
  return candidates.every((c) => aliases(ctx, c).has(name));
}

/** Sophos: the flow comes in from (goes out of) one of the interfaces listed; none: any. */
function natInterfaces(
  names: readonly string[] | undefined,
  candidates: readonly string[],
  ctx: LogicalContext,
): boolean {
  if (!names || names.length === 0 || candidates.length === 0) return true;
  return candidates.every((c) => {
    const a = aliases(ctx, c);
    return names.some((n) => a.has(n));
  });
}

function translate(
  ip: number,
  from: NatSide | undefined,
  to: NatSide | undefined,
  ctx: LogicalContext,
) {
  const a = natSideBase(from, ctx);
  const b = natSideBase(to, ctx);
  return a === null || b === null ? null : b + (ip - a);
}

/**
 * Whether the original service of a NAT rule holds the flow. A service that is not an object
 * of the context (ASA "tcp 443") does not restrict the rule here.
 */
function natServiceTri(
  rule: NatRule,
  ctx: LogicalContext,
  protocol: number | undefined,
  port: number | undefined,
): Tri {
  if (!rule.originalService) return 'yes';
  const services = resolveService(rule.originalService, ctx);
  if (services.length === 0) return 'yes';
  if (protocol === undefined) return 'maybe';
  return anyOf(services.map((s) => serviceTri(s, protocol, port, undefined).result));
}

/** The port a NAT rule gives to the destination (Junos pool "port", Sophos service): one port. */
function natPort(rule: NatRule, ctx: LogicalContext, protocol: number | undefined) {
  if (!rule.translatedService) return undefined;
  const s = resolveService(rule.translatedService, ctx)[0];
  if (!s) return undefined;
  const list = protocol === 17 ? s.udp : s.tcp;
  const range = list[0]?.dst;
  return range && range.low === range.high ? range.low : undefined;
}

export interface DestinationNatHit {
  rule: NatRule;
  destination: number;
  identity?: boolean;
  /** The new destination port, when the rule changes it. */
  port?: number;
}

/** The NAT rule that changes the destination before the rules, and the new destination. */
export function destinationNat(
  ctx: LogicalContext,
  model: DeviceModel,
  source: number,
  destination: number,
  ingress: readonly string[],
  protocol?: number,
  port?: number,
): DestinationNatHit | null {
  const rules = [...(ctx.natRules ?? [])]
    .filter((r) => r.enabled)
    .sort((a, b) => a.order - b.order);
  for (const rule of rules) {
    // Sophos linked NAT only translates the source of what its firewall rule accepts.
    if (rule.linkedPolicy) continue;
    // Junos source NAT: it never translates the destination.
    if (rule.direction === 'source') continue;
    if (natServiceTri(rule, ctx, protocol, port) === 'no') continue;
    // The reverse of a static translation of the source: the mapped address is reached.
    if (
      rule.type === 'static' &&
      !rule.oneWay &&
      natInterface(rule.mappedInterface, ingress, ctx) &&
      rule.translatedSource &&
      rule.translatedSource.names.length > 0 &&
      natSideHas(rule.translatedSource, destination, ctx, model) &&
      (!rule.translatedDestination || natSideHas(rule.translatedDestination, source, ctx, model))
    ) {
      if (rule.identity) return { rule, destination, identity: true };
      const real = translate(destination, rule.translatedSource, rule.originalSource, ctx);
      if (real !== null) return { rule, destination: real };
    }
    // A translation of the destination (twice NAT), in the direction it is written.
    if (
      rule.originalDestination &&
      natInterface(rule.realInterface, ingress, ctx) &&
      natInterfaces(rule.ingressInterfaces, ingress, ctx) &&
      natSideHas(rule.originalSource, source, ctx, model) &&
      natSideHas(rule.originalDestination, destination, ctx, model)
    ) {
      if (rule.identity) return { rule, destination, identity: true };
      const real = translate(
        destination,
        rule.originalDestination,
        rule.translatedDestination,
        ctx,
      );
      const newPort = natPort(rule, ctx, protocol);
      if (real !== null)
        return { rule, destination: real, ...(newPort !== undefined ? { port: newPort } : {}) };
    }
  }
  return null;
}

type SourceNat = { rule: NatRule; address?: string; identity?: boolean };

/**
 * The NAT rule that translates the source of an accepted flow, and the new source. "policy" is
 * the rule that accepted the flow: Sophos linked NAT rules apply only to its flows.
 */
export function sourceNat(
  ctx: LogicalContext,
  model: DeviceModel,
  source: number,
  destination: number,
  ingress: readonly string[],
  egress: readonly string[],
  policy?: FirewallPolicy,
): SourceNat | null {
  const rules = [...(ctx.natRules ?? [])]
    .filter((r) => r.enabled)
    .sort((a, b) => a.order - b.order);
  for (const rule of rules) {
    if (rule.linkedPolicy && rule.linkedPolicy !== policy?.name) continue;
    // Junos destination NAT: it never translates the source.
    if (rule.direction === 'destination') continue;
    // One rule per connection: a rule that translates the destination would have done it.
    if (ctx.natOneRule && rule.translatedDestination) continue;
    if (!natInterface(rule.realInterface, ingress, ctx)) continue;
    if (!natInterface(rule.mappedInterface, egress, ctx)) continue;
    if (!natInterfaces(rule.ingressInterfaces, ingress, ctx)) continue;
    if (!natInterfaces(rule.egressInterfaces, egress, ctx)) continue;
    if (!natSideHas(rule.originalSource, source, ctx, model)) continue;
    // The real destination: translated (ASA twice NAT), or as written when it is not translated.
    const realDestination = rule.translatedDestination ?? rule.originalDestination;
    if (realDestination && !natSideHas(realDestination, destination, ctx, model)) continue;
    return translatedSource(rule, ctx, model, source, egress);
  }
  return null;
}

/** The source a rule gives to a flow; a rule that does not translate it is an identity NAT. */
function translatedSource(
  rule: NatRule,
  ctx: LogicalContext,
  model: DeviceModel,
  source: number,
  egress: readonly string[],
): SourceNat {
  if (rule.identity || !rule.translatedSource) return { rule, identity: true };
  if (rule.translatedSource.interface) {
    const out = egress.length === 1 ? egress[0] : undefined;
    const ip = model.interfaces.find((i) => i.name === out)?.ipv4[0]?.ip;
    return { rule, ...(ip ? { address: ip } : {}) };
  }
  const mapped =
    rule.type === 'static'
      ? translate(source, rule.originalSource, rule.translatedSource, ctx)
      : natSideBase(rule.translatedSource, ctx);
  return { rule, ...(mapped !== null ? { address: intToIp(mapped) } : {}) };
}

/**
 * A policy-based tunnel with a zone of its own (Sophos VPN zone) that carries the flow on that
 * interface: its selectors hold the local address on one side and the remote one on the other.
 */
function zoneTunnel(
  ctx: LogicalContext,
  interfaces: readonly string[],
  local: number,
  remote: number,
): string | undefined {
  const holds = (subnet: string | undefined, ip: number) => {
    const p = subnet ? parsePrefix(subnet) : null;
    return p !== null && prefixContains(p, ip);
  };
  return ctx.ipsec.find(
    (t) =>
      t.zone !== undefined &&
      t.interface !== undefined &&
      interfaces.includes(t.interface) &&
      t.phase2.some((p) => holds(p.srcSubnet, local) && holds(p.dstSubnet, remote)),
  )?.name;
}

/** The security levels of the ASA, when no access list applies to the ingress interface. */
function securityLevelDecision(
  ctx: LogicalContext,
  model: DeviceModel,
  ingress: readonly string[],
  egress: readonly string[],
): FirewallDecision {
  const level = (names: readonly string[]) =>
    names.length === 1
      ? model.interfaces.find((i) => i.name === names[0])?.securityLevel
      : undefined;
  const from = level(ingress);
  const to = level(egress);
  const base = {
    kind: 'security-level' as const,
    ...(from !== undefined ? { from } : {}),
    ...(to !== undefined ? { to } : {}),
  };
  if (from === undefined || to === undefined) return { ...base, pass: null };
  const same = ctx.sameSecurity;
  if (ingress[0] === egress[0]) return { ...base, pass: !!same?.intraInterface };
  if (from === to) return { ...base, pass: !!same?.interInterface };
  return { ...base, pass: from > to };
}

// ---- The lookup ----------------------------------------------------------------------

function interfaceContext(model: DeviceModel, name: string): string | undefined {
  return model.interfaces.find((i) => i.name === name)?.context;
}

/** The policy of a FortiGate VDOM that handles a flow, with the reasons for each step. */
export function lookupFirewall(
  model: DeviceModel,
  contextName: string,
  flow: Flow,
  state?: DeviceState | null,
): FirewallLookup {
  const ctx = model.contexts.find((c) => c.name === contextName) ?? model.contexts[0]!;
  const notes: LookupNote[] = [];
  const source = ipToInt(flow.source.trim()) ?? 0;
  const originalDestination = ipToInt(flow.destination.trim()) ?? 0;
  const result = (
    partial: Pick<FirewallLookup, 'ingress' | 'egress' | 'decision'> & Partial<FirewallLookup>,
  ): FirewallLookup => ({
    context: ctx.name,
    flow,
    steps: [],
    uncertain: [],
    notes,
    verdict: verdictOf(partial.decision),
    ...partial,
  });
  // Central NAT without its table read cannot be judged.
  if (ctx.centralNat && !ctx.natRules?.length) notes.push({ code: 'central-nat' });

  // 1. The interface the flow comes in from.
  let ingress: InterfaceChoice;
  if (flow.ingress) {
    ingress = { interfaces: [flow.ingress], how: 'given' };
    const other = interfaceContext(model, flow.ingress);
    if (model.contexts.length > 1 && other && other !== ctx.name)
      notes.push({ code: 'ingress-other-context', names: [flow.ingress, other] });
  } else {
    const local = ownAddress(model, ctx.name, flow.source);
    const none: InterfaceChoice = { interfaces: [], how: 'none' };
    if (local) {
      return result({
        ingress: none,
        egress: none,
        decision: { kind: 'local-out', interface: local },
      });
    }
    const route = routeLookup(model, ctx.name, flow.source, state);
    ingress = {
      interfaces: route.interfaces,
      how: route.interfaces.length > 0 ? 'route' : 'none',
      route,
    };
    if (route.interfaces.length === 0) notes.push({ code: 'ingress-unknown' });
  }
  if (ingress.interfaces.length > 1)
    notes.push({ code: 'ingress-several', names: ingress.interfaces });

  // 2. The VIP: the destination changes before the routing and the policies.
  const vipHit = findVip(ctx, originalDestination, flow.protocol, flow.port, ingress.interfaces);
  const natHit = vipHit
    ? null
    : destinationNat(
        ctx,
        model,
        source,
        originalDestination,
        ingress.interfaces,
        flow.protocol,
        flow.port,
      );
  const destination = vipHit ? vipHit.mapped : natHit ? natHit.destination : originalDestination;
  const nat: NonNullable<FirewallLookup['nat']> = {};
  if (natHit) {
    nat.destination = {
      rule: natHit.rule,
      destination: intToIp(natHit.destination),
      ...(natHit.identity ? { identity: true } : {}),
      ...(natHit.port !== undefined ? { port: natHit.port } : {}),
    };
  }
  const withNat = () => (nat.destination || nat.source ? { nat } : {});
  // A flow out of a policy-based tunnel with a zone comes in from the tunnel (Sophos VPN zone).
  const fromTunnel = zoneTunnel(ctx, ingress.interfaces, destination, source);
  if (fromTunnel) ingress = { ...ingress, interfaces: [fromTunnel] };
  const port = vipHit?.port ?? natHit?.port ?? flow.port;
  if (vipHit && vipHit.port !== undefined && vipHit.port !== flow.port)
    notes.push({ code: 'vip-port', names: [String(flow.port), String(vipHit.port)] });
  if (natHit?.port !== undefined && natHit.port !== flow.port)
    notes.push({ code: 'nat-port', names: [String(flow.port), String(natHit.port)] });
  const vip = vipHit
    ? {
        vip: vipHit.vip,
        destination: intToIp(vipHit.mapped),
        ...(vipHit.port !== undefined ? { port: vipHit.port } : {}),
      }
    : undefined;

  // 3. The interface the flow goes out of.
  let egress: InterfaceChoice;
  const destinationText = intToIp(destination);
  if (flow.egress) {
    egress = { interfaces: [flow.egress], how: 'given' };
  } else {
    const local = ownAddress(model, ctx.name, destinationText);
    if (local) {
      const none: InterfaceChoice = { interfaces: [], how: 'none' };
      const steps: PolicyStep[] = [];
      const uncertain: FirewallPolicy[] = [];
      const hit = localRules(
        ctx,
        model,
        flow,
        source,
        destination,
        port,
        ingress,
        steps,
        uncertain,
      );
      return result({
        ingress,
        egress: none,
        decision: hit
          ? { kind: 'policy', policy: hit }
          : {
              kind: 'local-in',
              interface: local,
              ...(ctx.replyRules && steps.length === 0 ? { noRuleset: true } : {}),
            },
        steps,
        uncertain,
        ...(vip ? { vip } : {}),
        ...withNat(),
      });
    }
    egress = { interfaces: [], how: 'none' };
    for (const pr of ctx.routing.policyRoutes) {
      const r = policyRouteTri(
        pr,
        ctx,
        model,
        source,
        destination,
        flow.protocol,
        ingress.interfaces,
      );
      if (r === 'maybe') {
        notes.push({ code: 'policy-route-maybe', names: pr.id ? [pr.id] : [] });
        continue;
      }
      if (r === 'no') continue;
      if (pr.action === 'deny') break;
      if (
        pr.defaultOnly &&
        routeLookup(model, ctx.name, destinationText, state).routes.some((x) => x.prefix.prefix > 0)
      )
        continue;
      const out = pr.outputDevice
        ? [pr.outputDevice]
        : pr.gateway
          ? routeLookup(model, ctx.name, pr.gateway, state).interfaces
          : [];
      if (out.length > 0) egress = { interfaces: out, how: 'policy-route', policyRoute: pr };
      break;
    }
    if (egress.how === 'none') {
      const route = routeLookup(model, ctx.name, destinationText, state);
      if (route.dynamic) notes.push({ code: 'dynamic-routing' });
      if (route.routes.length === 0) {
        return result({
          ingress,
          egress: { ...egress, route },
          decision: { kind: 'no-route' },
          ...(vip ? { vip } : {}),
          ...withNat(),
        });
      }
      if (route.routes.every((r) => r.blackhole)) {
        return result({
          ingress,
          egress: { ...egress, route },
          decision: { kind: 'blackhole' },
          ...(vip ? { vip } : {}),
          ...withNat(),
        });
      }
      egress = { interfaces: route.interfaces, how: 'route', route };
      // SD-WAN: the rules choose among the members the route leads to.
      const members = new Set(
        (ctx.sdwan?.members ?? []).filter((m) => m.enabled).map((m) => m.interface),
      );
      if (ctx.sdwan?.enabled && route.interfaces.some((i) => members.has(i))) {
        for (const rule of ctx.sdwan.rules) {
          const r = sdwanRuleTri(rule, ctx, model, source, destination);
          if (r === 'maybe') {
            notes.push({ code: 'sdwan-rule-maybe', names: [String(rule.id)] });
            continue;
          }
          if (r === 'no') continue;
          const out = ruleInterfaces(rule, ctx);
          if (out.length > 0)
            egress = { interfaces: out, how: 'sdwan-rule', route, sdwanRule: rule };
          break;
        }
        if (egress.interfaces.length > 1)
          notes.push({ code: 'sdwan-choice', names: egress.interfaces });
      }
    }
  }
  // A flow into a policy-based tunnel with a zone goes out of the tunnel (Sophos VPN zone).
  const intoTunnel = zoneTunnel(ctx, egress.interfaces, source, destination);
  if (intoTunnel) egress = { ...egress, interfaces: [intoTunnel] };
  if (
    egress.interfaces.length > 1 &&
    egress.how !== 'sdwan-rule' &&
    !notes.some((n) => n.code === 'sdwan-choice')
  )
    notes.push({ code: 'egress-several', names: egress.interfaces });

  // 4. The policies, in their real order: first those of the way in, then (ASA) those of the
  // way out, only for what the first let through.
  const steps: PolicyStep[] = [];
  const uncertain: FirewallPolicy[] = [];
  let decision: FirewallDecision | null = null;
  const flowValues = {
    source,
    // Sophos: the rules see the destination before the NAT, and the zone after it.
    destination: ctx.ruleDestination === 'original' && natHit ? originalDestination : destination,
    protocol: flow.protocol,
    ...(port !== undefined ? { port } : {}),
    ...(flow.sourcePort !== undefined ? { sourcePort: flow.sourcePort } : {}),
    ...(flow.reply ? { reply: true } : {}),
    ...(natHit?.rule.name ? { natRule: natHit.rule.name } : {}),
  };
  const evaluate = (list: FirewallPolicy[]): FirewallPolicy | null => {
    for (const policy of list) {
      const step = evaluatePolicy(
        policy,
        ctx,
        model,
        flowValues,
        ingress.interfaces,
        egress.interfaces,
        vipHit ? { vip: vipHit.vip, mapped: vipHit.mapped } : undefined,
      );
      steps.push(step);
      if (step.result === 'maybe') uncertain.push(policy);
      if (step.result === 'yes') return policy;
    }
    return null;
  };
  const sorted = [...ctx.policies].sort((a, b) => a.order - b.order);
  // The rules for the device itself (EdgeOS "local") never see a flow that passes through.
  const inbound = sorted.filter((p) => p.stage !== 'out' && p.stage !== 'local');
  const outbound = sorted.filter((p) => p.stage === 'out');
  if (ctx.layers && ctx.layers.length > 0) {
    decision = layeredDecision(ctx.layers, inbound, evaluate);
  } else {
    const hit = evaluate(inbound);
    if (hit) decision = { kind: 'policy', policy: hit };
  }
  if (!decision && ctx.implicit === 'security-level') {
    // Without a rule for the ingress interface (nor a global one), the security levels decide.
    const bound = inbound.some(
      (p) =>
        p.srcintf.length === 0 ||
        interfaceCheck('srcintf', p.srcintf, ingress.interfaces, ctx).result !== 'no',
    );
    if (!bound) decision = securityLevelDecision(ctx, model, ingress.interfaces, egress.interfaces);
  }
  if (!decision) {
    // Interfaces of the same zone with "intrazone allow" talk without a policy.
    const zone = ctx.zones.find(
      (z) =>
        z.intrazone === 'allow' &&
        ingress.interfaces.length > 0 &&
        egress.interfaces.length > 0 &&
        [...ingress.interfaces, ...egress.interfaces].every((i) => z.interfaces.includes(i)),
    );
    decision = zone
      ? { kind: 'intrazone', zone: zone.name }
      : ctx.implicit === 'accept'
        ? { kind: 'implicit-accept', ...(ctx.replyRules ? { noRuleset: true } : {}) }
        : { kind: 'implicit-deny' };
  }
  if (verdictOf(decision) === 'accept' && outbound.length > 0) {
    const bound = outbound.filter(
      (p) =>
        p.dstintf.length === 0 ||
        interfaceCheck('dstintf', p.dstintf, egress.interfaces, ctx).result !== 'no',
    );
    if (bound.length > 0) {
      const out = evaluate(bound);
      if (!out) {
        // pf: what came in passes out without a rule of the way out (#60).
        if (ctx.outboundDefault !== 'accept') decision = { kind: 'implicit-deny' };
      } else if (out.action === 'deny') decision = { kind: 'policy', policy: out };
    }
  }
  // 5. The source NAT of an accepted flow (NAT table).
  if (verdictOf(decision) === 'accept' && ctx.natRules) {
    const decided = decision.kind === 'policy' ? decision.policy : undefined;
    if (ctx.natOneRule && natHit) {
      // The rule that translated the destination also says what happens to the source.
      if (natHit.identity || natHit.rule.translatedSource)
        nat.source = translatedSource(natHit.rule, ctx, model, source, egress.interfaces);
    } else {
      const snat = sourceNat(
        ctx,
        model,
        source,
        destination,
        ingress.interfaces,
        egress.interfaces,
        decided,
      );
      if (snat) nat.source = snat;
    }
  }
  return result({
    ingress,
    egress,
    ...(vip ? { vip } : {}),
    ...withNat(),
    steps,
    uncertain,
    decision,
  });
}

/**
 * A flow for the device itself: the rules of the interface it comes in from for the device
 * (EdgeOS "local", #63), in their order. Without such rules, nothing more is known.
 */
function localRules(
  ctx: LogicalContext,
  model: DeviceModel,
  flow: Flow,
  source: number,
  destination: number,
  port: number | undefined,
  ingress: InterfaceChoice,
  steps: PolicyStep[],
  uncertain: FirewallPolicy[],
): FirewallPolicy | null {
  const rules = ctx.policies
    .filter(
      (p) =>
        p.stage === 'local' &&
        interfaceCheck('srcintf', p.srcintf, ingress.interfaces, ctx).result !== 'no',
    )
    .sort((a, b) => a.order - b.order);
  const values = {
    source,
    destination,
    protocol: flow.protocol,
    ...(port !== undefined ? { port } : {}),
    ...(flow.sourcePort !== undefined ? { sourcePort: flow.sourcePort } : {}),
    ...(flow.reply ? { reply: true } : {}),
  };
  for (const policy of rules) {
    const step = evaluatePolicy(policy, ctx, model, values, ingress.interfaces, []);
    steps.push(step);
    if (step.result === 'maybe') uncertain.push(policy);
    if (step.result === 'yes') return policy;
  }
  return null;
}

/**
 * Check Point layers: the ordered layers one after the other, each must accept the flow. In a
 * layer the first matching rule decides; a rule that applies an inline layer hands the flow to
 * that layer; when nothing matches, the cleanup action of the layer decides.
 */
function layeredDecision(
  layers: readonly PolicyLayer[],
  policies: FirewallPolicy[],
  evaluate: (list: FirewallPolicy[]) => FirewallPolicy | null,
): FirewallDecision {
  const byLayer = new Map<string, FirewallPolicy[]>();
  for (const p of policies) {
    const key = p.ruleset ?? '';
    byLayer.set(key, [...(byLayer.get(key) ?? []), p]);
  }
  const run = (layer: PolicyLayer, depth: number): FirewallDecision => {
    const hit = evaluate(byLayer.get(layer.name) ?? []);
    if (hit && hit.action === 'layer') {
      const inner = layers.find((l) => l.name === hit.inlineLayer);
      if (inner && depth < 8) return run(inner, depth + 1);
      return { kind: 'layer-cleanup', layer: hit.inlineLayer ?? '', action: 'deny' };
    }
    if (hit) return { kind: 'policy', policy: hit };
    return { kind: 'layer-cleanup', layer: layer.name, action: layer.cleanup };
  };
  let decision: FirewallDecision = { kind: 'implicit-deny' };
  for (const layer of layers.filter((l) => !l.inline)) {
    decision = run(layer, 0);
    if (verdictOf(decision) !== 'accept') break;
  }
  return decision;
}

function verdictOf(decision: FirewallDecision): Verdict {
  switch (decision.kind) {
    case 'layer-cleanup':
      return decision.action;
    case 'policy':
      return decision.policy.action === 'deny' ? 'deny' : 'accept';
    case 'intrazone':
    case 'implicit-accept':
      return 'accept';
    case 'local-in':
      return decision.noRuleset ? 'accept' : 'unknown';
    case 'security-level':
      return decision.pass === null ? 'unknown' : decision.pass ? 'accept' : 'deny';
    case 'implicit-deny':
    case 'no-route':
    case 'blackhole':
      return 'deny';
    default:
      return 'unknown';
  }
}

/** Whether nothing that cannot be known offline could change the answer. */
export function isCertain(lookup: FirewallLookup): boolean {
  return (
    lookup.uncertain.length === 0 &&
    !lookup.notes.some((n) =>
      ['policy-route-maybe', 'sdwan-rule-maybe', 'dynamic-routing', 'central-nat'].includes(n.code),
    )
  );
}
