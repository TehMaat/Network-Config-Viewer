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
  | 'users';

export type PolicyField =
  'status' | 'srcintf' | 'dstintf' | 'srcaddr' | 'dstaddr' | 'service' | 'schedule' | 'users';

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
  | 'ipv4-only';

export interface LookupNote {
  code: LookupNoteCode;
  names?: string[];
}

export type FirewallDecision =
  | { kind: 'policy'; policy: FirewallPolicy }
  | { kind: 'implicit-deny' }
  | { kind: 'intrazone'; zone: string }
  | { kind: 'local-in'; interface: string }
  | { kind: 'local-out'; interface: string }
  | { kind: 'no-route' }
  | { kind: 'blackhole' };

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
  if (names.includes('any')) return { field, result: 'yes', why: ['any'], names: [] };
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
    const matchVip = policy.matchVip === true && policy.action === 'deny';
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
  return { policy, result: allOf(checks.map((c) => c.result)), checks };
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
  if (ctx.centralNat) notes.push({ code: 'central-nat' });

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
  const destination = vipHit ? vipHit.mapped : originalDestination;
  const port = vipHit?.port ?? flow.port;
  if (vipHit && vipHit.port !== undefined && vipHit.port !== flow.port)
    notes.push({ code: 'vip-port', names: [String(flow.port), String(vipHit.port)] });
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
      return result({
        ingress,
        egress: { interfaces: [], how: 'none' },
        decision: { kind: 'local-in', interface: local },
        ...(vip ? { vip } : {}),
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
        });
      }
      if (route.routes.every((r) => r.blackhole)) {
        return result({
          ingress,
          egress: { ...egress, route },
          decision: { kind: 'blackhole' },
          ...(vip ? { vip } : {}),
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
  if (
    egress.interfaces.length > 1 &&
    egress.how !== 'sdwan-rule' &&
    !notes.some((n) => n.code === 'sdwan-choice')
  )
    notes.push({ code: 'egress-several', names: egress.interfaces });

  // 4. The policies, in their real order.
  const steps: PolicyStep[] = [];
  const uncertain: FirewallPolicy[] = [];
  let decision: FirewallDecision | null = null;
  const policies = [...ctx.policies].sort((a, b) => a.order - b.order);
  for (const policy of policies) {
    const step = evaluatePolicy(
      policy,
      ctx,
      model,
      {
        source,
        destination,
        protocol: flow.protocol,
        ...(port !== undefined ? { port } : {}),
        ...(flow.sourcePort !== undefined ? { sourcePort: flow.sourcePort } : {}),
      },
      ingress.interfaces,
      egress.interfaces,
      vipHit ? { vip: vipHit.vip, mapped: vipHit.mapped } : undefined,
    );
    steps.push(step);
    if (step.result === 'maybe') uncertain.push(policy);
    if (step.result === 'yes') {
      decision = { kind: 'policy', policy };
      break;
    }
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
    decision = zone ? { kind: 'intrazone', zone: zone.name } : { kind: 'implicit-deny' };
  }
  return result({
    ingress,
    egress,
    ...(vip ? { vip } : {}),
    steps,
    uncertain,
    decision,
  });
}

function verdictOf(decision: FirewallDecision): Verdict {
  switch (decision.kind) {
    case 'policy':
      return decision.policy.action === 'deny' ? 'deny' : 'accept';
    case 'intrazone':
      return 'accept';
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
