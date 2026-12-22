// Conversion of a firewall of another vendor to a FortiGate (#45, part 8: #69), from the
// neutral model: interfaces, zones, objects, services, policies, NAT (VIPs and IP pools, never
// central NAT by default) and static routes. Every element of the source ends up in a list with
// its state; nothing is dropped without saying so. VPNs, dynamic routing and the rules for the
// device itself come in part 9.

import {
  addressCovers,
  addressMayOverlap,
  ALL_IPS,
  ANY_SERVICE,
  covers,
  EMPTY_ADDRESSES,
  fortiosAddresses,
  fortiosServiceSet,
  intersects,
  normalize,
  serviceCovers,
  serviceMayOverlap,
  serviceUnion,
  EMPTY_SERVICES,
  subtract,
  type AddressSet,
  type Ranges,
  type ServiceSet,
} from '../analysis/sets';
import {
  modelCode,
  writeFortios,
  type FgtInterface,
  type FgtIpPool,
  type FgtPolicy,
  type FgtRoute,
  type FgtVip,
  type FgtZone,
} from '../generate/fortios';
import { intToIp, ipToInt, prefixBounds } from '../model/ip';
import type {
  DeviceModel,
  FirewallPolicy,
  LogicalContext,
  NatRule,
  NatSide,
  Src,
} from '../model/types';
import type { OsId } from '../detect/types';
import { resolveService } from '../query/policies';
import {
  interfaceMap,
  proposeChoices,
  sourceInterfaces,
  targetInfo,
  targetName,
  unique,
} from './interfaces';
import { cleanName, ObjectBuilder } from './objects';
import {
  DEFAULT_FORTIOS_VERSION,
  type ConversionItem,
  type ConversionResult,
  type InterfaceMapping,
  type ItemReason,
  type MigrationPlan,
  type SourceInterface,
} from './types';

/** The firewalls the conversion starts from: all the readers but FortiOS and EdgeOS. */
export const CONVERTIBLE_OS: readonly OsId[] = [
  'asa',
  'gaia',
  'sfos',
  'junos',
  'pfsense',
  'opnsense',
  'unifi',
];

export const isConvertible = (model: DeviceModel | null | undefined): model is DeviceModel =>
  !!model && CONVERTIBLE_OS.includes(model.os) && model.contexts.length > 0;

/** The key of a rule in the plan: its ruleset and its ID. */
export const policyKey = (p: FirewallPolicy): string =>
  p.ruleset ? `${p.ruleset}#${p.id}` : `#${p.id}`;

/** How the user knows a rule: its name, or its ruleset and number. */
export const policyLabel = (p: FirewallPolicy): string =>
  p.name ?? (p.ruleset ? `${p.ruleset} #${p.label ?? p.id}` : `#${p.label ?? p.id}`);

export function emptyPlan(): MigrationPlan {
  return {
    target: { version: DEFAULT_FORTIOS_VERSION },
    interfaces: {},
    skip: { policies: [], objects: [] },
  };
}

const POLICY_NAME_MAX = 35;
const ZONE_NAME_MAX = 35;

type Roots = Set<string> | null;

interface Snat {
  rule: NatRule;
  src: AddressSet;
  srcNames: string[];
  dst: AddressSet;
  dstNames: string[];
  svc: ServiceSet;
  svcNames: string[];
  ingress: Roots;
  egress: Roots;
  /** null: no translation; "": the address of the interface; otherwise the IP pool. */
  pool: string | null;
  item: ConversionItem;
}

interface VipPlan {
  rule: NatRule;
  name: string;
  /** The addresses the flows reach (public) and those they are translated to. */
  ext: AddressSet;
  mapped: AddressSet;
  extRoots: Roots;
  item: ConversionItem;
}

interface Draft {
  name?: string;
  srcintf: string[] | null;
  dstintf: string[] | null;
  srcaddr: string[];
  dstaddr: string[];
  srcaddrNegate: boolean;
  dstaddrNegate: boolean;
  service: string[];
  serviceNegate: boolean;
  action: 'accept' | 'deny';
  nat: boolean;
  poolname: string[];
  logtraffic: 'all' | 'disable';
  disabled: boolean;
  comments: string;
  S: AddressSet;
  D: AddressSet;
  svc: ServiceSet;
  I: Roots;
  E: Roots;
  key: string;
}

const ANY_ADDRESSES: AddressSet = { ...EMPTY_ADDRESSES, ranges: ALL_IPS };

const ACCEPT = /^(accept|allow|permit|pass)$/i;
const DENY = /^(deny|drop|reject|block)$/i;

class Converter {
  readonly ctx: LogicalContext;
  readonly host: string;
  readonly interfaces: SourceInterface[];
  readonly choices: Record<string, InterfaceMapping>;
  readonly target;
  readonly items: ConversionItem[] = [];
  private readonly rootOf = new Map<string, string>();
  private readonly byRoot = new Map<string, SourceInterface>();
  private readonly ifTarget: Map<string, string>;
  private readonly objects: ObjectBuilder;
  private readonly fgtInterfaces: FgtInterface[] = [];
  private readonly zones: FgtZone[] = [];
  /** Source zone → zone of the FortiGate, for the zones carried as zones. */
  private readonly zoneTarget = new Map<string, string>();
  /** Root of an interface → zone of the FortiGate it is in. */
  private readonly zoneOfRoot = new Map<string, string>();
  private readonly interfaceNames = new Set<string>();
  private readonly vips: FgtVip[] = [];
  private readonly pools: FgtIpPool[] = [];
  private readonly vipPlans: VipPlan[] = [];
  private readonly snats: Snat[] = [];
  private readonly policyNames = new Set<string>();
  private readonly routes: FgtRoute[] = [];
  private readonly connected: { range: [number, number]; prefix: number; root: string }[] = [];
  private readonly ownRanges: Ranges;
  private readonly tunnelNames: Set<string>;
  private readonly skipPolicies: Set<string>;

  constructor(
    readonly model: DeviceModel,
    readonly plan: MigrationPlan,
  ) {
    this.ctx = model.contexts.find((c) => c.name === plan.context) ?? model.contexts[0]!;
    this.host = model.hostname ?? 'source';
    this.target = targetInfo(plan.target, this.host);
    this.interfaces = sourceInterfaces(model, this.ctx);
    this.choices = proposeChoices(model, this.ctx, this.interfaces, this.target, plan.interfaces);
    for (const i of this.interfaces) {
      this.byRoot.set(i.name, i);
      for (const a of i.aliases) this.rootOf.set(a, i.name);
    }
    this.ifTarget = interfaceMap(this.interfaces, this.choices);
    this.tunnelNames = new Set(this.ctx.ipsec.map((t) => t.name));
    this.skipPolicies = new Set(plan.skip.policies);
    this.objects = new ObjectBuilder({
      ctx: this.ctx,
      sourceHost: this.host,
      interfaceOf: (n) => this.ifTarget.get(n),
      skip: new Set(plan.skip.objects),
    });
    const own: [number, number][] = [];
    for (const i of model.interfaces) {
      const root = this.rootOf.get(i.name);
      for (const a of i.ipv4) {
        const ip = ipToInt(a.ip);
        if (ip !== null) own.push([ip, ip]);
        if (root) this.connected.push({ range: prefixBounds(a), prefix: a.prefix, root });
      }
    }
    this.ownRanges = normalize(own);
  }

  run(): ConversionResult {
    this.convertInterfaces();
    this.convertZones();
    this.objects.carryAll();
    this.convertNat();
    const policies = this.convertPolicies();
    this.convertRoutes();
    this.part9();
    const fgtPolicies: FgtPolicy[] = [];
    const policyOrigin: Record<number, string> = {};
    policies.forEach((d, n) => {
      const id = n + 1;
      policyOrigin[id] = d.key;
      fgtPolicies.push({
        id,
        ...(d.name ? { name: d.name } : {}),
        srcintf: d.srcintf ?? ['any'],
        dstintf: d.dstintf ?? ['any'],
        srcaddr: d.srcaddr,
        dstaddr: d.dstaddr,
        ...(d.srcaddrNegate ? { srcaddrNegate: true } : {}),
        ...(d.dstaddrNegate ? { dstaddrNegate: true } : {}),
        service: d.service,
        ...(d.serviceNegate ? { serviceNegate: true } : {}),
        action: d.action,
        ...(d.nat ? { nat: true } : {}),
        ...(d.poolname.length > 0 ? { poolname: d.poolname } : {}),
        logtraffic: d.logtraffic,
        ...(d.disabled ? { disabled: true } : {}),
        comments: d.comments,
      });
    });
    // The IDs of the policies in the items of their rules.
    const idsByKey = new Map<string, string[]>();
    for (const [id, key] of Object.entries(policyOrigin)) {
      idsByKey.set(key, [...(idsByKey.get(key) ?? []), id]);
    }
    for (const item of this.items) {
      if (item.kind === 'policy') item.target = idsByKey.get(item.source) ?? [];
    }
    const config = writeFortios({
      modelCode: modelCode(this.target.model),
      version: this.target.version,
      hostname: this.target.hostname,
      interfaces: this.fgtInterfaces,
      zones: this.zones,
      addresses: this.objects.addresses,
      addressGroups: this.objects.addressGroups,
      services: this.objects.services,
      serviceGroups: this.objects.serviceGroups,
      vips: this.vips,
      ippools: this.pools,
      policies: fgtPolicies,
      routes: this.routes,
    });
    const order: ConversionItem['kind'][] = [
      'interface',
      'zone',
      'address',
      'address-group',
      'service',
      'service-group',
      'policy',
      'nat',
      'route',
      'vpn',
      'routing',
    ];
    // The same reason once in an item.
    for (const item of [...this.items, ...this.objects.items]) {
      const seen = new Set<string>();
      item.reasons = item.reasons.filter((r) => {
        const k = `${r.code}|${(r.names ?? []).join('|')}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    }
    const items = [...this.items, ...this.objects.items].sort(
      (a, b) => order.indexOf(a.kind) - order.indexOf(b.kind),
    );
    return {
      source: { hostname: this.host, os: this.model.os, context: this.ctx.name },
      target: this.target,
      interfaces: this.interfaces,
      choices: this.choices,
      config,
      items,
      policyOrigin,
      interfaceMap: Object.fromEntries(this.ifTarget),
    };
  }

  private item(
    kind: ConversionItem['kind'],
    source: string,
    label: string,
    src: Src,
    target: string[],
    status: ConversionItem['status'],
    reasons: ItemReason[],
  ): ConversionItem {
    const item: ConversionItem = { kind, source, label, src, target, status, reasons };
    this.items.push(item);
    return item;
  }

  // ---- interfaces ---------------------------------------------------------------------

  private isWan(i: SourceInterface): boolean {
    const defaults = this.ctx.routing.statics.filter((r) => r.dst.prefix === 0 && r.enabled);
    return defaults.some((r) => {
      if (r.device && i.aliases.includes(r.device)) return true;
      const gw = r.gateway ? ipToInt(r.gateway) : null;
      return (
        gw !== null &&
        this.connected.some((c) => c.root === i.name && gw >= c.range[0] && gw <= c.range[1])
      );
    });
  }

  private convertInterfaces() {
    for (const p of this.target.ports) this.interfaceNames.add(p.name.toLowerCase());
    for (const c of Object.values(this.choices)) {
      if (c.name) this.interfaceNames.add(c.name.toLowerCase());
    }
    for (const i of this.interfaces) {
      const c = this.choices[i.name] ?? {};
      const name = targetName(i, this.interfaces, this.choices);
      const l3 = this.model.interfaces.find((x) => x.name === i.l3);
      const label = i.aliases.length > 1 ? `${i.name} (${i.aliases.slice(1).join(', ')})` : i.name;
      if (i.kind === 'tunnel') {
        this.item('interface', i.name, label, i.src, [], 'unsupported', [{ code: 'vpn' }]);
        continue;
      }
      if (c.skip || (!name && !i.carry)) {
        this.item('interface', i.name, label, i.src, [], 'skipped', [
          { code: 'interface-skipped' },
        ]);
        continue;
      }
      if (!name) {
        this.item('interface', i.name, label, i.src, [], 'unsupported', [{ code: 'no-port' }]);
        continue;
      }
      const reasons: ItemReason[] = [
        {
          code:
            i.kind === 'other'
              ? 'port'
              : i.kind === 'aggregate'
                ? 'aggregate'
                : i.kind === 'vlan'
                  ? 'vlan'
                  : i.kind === 'loopback'
                    ? 'loopback'
                    : 'port',
          names: [name],
        },
      ];
      let status: ConversionItem['status'] = 'translated';
      const fgt: FgtInterface = {
        name,
        type:
          i.kind === 'vlan'
            ? 'vlan'
            : i.kind === 'aggregate'
              ? 'aggregate'
              : i.kind === 'loopback'
                ? 'loopback'
                : 'physical',
      };
      if (l3) {
        const primary = l3.ipv4.find((a) => !a.secondary) ?? l3.ipv4[0];
        if (primary) fgt.ip = { ip: primary.ip, prefix: primary.prefix };
        const secondary = l3.ipv4.filter((a) => a !== primary);
        if (secondary.length > 0)
          fgt.secondary = secondary.map((a) => ({ ip: a.ip, prefix: a.prefix }));
        if (!primary && l3.dhcpClient) {
          if (l3.addressingMode === 'pppoe') {
            fgt.mode = 'pppoe';
            reasons.push({ code: 'pppoe' });
            status = 'review';
          } else {
            fgt.mode = 'dhcp';
            reasons.push({ code: 'dhcp' });
          }
        }
        if (l3.mtu) fgt.mtu = l3.mtu;
        if (l3.shutdown) fgt.down = true;
      }
      const mgmt = this.model.interfaces.some(
        (x) => i.aliases.includes(x.name) && x.kind === 'management',
      );
      if (fgt.ip || fgt.mode) fgt.allowaccess = mgmt ? ['ping', 'https', 'ssh'] : ['ping'];
      if (i.kind === 'port' || i.kind === 'aggregate') {
        fgt.alias = l3?.nameif ?? i.l3;
        if (fgt.alias === name) delete fgt.alias;
        fgt.role = this.isWan(i) ? 'wan' : /dmz/i.test(i.aliases.join(' ')) ? 'dmz' : 'lan';
      }
      if (i.description) fgt.description = i.description;
      if (i.kind === 'vlan') {
        const parent = i.parent ? this.byRoot.get(i.parent) : undefined;
        const p = parent ? targetName(parent, this.interfaces, this.choices) : c.port;
        if (p) fgt.parent = p;
        fgt.vlanId = i.vlanId!;
      }
      if (i.kind === 'aggregate') {
        fgt.members = (i.members ?? [])
          .map((m) => this.byRoot.get(m))
          .flatMap((m) => {
            const t = m ? targetName(m, this.interfaces, this.choices) : undefined;
            return t ? [t] : [];
          });
      }
      if (i.kind === 'port' && /^(internal|lan)\d+$/i.test(name)) {
        reasons.push({ code: 'hardware-switch', names: [name] });
        status = 'review';
      }
      // A member of an aggregate is written with it, not on its own.
      if (!(i.kind === 'port' && i.lag && !fgt.ip && !fgt.mode)) this.fgtInterfaces.push(fgt);
      else reasons.splice(0, reasons.length, { code: 'aggregate', names: [i.lag!] });
      this.item('interface', i.name, label, i.src, [name], status, reasons);
    }
    // The ports first, then aggregates, then VLANs and loopbacks: FortiOS needs the parents.
    const rank = { physical: 0, aggregate: 1, loopback: 2, vlan: 3 } as const;
    this.fgtInterfaces.sort((a, b) => rank[a.type] - rank[b.type]);
  }

  // ---- zones --------------------------------------------------------------------------

  /** The roots of a list of names of interfaces or zones; null: any. */
  private roots(names: readonly string[]): { roots: Roots; tunnels: string[]; unknown: string[] } {
    if (names.length === 0 || names.some((n) => n.toLowerCase() === 'any'))
      return { roots: null, tunnels: [], unknown: [] };
    const roots = new Set<string>();
    const tunnels: string[] = [];
    const unknown: string[] = [];
    const add = (name: string) => {
      const root = this.rootOf.get(name);
      if (root) {
        if (this.byRoot.get(root)?.kind === 'tunnel') tunnels.push(name);
        else roots.add(root);
      } else if (this.tunnelNames.has(name)) tunnels.push(name);
      else unknown.push(name);
    };
    for (const n of names) {
      const zone = this.ctx.zones.find((z) => z.name === n);
      if (zone) zone.interfaces.forEach(add);
      else add(n);
    }
    return { roots, tunnels, unknown };
  }

  private isAliasZone(z: LogicalContext['zones'][number]): boolean {
    if (z.interfaces.length !== 1) return false;
    const i = this.model.interfaces.find((x) => x.name === z.interfaces[0]);
    return !!i && (i.nameif === z.name || i.name === z.name);
  }

  private convertZones() {
    const candidates = this.ctx.zones.filter((z) => !this.isAliasZone(z));
    const members = new Map<string, Set<string>>();
    for (const z of candidates) {
      const r = this.roots(z.interfaces).roots ?? new Set();
      members.set(
        z.name,
        new Set(
          [...r].filter((x) => targetName(this.byRoot.get(x)!, this.interfaces, this.choices)),
        ),
      );
    }
    const expanded = new Set<string>();
    // An interface in two zones, or named on its own by a rule: the zones become interfaces.
    const owner = new Map<string, string>();
    for (const z of candidates) {
      for (const r of members.get(z.name)!) {
        const other = owner.get(r);
        if (other) {
          expanded.add(other);
          expanded.add(z.name);
        } else owner.set(r, z.name);
      }
    }
    // NAT rules do not count: on the FortiGate they become VIPs and NAT of the policies.
    const names = this.ctx.policies.flatMap((p) => [...p.srcintf, ...p.dstintf]);
    for (const n of new Set(names)) {
      if (candidates.some((z) => z.name === n)) continue;
      for (const r of this.roots([n]).roots ?? []) {
        const z = owner.get(r);
        if (z) expanded.add(z);
      }
    }
    for (const z of this.ctx.zones) {
      const label = `${z.name}${z.interfaces.length ? ` (${z.interfaces.join(', ')})` : ''}`;
      const all = this.roots(z.interfaces);
      const carried = [...(all.roots ?? [])].flatMap((r) => {
        const t = targetName(this.byRoot.get(r)!, this.interfaces, this.choices);
        return t ? [t] : [];
      });
      if (this.isAliasZone(z)) {
        if (carried.length > 0)
          this.item('zone', z.name, label, z.src, carried, 'translated', [
            { code: 'zone-alias', names: carried },
          ]);
        else
          this.item('zone', z.name, label, z.src, [], 'skipped', [{ code: 'interface-skipped' }]);
        continue;
      }
      if (carried.length === 0) {
        const vpn = all.tunnels.length > 0;
        this.item('zone', z.name, label, z.src, [], 'unsupported', [
          { code: vpn ? 'vpn' : 'zone-empty' },
        ]);
        continue;
      }
      if (expanded.has(z.name)) {
        this.item('zone', z.name, label, z.src, carried, 'translated', [
          { code: 'zone-expanded', names: carried },
        ]);
        continue;
      }
      const name = unique(
        cleanName(z.name).replace(/\s+/g, '_') || 'zone',
        this.interfaceNames,
        ZONE_NAME_MAX,
      );
      this.zones.push({
        name,
        interfaces: carried,
        intrazone: z.intrazone === 'allow' ? 'allow' : 'deny',
      });
      this.zoneTarget.set(z.name, name);
      for (const r of members.get(z.name) ?? []) this.zoneOfRoot.set(r, name);
      const reasons: ItemReason[] = [];
      if (name !== z.name) reasons.push({ code: 'renamed', names: [z.name, name] });
      if (all.tunnels.length > 0) reasons.push({ code: 'vpn', names: all.tunnels });
      this.item(
        'zone',
        z.name,
        label,
        z.src,
        [name],
        all.tunnels.length > 0 ? 'review' : 'translated',
        reasons,
      );
    }
  }

  /** The FortiGate interfaces (or zones) of some roots. */
  private targetsOf(roots: Iterable<string>): { targets: string[]; missing: string[] } {
    const targets: string[] = [];
    const missing: string[] = [];
    for (const r of roots) {
      const i = this.byRoot.get(r);
      const t = i ? targetName(i, this.interfaces, this.choices) : undefined;
      if (!t) {
        missing.push(r);
        continue;
      }
      const z = this.zoneOfRoot.get(r) ?? t;
      if (!targets.includes(z)) targets.push(z);
    }
    return { targets, missing };
  }

  // ---- routing of the source --------------------------------------------------------

  private routes0?: { range: [number, number]; prefix: number; root: string | null }[];

  /** The routes of the source: connected networks and static routes, with their interface. */
  private sourceRoutes() {
    if (this.routes0) return this.routes0;
    const out: { range: [number, number]; prefix: number; root: string | null }[] = [
      ...this.connected,
    ];
    for (const r of this.ctx.routing.statics) {
      if (!r.enabled) continue;
      let root: string | null = null;
      if (r.blackhole) root = null;
      else if (r.device)
        root =
          this.rootOf.get(r.device) ??
          (this.tunnelNames.has(r.device) ? `tunnel:${r.device}` : null);
      else if (r.gateway) {
        const gw = ipToInt(r.gateway);
        root =
          gw === null
            ? null
            : (this.connected.find((c) => gw >= c.range[0] && gw <= c.range[1])?.root ?? null);
      }
      if (!root && !r.blackhole) continue;
      out.push({ range: prefixBounds(r.dst), prefix: r.dst.prefix, root });
    }
    this.routes0 = out;
    return out;
  }

  /** The interfaces (roots) the addresses are reached through; null: any or unknown. */
  private routeRoots(set: AddressSet): Roots {
    if (set.opaque || set.unknown.length > 0 || set.vips.length > 0) return null;
    if (covers(set.ranges, ALL_IPS)) return null;
    const routes = this.sourceRoutes();
    const out = new Set<string>();
    for (const [a, b] of set.ranges) {
      for (const r of routes) {
        if (!intersects([r.range], [[a, b]])) continue;
        const part: Ranges = [[Math.max(a, r.range[0]), Math.min(b, r.range[1])]];
        const longer = routes.filter((x) => x.prefix > r.prefix).map((x) => x.range);
        if (subtract(part, normalize(longer)).length === 0) continue;
        if (r.root) out.add(r.root);
      }
    }
    return out;
  }

  // ---- addresses and services of the source -----------------------------------------

  private addrSet(names: readonly string[], negate: boolean): AddressSet {
    if (names.length === 0) return negate ? EMPTY_ADDRESSES : ANY_ADDRESSES;
    return fortiosAddresses(names, negate, this.ctx, this.model);
  }

  private svcSet(names: readonly string[]): ServiceSet {
    if (names.length === 0) return ANY_SERVICE;
    let set = EMPTY_SERVICES;
    for (const n of names) {
      const list = resolveService(n, this.ctx);
      if (list.length === 0) set = serviceUnion(set, { ...EMPTY_SERVICES, unknown: [n] });
      for (const s of list) set = serviceUnion(set, fortiosServiceSet(s));
    }
    return set;
  }

  private sideSet(side: NatSide | undefined, roots: Roots): AddressSet {
    if (!side) return ANY_ADDRESSES;
    if (side.interface) {
      const ips: [number, number][] = [];
      for (const r of roots ?? []) {
        for (const c of this.connected)
          if (c.root === r) {
            const i = this.byRoot.get(r);
            const l3 = i ? this.model.interfaces.find((x) => x.name === i.l3) : undefined;
            for (const a of l3?.ipv4 ?? []) {
              const ip = ipToInt(a.ip);
              if (ip !== null) ips.push([ip, ip]);
            }
          }
      }
      return ips.length
        ? { ...EMPTY_ADDRESSES, ranges: normalize(ips) }
        : { ...EMPTY_ADDRESSES, opaque: true };
    }
    const pool =
      side.names.length === 1 ? this.ctx.ippools.find((p) => p.name === side.names[0]) : undefined;
    if (pool?.startip) {
      const lo = ipToInt(pool.startip);
      const hi = ipToInt(pool.endip ?? pool.startip);
      if (lo !== null && hi !== null) return { ...EMPTY_ADDRESSES, ranges: normalize([[lo, hi]]) };
    }
    return this.addrSet(side.names, !!side.negate);
  }

  // ---- NAT ----------------------------------------------------------------------------

  private natLabel(r: NatRule): string {
    return r.name ?? (r.text.length > 80 ? `${r.text.slice(0, 79)}…` : r.text);
  }

  private natRoots(single: string | undefined, list: readonly string[] | undefined): Roots {
    const names = [...(single ? [single] : []), ...(list ?? [])];
    if (names.length === 0) return null;
    return this.roots(names).roots;
  }

  private poolFor(set: AddressSet, base: string, oneToOne: boolean): string | null {
    if (set.ranges.length !== 1 || set.unknown.length || set.opaque) return null;
    const [lo, hi] = set.ranges[0]!;
    const startip = intToIp(lo);
    const endip = intToIp(hi);
    const found = this.pools.find((p) => p.startip === startip && p.endip === endip);
    if (found) return found.name;
    // The name of the object of the source, or the addresses when it has none of its own.
    const named =
      this.ctx.addresses.some((a) => a.name === base && !a.inline) ||
      this.ctx.ippools.some((p) => p.name === base);
    const label = named ? base : lo === hi ? startip : `${startip}-${endip}`;
    const name = this.objects.addressLikeName(label.startsWith('POOL') ? label : `POOL-${label}`);
    this.pools.push({
      name,
      type: oneToOne && hi > lo ? 'one-to-one' : 'overload',
      startip,
      endip,
    });
    return name;
  }

  private convertNat() {
    const rules = [...(this.ctx.natRules ?? [])].sort((a, b) => a.order - b.order);
    for (const r of rules) {
      const key = `nat#${r.order}`;
      const label = this.natLabel(r);
      const reasons: ItemReason[] = [];
      const item = this.item('nat', key, label, r.src, [], 'translated', reasons);
      if (!r.enabled) {
        item.status = 'review';
        reasons.push({ code: 'nat-disabled' });
        continue;
      }
      const ingress = this.natRoots(r.realInterface, r.ingressInterfaces);
      const egress = this.natRoots(r.mappedInterface, r.egressInterfaces);
      const dnat =
        r.direction === 'destination' ||
        (r.direction !== 'source' &&
          !!r.originalDestination &&
          !!r.translatedDestination &&
          !r.identity &&
          r.translatedDestination.names.length > 0);
      const staticNat =
        r.type === 'static' &&
        !r.identity &&
        !r.originalDestination &&
        !!r.translatedSource &&
        r.translatedSource.names.length > 0;
      if (r.identity) {
        if (r.direction !== 'destination') this.addSnat(r, ingress, egress, null, item);
        reasons.push({ code: 'nat-identity' });
        continue;
      }
      if (dnat) {
        const vip = this.makeVip(
          r,
          r.originalDestination,
          r.translatedDestination,
          r.direction === 'destination' ? ingress : (ingress ?? null),
          item,
        );
        if (!vip) continue;
        if (r.translatedSource && r.direction !== 'destination') {
          const set = this.sideSet(r.translatedSource, egress);
          const pool = r.translatedSource.interface
            ? ''
            : this.poolFor(set, r.translatedSource.names[0] ?? 'nat', false);
          if (pool !== null) this.addSnat(r, ingress, egress, pool, item);
          reasons.push({ code: 'nat-twice' });
          item.status = 'review';
        }
        continue;
      }
      if (staticNat) {
        // Both ways: a VIP for the flows to the mapped address, an IP pool for the way out.
        if (!r.oneWay) {
          const ext = this.sideSet(r.translatedSource, egress);
          const mapped = this.sideSet(r.originalSource, ingress);
          this.addVip(r, ext, mapped, egress, item);
        }
        const set = this.sideSet(r.translatedSource, egress);
        const pool = this.poolFor(set, r.translatedSource!.names[0]!, true);
        if (pool === null) {
          item.status = 'unsupported';
          reasons.push({ code: 'nat-unresolved' });
          continue;
        }
        this.addSnat(r, ingress, egress, pool, item);
        reasons.push({ code: 'nat-static', names: [pool] });
        continue;
      }
      if (r.translatedSource) {
        if (r.translatedSource.interface) {
          this.addSnat(r, ingress, egress, '', item);
          reasons.push({ code: 'nat-enable' });
        } else {
          const set = this.sideSet(r.translatedSource, egress);
          const pool = this.poolFor(set, r.translatedSource.names[0] ?? 'nat', false);
          if (pool === null) {
            item.status = 'unsupported';
            reasons.push({ code: 'nat-unresolved' });
            continue;
          }
          this.addSnat(r, ingress, egress, pool, item);
          reasons.push({ code: 'nat-pool', names: [pool] });
        }
        if (r.linkedPolicy) reasons.push({ code: 'nat-linked', names: [r.linkedPolicy] });
        continue;
      }
      item.status = 'unsupported';
      reasons.push({ code: 'nat-unresolved' });
    }
  }

  private addSnat(
    r: NatRule,
    ingress: Roots,
    egress: Roots,
    pool: string | null,
    item: ConversionItem,
  ) {
    const real = r.translatedDestination ?? r.originalDestination;
    const svcNames = r.originalService ? [r.originalService] : [];
    this.snats.push({
      rule: r,
      src: this.sideSet(r.originalSource, ingress),
      srcNames: r.originalSource.negate ? [] : r.originalSource.names,
      dst: real ? this.sideSet(real, egress) : ANY_ADDRESSES,
      dstNames: real && !real.negate && !real.interface ? real.names : [],
      svc:
        svcNames.length && resolveService(svcNames[0]!, this.ctx).length
          ? this.svcSet(svcNames)
          : ANY_SERVICE,
      svcNames: svcNames.length && resolveService(svcNames[0]!, this.ctx).length ? svcNames : [],
      ingress,
      egress,
      pool,
      item,
    });
  }

  private makeVip(
    r: NatRule,
    from: NatSide | undefined,
    to: NatSide | undefined,
    extRoots: Roots,
    item: ConversionItem,
  ): VipPlan | null {
    const ext = this.sideSet(from, extRoots);
    const mapped = this.sideSet(to, null);
    return this.addVip(r, ext, mapped, extRoots, item);
  }

  private addVip(
    r: NatRule,
    ext: AddressSet,
    mapped: AddressSet,
    extRoots: Roots,
    item: ConversionItem,
  ): VipPlan | null {
    const one = (s: AddressSet) =>
      s.ranges.length === 1 && !s.unknown.length && !s.opaque && !covers(s.ranges, ALL_IPS)
        ? s.ranges[0]!
        : null;
    const e = one(ext);
    const m = one(mapped);
    if (!e || !m || (m[1] - m[0] !== 0 && m[1] - m[0] !== e[1] - e[0])) {
      item.status = 'unsupported';
      item.reasons.push({ code: 'nat-unresolved' });
      return null;
    }
    const range = ([lo, hi]: readonly [number, number]) =>
      lo === hi ? intToIp(lo) : `${intToIp(lo)}-${intToIp(hi)}`;
    let portforward: FgtVip['portforward'];
    if (r.originalService) {
      const services = resolveService(r.originalService, this.ctx);
      const set = services.length ? this.svcSet([r.originalService]) : null;
      const tuple = set && set.tuples.length === 1 && !set.unknown.length ? set.tuples[0]! : null;
      const proto = tuple
        ? ({ 6: 'tcp', 17: 'udp', 132: 'sctp' } as const)[tuple.protocol as 6 | 17 | 132]
        : undefined;
      if (!tuple || !proto || tuple.dst.length !== 1) {
        if (services.length > 0 || !/^(any|all)$/i.test(r.originalService)) {
          item.status = 'unsupported';
          item.reasons.push({ code: 'nat-unresolved', names: [r.originalService] });
          return null;
        }
      } else {
        const [lo, hi] = tuple.dst[0]!;
        const extport = lo === hi ? `${lo}` : `${lo}-${hi}`;
        let mappedport = extport;
        if (r.translatedService) {
          const t = this.svcSet([r.translatedService]).tuples.find(
            (x) => x.protocol === tuple.protocol,
          );
          const tr = t?.dst[0];
          if (tr) mappedport = tr[0] === tr[1] ? `${tr[0]}` : `${tr[0]}-${tr[1]}`;
        }
        portforward = { protocol: proto, extport, mappedport };
      }
    }
    const ext1 = extRoots && extRoots.size === 1 ? this.targetsOf(extRoots) : null;
    const extintf =
      ext1 && ext1.targets.length === 1 && !this.zones.some((z) => z.name === ext1.targets[0])
        ? ext1.targets[0]!
        : extRoots && extRoots.size === 1
          ? (targetName(this.byRoot.get([...extRoots][0]!)!, this.interfaces, this.choices) ??
            'any')
          : 'any';
    const base = r.name ?? `${range(m)}`;
    const name = this.objects.addressLikeName(`VIP-${base}`);
    this.vips.push({
      name,
      extip: range(e),
      mappedip: range(m),
      extintf,
      ...(portforward ? { portforward } : {}),
      comment: `${this.host}: ${this.natLabel(r)}`,
    });
    const plan: VipPlan = { rule: r, name, ext, mapped, extRoots, item };
    this.vipPlans.push(plan);
    item.target.push(name);
    item.reasons.push({ code: 'nat-vip', names: [name] });
    return plan;
  }

  // ---- policies -----------------------------------------------------------------------

  private policyName(base: string | undefined): string | undefined {
    if (!base) return undefined;
    return unique(cleanName(base) || 'policy', this.policyNames, POLICY_NAME_MAX);
  }

  /** The interfaces of a side of a rule on the FortiGate; null: any. */
  private side(
    names: readonly string[],
    set: AddressSet,
    which: 'src' | 'dst',
    reasons: ItemReason[],
  ): { targets: string[] | null; roots: Roots; empty: 'vpn' | 'skipped' | null } {
    let roots: Roots;
    let tunnels: string[] = [];
    const direct: string[] = [];
    if (names.length === 0) {
      roots = this.routeRoots(set);
      if (roots) {
        const real = [...roots].filter((r) => !r.startsWith('tunnel:'));
        tunnels = [...roots].filter((r) => r.startsWith('tunnel:')).map((r) => r.slice(7));
        roots = new Set(real.filter((r) => this.byRoot.get(r)?.kind !== 'tunnel'));
        tunnels.push(...real.filter((r) => this.byRoot.get(r)?.kind === 'tunnel'));
        reasons.push({ code: which === 'src' ? 'ingress-route' : 'egress-route' });
      }
    } else {
      // A zone carried as a zone keeps its name.
      const rest: string[] = [];
      for (const n of names) {
        const z = this.zoneTarget.get(n);
        if (z) direct.push(z);
        else rest.push(n);
      }
      const r = this.roots(rest);
      roots = r.roots;
      tunnels = r.tunnels;
      if (roots === null && rest.length > 0) return { targets: null, roots: null, empty: null };
      roots ??= new Set();
      for (const n of names) {
        const zone = this.ctx.zones.find((z) => z.name === n);
        if (zone && this.zoneTarget.has(n))
          this.roots(zone.interfaces).roots?.forEach((x) => roots!.add(x));
      }
    }
    if (roots === null) {
      if (names.length === 0) reasons.push({ code: 'interface-any' });
      return { targets: null, roots: null, empty: null };
    }
    const { targets, missing } = this.targetsOf(
      [...roots].filter((r) => !direct.some((z) => this.zoneOfRoot.get(r) === z)),
    );
    const all = [...new Set([...direct, ...targets])];
    if (tunnels.length) reasons.push({ code: 'vpn', names: [...new Set(tunnels)] });
    if (missing.length) reasons.push({ code: 'interface-skipped', names: missing });
    if (all.length === 0) return { targets: [], roots, empty: tunnels.length ? 'vpn' : 'skipped' };
    return { targets: all, roots, empty: null };
  }

  private mapAddresses(names: readonly string[], reasons: ItemReason[]): string[] | null {
    if (names.length === 0) return ['all'];
    const out: string[] = [];
    for (const n of names) {
      const t = this.objects.address(n);
      if (!t) {
        reasons.push({ code: 'object-missing', names: [n] });
        return null;
      }
      if (!out.includes(t)) out.push(t);
    }
    return out.includes('all') ? ['all'] : out;
  }

  private mapServices(names: readonly string[], reasons: ItemReason[]): string[] | null {
    if (names.length === 0) return ['ALL'];
    const out: string[] = [];
    for (const n of names) {
      const t = this.objects.service(n);
      if (!t) {
        reasons.push({ code: 'object-missing', names: [n] });
        return null;
      }
      if (!out.includes(t)) out.push(t);
    }
    return out.includes('ALL') ? ['ALL'] : out;
  }

  private isLocalOnly(set: AddressSet): boolean {
    // An address of the device published with a destination NAT is not for the device.
    if (this.vipPlans.some((v) => addressMayOverlap(v.ext, set))) return false;
    return (
      set.ranges.length > 0 &&
      !set.opaque &&
      set.unknown.length === 0 &&
      set.vips.length === 0 &&
      covers(this.ownRanges, set.ranges)
    );
  }

  /** The source and destination of a rule inside an inline layer, with the rule that opens it. */
  private within(
    outer: { names: string[]; negate: boolean },
    inner: { names: string[]; negate: boolean },
  ): { names: string[]; negate: boolean; exact: boolean } {
    const a = this.addrSet(outer.names, outer.negate);
    const b = this.addrSet(inner.names, inner.negate);
    if (covers(b.ranges, ALL_IPS) && !b.opaque && !b.unknown.length)
      return { ...outer, exact: true };
    if (covers(a.ranges, ALL_IPS) && !a.opaque && !a.unknown.length)
      return { ...inner, exact: true };
    if (addressCovers(a, b)) return { ...inner, exact: true };
    if (addressCovers(b, a)) return { ...outer, exact: true };
    return { ...inner, exact: false };
  }

  private withinServices(outer: string[], inner: string[]): { names: string[]; exact: boolean } {
    const a = this.svcSet(outer);
    const b = this.svcSet(inner);
    if (serviceCovers(a, b)) return { names: inner, exact: true };
    if (serviceCovers(b, a)) return { names: outer, exact: true };
    return { names: inner, exact: false };
  }

  /** A rule of the source as a draft policy, or why it cannot be one. */
  private draft(
    p: FirewallPolicy,
    reasons: ItemReason[],
    parent?: FirewallPolicy,
  ): { draft: Draft | null; status: ConversionItem['status'] } {
    let status: ConversionItem['status'] = 'translated';
    const review = (r: ItemReason) => {
      reasons.push(r);
      if (status === 'translated') status = 'review';
    };
    let srcNames = p.srcaddr;
    let srcNeg = p.srcaddrNegate;
    let dstNames = p.dstaddr;
    let dstNeg = p.dstaddrNegate;
    let svcNames = p.service;
    let srcintf = p.srcintf;
    let dstintf = p.dstintf;
    if (parent) {
      const s = this.within(
        { names: parent.srcaddr, negate: parent.srcaddrNegate },
        { names: p.srcaddr, negate: p.srcaddrNegate },
      );
      const d = this.within(
        { names: parent.dstaddr, negate: parent.dstaddrNegate },
        { names: p.dstaddr, negate: p.dstaddrNegate },
      );
      const v = this.withinServices(parent.service, p.service);
      srcNames = s.names;
      srcNeg = s.negate;
      dstNames = d.names;
      dstNeg = d.negate;
      svcNames = v.names;
      if (srcintf.length === 0) srcintf = parent.srcintf;
      if (dstintf.length === 0) dstintf = parent.dstintf;
      reasons.push({ code: 'inline-layer', names: [parent.inlineLayer ?? ''] });
      if (!s.exact || !d.exact || !v.exact) review({ code: 'inline-layer-overlap' });
    }
    const action = ACCEPT.test(p.action) ? 'accept' : DENY.test(p.action) ? 'deny' : null;
    if (!action) {
      reasons.push({ code: 'object-type', names: [p.action] });
      return { draft: null, status: 'unsupported' };
    }
    const S = this.addrSet(srcNames, srcNeg);
    const D = this.addrSet(dstNames, dstNeg);
    if (this.isLocalOnly(D) && !dstNeg) {
      reasons.push({ code: 'local-rule' });
      return { draft: null, status: 'unsupported' };
    }
    const src = this.side(srcintf, S, 'src', reasons);
    const dst = this.side(dstintf, D, 'dst', reasons);
    for (const s of [src, dst]) {
      if (s.empty) {
        if (
          !reasons.some(
            (r) => r.code === s.empty || (s.empty === 'skipped' && r.code === 'interface-skipped'),
          )
        )
          reasons.push({ code: s.empty === 'vpn' ? 'vpn' : 'interface-skipped' });
        return { draft: null, status: 'unsupported' };
      }
    }
    if (reasons.some((r) => r.code === 'vpn' || r.code === 'interface-skipped')) status = 'review';
    const objectReasons: ItemReason[] = [];
    const srcaddr = this.mapAddresses(srcNames, objectReasons);
    const dstaddr = this.mapAddresses(dstNames, objectReasons);
    const service = this.mapServices(svcNames, objectReasons);
    let disabled = !p.enabled;
    if (!p.enabled) reasons.push({ code: 'disabled' });
    if (!srcaddr || !dstaddr || !service) {
      reasons.push(...objectReasons);
      return { draft: null, status: 'unsupported' };
    }
    if (p.users.length || p.groups.length) {
      review({ code: 'users', names: [...p.users, ...p.groups] });
      disabled = true;
    }
    if (p.internetService.length) {
      review({ code: 'internet-service', names: p.internetService });
      disabled = true;
    }
    if (p.schedule && !/^(always|any)$/i.test(p.schedule)) {
      review({ code: 'schedule', names: [p.schedule] });
      disabled = true;
    }
    if (p.vpn?.length) review({ code: 'vpn-column', names: p.vpn });
    if (p.serviceNegate) reasons.push({ code: 'service-negate' });
    if (p.state && p.state.length) reasons.push({ code: 'state', names: p.state });
    const comments = `${this.host}: ${policyLabel(p)}${p.comments ? ` - ${p.comments}` : ''}`;
    return {
      status,
      draft: {
        name: this.policyName(
          p.name ?? (p.ruleset ? `${p.ruleset}-${p.label ?? p.id}` : `rule-${p.label ?? p.id}`),
        ),
        srcintf: src.targets,
        dstintf: dst.targets,
        srcaddr,
        dstaddr,
        srcaddrNegate: srcNeg,
        dstaddrNegate: dstNeg,
        service,
        serviceNegate: p.serviceNegate,
        action,
        nat: false,
        poolname: [],
        logtraffic: p.logtraffic === 'disable' ? 'disable' : 'all',
        disabled,
        comments,
        S,
        D,
        svc: this.svcSet(svcNames),
        I: src.roots,
        E: dst.roots,
        key: policyKey(p),
      },
    };
  }

  private relation(rule: Roots, pol: Roots): 'full' | 'none' | 'narrower' | 'cross' {
    if (rule === null) return 'full';
    if (pol === null) return 'narrower';
    const inside = [...pol].filter((x) => rule.has(x));
    if (inside.length === pol.size) return 'full';
    if (inside.length === 0) return 'none';
    return [...rule].every((x) => pol.has(x)) ? 'narrower' : 'cross';
  }

  private addrRelation(rule: AddressSet, pol: AddressSet): 'full' | 'none' | 'narrower' | 'cross' {
    if (addressCovers(rule, pol)) return 'full';
    if (!addressMayOverlap(rule, pol)) return 'none';
    if (addressCovers(pol, rule)) return 'narrower';
    return 'cross';
  }

  private svcRelation(rule: ServiceSet, pol: ServiceSet): 'full' | 'none' | 'narrower' | 'cross' {
    if (serviceCovers(rule, pol)) return 'full';
    if (!serviceMayOverlap(rule, pol)) return 'none';
    if (serviceCovers(pol, rule)) return 'narrower';
    return 'cross';
  }

  private applyNat(d: Draft, s: Snat) {
    if (s.pool === null) {
      d.nat = false;
      d.poolname = [];
    } else {
      d.nat = true;
      d.poolname = s.pool ? [s.pool] : [];
    }
  }

  /** The source NAT of an accepted policy: the first NAT rule for its flows, split if needed. */
  private decideNat(d: Draft, p: FirewallPolicy | undefined, reasons: ItemReason[]): Draft[] {
    const before: Draft[] = [];
    if (d.action !== 'accept') return before;
    for (const s of this.snats) {
      if (s.rule.linkedPolicy && s.rule.linkedPolicy !== p?.name) continue;
      const rels = [
        this.relation(s.ingress, d.I),
        this.relation(s.egress, d.E),
        d.srcaddrNegate
          ? addressCovers(s.src, d.S)
            ? 'full'
            : 'cross'
          : this.addrRelation(s.src, d.S),
        d.dstaddrNegate
          ? addressCovers(s.dst, d.D)
            ? 'full'
            : 'cross'
          : this.addrRelation(s.dst, d.D),
        this.svcRelation(s.svc, d.svc),
      ];
      if (rels.includes('none')) continue;
      // A NAT rule for addresses the policy never reaches: those are routed elsewhere.
      if (this.elsewhere(s.dst, d.E) || this.elsewhere(s.src, d.I)) continue;
      if (rels.every((r) => r === 'full')) {
        this.applyNat(d, s);
        this.natUsed(s, d, reasons);
        return before;
      }
      const narrowed =
        rels.every((r) => r === 'full' || r === 'narrower') && before.length < 8
          ? this.narrow(d, s, rels as ('full' | 'narrower')[])
          : null;
      // What an earlier rule already carved out keeps the translation of that rule.
      if (narrowed && before.some((b) => this.holds(b, narrowed))) continue;
      if (narrowed) {
        this.applyNat(narrowed, s);
        this.natUsed(s, narrowed, reasons);
        before.push(narrowed);
        if (!reasons.some((r) => r.code === 'nat-split')) reasons.push({ code: 'nat-split' });
        continue;
      }
      if (!reasons.some((r) => r.code === 'nat-partial' && r.names?.[0] === this.natLabel(s.rule)))
        reasons.push({ code: 'nat-partial', names: [this.natLabel(s.rule)] });
    }
    d.nat = false;
    if (!reasons.some((r) => r.code.startsWith('nat-'))) reasons.push({ code: 'nat-none' });
    return before;
  }

  /** Whether the addresses are routed only through interfaces other than these. */
  private elsewhere(set: AddressSet, roots: Roots): boolean {
    if (roots === null) return false;
    const via = this.routeRoots(set);
    return via !== null && via.size > 0 && ![...via].some((r) => roots.has(r));
  }

  /** Whether every flow of b is a flow of a. */
  private holds(a: Draft, b: Draft): boolean {
    const roots = (x: Roots, y: Roots) =>
      x === null || (y !== null && [...y].every((r) => x.has(r)));
    return (
      roots(a.I, b.I) &&
      roots(a.E, b.E) &&
      addressCovers(a.S, b.S) &&
      addressCovers(a.D, b.D) &&
      serviceCovers(a.svc, b.svc)
    );
  }

  private natUsed(s: Snat, d: Draft, reasons: ItemReason[]) {
    const code = s.pool === null ? 'nat-identity' : s.pool ? 'nat-pool' : 'nat-enable';
    if (!reasons.some((r) => r.code === code))
      reasons.push({ code, names: [s.pool || this.natLabel(s.rule)] });
    void d;
  }

  private narrow(d: Draft, s: Snat, rels: ('full' | 'narrower')[]): Draft | null {
    const out: Draft = {
      ...d,
      srcaddr: [...d.srcaddr],
      dstaddr: [...d.dstaddr],
      service: [...d.service],
    };
    const ignore: ItemReason[] = [];
    if (rels[0] === 'narrower') {
      const t = this.targetsOf(s.ingress!);
      if (t.missing.length || t.targets.length === 0) return null;
      out.srcintf = t.targets;
      out.I = s.ingress;
    }
    if (rels[1] === 'narrower') {
      const t = this.targetsOf(s.egress!);
      if (t.missing.length || t.targets.length === 0) return null;
      out.dstintf = t.targets;
      out.E = s.egress;
    }
    if (rels[2] === 'narrower') {
      const a = s.srcNames.length ? this.mapAddresses(s.srcNames, ignore) : null;
      if (!a) return null;
      out.srcaddr = a;
      out.srcaddrNegate = false;
      out.S = s.src;
    }
    if (rels[3] === 'narrower') {
      const a = s.dstNames.length ? this.mapAddresses(s.dstNames, ignore) : null;
      if (!a) return null;
      out.dstaddr = a;
      out.dstaddrNegate = false;
      out.D = s.dst;
    }
    if (rels[4] === 'narrower') {
      const v = s.svcNames.length ? this.mapServices(s.svcNames, ignore) : null;
      if (!v) return null;
      out.service = v;
      out.serviceNegate = false;
      out.svc = s.svc;
    }
    out.name = d.name ? this.policyName(`${d.name.slice(0, 29)}-nat`) : undefined;
    return out;
  }

  /** The VIPs a policy lets through: added to its destinations, or in a policy of their own. */
  private attachVips(d: Draft, p: FirewallPolicy | undefined, reasons: ItemReason[]): Draft[] {
    const extra: Draft[] = [];
    if (d.action !== 'accept') return extra;
    const original = this.ctx.ruleDestination === 'original';
    if (p?.natRule) {
      const v = this.vipPlans.find((x) => x.rule.name === p.natRule);
      if (v) {
        d.dstaddr = [v.name];
        d.dstaddrNegate = false;
        reasons.push({ code: 'vip-only', names: [v.name] });
      }
      return extra;
    }
    const names: string[] = [];
    for (const v of this.vipPlans) {
      if (d.dstaddrNegate) continue;
      const seen = original ? v.ext : v.mapped;
      if (!addressCovers(d.D, seen)) continue;
      if (v.extRoots && d.I && ![...d.I].some((r) => v.extRoots!.has(r))) continue;
      names.push(v.name);
    }
    if (names.length === 0) return extra;
    reasons.push({ code: 'vip-added', names });
    if (d.dstaddr.includes('all')) {
      extra.push({
        ...d,
        dstaddr: names,
        name: d.name ? this.policyName(`${d.name.slice(0, 29)}-vip`) : undefined,
      });
    } else d.dstaddr = [...d.dstaddr, ...names];
    return extra;
  }

  private convertPolicies(): Draft[] {
    const ctx = this.ctx;
    const sorted = [...ctx.policies].sort((a, b) => a.order - b.order);
    const layers = ctx.layers ?? [];
    const ordered = layers.filter((l) => !l.inline);
    const inlineNames = new Set(layers.filter((l) => l.inline).map((l) => l.name));
    const first = ordered[0]?.name;
    const head: Draft[] = [];
    const body: Draft[] = [];
    const tail: Draft[] = [];
    for (const p of sorted) {
      if (p.ruleset && inlineNames.has(p.ruleset)) continue;
      const key = policyKey(p);
      const label = policyLabel(p);
      const reasons: ItemReason[] = [];
      const item = this.item('policy', key, label, p.src, [], 'translated', reasons);
      if (this.skipPolicies.has(key)) {
        item.status = 'skipped';
        continue;
      }
      if (p.stage === 'local') {
        item.status = 'unsupported';
        reasons.push({ code: 'local-rule' });
        continue;
      }
      if (first && p.ruleset && p.ruleset !== first && ordered.some((l) => l.name === p.ruleset)) {
        item.status = 'unsupported';
        reasons.push({ code: 'ordered-layer', names: [p.ruleset] });
        continue;
      }
      if (p.state && p.state.length > 0 && !p.state.includes('new')) {
        reasons.push({
          code: p.state.every((s) => s === 'invalid') ? 'invalid-state' : 'reply-only',
        });
        continue;
      }
      if (p.stage === 'out') {
        if (!DENY.test(p.action)) {
          item.status = 'review';
          reasons.push({ code: 'outbound-accept' });
          continue;
        }
        const { draft, status } = this.draft({ ...p, srcintf: [] }, reasons);
        item.status = status === 'translated' ? 'review' : status;
        reasons.push({ code: 'outbound-rule' });
        if (draft) head.push({ ...draft, srcintf: null });
        continue;
      }
      const subRules = p.inlineLayer ? sorted.filter((x) => x.ruleset === p.inlineLayer) : null;
      if (subRules) {
        reasons.push({ code: 'inline-layer', names: [p.inlineLayer!] });
        for (const sub of subRules) {
          const subReasons: ItemReason[] = [];
          const subItem = this.item(
            'policy',
            policyKey(sub),
            policyLabel(sub),
            sub.src,
            [],
            'translated',
            subReasons,
          );
          if (this.skipPolicies.has(policyKey(sub))) {
            subItem.status = 'skipped';
            continue;
          }
          const { draft, status } = this.draft(sub, subReasons, p);
          subItem.status = status;
          if (!draft) continue;
          if (!p.enabled) draft.disabled = true;
          body.push(...this.finish(draft, sub, subReasons, subItem));
        }
        const cleanup = layers.find((l) => l.name === p.inlineLayer)?.cleanup;
        if (cleanup) {
          const { draft } = this.draft({ ...p, action: cleanup, inlineLayer: undefined }, reasons);
          if (draft) {
            draft.name = this.policyName(`${p.inlineLayer}-cleanup`);
            body.push(...this.finish(draft, p, reasons, item));
          }
        }
        continue;
      }
      const { draft, status } = this.draft(p, reasons);
      item.status = status;
      if (!draft) continue;
      body.push(...this.finish(draft, p, reasons, item));
    }
    this.implicitPolicies(tail);
    return [...head, ...body, ...tail];
  }

  /** NAT and VIPs of a draft: the policies it becomes, in order. */
  private finish(
    d: Draft,
    p: FirewallPolicy | undefined,
    reasons: ItemReason[],
    item: ConversionItem,
  ): Draft[] {
    const vipDrafts = this.attachVips(d, p, reasons);
    const out: Draft[] = [];
    for (const x of [...vipDrafts, d]) {
      const splits = this.decideNat(x, p, reasons);
      out.push(...splits, x);
    }
    if (reasons.some((r) => r.code === 'nat-partial') && item.status === 'translated')
      item.status = 'review';
    return out;
  }

  /** What the source does without a rule, when it is not to deny. */
  private implicitPolicies(tail: Draft[]) {
    const ctx = this.ctx;
    const add = (
      key: string,
      label: string,
      code: ItemReason['code'],
      src: Draft['srcintf'],
      dst: Draft['dstintf'],
      I: Roots,
      E: Roots,
    ) => {
      const reasons: ItemReason[] = [{ code }];
      const item = this.item('policy', key, label, [], [], 'review', reasons);
      const d: Draft = {
        name: this.policyName(label),
        srcintf: src,
        dstintf: dst,
        srcaddr: ['all'],
        dstaddr: ['all'],
        srcaddrNegate: false,
        dstaddrNegate: false,
        service: ['ALL'],
        serviceNegate: false,
        action: 'accept',
        nat: false,
        poolname: [],
        logtraffic: 'all',
        disabled: false,
        comments: `${this.host}: ${label}`,
        S: ANY_ADDRESSES,
        D: ANY_ADDRESSES,
        svc: ANY_SERVICE,
        I,
        E,
        key,
      };
      tail.push(...this.finish(d, undefined, reasons, item));
    };
    // Cisco ASA: without an access list, traffic passes from a higher security level to a lower.
    if (ctx.implicit === 'security-level') {
      const inbound = ctx.policies.filter((p) => p.stage !== 'out' && p.stage !== 'local');
      const global = inbound.some((p) => p.srcintf.length === 0);
      if (!global) {
        const levels = this.interfaces.flatMap((i) => {
          const x = this.model.interfaces.find((m) => m.name === i.l3);
          return x?.securityLevel !== undefined && targetName(i, this.interfaces, this.choices)
            ? [{ i, level: x.securityLevel, nameif: x.nameif ?? x.name }]
            : [];
        });
        for (const a of levels) {
          const bound = inbound.some((p) => this.roots(p.srcintf).roots?.has(a.i.name));
          if (bound) continue;
          const lower = levels.filter(
            (b) => b.i !== a.i && (b.level < a.level || (b.level === a.level && ctx.sameSecurity)),
          );
          if (lower.length === 0) continue;
          const src = this.targetsOf([a.i.name]).targets;
          const dst = this.targetsOf(lower.map((b) => b.i.name)).targets;
          add(
            `implicit:${a.nameif}`,
            `security-level ${a.nameif}`,
            'security-level',
            src,
            dst,
            new Set([a.i.name]),
            new Set(lower.map((b) => b.i.name)),
          );
        }
      }
    }
    const cleanupAccept = (ctx.layers ?? []).find((l) => !l.inline)?.cleanup === 'accept';
    if (ctx.implicit === 'accept' || cleanupAccept) {
      add(
        'implicit:accept',
        'implicit-accept',
        cleanupAccept ? 'cleanup' : 'implicit-accept',
        null,
        null,
        null,
        null,
      );
    }
    // Zones expanded into their interfaces that let their interfaces talk.
    for (const z of ctx.zones) {
      if (z.intrazone !== 'allow' || this.zoneTarget.has(z.name) || this.isAliasZone(z)) continue;
      const r = this.roots(z.interfaces).roots;
      if (!r || r.size < 2) continue;
      const t = this.targetsOf(r).targets;
      if (t.length < 2) continue;
      add(`intrazone:${z.name}`, `intrazone ${z.name}`, 'intrazone', t, t, r, r);
    }
  }

  // ---- routes and what comes later ---------------------------------------------------

  private convertRoutes() {
    let id = 0;
    this.ctx.routing.statics.forEach((r, n) => {
      if (r.kind !== 'route') return;
      const key = `route#${n + 1}`;
      const label = `${r.dst.ip}/${r.dst.prefix}${r.gateway ? ` → ${r.gateway}` : ''}${r.device ? ` (${r.device})` : ''}`;
      const reasons: ItemReason[] = [];
      if (r.blackhole) {
        id++;
        this.routes.push({
          id,
          dst: r.dst,
          blackhole: true,
          ...(r.distance !== undefined ? { distance: r.distance } : {}),
          ...(!r.enabled ? { disabled: true } : {}),
        });
        reasons.push({ code: 'blackhole' });
        if (!r.enabled) reasons.push({ code: 'disabled' });
        this.item('route', key, label, r.src, [String(id)], 'translated', reasons);
        return;
      }
      let root: string | undefined;
      if (r.device) {
        root = this.rootOf.get(r.device);
        if (
          (!root && this.tunnelNames.has(r.device)) ||
          (root && this.byRoot.get(root)?.kind === 'tunnel')
        ) {
          this.item('route', key, label, r.src, [], 'unsupported', [
            { code: 'vpn', names: [r.device] },
          ]);
          return;
        }
      } else if (r.gateway) {
        const gw = ipToInt(r.gateway);
        root =
          gw === null
            ? undefined
            : this.connected.find((c) => gw >= c.range[0] && gw <= c.range[1])?.root;
        if (root) reasons.push({ code: 'route-device' });
      }
      const i = root ? this.byRoot.get(root) : undefined;
      const device = i ? targetName(i, this.interfaces, this.choices) : undefined;
      if (!device) {
        this.item('route', key, label, r.src, [], 'unsupported', [
          { code: 'interface-skipped', names: r.device ? [r.device] : [] },
        ]);
        return;
      }
      id++;
      this.routes.push({
        id,
        dst: r.dst,
        ...(r.gateway ? { gateway: r.gateway } : {}),
        device,
        ...(r.distance !== undefined ? { distance: r.distance } : {}),
        ...(!r.enabled ? { disabled: true } : {}),
        ...(r.name ? { comment: r.name } : {}),
      });
      if (!r.enabled) reasons.push({ code: 'disabled' });
      this.item('route', key, label, r.src, [String(id)], 'translated', reasons);
    });
  }

  /** What part 9 will carry: VPNs, dynamic routing, policy routes. */
  private part9() {
    for (const t of this.ctx.ipsec) {
      this.item('vpn', `vpn:${t.name}`, t.name, t.src, [], 'unsupported', [{ code: 'vpn' }]);
    }
    const routing = this.ctx.routing;
    if (routing.bgp)
      this.item('routing', 'bgp', 'BGP', routing.bgp.src, [], 'unsupported', [
        { code: 'dynamic-routing' },
      ]);
    if (routing.ospf.length > 0)
      this.item(
        'routing',
        'ospf',
        'OSPF',
        routing.ospf.flatMap((o) => o.src),
        [],
        'unsupported',
        [{ code: 'dynamic-routing' }],
      );
    routing.policyRoutes.forEach((pr, n) =>
      this.item('routing', `pbr#${n + 1}`, pr.id ?? `#${n + 1}`, pr.src, [], 'unsupported', [
        { code: 'policy-route' },
      ]),
    );
  }
}

/** Converts a firewall to a FortiGate with the choices of the plan. */
export function convertToFortigate(model: DeviceModel, plan: MigrationPlan): ConversionResult {
  return new Converter(model, plan).run();
}
