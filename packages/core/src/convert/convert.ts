// Conversion of a firewall to a FortiGate (#45, parts 8 and 9: #69, #71), from the neutral model:
// interfaces, zones, objects, services, policies, NAT (VIPs and IP pools, central NAT only when
// chosen), static routes, IPsec tunnels on interfaces, BGP and OSPF, policy routes and SD-WAN,
// the rules for the device itself. Every element of the source ends up in a list with its state;
// nothing is dropped without saying so, and no key is ever copied.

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
  type FgtCentralSnat,
  type FgtIpPool,
  type FgtLocalIn,
  type FgtPolicy,
  type FgtRoute,
  type FgtTunnel,
  type FgtVip,
  type FgtZone,
  type FortigateConfig,
} from '../generate/fortios';
import { convertExtras, type ExtrasHost } from './extras';
import { tunnelOf } from './vpn';
import { intToIp, ipToInt, parsePrefix, prefixBounds } from '../model/ip';
import type {
  DeviceModel,
  FirewallPolicy,
  LogicalContext,
  NatRule,
  NatSide,
  Sdwan,
  SdwanMember,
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
  type ConvertedTunnel,
  type InterfaceMapping,
  type ItemReason,
  type MigrationPlan,
  type SourceInterface,
} from './types';

/** The firewalls the conversion starts from: all the readers but EdgeOS; FortiOS for a refresh. */
export const CONVERTIBLE_OS: readonly OsId[] = [
  'fortios',
  'asa',
  'gaia',
  'sfos',
  'junos',
  'pfsense',
  'opnsense',
  'unifi',
  'omada',
  'meraki',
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

/**
 * The SD-WAN of the source: that of a FortiGate, or the gateway groups of pfSense and OPNsense
 * the rules send to (#71). The member of the default route is preferred, as the source does.
 */
function sourceSdwan(ctx: LogicalContext): Sdwan | undefined {
  if (ctx.sdwan?.enabled) return ctx.sdwan;
  const routes = ctx.routing.policyRoutes.filter((p) => p.group);
  if (routes.length === 0) return undefined;
  const preferred = new Set(
    ctx.routing.statics
      .filter((r) => r.dst.prefix === 0 && r.enabled && r.device)
      .map((r) => r.device!),
  );
  const members = new Map<string, SdwanMember>();
  for (const pr of routes) {
    for (const m of pr.group!.members) {
      if (!m.device || members.has(m.device)) continue;
      members.set(m.device, {
        seq: members.size + 1,
        interface: m.device,
        zone: 'virtual-wan-link',
        gateway: m.gateway,
        priority: preferred.has(m.device) ? 1 : 10,
        enabled: true,
        src: pr.src,
      });
    }
  }
  return {
    enabled: true,
    zones: [{ name: 'virtual-wan-link', src: [] }],
    members: [...members.values()],
    healthChecks: [],
    rules: routes.map((pr, n) => ({
      id: n + 1,
      name: pr.group!.name,
      mode: 'manual',
      srcaddr: pr.srcaddr,
      dstaddr: pr.dstaddr,
      internetService: [],
      application: [],
      sla: [],
      priorityMembers: pr.group!.members.flatMap((m) => {
        const x = m.device ? members.get(m.device) : undefined;
        return x ? [x.seq] : [];
      }),
      priorityZones: [],
      enabled: pr.enabled !== false,
      src: pr.src,
    })),
    src: [],
  };
}

/** The networks of a list of prefixes ("10.10.0.0/16"), as ranges. */
function prefixRanges(list: readonly (string | undefined)[]): Ranges {
  const out: [number, number][] = [];
  for (const text of list) {
    const p = text ? parsePrefix(text) : null;
    if (p && p.prefix > 0) out.push(prefixBounds(p));
  }
  return normalize(out);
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
  private readonly fgtTunnels: FgtTunnel[] = [];
  private readonly converted: ConvertedTunnel[] = [];
  /**
   * The tunnels without an interface of their own (crypto map, Check Point): by the root of the
   * interface they leave from, the root of the tunnel and the networks behind the peer.
   */
  private readonly onLocal = new Map<string, { root: string; remote: Ranges }[]>();
  /** Root of a tunnel carried → networks behind the peer, from its selectors. */
  private readonly tunnelRemote = new Map<string, Ranges>();
  /** Central NAT chosen (#71). */
  private readonly central: boolean;
  /** The SD-WAN of the source and the names of its zones on the FortiGate. */
  private readonly sdwan: Sdwan | undefined;
  private readonly sdwanZones = new Set<string>();
  /** A FortiGate to a FortiGate (#71): the NAT of the policies, VIPs and IP pools as they are. */
  private readonly fortios: boolean;
  private readonly vipMap = new Map<string, string>();
  private readonly poolMap = new Map<string, string>();
  /** Central NAT from the NAT of the policies of a FortiGate. */
  private readonly policySnats: FgtCentralSnat[] = [];
  /** The rules for the device itself, converted after the others. */
  private readonly localRules: { p: FirewallPolicy; item: ConversionItem }[] = [];
  private readonly localIn: FgtLocalIn[] = [];

  constructor(
    readonly model: DeviceModel,
    readonly plan: MigrationPlan,
    readonly sourceText?: string,
  ) {
    const ctx = model.contexts.find((c) => c.name === plan.context) ?? model.contexts[0]!;
    // The AutoVPN of Meraki (#118) is only between its own firewalls: there is nothing to translate.
    this.ctx = { ...ctx, ipsec: ctx.ipsec.filter((t) => !t.autoVpn) };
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
    for (const i of this.interfaces) {
      if (i.kind !== 'tunnel' || !i.ipsec || !this.carried(i.name)) continue;
      const t = this.ctx.ipsec.find((x) => x.name === i.ipsec)!;
      const remote = prefixRanges(t.phase2.map((p) => p.dstSubnet));
      this.tunnelRemote.set(i.name, remote);
      // Through the interface it leaves from: the rules and the NAT of that interface see it.
      if (i.policyBased && !t.zone && i.local && remote.length > 0)
        this.onLocal.set(i.local, [...(this.onLocal.get(i.local) ?? []), { root: i.name, remote }]);
    }
    this.skipPolicies = new Set(plan.skip.policies);
    this.central = plan.options?.centralNat === true;
    this.fortios = model.os === 'fortios';
    // SD-WAN: its members are used through their zones, in policies and in routes.
    this.sdwan = sourceSdwan(this.ctx);
    for (const m of this.sdwan?.members ?? []) {
      const root = this.rootOf.get(m.interface);
      const i = root ? this.byRoot.get(root) : undefined;
      if (!root || !i || !targetName(i, this.interfaces, this.choices)) continue;
      const zone = m.zone ?? 'virtual-wan-link';
      this.zoneOfRoot.set(root, zone);
      this.zoneTarget.set(zone, zone);
      this.sdwanZones.add(zone);
    }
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
    if (this.fortios) this.carryFortiosNat();
    this.convertNat();
    const policies = this.convertPolicies();
    this.convertRoutes();
    this.convertVpn();
    this.convertLocal();
    const central = this.central
      ? [...this.convertCentral(), ...this.policySnats.map((x, n) => ({ ...x, id: n + 1 }))]
      : undefined;
    central?.forEach((x, n) => (x.id = n + 1));
    if (this.fortios) this.notCarried();
    const extras = convertExtras(this.extrasHost());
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
    const fortigate: FortigateConfig = {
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
      tunnels: this.fgtTunnels,
      localIn: this.localIn,
      ...(central ? { centralSnat: central } : {}),
      policyRoutes: extras.policyRoutes,
      ...(extras.sdwan ? { sdwan: extras.sdwan } : {}),
      prefixLists: extras.prefixLists,
      ...(extras.bgp ? { bgp: extras.bgp } : {}),
      ...(extras.ospf ? { ospf: extras.ospf } : {}),
    };
    const config = writeFortios(fortigate);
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
      'other',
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
      tunnels: this.converted,
      fortigate,
      options: { ...(this.central ? { centralNat: true } : {}) },
    };
  }

  private extrasHost(): ExtrasHost {
    return {
      model: this.model,
      ctx: this.ctx,
      host: this.host,
      item: (kind, source, label, src, target, status, reasons) =>
        this.item(kind, source, label, src, target, status, reasons),
      iface: (name) => this.ifTarget.get(name),
      deviceOf: (gateway) => {
        const ip = ipToInt(gateway);
        if (ip === null) return undefined;
        const c = this.connected
          .filter((x) => ip >= x.range[0] && ip <= x.range[1])
          .sort((a, b) => b.prefix - a.prefix)[0];
        const i = c ? this.byRoot.get(c.root) : undefined;
        return i ? targetName(i, this.interfaces, this.choices) : undefined;
      },
      addresses: (names) => this.mapAddresses(names, []),
      sdwan: this.sdwan,
      networksOf: (name) => {
        const i = this.model.interfaces.find((x) => x.name === name);
        return (i?.ipv4 ?? []).map((a) => ({ ip: intToIp(prefixBounds(a)[0]), prefix: a.prefix }));
      },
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
        this.convertTunnelInterface(i, label, l3, c);
        continue;
      }
      if (c.skip || (!name && !i.carry)) {
        // A link between VDOMs: the VDOMs are converted one at a time.
        const vdomLink = l3?.kind === 'vdom-link';
        this.item('interface', i.name, label, i.src, [], 'skipped', [
          { code: vdomLink ? 'vdom' : 'interface-skipped' },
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
      // A FortiGate keeps its admin access as it is.
      if (this.fortios && l3?.allowAccess) fgt.allowaccess = [...l3.allowAccess];
      if (i.kind === 'port' || i.kind === 'aggregate') {
        fgt.alias = l3?.nameif ?? i.l3;
        if (fgt.alias === name) delete fgt.alias;
        fgt.role = this.isWan(i) ? 'wan' : /dmz/i.test(i.aliases.join(' ')) ? 'dmz' : 'lan';
        if (this.fortios && (l3?.role === 'wan' || l3?.role === 'lan' || l3?.role === 'dmz'))
          fgt.role = l3.role;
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
    // The ports first, then aggregates, then VLANs and loopbacks, then the tunnels: FortiOS
    // needs the parents.
    const rank = { physical: 0, aggregate: 1, loopback: 2, vlan: 3, tunnel: 4 } as const;
    this.fgtInterfaces.sort((a, b) => rank[a.type] - rank[b.type]);
  }

  /**
   * The interface of an IPsec tunnel (#71). A tunnel without an interface in the source has no
   * item of its own: the item of the tunnel says what became of it.
   */
  private convertTunnelInterface(
    i: SourceInterface,
    label: string,
    l3: DeviceModel['interfaces'][number] | undefined,
    c: InterfaceMapping,
  ) {
    const name = targetName(i, this.interfaces, this.choices);
    if (!i.ipsec) {
      this.item('interface', i.name, label, i.src, [], 'unsupported', [{ code: 'vpn-other' }]);
      return;
    }
    const local = i.local ? this.byRoot.get(i.local) : undefined;
    const localName = local ? targetName(local, this.interfaces, this.choices) : undefined;
    if (name && localName) {
      const fgt: FgtInterface = { name, type: 'tunnel', parent: localName };
      // FortiOS: the address of the tunnel as /32, the other end in "remote-ip".
      const primary = l3?.ipv4[0];
      if (primary) {
        fgt.ip = { ip: primary.ip, prefix: 32 };
        fgt.allowaccess = ['ping'];
        const own = ipToInt(primary.ip)!;
        const [lo, hi] = prefixBounds(primary);
        const other =
          primary.prefix === 31
            ? own === lo
              ? hi
              : lo
            : primary.prefix === 30
              ? own === lo + 1
                ? lo + 2
                : lo + 1
              : null;
        if (l3?.remoteIp) fgt.remoteIp = l3.remoteIp;
        else if (other !== null) fgt.remoteIp = { ip: intToIp(other), prefix: primary.prefix };
      }
      if (i.description) fgt.description = i.description;
      this.fgtInterfaces.push(fgt);
    }
    if (i.policyBased) return;
    if (c.skip) {
      this.item('interface', i.name, label, i.src, [], 'skipped', [{ code: 'interface-skipped' }]);
      return;
    }
    if (!name || !localName) {
      this.item('interface', i.name, label, i.src, [], 'unsupported', [
        { code: 'vpn-local-skipped', names: i.local ? [i.local] : [] },
      ]);
      return;
    }
    this.item('interface', i.name, label, i.src, [name], 'translated', [
      { code: 'tunnel', names: [name] },
    ]);
  }

  // ---- IPsec (#71) ----------------------------------------------------------------------

  private convertVpn() {
    const phase2Names = new Set<string>();
    for (const t of this.ctx.ipsec) {
      const root = this.rootOf.get(t.name);
      const i = root ? this.byRoot.get(root) : undefined;
      const localIf = i?.local ? this.byRoot.get(i.local) : undefined;
      const name = i && localIf ? targetName(i, this.interfaces, this.choices) : undefined;
      const local = localIf ? targetName(localIf, this.interfaces, this.choices) : undefined;
      const label = t.name;
      if (!i || !name || !local) {
        const skipped = i && this.choices[i.name]?.skip;
        this.item(
          'vpn',
          `vpn:${t.name}`,
          label,
          t.src,
          [],
          skipped ? 'skipped' : 'unsupported',
          skipped
            ? [{ code: 'interface-skipped' }]
            : [{ code: 'vpn-local-skipped', names: t.interface ? [t.interface] : [] }],
        );
        continue;
      }
      const built = tunnelOf(t, name, local, phase2Names, this.fortios);
      this.fgtTunnels.push(built.tunnel);
      this.converted.push({
        source: t.name,
        target: name,
        ...(i.local ? { local: this.byRoot.get(i.local)!.l3 } : {}),
        policyBased: !!i.policyBased,
        remote: t.phase2.flatMap((p) => (p.dstSubnet ? [p.dstSubnet] : [])),
      });
      const reasons = [{ code: 'tunnel' as const, names: [name] }, ...built.reasons];
      this.item('vpn', `vpn:${t.name}`, label, t.src, [name], 'review', reasons);
      // The routes to the networks behind the peer, which a crypto map does not need.
      if (!i.policyBased) continue;
      const routed = this.ctx.routing.statics.some(
        (r) => r.device && this.rootOf.get(r.device) === i.name,
      );
      if (routed) continue;
      for (const p of t.phase2) {
        const dst = p.dstSubnet ? parsePrefix(p.dstSubnet) : null;
        if (!dst || dst.prefix === 0) continue;
        if (
          this.routes.some(
            (r) => r.device === name && r.dst.ip === dst.ip && r.dst.prefix === dst.prefix,
          )
        )
          continue;
        const id = this.routes.length + 1;
        this.routes.push({ id, dst, device: name, comment: `${this.host}: ${t.name}` });
        this.item(
          'route',
          `vpn-route:${t.name}:${p.dstSubnet}`,
          `${p.dstSubnet} → ${name}`,
          p.src,
          [String(id)],
          'translated',
          [{ code: 'vpn-route', names: [t.name] }],
        );
      }
    }
  }

  // ---- zones --------------------------------------------------------------------------

  /** Whether a root is a tunnel that goes to the FortiGate. */
  private carried(root: string): boolean {
    const i = this.byRoot.get(root);
    return !!i && i.kind === 'tunnel' && !!targetName(i, this.interfaces, this.choices);
  }

  /** A tunnel of the source that does not go to the FortiGate. */
  private deadTunnel(root: string): boolean {
    return this.byRoot.get(root)?.kind === 'tunnel' && !this.carried(root);
  }

  /**
   * The tunnels that leave from these interfaces without one of their own (ASA crypto map, Check
   * Point): the addresses behind the peer go through the tunnel, the others through the interface.
   */
  private withTunnels(roots: Roots, set: AddressSet): Roots {
    if (roots === null || this.onLocal.size === 0) return roots;
    const out = new Set(roots);
    for (const r of roots) {
      const list = this.onLocal.get(r);
      if (!list) continue;
      let all: Ranges = [];
      for (const t of list) {
        if (set.opaque || set.unknown.length || intersects(t.remote, set.ranges)) out.add(t.root);
        all = normalize([...all, ...t.remote]);
      }
      if (!set.opaque && !set.unknown.length && set.ranges.length && covers(all, set.ranges))
        out.delete(r);
    }
    return out;
  }

  /** The interfaces of a zone of the source, or of a zone of its SD-WAN. */
  private zoneMembers(name: string): string[] | undefined {
    const zone = this.ctx.zones.find((z) => z.name === name);
    if (zone) return zone.interfaces;
    if (
      !this.sdwan?.zones.some((z) => z.name === name) &&
      !(name === 'virtual-wan-link' && this.sdwan)
    )
      return undefined;
    return this.sdwan!.members.filter((m) => (m.zone ?? 'virtual-wan-link') === name).map(
      (m) => m.interface,
    );
  }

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
        if (this.deadTunnel(root)) tunnels.push(name);
        else roots.add(root);
      } else if (this.tunnelNames.has(name)) tunnels.push(name);
      else unknown.push(name);
    };
    for (const n of names) {
      const members = this.zoneMembers(n);
      if (members) members.forEach(add);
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
    // The networks behind a tunnel without routes of its own go through it (its selectors).
    for (const i of this.interfaces) {
      if (!i.policyBased || !i.ipsec) continue;
      const t = this.ctx.ipsec.find((x) => x.name === i.ipsec)!;
      for (const p of t.phase2) {
        const dst = p.dstSubnet ? parsePrefix(p.dstSubnet) : null;
        if (!dst || dst.prefix === 0) continue;
        const range = prefixBounds(dst);
        if (
          out.some((x) => x.root === i.name && x.range[0] === range[0] && x.range[1] === range[1])
        )
          continue;
        out.push({ range, prefix: dst.prefix, root: i.name });
      }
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
    const src = this.sideSet(r.originalSource, ingress);
    const dst = real ? this.sideSet(real, egress) : ANY_ADDRESSES;
    ingress = this.withTunnels(ingress, src);
    egress = this.withTunnels(egress, dst);
    this.snats.push({
      rule: r,
      src,
      srcNames: r.originalSource.negate ? [] : r.originalSource.names,
      dst,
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
    // One for each protocol and range of ports: a VIP has only one.
    const forwards: NonNullable<FgtVip['portforward']>[] = [];
    if (r.originalService) {
      const services = resolveService(r.originalService, this.ctx);
      const set = services.length ? this.svcSet([r.originalService]) : null;
      const to = r.translatedService ? this.svcSet([r.translatedService]).tuples : [];
      const text = ([lo, hi]: readonly [number, number]) => (lo === hi ? `${lo}` : `${lo}-${hi}`);
      const tuples = set && !set.unknown.length ? set.tuples : [];
      for (const tuple of tuples) {
        const protocol = ({ 6: 'tcp', 17: 'udp', 132: 'sctp' } as const)[
          tuple.protocol as 6 | 17 | 132
        ];
        const inside = to.find((x) => x.protocol === tuple.protocol)?.dst;
        if (!protocol || tuple.dst.length === 0 || (inside && inside.length !== tuple.dst.length)) {
          forwards.length = 0;
          break;
        }
        tuple.dst.forEach((range, n) =>
          forwards.push({
            protocol,
            extport: text(range),
            mappedport: text(inside?.[n] ?? range),
          }),
        );
      }
      if (
        forwards.length === 0 &&
        (services.length > 0 || !/^(any|all)$/i.test(r.originalService))
      ) {
        item.status = 'unsupported';
        item.reasons.push({ code: 'nat-unresolved', names: [r.originalService] });
        return null;
      }
    }
    const ext1 = extRoots && extRoots.size === 1 ? this.targetsOf(extRoots) : null;
    const extintf =
      ext1 &&
      ext1.targets.length === 1 &&
      !this.zones.some((z) => z.name === ext1.targets[0]) &&
      !this.sdwanZones.has(ext1.targets[0]!)
        ? ext1.targets[0]!
        : extRoots && extRoots.size === 1
          ? (targetName(this.byRoot.get([...extRoots][0]!)!, this.interfaces, this.choices) ??
            'any')
          : 'any';
    const base = r.name ?? `${range(m)}`;
    const plans = (forwards.length > 0 ? forwards : [undefined]).map((portforward): VipPlan => {
      const name = this.objects.addressLikeName(
        portforward && forwards.length > 1
          ? `VIP-${base}-${portforward.protocol}-${portforward.extport}`
          : `VIP-${base}`,
      );
      this.vips.push({
        name,
        extip: range(e),
        mappedip: range(m),
        extintf,
        ...(portforward ? { portforward } : {}),
        comment: `${this.host}: ${this.natLabel(r)}`,
      });
      item.target.push(name);
      return { rule: r, name, ext, mapped, extRoots, item };
    });
    this.vipPlans.push(...plans);
    item.reasons.push({ code: 'nat-vip', names: plans.map((p) => p.name) });
    return plans[0]!;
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
        roots = new Set(real.filter((r) => !this.deadTunnel(r)));
        tunnels.push(...real.filter((r) => this.deadTunnel(r)));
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
      roots = this.withTunnels(r.roots, set);
      tunnels = r.tunnels;
      if (roots === null && rest.length > 0) return { targets: null, roots: null, empty: null };
      roots ??= new Set();
      for (const n of names) {
        const members = this.zoneMembers(n);
        if (members && this.zoneTarget.has(n))
          this.roots(members).roots?.forEach((x) => roots!.add(x));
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
      const t = this.vipMap.get(n) ?? this.objects.address(n);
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
    if (p.appliedTo?.length) {
      review({ code: 'applied-to', names: p.appliedTo });
      disabled = true;
    }
    if (p.schedule && !/^(always|any)$/i.test(p.schedule)) {
      review({ code: 'schedule', names: [p.schedule] });
      disabled = true;
    }
    if (p.vpn?.length) {
      // Check Point: the rule holds only for what the tunnels of the communities carry. On the
      // FortiGate the same when one side is only those tunnels.
      const own = new Set(
        this.ctx.ipsec
          .filter((t) => p.vpn!.includes(t.community ?? '') || p.vpn!.includes(t.name))
          .flatMap((t) => {
            const r = this.rootOf.get(t.name);
            return r && this.carried(r) ? [r] : [];
          }),
      );
      const only = (r: Roots) => r !== null && r.size > 0 && [...r].every((x) => own.has(x));
      if (own.size > 0 && (only(src.roots) || only(dst.roots)))
        reasons.push({ code: 'vpn-column-tunnel', names: p.vpn });
      else review({ code: 'vpn-column', names: p.vpn });
    }
    if (p.serviceNegate) reasons.push({ code: 'service-negate' });
    // FortiOS: security profiles are not carried.
    const profiles = Object.entries(p.profiles ?? {})
      .filter(([, v]) => v && v !== 'disable')
      .map(([k, v]) => `${k} ${v}`);
    if (this.fortios && profiles.length) review({ code: 'not-carried', names: profiles });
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
    if (this.central) {
      // Central NAT: the policies name the real addresses, the VIPs apply by themselves.
      const real = (v: VipPlan) => {
        const r = v.mapped.ranges[0]!;
        return this.objects.rangeAddress(r[0], r[1], `${this.host}: ${this.natLabel(v.rule)}`);
      };
      if (p?.natRule) {
        const own = this.vipPlans.filter((x) => x.rule.name === p.natRule);
        if (own.length > 0) {
          d.dstaddr = [...new Set(own.map(real))];
          d.dstaddrNegate = false;
          reasons.push({ code: 'vip-only', names: own.map((v) => v.name) });
        }
        return extra;
      }
      if (!original || d.dstaddrNegate || d.dstaddr.includes('all')) return extra;
      const names = this.vipPlans.filter((v) => addressCovers(d.D, v.ext)).map(real);
      if (names.length) {
        d.dstaddr = [...new Set([...d.dstaddr, ...names])];
        reasons.push({ code: 'vip-added', names });
      }
      return extra;
    }
    if (p?.natRule) {
      const own = this.vipPlans.filter((x) => x.rule.name === p.natRule);
      if (own.length > 0) {
        d.dstaddr = own.map((v) => v.name);
        d.dstaddrNegate = false;
        reasons.push({ code: 'vip-only', names: d.dstaddr });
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

  /**
   * The ordered layer that becomes the rules: the first (Check Point), or for Omada (#116) and Meraki (#118)
   * the one of the gateway, which is the last: the others are of the switches and the access points.
   */
  private mainLayer() {
    const ordered = (this.ctx.layers ?? []).filter((l) => !l.inline);
    return ['omada', 'meraki'].includes(this.model.os) ? ordered.at(-1) : ordered[0];
  }

  private convertPolicies(): Draft[] {
    const ctx = this.ctx;
    const sorted = [...ctx.policies].sort((a, b) => a.order - b.order);
    const layers = ctx.layers ?? [];
    const ordered = layers.filter((l) => !l.inline);
    const inlineNames = new Set(layers.filter((l) => l.inline).map((l) => l.name));
    const first = this.mainLayer()?.name;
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
      if (p.stage === 'local') {
        this.localRules.push({ p, item });
        continue;
      }
      if (p.natRule && !this.vipPlans.some((v) => v.rule.name === p.natRule)) {
        // Without its VIP the rule would let in everything: it goes with its NAT.
        item.status = p.enabled ? 'unsupported' : 'review';
        reasons.push({ code: p.enabled ? 'nat-unresolved' : 'nat-disabled', names: [p.natRule] });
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
      if (!draft) {
        // A rule for the addresses of the device itself.
        if (reasons.some((r) => r.code === 'local-rule')) this.localRules.push({ p, item });
        continue;
      }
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
      if (this.fortios && p && !this.ctx.natRules?.length) {
        // A FortiGate: the NAT of the policy as it is.
        this.policyNat(x, p, reasons);
        out.push(x);
        continue;
      }
      // Central NAT: the source NAT is in its own table, not in the policies.
      const splits = this.central ? [] : this.decideNat(x, p, reasons);
      out.push(...splits, x);
    }
    if (reasons.some((r) => r.code === 'nat-partial') && item.status === 'translated')
      item.status = 'review';
    return out;
  }

  /** The NAT of a policy of a FortiGate on the FortiGate, or in central NAT. */
  private policyNat(d: Draft, p: FirewallPolicy, reasons: ItemReason[]) {
    if (!p.nat || d.action !== 'accept') return;
    const pools = p.ippool ? p.poolname.flatMap((n) => this.poolMap.get(n) ?? []) : [];
    reasons.push(pools.length ? { code: 'nat-pool', names: pools } : { code: 'nat-enable' });
    if (this.central) {
      this.policySnats.push({
        id: 0,
        srcintf: d.srcintf ?? ['any'],
        dstintf: d.dstintf ?? ['any'],
        origAddr: d.srcaddrNegate ? ['all'] : d.srcaddr,
        dstAddr: d.dstaddrNegate
          ? ['all']
          : d.dstaddr.filter((x) => !this.vips.some((v) => v.name === x)),
        nat: true,
        ...(pools.length ? { natippool: pools } : {}),
        comments: d.comments,
      });
      if (d.srcaddrNegate || d.dstaddrNegate) reasons.push({ code: 'central-snat' });
      return;
    }
    d.nat = true;
    d.poolname = pools;
  }

  /** The VIPs and IP pools of a FortiGate, as they are (#71). */
  private carryFortiosNat() {
    for (const p of this.ctx.ippools) {
      const name = this.objects.addressLikeName(p.name);
      this.poolMap.set(p.name, name);
      if (!p.startip) {
        this.item('nat', `ippool:${p.name}`, p.name, p.src, [], 'unsupported', [
          { code: 'nat-unresolved' },
        ]);
        continue;
      }
      this.pools.push({
        name,
        type: p.type === 'one-to-one' ? 'one-to-one' : 'overload',
        startip: p.startip,
        endip: p.endip ?? p.startip,
        ...(p.comment ? { comment: p.comment } : {}),
      });
      const reasons: ItemReason[] = [{ code: 'nat-pool', names: [name] }];
      if (p.type && p.type !== 'overload' && p.type !== 'one-to-one')
        reasons.push({ code: 'object-type', names: [p.type] });
      this.item(
        'nat',
        `ippool:${p.name}`,
        p.name,
        p.src,
        [name],
        reasons.length > 1 ? 'review' : 'translated',
        reasons,
      );
    }
    for (const v of this.ctx.vips) {
      const mapped = v.mappedip[0];
      const extintf = !v.extintf || v.extintf === 'any' ? 'any' : this.ifTarget.get(v.extintf);
      if (!v.extip || !mapped || !extintf || (v.type && v.type !== 'static-nat')) {
        this.item('nat', `vip:${v.name}`, v.name, v.src, [], 'unsupported', [
          !extintf
            ? { code: 'interface-skipped', names: [v.extintf!] }
            : { code: 'nat-unresolved', names: v.type ? [v.type] : [] },
        ]);
        continue;
      }
      const name = this.objects.addressLikeName(v.name);
      this.vipMap.set(v.name, name);
      const proto = v.protocol === 'udp' || v.protocol === 'sctp' ? v.protocol : 'tcp';
      this.vips.push({
        name,
        extip: v.extip,
        mappedip: mapped,
        extintf,
        ...(v.portforward && v.extport
          ? {
              portforward: {
                protocol: proto,
                extport: v.extport,
                mappedport: v.mappedport ?? v.extport,
              },
            }
          : {}),
        ...(v.comment ? { comment: v.comment } : {}),
      });
      const reasons: ItemReason[] = [{ code: 'nat-vip', names: [name] }];
      if (v.mappedip.length > 1) reasons.push({ code: 'object-type', names: v.mappedip.slice(1) });
      this.item(
        'nat',
        `vip:${v.name}`,
        v.name,
        v.src,
        [name],
        reasons.length > 1 ? 'review' : 'translated',
        reasons,
      );
    }
  }

  /**
   * What a FortiGate has and the configuration does not carry (#71): its sections not written,
   * and HA, managed switches and access points.
   */
  private notCarried() {
    const written = new Set([
      'system interface',
      'system zone',
      'system sdwan',
      'system virtual-wan-link',
      'firewall address',
      'firewall addrgrp',
      'firewall service custom',
      'firewall service group',
      'firewall policy',
      'firewall vip',
      'firewall ippool',
      'firewall local-in-policy',
      'firewall central-snat-map',
      'router static',
      'router policy',
      'router bgp',
      'router ospf',
      'router prefix-list',
      'vpn ipsec phase1-interface',
      'vpn ipsec phase2-interface',
      'vdom',
      'global',
    ]);
    const seen = new Set<string>();
    const lines = (this.sourceText ?? '').split(/\r?\n/);
    // With VDOMs: the global sections and those of the VDOM converted.
    const multi = this.model.features.includes('vdom');
    let depth = 0;
    let scope: string | null = multi ? null : this.ctx.name;
    lines.forEach((line, n) => {
      if (multi) {
        if (line === 'end') {
          depth = Math.max(0, depth - 1);
          if (depth === 0) scope = null;
          return;
        }
        if (line === 'config global' || line === 'config vdom') {
          depth = 1;
          scope = line === 'config global' ? this.ctx.name : null;
          return;
        }
        const e = depth === 1 ? /^edit (.+?)\s*$/.exec(line) : null;
        if (e) {
          scope = e[1]!.replace(/^"|"$/g, '');
          return;
        }
        if (line.startsWith('config ')) depth++;
        if (depth !== 2 || scope !== this.ctx.name) return;
      }
      const m = /^config (.+?)\s*$/.exec(line);
      if (!m) return;
      const path = m[1]!
        .replace(/\s+"[^"]*".*$/, '')
        .replace(/^(system replacemsg|vpn certificate|firewall internet-service)\b.*$/, '$1');
      if (written.has(path) || seen.has(path)) return;
      seen.add(path);
      // The end of the section: the next line "end" at the start.
      let last = n;
      while (last + 1 < lines.length && lines[last + 1] !== 'end') last++;
      this.item(
        'other',
        `section:${path}`,
        `config ${path}`,
        [[n + 1, last + 2]],
        [],
        'unsupported',
        [{ code: 'not-carried' }],
      );
    });
    const others = this.model.contexts.filter((c) => c.name !== this.ctx.name).map((c) => c.name);
    if (others.length)
      this.item('other', 'vdom', this.ctx.name, [], [], 'unsupported', [
        { code: 'vdom', names: others },
      ]);
    const features: [string, boolean][] = [
      ['ha', this.model.features.includes('ha')],
      ['fortiswitch', (this.model.managedSwitches?.length ?? 0) > 0],
      ['fortiap', !!this.model.wireless],
    ];
    for (const [name, present] of features) {
      if (!present || seen.has(name)) continue;
      this.item('other', `feature:${name}`, name, [], [], 'unsupported', [{ code: 'not-carried' }]);
    }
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
    const cleanupAccept = this.mainLayer()?.cleanup === 'accept';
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

  // ---- the device itself (#71) --------------------------------------------------------

  /** Admin access of FortiOS for the services of a rule; the rest is not admin access. */
  private adminAccess(svc: ServiceSet): { access: string[]; other: boolean } {
    const access = new Set<string>();
    let other = svc.unknown.length > 0 || svc.opaque === true;
    const has = (ranges: readonly (readonly [number, number])[], port: number) =>
      ranges.some(([a, b]) => port >= a && port <= b);
    for (const t of svc.tuples) {
      const tcp = t.protocol === 6 || t.protocol === -1;
      const udp = t.protocol === 17 || t.protocol === -1;
      if (t.protocol === 1 || t.protocol === -1) access.add('ping');
      if (tcp && has(t.dst, 443)) access.add('https');
      if (tcp && has(t.dst, 22)) access.add('ssh');
      if (tcp && has(t.dst, 80)) access.add('http');
      if (udp && has(t.dst, 161)) access.add('snmp');
      const known = [443, 22, 80, 161];
      const width = t.dst.reduce((n, [a, b]) => n + (b - a + 1), 0);
      if (
        t.protocol === -1 ||
        (t.protocol !== 1 && width > t.dst.filter(([a, b]) => a === b && known.includes(a)).length)
      )
        other = true;
    }
    return { access: [...access], other };
  }

  /**
   * Adds admin access to interfaces (or to the interfaces of zones) of the FortiGate. A rule
   * that opens everything opens only ping on a WAN: admin access from Internet is a choice.
   */
  private allow(
    targets: readonly string[],
    access: readonly string[],
    everything: boolean,
  ): string[] {
    const names: string[] = [];
    for (const t of targets) {
      const zone = this.zones.find((z) => z.name === t);
      const members = this.sdwanZones.has(t)
        ? (this.zoneMembers(t) ?? []).flatMap((m) => {
            const x = this.ifTarget.get(m);
            return x ? [x] : [];
          })
        : undefined;
      for (const n of zone ? zone.interfaces : (members ?? [t])) {
        const i = this.fgtInterfaces.find((x) => x.name === n);
        if (!i || (!i.ip && !i.mode)) continue;
        const open = everything && i.role === 'wan' ? access.filter((a) => a === 'ping') : access;
        if (open.length === 0) continue;
        i.allowaccess = [...new Set([...(i.allowaccess ?? []), ...open])];
        names.push(n);
      }
    }
    return names;
  }

  private convertLocal() {
    for (const { p, item } of this.localRules) {
      const reasons = item.reasons.filter(
        (r) => !['local-rule', 'egress-route', 'interface-any', 'nat-none'].includes(r.code),
      );
      item.reasons = reasons;
      const action = ACCEPT.test(p.action) ? 'accept' : DENY.test(p.action) ? 'deny' : null;
      if (!action) {
        item.status = 'unsupported';
        reasons.push({ code: 'object-type', names: [p.action] });
        continue;
      }
      const S = this.addrSet(p.srcaddr, p.srcaddrNegate);
      const scratch: ItemReason[] = [];
      const side = this.side(p.srcintf, S, 'src', scratch);
      if (side.empty) {
        item.status = 'unsupported';
        reasons.push(...scratch);
        continue;
      }
      const srcaddr = this.mapAddresses(p.srcaddr, reasons);
      const service = this.mapServices(p.service, reasons);
      if (!srcaddr || !service) {
        item.status = 'unsupported';
        continue;
      }
      const intf = side.targets ?? ['any'];
      const svc = this.svcSet(p.service);
      const anyService = serviceCovers(svc, ANY_SERVICE);
      const anySource = srcaddr.includes('all') && !p.srcaddrNegate;
      const comments = `${this.host}: ${policyLabel(p)}${p.comments ? ` - ${p.comments}` : ''}`;
      const add = (a: 'accept' | 'deny', from: string[], svcNames: string[]) => {
        const id = this.localIn.length + 1;
        this.localIn.push({
          id,
          intf,
          srcaddr: from,
          dstaddr: ['all'],
          service: svcNames,
          action: a,
          ...(!p.enabled ? { disabled: true } : {}),
          comments,
        });
        item.target.push(`local-in ${id}`);
      };
      if (action === 'deny') {
        if (anyService && anySource) {
          // What is not opened is closed on a FortiGate.
          item.status = 'translated';
          reasons.push({ code: 'local-in-deny' });
        } else {
          add('deny', srcaddr, service);
          item.status = 'translated';
          reasons.push({ code: 'local-in' });
        }
        continue;
      }
      const { access, other } = this.adminAccess(svc);
      const open = anyService ? ['ping', 'https', 'ssh'] : access;
      item.status = 'translated';
      if (side.targets) {
        const on = this.allow(side.targets, open, anyService && anySource);
        if (open.length && on.length) {
          reasons.push({ code: 'allowaccess', names: [open.join(' '), on.join(', ')] });
          item.target.push(...on);
        }
      } else if (open.length) {
        reasons.push({ code: 'local-any' });
        item.status = 'review';
      }
      if (anyService || other) {
        reasons.push(anyService ? { code: 'local-any' } : { code: 'local-any', names: p.service });
        item.status = 'review';
      }
      // Only some sources: the others are kept out by a local-in policy after it.
      if (!anySource && open.length) {
        add('accept', srcaddr, service);
        add('deny', ['all'], service);
        reasons.push({ code: 'local-in' });
      }
      if (!p.enabled) reasons.push({ code: 'disabled' });
    }
  }

  /** Central NAT (#71): the source NAT rules in their order, in central-snat-map. */
  private convertCentral(): FgtCentralSnat[] {
    const out: FgtCentralSnat[] = [];
    const seen = new Set<Snat['rule']>();
    for (const s of this.snats) {
      if (seen.has(s.rule)) continue;
      seen.add(s.rule);
      const intf = (roots: Roots) => {
        if (roots === null) return ['any'];
        const t = this.targetsOf(roots);
        return t.targets.length ? t.targets : null;
      };
      const srcintf = intf(s.ingress);
      const dstintf = intf(s.egress);
      const side = (names: string[], set: AddressSet) =>
        names.length ? this.mapAddresses(names, []) : covers(set.ranges, ALL_IPS) ? ['all'] : null;
      const orig = side(s.srcNames, s.src);
      const dst = side(s.dstNames, s.dst);
      if (!srcintf || !dstintf || !orig || !dst) {
        s.item.status = 'review';
        s.item.reasons.push({ code: 'central-snat' });
        continue;
      }
      const id = out.length + 1;
      out.push({
        id,
        srcintf,
        dstintf,
        origAddr: orig,
        dstAddr: dst,
        ...(s.pool === null ? {} : { nat: true }),
        ...(s.pool ? { natippool: [s.pool] } : {}),
        ...(!s.rule.enabled ? { disabled: true } : {}),
        comments: `${this.host}: ${this.natLabel(s.rule)}`,
      });
      s.item.target.push(`central-snat ${id}`);
      s.item.reasons.push({ code: 'central-snat', names: [String(id)] });
    }
    return out;
  }

  // ---- routes and what comes later ---------------------------------------------------

  private convertRoutes() {
    let id = 0;
    this.ctx.routing.statics.forEach((r, n) => {
      if (r.kind !== 'route') return;
      const key = `route#${n + 1}`;
      const label = `${r.dst.ip}/${r.dst.prefix}${r.gateway ? ` → ${r.gateway}` : ''}${r.device ? ` (${r.device})` : ''}${r.sdwanZones ? ` (${r.sdwanZones.join(', ')})` : ''}`;
      const reasons: ItemReason[] = [];
      // Through SD-WAN: the zone of the member, or the zones of the source (FortiOS).
      const root0 = r.device ? this.rootOf.get(r.device) : undefined;
      const zone0 = root0 ? this.zoneOfRoot.get(root0) : undefined;
      const zones =
        r.sdwanZones?.filter((z) => this.sdwanZones.has(z)) ??
        (zone0 && this.sdwanZones.has(zone0) ? [zone0] : undefined);
      if (r.sdwanZones && !zones?.length) {
        this.item('route', key, label, r.src, [], 'unsupported', [
          { code: 'interface-skipped', names: r.sdwanZones },
        ]);
        return;
      }
      if (zones?.length && !r.blackhole) {
        id++;
        this.routes.push({
          id,
          dst: r.dst,
          sdwanZone: zones,
          ...(r.distance !== undefined ? { distance: r.distance } : {}),
          ...(!r.enabled ? { disabled: true } : {}),
          ...(r.name ? { comment: r.name } : {}),
        });
        this.item('route', key, label, r.src, [String(id)], 'translated', [
          { code: 'sdwan', names: zones },
          ...(!r.enabled ? [{ code: 'disabled' as const }] : []),
        ]);
        return;
      }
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
        if ((!root && this.tunnelNames.has(r.device)) || (root && this.deadTunnel(root))) {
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
}

/** Converts a firewall to a FortiGate with the choices of the plan. */
export function convertToFortigate(
  model: DeviceModel,
  plan: MigrationPlan,
  sourceText?: string,
): ConversionResult {
  return new Converter(model, plan, sourceText).run();
}
