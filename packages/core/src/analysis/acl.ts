// Policy lookup on the access lists of a switch (#20, part 1): which entry of an ACL decides
// a flow, and, on a switch, which ACLs the flow meets on the way in and on the way out.
// As for the FortiGate, what cannot be known offline makes an entry "maybe", never a guess.

import { ipToInt } from '../model/ip';
import type {
  Acl,
  AclEntry,
  AddressMatch,
  DeviceModel,
  ObjectGroup,
  PortMatch,
} from '../model/types';
import type { DeviceState } from '../show/types';
import { addressMatchesIp, expandObjectGroup, type IpMatch } from '../query/acl';
import { allOf, anyOf, ICMP_TYPES, portNumber, protocolNumber, type Flow, type Tri } from './flow';
import { ownAddress, routeLookup, type RouteResult } from './route';
import type { Verdict } from './firewall';

export type AclField =
  | 'protocol'
  | 'source'
  | 'destination'
  | 'sourcePort'
  | 'destinationPort'
  | 'icmpType'
  | 'option'
  | 'service';

export type AclWhy =
  | IpMatch
  | 'unknown-object'
  | 'unknown-name'
  | 'port-missing'
  | 'icmp-type-missing'
  | 'established'
  | 'fragments'
  | 'time-range'
  | 'other';

export interface AclCheck {
  field: AclField;
  result: Tri;
  why: AclWhy[];
  /** Names that cannot be evaluated, or the option of the entry. */
  names: string[];
}

export interface AclStep {
  entry: AclEntry;
  result: Tri;
  checks: AclCheck[];
}

export type AclDecision =
  | { kind: 'entry'; entry: AclEntry }
  | { kind: 'implicit-deny' }
  /** The packet filter of Comware lets through what no entry matches (#83). */
  | { kind: 'implicit-permit' }
  /** MAC and IPv6 access lists say nothing about an IPv4 flow. */
  | { kind: 'not-ipv4' };

export interface AclLookup {
  acl: Acl;
  steps: AclStep[];
  decision: AclDecision;
  verdict: Verdict;
  /** Entries before the decision that could match. */
  uncertain: AclEntry[];
}

// ---- Entries -------------------------------------------------------------------------

function addressTri(
  match: AddressMatch | undefined,
  ip: number,
  groups: readonly ObjectGroup[],
): { result: Tri; why: AclWhy[]; names: string[] } {
  if (!match) return { result: 'yes', why: ['any'], names: [] };
  if (match.kind === 'other') return { result: 'maybe', why: ['other'], names: [match.text] };
  if (match.kind === 'object-group') {
    if (!groups.some((g) => g.name === match.name))
      return { result: 'maybe', why: ['unknown-object'], names: [match.name] };
    const m = addressMatchesIp(match, ip, groups);
    if (m) return { result: 'yes', why: [m], names: [] };
    const others = expandObjectGroup(match.name, groups).filter((e) => e.kind === 'other');
    if (others.length > 0) return { result: 'maybe', why: ['other'], names: [match.name] };
    return { result: 'no', why: [], names: [] };
  }
  const m = addressMatchesIp(match, ip, groups);
  return m ? { result: 'yes', why: [m], names: [] } : { result: 'no', why: [], names: [] };
}

/** Whether a port matches "eq 80 443", "range 1024 65535", "gt 1023"... */
export function portMatchTri(match: PortMatch, port: number | undefined): Tri {
  const values = match.ports.map(portNumber);
  if (values.some((v) => v === undefined)) return 'maybe';
  if (port === undefined) return 'maybe';
  const v = values as number[];
  switch (match.op) {
    case 'eq':
      return v.includes(port) ? 'yes' : 'no';
    case 'neq':
      return v.includes(port) ? 'no' : 'yes';
    case 'lt':
      return port < v[0]! ? 'yes' : 'no';
    case 'gt':
      return port > v[0]! ? 'yes' : 'no';
    case 'range':
      return port >= v[0]! && port <= v[1]! ? 'yes' : 'no';
  }
}

function protocolTri(text: string, protocol: number): Tri {
  const t = text.toLowerCase();
  if (t === 'ip' || t === 'ipv4') return 'yes';
  if (t === 'tcp-udp') return protocol === 6 || protocol === 17 ? 'yes' : 'no';
  const n = protocolNumber(t);
  if (n === undefined) return 'maybe';
  return n === 0 || n === protocol ? 'yes' : 'no';
}

/** Options that do not change which packets an entry matches. */
const HARMLESS = new Set(['log', 'log-input', 'disable-port', 'shutdown']);
const QOS = new Set(['dscp', 'precedence', 'tos', 'ttl', 'option']);

function optionChecks(entry: AclEntry, flow: Flow): AclCheck[] {
  const out: AclCheck[] = [];
  const options = [...entry.options];
  const protocol = entry.protocol?.toLowerCase();
  // ICMP type after the addresses: "permit icmp any any echo".
  if (protocol === 'icmp' && options[0] && !HARMLESS.has(options[0])) {
    const first = options[0];
    const type = /^\d+$/.test(first) ? Number(first) : ICMP_TYPES[first];
    if (type !== undefined) {
      options.shift();
      if (/^\d+$/.test(options[0] ?? '')) options.shift();
      const result: Tri = flow.port === undefined ? 'maybe' : flow.port === type ? 'yes' : 'no';
      out.push({
        field: 'icmpType',
        result,
        why: result === 'maybe' ? ['icmp-type-missing'] : [],
        names: [first],
      });
    }
  }
  for (let i = 0; i < options.length; i++) {
    const o = options[i]!;
    if (HARMLESS.has(o)) continue;
    if (o === 'established') {
      // A new connection has no ACK: only the answers of an open one match (#30).
      const result: Tri = flow.reply && flow.protocol === 6 ? 'yes' : 'no';
      out.push({ field: 'option', result, why: ['established'], names: [o] });
    } else if (o === 'fragments') {
      out.push({ field: 'option', result: 'no', why: ['fragments'], names: [o] });
    } else if (o === 'time-range') {
      out.push({
        field: 'option',
        result: 'maybe',
        why: ['time-range'],
        names: [options[i + 1] ?? o],
      });
      i++;
    } else if (QOS.has(o)) {
      out.push({ field: 'option', result: 'maybe', why: ['other'], names: [o] });
      i++;
    } else {
      out.push({ field: 'option', result: 'maybe', why: ['other'], names: [o] });
    }
  }
  return out;
}

/** The services of a management ACL of a Small Business switch. */
const MANAGEMENT_SERVICES: Record<string, [number, number]> = {
  telnet: [6, 23],
  ssh: [6, 22],
  http: [6, 80],
  https: [6, 443],
  snmp: [17, 161],
};

/** Whether an entry of an ACL matches a flow, with the reason of every condition. */
export function evaluateAclEntry(
  entry: AclEntry,
  acl: Acl,
  flow: Flow,
  groups: readonly ObjectGroup[],
): AclStep {
  const source = ipToInt(flow.source.trim()) ?? 0;
  const destination = ipToInt(flow.destination.trim()) ?? 0;
  const checks: AclCheck[] = [];
  const src = addressTri(entry.source, source, groups);
  checks.push({ field: 'source', ...src });
  if (acl.type === 'management') {
    const services = entry.services ?? [];
    if (services.length > 0 && !services.includes('all')) {
      const results = services.map((s) => {
        const known = MANAGEMENT_SERVICES[s.toLowerCase()];
        if (!known) return 'maybe' as Tri;
        if (known[0] !== flow.protocol) return 'no' as Tri;
        return flow.port === undefined ? ('maybe' as Tri) : flow.port === known[1] ? 'yes' : 'no';
      });
      const result = anyOf(results);
      checks.push({
        field: 'service',
        result,
        why: result === 'maybe' ? ['unknown-name'] : [],
        names: services,
      });
    }
  } else if (acl.type === 'extended') {
    checks.push(...protocolChecks(entry, flow, groups));
    const dst = addressTri(entry.destination, destination, groups);
    checks.push({ field: 'destination', ...dst });
    if (entry.sourcePort) {
      const r = portMatchTri(entry.sourcePort, flow.sourcePort);
      checks.push({
        field: 'sourcePort',
        result: r,
        why: r === 'maybe' ? [flow.sourcePort === undefined ? 'port-missing' : 'unknown-name'] : [],
        names: r === 'maybe' ? entry.sourcePort.ports : [],
      });
    }
    if (entry.destinationPort) {
      const r = portMatchTri(entry.destinationPort, flow.port);
      checks.push({
        field: 'destinationPort',
        result: r,
        why: r === 'maybe' ? [flow.port === undefined ? 'port-missing' : 'unknown-name'] : [],
        names: r === 'maybe' ? entry.destinationPort.ports : [],
      });
    }
    checks.push(...optionChecks(entry, flow));
  }
  return { entry, result: allOf(checks.map((c) => c.result)), checks };
}

function protocolChecks(entry: AclEntry, flow: Flow, groups: readonly ObjectGroup[]): AclCheck[] {
  const protocol = entry.protocol ?? 'ip';
  if (!protocol.startsWith('object-group:')) {
    const result = protocolTri(protocol, flow.protocol);
    return [
      {
        field: 'protocol',
        result,
        why: result === 'maybe' ? ['unknown-name'] : [],
        names: result === 'maybe' ? [protocol] : [],
      },
    ];
  }
  // A service object group: protocol and port together.
  const name = protocol.slice('object-group:'.length);
  if (!groups.some((g) => g.name === name)) {
    return [{ field: 'service', result: 'maybe', why: ['unknown-object'], names: [name] }];
  }
  const results = expandObjectGroup(name, groups).map((e): Tri => {
    if (e.kind !== 'service') return 'maybe';
    const p = protocolTri(e.protocol, flow.protocol);
    if (p !== 'yes' || !e.port) return p;
    return portMatchTri(e.port, flow.port);
  });
  const result = anyOf(results);
  return [
    {
      field: 'service',
      result,
      why: result === 'maybe' ? [flow.port === undefined ? 'port-missing' : 'other'] : [],
      names: result === 'maybe' ? [name] : [],
    },
  ];
}

/** The entry of an ACL that decides a flow, or the implicit deny at the end. */
export function lookupAcl(acl: Acl, flow: Flow, groups: readonly ObjectGroup[]): AclLookup {
  if (acl.type === 'mac' || acl.type === 'ipv6') {
    return { acl, steps: [], decision: { kind: 'not-ipv4' }, verdict: 'unknown', uncertain: [] };
  }
  const steps: AclStep[] = [];
  const uncertain: AclEntry[] = [];
  for (const entry of acl.entries) {
    if (entry.action === 'remark') continue;
    const step = evaluateAclEntry(entry, acl, flow, groups);
    steps.push(step);
    if (step.result === 'maybe') uncertain.push(entry);
    if (step.result === 'yes') {
      return {
        acl,
        steps,
        decision: { kind: 'entry', entry },
        verdict: entry.action === 'permit' ? 'accept' : 'deny',
        uncertain,
      };
    }
  }
  return acl.implicit === 'permit'
    ? { acl, steps, decision: { kind: 'implicit-permit' }, verdict: 'accept', uncertain }
    : { acl, steps, decision: { kind: 'implicit-deny' }, verdict: 'deny', uncertain };
}

// ---- Switches ------------------------------------------------------------------------

export interface AclPoint {
  interface: string;
  direction: 'in' | 'out';
  /** Name of the ACL applied; the ACL is missing when the config does not define it. */
  name: string;
  lookup?: AclLookup;
}

export type SwitchNoteCode =
  | 'no-routing'
  | 'dynamic-routing'
  | 'ingress-unknown'
  | 'egress-unknown'
  | 'ingress-several'
  | 'egress-several'
  | 'pbr-maybe'
  | 'missing-acl';

export interface SwitchNote {
  code: SwitchNoteCode;
  names?: string[];
}

export interface SwitchSide {
  interfaces: string[];
  how: 'given' | 'route' | 'pbr' | 'none';
  route?: RouteResult;
  /** Policy routing on the incoming interface: the route-map and the next hop it sets. */
  pbr?: { routeMap: string; nextHop: string };
}

export type SwitchDecision =
  | { kind: 'acl'; point: AclPoint }
  | { kind: 'no-acl' }
  | { kind: 'passed' }
  | { kind: 'local-in'; interface: string }
  | { kind: 'no-route' }
  | { kind: 'blackhole' };

export interface SwitchLookup {
  flow: Flow;
  ingress: SwitchSide;
  egress: SwitchSide;
  /** The ACLs the flow meets: on the way in, then on the way out. */
  points: AclPoint[];
  decision: SwitchDecision;
  verdict: Verdict;
  certain: boolean;
  notes: SwitchNote[];
}

function routes(model: DeviceModel): boolean {
  return model.features.includes('ip-routing') || model.vendor === 'fortinet';
}

/** Policy routing on the interface the flow comes in from (Cisco PBR): the next hop. */
function pbrNextHop(
  model: DeviceModel,
  ifaceName: string,
  flow: Flow,
): { result: Tri; nextHop?: string; routeMap?: string } {
  const iface = model.interfaces.find((i) => i.name === ifaceName);
  const name = iface?.policyRouteMap;
  if (!name) return { result: 'no' };
  const ctx = model.contexts[0]!;
  const map = ctx.routing.routeMaps.find((m) => m.name === name);
  if (!map) return { result: 'maybe', routeMap: name };
  for (const entry of map.entries) {
    const acls = entry.match
      .map((m) =>
        /^(?:ip address (?!prefix-list)|acl (?:name )?)(.+)$/.exec(m)?.[1]?.trim().split(/\s+/),
      )
      .filter((x): x is string[] => !!x)
      .flat();
    if (acls.length === 0 || acls.length !== entry.match.length) {
      return { result: 'maybe', routeMap: name };
    }
    const results = acls.map((a) => {
      const acl = ctx.acls.find((x) => x.name === a);
      return acl ? lookupAcl(acl, flow, ctx.objectGroups) : null;
    });
    if (results.some((r) => r === null || r.uncertain.length > 0))
      return { result: 'maybe', routeMap: name };
    if (!results.some((r) => r!.verdict === 'accept')) continue;
    if (entry.action === 'deny') return { result: 'no' };
    const hop = entry.set.map((s) => /^(?:ip )?next-hop (\S+)/.exec(s)?.[1]).find((x) => !!x);
    return hop
      ? { result: 'yes', nextHop: hop, routeMap: name }
      : { result: 'maybe', routeMap: name };
  }
  return { result: 'no' };
}

/** The ACLs a flow meets on a switch, from the interface it comes in from to the one it leaves. */
export function lookupSwitch(
  model: DeviceModel,
  flow: Flow,
  state?: DeviceState | null,
): SwitchLookup {
  const ctx = model.contexts[0]!;
  const notes: SwitchNote[] = [];
  const name = ctx.name;
  const none: SwitchSide = { interfaces: [], how: 'none' };
  const done = (
    partial: Pick<SwitchLookup, 'ingress' | 'egress' | 'decision'> & Partial<SwitchLookup>,
  ): SwitchLookup => {
    const points = partial.points ?? [];
    const decisive = points.find((p) => p.lookup?.verdict === 'deny');
    const certain =
      points.every((p) => !p.lookup || p.lookup.uncertain.length === 0) &&
      !notes.some((n) => ['dynamic-routing', 'pbr-maybe', 'ingress-unknown'].includes(n.code));
    let verdict: Verdict = 'accept';
    if (partial.decision.kind === 'local-in') verdict = 'unknown';
    else if (partial.decision.kind === 'no-route' || partial.decision.kind === 'blackhole')
      verdict = 'deny';
    else if (decisive) verdict = 'deny';
    else if (points.some((p) => p.lookup?.verdict === 'unknown')) verdict = 'unknown';
    return { flow, points, verdict, certain, notes, ...partial };
  };

  // The interface the flow comes in from: given, or where its source is. A switch that does
  // not route only meets the flow on its ports: there is no interface to deduce.
  const routing = routes(model);
  let ingress: SwitchSide;
  if (flow.ingress) ingress = { interfaces: [flow.ingress], how: 'given' };
  else if (!routing) ingress = none;
  else {
    const route = routeLookup(model, name, flow.source, state);
    ingress = {
      interfaces: route.interfaces,
      how: route.interfaces.length > 0 ? 'route' : 'none',
      route,
    };
    if (route.interfaces.length === 0) notes.push({ code: 'ingress-unknown' });
  }
  if (ingress.interfaces.length > 1)
    notes.push({ code: 'ingress-several', names: ingress.interfaces });

  // The interface it goes out of: given, policy routing, or the routing table.
  let egress: SwitchSide = none;
  if (flow.egress) egress = { interfaces: [flow.egress], how: 'given' };
  else if (!routing) notes.push({ code: 'no-routing' });
  else {
    const local = ownAddress(model, name, flow.destination);
    if (local) {
      const points = aclPoints(model, flow, ingress.interfaces, []);
      return done({
        ingress,
        egress: none,
        decision: { kind: 'local-in', interface: local },
        points,
      });
    }
    for (const i of ingress.interfaces) {
      const pbr = pbrNextHop(model, i, flow);
      if (pbr.result === 'maybe') notes.push({ code: 'pbr-maybe', names: [pbr.routeMap ?? ''] });
      if (pbr.result === 'yes' && pbr.nextHop) {
        const r = routeLookup(model, name, pbr.nextHop, state);
        egress = {
          interfaces: r.interfaces,
          how: 'pbr',
          route: r,
          pbr: { routeMap: pbr.routeMap ?? '', nextHop: pbr.nextHop },
        };
        break;
      }
    }
    if (egress.how === 'none') {
      const route = routeLookup(model, name, flow.destination, state);
      if (route.dynamic) notes.push({ code: 'dynamic-routing' });
      if (route.routes.length === 0) {
        const points = aclPoints(model, flow, ingress.interfaces, []);
        return done({
          ingress,
          egress: { ...none, route },
          decision: { kind: 'no-route' },
          points,
        });
      }
      if (route.routes.every((r) => r.blackhole)) {
        const points = aclPoints(model, flow, ingress.interfaces, []);
        return done({
          ingress,
          egress: { ...none, route },
          decision: { kind: 'blackhole' },
          points,
        });
      }
      egress = { interfaces: route.interfaces, how: 'route', route };
      if (route.interfaces.length === 0) notes.push({ code: 'egress-unknown' });
    }
  }
  if (egress.interfaces.length > 1)
    notes.push({ code: 'egress-several', names: egress.interfaces });

  const points = aclPoints(model, flow, ingress.interfaces, egress.interfaces);
  for (const p of points) if (!p.lookup) notes.push({ code: 'missing-acl', names: [p.name] });
  const evaluated = points.filter((p) => p.lookup);
  const deny = evaluated.find((p) => p.lookup!.verdict === 'deny');
  const decision: SwitchDecision =
    evaluated.length === 0
      ? { kind: 'no-acl' }
      : deny
        ? { kind: 'acl', point: deny }
        : { kind: 'passed' };
  return done({ ingress, egress, decision, points });
}

/** The IPv4 ACLs applied in on the way in and out on the way out. */
function aclPoints(
  model: DeviceModel,
  flow: Flow,
  ingress: readonly string[],
  egress: readonly string[],
): AclPoint[] {
  const ctx = model.contexts[0]!;
  const out: AclPoint[] = [];
  const add = (ifaceName: string, direction: 'in' | 'out') => {
    const iface = model.interfaces.find((i) => i.name === ifaceName);
    const name = direction === 'in' ? iface?.aclIn : iface?.aclOut;
    if (!name) return;
    const acl = ctx.acls.find((a) => a.name === name);
    if (acl && (acl.type === 'mac' || acl.type === 'ipv6')) return;
    out.push({
      interface: ifaceName,
      direction,
      name,
      ...(acl ? { lookup: lookupAcl(acl, flow, ctx.objectGroups) } : {}),
    });
  };
  for (const i of ingress) add(i, 'in');
  for (const i of egress) add(i, 'out');
  return out;
}
