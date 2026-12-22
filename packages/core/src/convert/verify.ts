// Verification of a conversion to FortiGate (#69, #71): the generated configuration is read again
// as the app reads any FortiOS backup (every line understood, no name missing), then flows built
// from every rule of the source go through the lookup of the source and of the FortiGate: same
// decision and same NAT, or a difference that the report explains. The flows of the tunnels go
// through the tunnels of the FortiGate.

import { analyzeText } from '../analyze';
import { isCertain, lookupFirewall, type FirewallLookup } from '../analysis/firewall';
import type { Flow } from '../analysis/flow';
import {
  ALL_IPS,
  covers,
  normalize,
  type AddressSet,
  type Ranges,
  type ServiceSet,
} from '../analysis/sets';
import { buildModel, modelHints } from '../drivers';
import { intToIp, ipToInt, parsePrefix, prefixBounds, prefixContains } from '../model/ip';
import type { DeviceModel, FirewallPolicy, LogicalContext } from '../model/types';
import { splitLines } from '../text';
import {
  fortiosAddresses,
  fortiosServiceSet,
  serviceUnion,
  EMPTY_SERVICES,
  ANY_SERVICE,
} from '../analysis/sets';
import { resolveService } from '../query/policies';
import { policyKey, policyLabel } from './convert';
import type { ConversionItem, ConversionResult } from './types';

export interface MissingName {
  /** What names it: "policy 3", "addrgrp GRP-WEB", "route 2". */
  where: string;
  name: string;
}

export interface RereadReport {
  /** Recognized as a FortiOS configuration. */
  fortios: boolean;
  lines: number;
  /** Lines the reader does not understand (1-based). */
  unknownLines: number[];
  missing: MissingName[];
}

export type ProbeOutcome = 'same' | 'different' | 'unknown';

export interface ProbeSide {
  verdict: 'accept' | 'deny' | 'unknown';
  /** The rule that decides: its label in the source, its ID on the FortiGate. */
  rule?: string;
  /** How the decision was taken when no rule did: implicit-deny, no-route, local-in... */
  decision: string;
  /** Translated source, destination and port, when NAT changes them. */
  source?: string;
  destination?: string;
  port?: number;
  ingress: string[];
  egress: string[];
}

export interface Probe {
  /** The key of the item it comes from: a rule of the source, or a NAT rule. */
  item: string;
  flow: Flow;
  source: ProbeSide;
  target: ProbeSide;
  outcome: ProbeOutcome;
  /** A difference the list of items already explains (an item to review or not supported). */
  expected: boolean;
  /** What differs: verdict, rule, source-nat, destination-nat, port. */
  differs: string[];
}

export interface VerificationReport {
  reread: RereadReport;
  probes: Probe[];
  summary: { total: number; same: number; different: number; expected: number; unknown: number };
  /** The model of the generated configuration, for the views. */
  model: DeviceModel | null;
}

const INTERNET_SOURCE = ipToInt('198.18.0.10')!;
const INTERNET_DESTINATION = ipToInt('198.18.1.10')!;

/** Reads the generated configuration again and looks for lines and names it does not have. */
export function rereadConversion(result: ConversionResult): {
  report: RereadReport;
  model: DeviceModel | null;
} {
  const text = result.config;
  const analysis = analyzeText(text);
  const lines = splitLines(text);
  const fortios =
    analysis.detection.os?.value === 'fortios' && analysis.detection.kind.value === 'config';
  const model = fortios ? buildModel(lines, analysis.tree, modelHints(analysis.detection)) : null;
  const missing: MissingName[] = [];
  if (model) {
    const ctx = model.contexts[0]!;
    const ports = new Set(result.target.ports.map((p) => p.name));
    const interfaces = new Set([...model.interfaces.map((i) => i.name), ...ports]);
    const intfs = new Set([
      ...interfaces,
      ...ctx.zones.map((z) => z.name),
      ...(ctx.sdwan?.enabled ? ['virtual-wan-link', ...ctx.sdwan.zones.map((z) => z.name)] : []),
      'any',
    ]);
    const addresses = new Set([
      ...ctx.addresses.map((a) => a.name),
      ...ctx.addressGroups.map((g) => g.name),
      ...ctx.vips.map((v) => v.name),
    ]);
    const services = new Set([
      ...ctx.services.map((s) => s.name),
      ...ctx.serviceGroups.map((g) => g.name),
    ]);
    const pools = new Set(ctx.ippools.map((p) => p.name));
    const check = (where: string, names: readonly string[], known: Set<string>) => {
      for (const n of names) if (!known.has(n)) missing.push({ where, name: n });
    };
    for (const p of ctx.policies) {
      const where = `policy ${p.id}`;
      check(where, p.srcintf, intfs);
      check(where, p.dstintf, intfs);
      check(where, p.srcaddr, addresses);
      check(where, p.dstaddr, addresses);
      check(where, p.service, services);
      check(where, p.poolname, pools);
    }
    for (const g of ctx.addressGroups)
      check(`addrgrp ${g.name}`, [...g.members, ...g.exclude], addresses);
    for (const g of ctx.serviceGroups) check(`service group ${g.name}`, g.members, services);
    for (const z of ctx.zones) check(`zone ${z.name}`, z.interfaces, interfaces);
    for (const i of model.interfaces) {
      if (i.parent) check(`interface ${i.name}`, [i.parent], interfaces);
      if (i.members) check(`interface ${i.name}`, i.members, interfaces);
    }
    for (const v of ctx.vips)
      if (v.extintf && v.extintf !== 'any') check(`vip ${v.name}`, [v.extintf], interfaces);
    ctx.routing.statics.forEach((r, n) => {
      if (r.device) check(`route ${n + 1}`, [r.device], interfaces);
    });
    const tunnelNames = new Set(ctx.ipsec.map((t) => t.name));
    for (const t of ctx.ipsec) {
      if (t.interface) check(`phase1 ${t.name}`, [t.interface], interfaces);
      // A tunnel is an interface of the same name.
      check(`phase1 ${t.name}`, [t.name], interfaces);
    }
    for (const t of model.interfaces)
      if (t.kind === 'tunnel') check(`interface ${t.name}`, [t.name], tunnelNames);
    for (const r of ctx.natRules ?? []) {
      const where = r.name ?? 'central-snat';
      check(where, r.ingressInterfaces ?? [], intfs);
      check(where, r.egressInterfaces ?? [], intfs);
      check(where, [...r.originalSource.names, ...(r.originalDestination?.names ?? [])], addresses);
      if (r.translatedSource && !r.translatedSource.interface)
        check(where, r.translatedSource.names, pools);
    }
    const prefixLists = new Set(ctx.routing.prefixLists.map((l) => l.name));
    const bgp = ctx.routing.bgp;
    if (bgp) {
      for (const n of [...bgp.neighbors, ...bgp.groups]) {
        const where = `bgp ${n.address}`;
        check(
          where,
          [n.interface, n.updateSource].filter((x): x is string => !!x),
          interfaces,
        );
        check(
          where,
          [n.prefixListIn, n.prefixListOut].filter((x): x is string => !!x),
          prefixLists,
        );
      }
    }
    for (const o of ctx.routing.ospf) {
      check('ospf', o.passive, interfaces);
      check(
        'ospf',
        o.interfaces.map((i) => i.name),
        interfaces,
      );
    }
    ctx.routing.policyRoutes.forEach((r) => {
      const where = `router policy ${r.id ?? ''}`.trim();
      check(where, [...r.inputDevices, ...(r.outputDevice ? [r.outputDevice] : [])], interfaces);
      check(
        where,
        [...r.srcaddr, ...r.dstaddr].filter((x) => !x.includes('/')),
        addresses,
      );
    });
    if (ctx.sdwan) {
      check(
        'sdwan',
        ctx.sdwan.members.map((m) => m.interface),
        interfaces,
      );
      for (const r of ctx.sdwan.rules)
        check(`sdwan ${r.id}`, [...r.srcaddr, ...r.dstaddr], addresses);
    }
  }
  return {
    model,
    report: {
      fortios,
      lines: lines.length,
      unknownLines: model ? model.coverage.unknownLines : [],
      missing,
    },
  };
}

// ---- flows ------------------------------------------------------------------------------

function addrSet(
  names: readonly string[],
  negate: boolean,
  ctx: LogicalContext,
  model: DeviceModel,
): AddressSet {
  if (names.length === 0)
    return { ranges: negate ? [] : ALL_IPS, vips: [], unknown: [], opaque: false };
  return fortiosAddresses(names, negate, ctx, model);
}

function svcSet(names: readonly string[], ctx: LogicalContext): ServiceSet {
  if (names.length === 0) return ANY_SERVICE;
  let set = EMPTY_SERVICES;
  for (const n of names)
    for (const s of resolveService(n, ctx)) set = serviceUnion(set, fortiosServiceSet(s));
  return set;
}

/**
 * Addresses to try for a side: one of a network of the interface when the side is any, or one
 * or two of its ranges; never an address of the device itself, which no policy sees.
 */
function samples(set: AddressSet, near: number[], fallback: number, own: Ranges): number[] {
  const isOwn = (ip: number) => own.some(([a, b]) => ip >= a && ip <= b);
  const inSet = (ip: number) => set.ranges.some(([a, b]) => ip >= a && ip <= b);
  if (
    set.opaque ||
    set.unknown.length > 0 ||
    set.ranges.length === 0 ||
    covers(set.ranges, ALL_IPS)
  ) {
    const pick = near.find((ip) => set.ranges.length === 0 || inSet(ip));
    return [pick ?? fallback];
  }
  const out: number[] = [];
  for (const [a, b] of set.ranges) {
    if (out.length >= 2) break;
    if (fallback >= a && fallback <= b) {
      out.push(fallback);
      continue;
    }
    const near1 = near.find((ip) => ip >= a && ip <= b && !isOwn(ip));
    const candidates = [near1, a + Math.min(10, Math.floor((b - a) / 2)), a, b].filter(
      (x): x is number => x !== undefined && x >= a && x <= b,
    );
    const pick = candidates.find((ip) => !isOwn(ip));
    if (pick !== undefined) out.push(pick);
  }
  return out;
}

/** Protocols and ports to try for a rule. */
function servicePorts(set: ServiceSet): { protocol: number; port?: number }[] {
  const out: { protocol: number; port?: number }[] = [];
  for (const t of set.tuples) {
    if (t.protocol === -1) out.push({ protocol: 6, port: 443 });
    else if (t.protocol === 6 || t.protocol === 17 || t.protocol === 132 || t.protocol === 1)
      out.push({ protocol: t.protocol, port: t.dst[0]?.[0] });
    else out.push({ protocol: t.protocol });
    if (out.length >= 2) break;
  }
  return out.length ? out : [{ protocol: 6, port: 443 }];
}

/** A host of each network of some interfaces of the source, other than the interface itself. */
function hostsOf(model: DeviceModel, names: readonly string[]): number[] {
  const out: number[] = [];
  for (const n of names) {
    const i = model.interfaces.find((x) => x.name === n);
    for (const a of i?.ipv4 ?? []) {
      const [lo, hi] = prefixBounds(a);
      const own = ipToInt(a.ip)!;
      const candidate =
        hi - lo >= 12 ? lo + 10 : hi - lo >= 2 ? (own === lo + 1 ? lo + 2 : lo + 1) : own;
      out.push(candidate === own && hi > lo ? hi - 1 : candidate);
    }
  }
  return out;
}

function side(
  lookup: FirewallLookup,
  model: DeviceModel,
  labelOf: (p: FirewallPolicy) => string,
): ProbeSide {
  const certain = isCertain(lookup);
  const out: ProbeSide = {
    verdict: certain ? lookup.verdict : 'unknown',
    decision: lookup.decision.kind,
    ingress: lookup.ingress.interfaces,
    egress: lookup.egress.interfaces,
  };
  if (lookup.decision.kind === 'policy') out.rule = labelOf(lookup.decision.policy);
  if (lookup.decision.kind === 'layer-cleanup') out.rule = `${lookup.decision.layer} cleanup`;
  if (lookup.vip) {
    out.destination = lookup.vip.destination;
    if (lookup.vip.port !== undefined) out.port = lookup.vip.port;
  } else if (lookup.nat?.destination && !lookup.nat.destination.identity) {
    out.destination = lookup.nat.destination.destination;
    if (lookup.nat.destination.port !== undefined) out.port = lookup.nat.destination.port;
  }
  if (lookup.nat?.source && !lookup.nat.source.identity && lookup.nat.source.address) {
    out.source = lookup.nat.source.address;
  }
  // FortiOS: the NAT of the policy that accepts, to its pool or to the address of the interface.
  if (model.os === 'fortios' && lookup.decision.kind === 'policy' && lookup.verdict === 'accept') {
    const p = lookup.decision.policy;
    if (p.nat) {
      const ctx = model.contexts[0]!;
      const pool = p.ippool ? ctx.ippools.find((x) => x.name === p.poolname[0]) : undefined;
      const out1 = lookup.egress.interfaces.length === 1 ? lookup.egress.interfaces[0] : undefined;
      const ip = pool?.startip ?? model.interfaces.find((i) => i.name === out1)?.ipv4[0]?.ip;
      if (ip) out.source = ip;
    }
  }
  return out;
}

interface ProbeSpec {
  item: string;
  flow: Flow;
}

/** Verifies a conversion: reading again, and the same answers to the same flows. */
export function verifyConversion(
  source: DeviceModel,
  result: ConversionResult,
): VerificationReport {
  const { report: reread, model } = rereadConversion(result);
  const probes: Probe[] = [];
  if (model) {
    const ctx =
      source.contexts.find((c) => c.name === result.source.context) ?? source.contexts[0]!;
    const items = new Map<string, ConversionItem>();
    for (const i of result.items)
      if (i.kind === 'policy' || i.kind === 'nat') items.set(i.source, i);
    const l3Of = new Map<string, string>();
    for (const i of result.interfaces) for (const a of i.aliases) l3Of.set(a, i.l3);
    // The tunnels that did not go to the FortiGate: a difference through them is explained.
    const carried = new Set(result.tunnels.map((t) => t.source));
    const tunnels = new Set(
      result.interfaces
        .filter((i) => i.kind === 'tunnel' && !(i.ipsec && carried.has(i.ipsec)))
        .flatMap((i) => i.aliases),
    );
    for (const t of ctx.ipsec) if (!carried.has(t.name)) tunnels.add(t.name);
    const allTunnels = new Set(
      result.interfaces.filter((i) => i.kind === 'tunnel').flatMap((i) => i.aliases),
    );
    // A flow from behind the peer of a tunnel without an interface of its own (crypto map)
    // comes in from the tunnel on the FortiGate.
    const remoteTunnel = (ingress: string | undefined, source: string) => {
      const ip = ipToInt(source);
      if (!ingress || ip === null) return undefined;
      return result.tunnels.find(
        (t) =>
          t.policyBased &&
          t.local === ingress &&
          t.remote.some((r) => {
            const p = parsePrefix(r);
            return p !== null && prefixContains(p, ip);
          }),
      )?.target;
    };
    const specs: ProbeSpec[] = [];
    const seen = new Set<string>();
    const push = (item: string, flow: Flow) => {
      const key = JSON.stringify(flow);
      if (seen.has(key)) return;
      seen.add(key);
      specs.push({ item, flow });
    };
    const ingressNames = (p: FirewallPolicy): string[] => {
      const out: string[] = [];
      for (const n of p.srcintf) {
        const zone = ctx.zones.find((z) => z.name === n);
        for (const m of zone ? zone.interfaces : [n]) {
          const l3 = l3Of.get(m);
          if (l3 && !out.includes(l3) && !allTunnels.has(m)) out.push(l3);
        }
      }
      return out;
    };
    const egressNames = (p: FirewallPolicy): string[] => {
      const out: string[] = [];
      for (const n of p.dstintf) {
        const zone = ctx.zones.find((z) => z.name === n);
        for (const m of zone ? zone.interfaces : [n]) {
          const l3 = l3Of.get(m);
          if (l3 && !out.includes(l3)) out.push(l3);
        }
      }
      return out;
    };
    const own = normalize(
      source.interfaces.flatMap((i) =>
        i.ipv4.map((a) => {
          const ip = ipToInt(a.ip)!;
          return [ip, ip] as const;
        }),
      ),
    );
    for (const p of [...ctx.policies].sort((a, b) => a.order - b.order)) {
      const item = items.get(policyKey(p));
      if (!p.enabled || p.stage === 'local' || p.stage === 'out') continue;
      if (p.state && p.state.length > 0 && !p.state.includes('new')) continue;
      if (item && item.status === 'skipped') continue;
      const ingress = ingressNames(p);
      const S = addrSet(p.srcaddr, p.srcaddrNegate, ctx, source);
      const D = addrSet(p.dstaddr, p.dstaddrNegate, ctx, source);
      const srcs = samples(S, hostsOf(source, ingress), INTERNET_SOURCE, own);
      const dsts = samples(D, hostsOf(source, egressNames(p)), INTERNET_DESTINATION, own);
      const ports = servicePorts(svcSet(p.service, ctx));
      for (const s of srcs)
        for (const d of dsts)
          for (const sp of ports) {
            if (s === d) continue;
            push(policyKey(p), {
              source: intToIp(s),
              destination: intToIp(d),
              protocol: sp.protocol,
              ...(sp.port !== undefined ? { port: sp.port } : {}),
              ...(ingress[0] ? { ingress: ingress[0] } : {}),
            });
          }
    }
    // The VIPs: a flow from Internet to every address published.
    for (const r of ctx.natRules ?? []) {
      const item = items.get(`nat#${r.order}`);
      if (!item || !item.target.some((t) => t.startsWith('VIP'))) continue;
      const vip = model.contexts[0]!.vips.find((v) => item.target.includes(v.name));
      const ext = vip?.extip ? ipToInt(vip.extip.split('-')[0]!) : null;
      if (ext === null || ext === undefined) continue;
      const port = vip?.portforward ? Number(vip.extport?.split('-')[0]) : 443;
      const protocol = vip?.protocol === 'udp' ? 17 : vip?.protocol === 'sctp' ? 132 : 6;
      push(`nat#${r.order}`, {
        source: intToIp(INTERNET_SOURCE),
        destination: intToIp(ext),
        protocol,
        port,
      });
    }
    const labelOf = (p: FirewallPolicy) => policyLabel(p);
    const targetLabel = (p: FirewallPolicy) => String(p.id);
    const statusOf = (key: string | undefined) => (key ? items.get(key)?.status : undefined);
    for (const spec of specs) {
      const s = lookupFirewall(source, ctx.name, spec.flow);
      const ingress = s.ingress.interfaces[0];
      const mapped = ingress
        ? (remoteTunnel(ingress, spec.flow.source) ?? result.interfaceMap[ingress])
        : undefined;
      const targetFlow: Flow = { ...spec.flow };
      delete targetFlow.ingress;
      if (mapped) targetFlow.ingress = mapped;
      let t = lookupFirewall(model, 'root', targetFlow);
      // SD-WAN on the FortiGate may choose among its members: the member the source goes
      // out of, when it is one of them (a gateway group with its tiers, #71).
      const out0 = s.egress.interfaces.length === 1 ? s.egress.interfaces[0] : undefined;
      const outMapped = out0 ? result.interfaceMap[out0] : undefined;
      if (outMapped && t.egress.interfaces.length > 1 && t.egress.interfaces.includes(outMapped))
        t = lookupFirewall(model, 'root', { ...targetFlow, egress: outMapped });
      const a = side(s, source, labelOf);
      const b = side(t, model, targetLabel);
      // A port the NAT leaves as it was is not a change.
      for (const x of [a, b]) if (x.port === spec.flow.port) delete x.port;
      const differs: string[] = [];
      let outcome: ProbeOutcome;
      if (a.verdict === 'unknown' || b.verdict === 'unknown' || (ingress && !mapped))
        outcome = 'unknown';
      else {
        if (a.verdict !== b.verdict) differs.push('verdict');
        else if (a.verdict === 'accept') {
          if (a.destination !== b.destination) differs.push('destination-nat');
          if (a.port !== b.port && (a.port !== undefined || b.port !== undefined))
            differs.push('port');
          if (a.source !== b.source) differs.push('source-nat');
        }
        outcome = differs.length ? 'different' : 'same';
      }
      // Explained: the rules that decide are to review or not carried, or the flow uses a VPN.
      const sourceKey = s.decision.kind === 'policy' ? policyKey(s.decision.policy) : undefined;
      const targetKey =
        t.decision.kind === 'policy' ? result.policyOrigin[t.decision.policy.id] : undefined;
      const viaTunnel = [...s.ingress.interfaces, ...s.egress.interfaces].some((n) =>
        tunnels.has(n),
      );
      const expected =
        outcome !== 'same' &&
        (viaTunnel ||
          [spec.item, sourceKey, targetKey].some((k) => {
            const st = statusOf(k);
            return st !== undefined && st !== 'translated';
          }) ||
          (sourceKey === undefined &&
            s.decision.kind !== 'implicit-deny' &&
            s.decision.kind !== 'no-route'));
      probes.push({
        item: spec.item,
        flow: spec.flow,
        source: a,
        target: b,
        outcome,
        expected,
        differs,
      });
    }
  }
  const summary = {
    total: probes.length,
    same: probes.filter((p) => p.outcome === 'same').length,
    different: probes.filter((p) => p.outcome === 'different' && !p.expected).length,
    expected: probes.filter((p) => p.outcome !== 'same' && p.expected).length,
    unknown: probes.filter((p) => p.outcome === 'unknown' && !p.expected).length,
  };
  return { reread, probes, summary, model };
}
