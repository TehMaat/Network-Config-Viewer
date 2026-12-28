// Conversion of the switches to a Catalyst, to an Aruba CX (#96), to a Meraki (#124) or to a
// FortiSwitch, on its own (#136) or managed by a FortiGate (#137): every element of the old
// configurations is carried to the new one, or is in the list with the reason why it is not. The
// result is first a switch without a vendor (NewSwitchConfig), then the text of its system.

import type {
  DeviceModel,
  Interface,
  LogicalContext,
  Src,
  StaticRoute,
  VirtualIp,
} from '../model/types';
import { formatPrefix, ipToInt, networkOf, prefixContains } from '../model/ip';
import { speedClass } from '../model/names';
import { formatVlanSet, vlanSetFrom, vlanSetHas } from '../model/vlans';
import { convertAcl, groupEntries } from './acl';
import { writeAoscx } from './aoscx';
import {
  cabledSockets,
  cablePorts,
  doneCabling,
  memberPlaces,
  planCabling,
  type SwitchCabling,
} from './cabling';
import {
  aclPolicies,
  FORTILINK_VLANS,
  KnownFortigate,
  PolicyObjects,
  unlisted,
  writeFortilink,
} from './fortilink';
import { writeFortiswitch } from './fortiswitch';
import { writeIosxe } from './iosxe';
import { fixedSpeed, isAccess, layer2, switchportOf } from './layer2';
import { merakiCalls, networkRules, writeMeraki } from './meraki';
import { proposePorts, sourcePorts } from './ports';
import {
  fortiswitchSeries,
  makesVsx,
  MERAKI_STATIC_LIMIT,
  merakiRouting,
  switchTargetInfo,
} from './targets';
import {
  portId,
  SWITCH_REASONS,
  type NewFortilinkVlan,
  type NewGateway,
  type NewInterface,
  type NewLag,
  type NewLayer2,
  type NewLayer3,
  type NewPort,
  type NewSwitchConfig,
  type PortChoice,
  type SourcePort,
  type SwitchConversion,
  type SwitchConversionInput,
  type SwitchItem,
  type SwitchItemKind,
  type SwitchItemStatus,
  type SwitchPlan,
  type SwitchReason,
  type SwitchReasonCode,
  type SwitchSource,
  type SwitchTargetOs,
} from './types';

const SWITCH_OS: readonly DeviceModel['os'][] = [
  'ios',
  'ios-xe',
  'nx-os',
  'cisco-sb',
  'aos-cx',
  'arubaos-switch',
  'comware',
  'jetstream',
  'edgeswitch',
  'fortiswitchos',
  'unifi-switch',
  'omada-switch',
  'meraki-switch',
];

/** A switch: a system of switches, with ports that carry VLANs. */
export const isSwitchConvertible = (model: DeviceModel | null | undefined): model is DeviceModel =>
  !!model &&
  SWITCH_OS.includes(model.os) &&
  model.interfaces.some(
    (i) => i.kind === 'physical' && i.switchport && i.switchport.mode !== 'routed',
  );

export function emptySwitchPlan(os: SwitchTargetOs = 'ios-xe'): SwitchPlan {
  return { target: { os, members: [] }, ports: {} };
}

/** The MAC of the gateways of a VSX pair: locally administered, the same on the two switches. */
const GATEWAY_MAC = '02:00:00:00:01:00';
const MAX_MTU = 9198;
const MANAGEMENT_VRF: Record<SwitchTargetOs, string> = {
  'ios-xe': 'Mgmt-vrf',
  'aos-cx': 'mgmt',
  meraki: 'management',
  // Not a VRF: the port is in the table of the others (see routes).
  fortiswitchos: 'mgmt',
  fortilink: 'mgmt',
};
/** The rows of the access list of a Meraki network, and the ports of an aggregate of it. */
const MERAKI_RULES = 128;
const MERAKI_LAG_PORTS = 8;
const MANAGEMENT_VRFS = /^(?:management|mgmt|mgmt-vrf|mgmt-intf|_*oobm)$/i;
const WORST: SwitchItemStatus[] = ['skipped', 'unsupported', 'review', 'translated'];
/** The numbers a system keeps for itself. */
const RESERVED_VLANS: Partial<Record<SwitchTargetOs, { from: number; to: number }>> = {
  'ios-xe': { from: 1002, to: 1005 },
  fortiswitchos: { from: 4094, to: 4094 },
  fortilink: FORTILINK_VLANS,
};
const DESCRIPTION_LIMIT: Record<SwitchTargetOs, number> = {
  'ios-xe': 200,
  'aos-cx': 64,
  meraki: 200,
  fortiswitchos: 63,
  fortilink: 63,
};
const LAG_NAME: Record<SwitchTargetOs, string> = {
  'ios-xe': 'Port-channel',
  'aos-cx': 'lag',
  meraki: 'LAG ',
  fortiswitchos: 'LAG',
  fortilink: 'LAG',
};

type ReasonInput = SwitchReasonCode | SwitchReason;

/** The peers among the sources: the two halves of a vPC or VSX pair, or of an MCLAG. */
export function mergedPeers(sources: readonly SwitchSource[]): Map<string, string> {
  const out = new Map<string, string>();
  const owns = (m: DeviceModel, ip: string | undefined) =>
    !!ip && m.interfaces.some((i) => i.ipv4.some((a) => a.ip === ip));
  const icl = (m: DeviceModel) => !m.pair && m.interfaces.some((i) => i.trunkRole === 'icl');
  for (const a of sources)
    for (const b of sources) {
      if (a === b || out.has(a.key) || out.has(b.key)) continue;
      const [x, y] = [a.model.pair, b.model.pair];
      const same =
        x && y
          ? x.kind === y.kind &&
            ((!!x.domain && x.domain === y.domain) ||
              owns(b.model, x.keepalive?.destination) ||
              owns(a.model, y.keepalive?.destination))
          : icl(a.model) && icl(b.model) && a.model.os === b.model.os;
      if (!same) continue;
      out.set(a.key, b.key);
      out.set(b.key, a.key);
    }
  return out;
}

const cleanName = (name: string, max: number) =>
  name
    .trim()
    .replace(/[^A-Za-z0-9_.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max);

/** The number at the end of the name of an aggregate: "Port-channel10", "Trk1", "lag 3". */
const numberOf = (name: string) => Number(/(\d+)$/.exec(name)?.[1] ?? 0);
const STANDARD_LAG = /^(?:port-?channel|lag|trk|(?:bridge|route)-aggregation)\s*\d+$/i;

/** Static, or with LACP: PAgP has no equal, and becomes LACP. */
export const lagMode = (mode: string | undefined): NewLag['mode'] =>
  !mode || /^(on|static|manual)$/.test(mode) ? 'on' : mode === 'passive' ? 'passive' : 'active';

const vlansOf = (l2: NewLayer2 | undefined) =>
  l2 && [l2.untagged ?? 0, !!l2.blocked, l2.tagged.all, l2.tagged.ranges];

class Converter {
  private readonly os: SwitchTargetOs;
  private readonly meraki: boolean;
  /** A FortiSwitch, on its own or managed. */
  private readonly fortiswitch: boolean;
  /** The FortiGate that manages the new switch (#137): the commands are for it. */
  private readonly fortigate?: KnownFortigate;
  /** The gateways go on the FortiGate too. */
  private readonly moves: boolean;
  /** No VRF on the new switch: what was in one does not go with the rest. */
  private readonly noVrf: boolean;
  private readonly sources: readonly SwitchSource[];
  private readonly items: SwitchItem[] = [];
  private readonly next: NewSwitchConfig;
  private readonly issues: SwitchConversion['issues'];
  private readonly ports: SourcePort[];
  private readonly choices: Record<string, PortChoice>;
  private readonly cabling?: SwitchCabling;
  private readonly peers: Map<string, string>;
  private readonly vsx: boolean;
  /** Target port → the port that has it. */
  private readonly owner = new Map<string, string>();
  /** The aggregates, the loopbacks and the ports on the new switch, by device and old name. */
  private readonly names = new Map<string, string>();
  private readonly acls = new Map<string, string>();
  private readonly bound = new Map<string, { in?: string; out?: string }>();
  private readonly vrfs = new Set<string>();

  constructor(private readonly input: SwitchConversionInput) {
    this.sources = input.sources;
    const first = input.sources[0]!;
    this.os = input.plan.target.os;
    this.meraki = this.os === 'meraki';
    const managed = this.os === 'fortilink';
    this.fortiswitch = this.os === 'fortiswitchos' || managed;
    if (managed) this.fortigate = new KnownFortigate(input.fortigate?.model);
    this.moves = managed && !!input.plan.target.gateways;
    const series = fortiswitchSeries(input.plan.target.members[0]?.model ?? '');
    this.noVrf = this.meraki || managed || (this.fortiswitch && !series.vrf);
    const { target } = input.plan;
    // The commands are for the release the FortiGate has, unless told otherwise.
    const release = this.fortigate?.model?.version?.split('.').slice(0, 2).join('.');
    const { info, issues } = switchTargetInfo(
      release && !target.version ? { ...target, version: release } : target,
      first.model,
      first.key,
    );
    this.issues = issues;
    if (input.missing?.length)
      issues.unshift({ code: 'source-missing', names: [...input.missing] });
    this.peers = mergedPeers(input.sources);
    this.vsx = makesVsx(info);
    if (first.model.pair && !this.peers.has(first.key) && this.os === 'aos-cx' && !this.vsx)
      issues.push({ code: 'vsx-model', names: info.members.map((m) => m.name).slice(0, 1) });
    const { racks, plan } = input;
    const sockets = racks && !plan.done ? cabledSockets(racks, input.sources) : [];
    const cabled = new Set(sockets.map((s) => s.id));
    this.ports = input.sources.flatMap((s) => sourcePorts(s, this.internalPorts(s), cabled));
    const strategy = plan.cabling ?? 'number';
    const places =
      racks && !plan.done ? memberPlaces(racks, input.sources, plan.target.members) : [];
    this.choices = proposePorts(
      this.ports,
      info.ports,
      plan.ports,
      strategy === 'number' || plan.done
        ? undefined
        : cablePorts(strategy, sockets, input.sources, this.ports, info, places, plan.ports),
    );
    if (racks && plan.done)
      this.cabling = doneCabling(
        racks,
        info,
        plan.target.members,
        input.sources,
        this.ports,
        plan.ports,
      );
    else if (racks)
      this.cabling = planCabling(
        strategy,
        racks,
        sockets,
        input.sources,
        this.ports,
        info,
        places,
        this.choices,
      );
    const models = input.sources.map((s) => s.model);
    this.next = {
      target: info,
      ...(models.find((m) => m.location)
        ? { location: models.find((m) => m.location)!.location!.text }
        : {}),
      lldp:
        models.some((m) => m.discovery?.lldp) ||
        models.some((m) => m.discovery?.defaults?.includes('lldp') && this.os === 'aos-cx') ||
        // It gives the phones their VLAN, and is on unless someone turns it off.
        (this.fortiswitch && !models.every((m) => m.discovery?.lldp === false)),
      cdp: !models.some((m) => m.vendor === 'cisco' && m.discovery?.cdp === false),
      routing: false,
      vrfs: [],
      vlans: [],
      ports: [],
      lags: [],
      svis: [],
      loopbacks: [],
      objectGroups: [],
      acls: [],
      routes: [],
      ospf: [],
    };
  }

  /** The ports whose cable stays inside the new switch. */
  private internalPorts(s: SwitchSource): Set<string> {
    const out = new Set(this.input.internal ?? []);
    for (const i of s.model.interfaces) {
      // A fabric extender has its ports in the configuration of the Nexus: its cables go away.
      if (i.fex !== undefined) out.add(portId(s.key, i.name));
      // The links of an old stack: no VLANs and no address, and nothing to say about them.
      if (i.kind === 'physical' && !i.switchport && i.ipv4.length === 0 && !i.lag)
        out.add(portId(s.key, i.name));
      if (!this.peers.has(s.key)) continue;
      const lag = i.lag && s.model.interfaces.find((x) => x.name === i.lag!.group);
      if (i.trunkRole === 'icl' || lag?.trunkRole === 'icl') out.add(portId(s.key, i.name));
    }
    return out;
  }

  private add(
    kind: SwitchItemKind,
    device: string,
    source: string,
    target: string | undefined,
    reasons: ReasonInput[],
    src: Src,
  ) {
    const list = reasons.map((r) => (typeof r === 'string' ? { code: r } : r));
    const states = list.map((r): SwitchItemStatus => SWITCH_REASONS[r.code]);
    this.items.push({
      kind,
      device,
      source,
      ...(target ? { target } : {}),
      status: WORST.find((s) => states.includes(s)) ?? 'translated',
      reasons: list,
      src,
    });
  }

  convert(): SwitchConversion {
    this.readBindings();
    this.objects();
    this.aggregates();
    this.physical();
    if (this.fortigate) this.managedLayer3();
    else this.layer3();
    this.vlans();
    this.pair();
    if (this.fortigate) this.fortilink(this.fortigate);
    else if (this.meraki) this.merakiRoutes();
    else this.routes();
    if (this.meraki) this.networkRules();
    this.leftovers();
    this.next.vrfs = [...this.vrfs];
    if (this.fortiswitch && !this.fortigate) this.fortiswitchLimits();
    const calls = this.meraki ? merakiCalls(this.next) : undefined;
    return {
      sources: this.sources.map((s) => ({
        key: s.key,
        hostname: s.model.hostname ?? s.key,
        os: s.model.os,
        ...(s.model.model ? { model: s.model.model } : {}),
      })),
      target: this.next.target,
      issues: this.issues,
      ports: this.ports,
      choices: this.choices,
      ...(this.cabling ? { cabling: this.cabling } : {}),
      config: calls
        ? writeMeraki(this.next, calls)
        : this.os === 'ios-xe'
          ? writeIosxe(this.next)
          : this.fortigate
            ? writeFortilink(this.next)
            : this.fortiswitch
              ? writeFortiswitch(this.next)
              : writeAoscx(this.next),
      ...(calls ? { calls } : {}),
      items: this.items,
      next: this.next,
    };
  }

  // ---- names on the new switch --------------------------------------------------------

  private readonly lagName = (id: number) => `${LAG_NAME[this.os]}${id}`;
  private readonly sviName = (vlan: number) =>
    this.os === 'aos-cx' || this.fortiswitch ? `vlan${vlan}` : `Vlan${vlan}`;
  private readonly loopbackName = (n: number) =>
    this.os === 'ios-xe' ? `Loopback${n}` : `loopback${n}`;

  private vrf(name: string | undefined): string | undefined {
    if (!name || name === 'default' || name === 'global') return undefined;
    const vrf = MANAGEMENT_VRFS.test(name) ? MANAGEMENT_VRF[this.os] : cleanName(name, 32);
    this.vrfs.add(vrf);
    return vrf;
  }

  private context(s: SwitchSource): LogicalContext | undefined {
    return s.model.contexts[0];
  }

  private description(text: string | undefined, reasons: ReasonInput[]): { description?: string } {
    if (!text) return {};
    const max = DESCRIPTION_LIMIT[this.os];
    if (text.length > max) reasons.push('description-cut');
    return { description: text.slice(0, max).trim() };
  }

  private mtu(value: number | undefined, reasons: ReasonInput[]): { mtu?: number } {
    if (!value || value === 1500) return {};
    // One for the network, and larger than any of these from the start.
    if (this.meraki) {
      if (!reasons.includes('mtu-network')) reasons.push('mtu-network');
      return {};
    }
    // Not among the settings of a managed port: it takes a custom command.
    if (this.fortigate) {
      if (!reasons.some((r) => typeof r !== 'string' && r.code === 'mtu-managed'))
        reasons.push({ code: 'mtu-managed', names: [String(value)] });
      return {};
    }
    // Written once for the switch, on the series that have one size for every port.
    if (this.fortiswitch && fortiswitchSeries(this.next.target.members[0]!.model).oneFrameSize)
      reasons.push('mtu-switch');
    if (value > MAX_MTU)
      reasons.push({ code: 'mtu-capped', names: [String(value), String(MAX_MTU)] });
    return { mtu: Math.min(value, MAX_MTU) };
  }

  // ---- access lists ---------------------------------------------------------------------

  private readBindings() {
    for (const s of this.sources)
      for (const acl of this.context(s)?.acls ?? [])
        for (const b of acl.bindings)
          if (b.kind === 'interface') {
            const at = portId(s.key, b.interface);
            const own = this.bound.get(at) ?? {};
            own[b.direction] ??= acl.name;
            this.bound.set(at, own);
          }
  }

  private objects() {
    // Those of a FortiGate become policies, once its VLANs have a name.
    if (this.meraki || this.fortigate) return;
    if (this.fortiswitch) {
      this.portRules();
      return;
    }
    const taken = new Map<string, string>();
    /** The name on the new switch: another list or group with it gets a number. */
    const place = (name: string, body: string): { name: string; found: boolean } => {
      let own = name;
      for (let n = 2; taken.has(own) && taken.get(own) !== body; n++) own = `${name}-${n}`;
      const found = taken.has(own);
      taken.set(own, body);
      return { name: own, found };
    };
    for (const s of this.sources) {
      const ctx = this.context(s);
      if (!ctx) continue;
      const groups = new Map<string, string>();
      for (const g of ctx.objectGroups) {
        if (g.type === 'service') {
          // Its ports are written in the entries that use it.
          this.add('object-group', s.key, g.name, undefined, ['group-inline'], g.src);
          continue;
        }
        const entries = groupEntries(g, ctx.objectGroups);
        if (!entries || entries.length === 0) {
          this.add(
            'object-group',
            s.key,
            g.name,
            undefined,
            [entries ? 'empty' : 'group-type'],
            g.src,
          );
          continue;
        }
        const wanted = cleanName(g.name, 60);
        const { name, found } = place(wanted, JSON.stringify(entries));
        groups.set(g.name, name);
        if (!found) this.next.objectGroups.push({ name, entries });
        this.add(
          'object-group',
          s.key,
          g.name,
          name,
          [
            ...(name !== g.name ? [{ code: 'acl-name' as const, names: [name] }] : []),
            ...(found ? ['merged' as const] : []),
          ],
          g.src,
        );
      }
      for (const acl of ctx.acls) {
        if (acl.type !== 'standard' && acl.type !== 'extended') {
          this.add(
            'acl',
            s.key,
            acl.name,
            undefined,
            [{ code: 'acl-type', names: [acl.type] }],
            acl.src,
          );
          continue;
        }
        const reasons: ReasonInput[] = [];
        const { acl: body, lost } = convertAcl(acl, '', ctx.objectGroups, groups, this.os);
        const { name, found } = place(
          this.aclName(acl.name, body.standard),
          `${body.standard}${JSON.stringify(body.entries)}`,
        );
        this.acls.set(portId(s.key, acl.name), name);
        if (!found) this.next.acls.push({ ...body, name });
        else reasons.push('merged');
        if (name !== acl.name) reasons.push({ code: 'acl-name', names: [name] });
        if (lost.length > 0) reasons.push({ code: 'acl-entry', names: lost });
        if (acl.implicit === 'permit') reasons.push('acl-permit');
        if (acl.type === 'standard' && !body.standard) reasons.push('acl-extended');
        const lines = acl.bindings.filter((b) => b.kind === 'line');
        if (lines.length > 0) {
          if (this.os === 'ios-xe') this.next.lineAcl ??= name;
          // On a CX the list of the control plane is for every protocol, routing included.
          if (this.os !== 'ios-xe' || this.next.lineAcl !== name)
            reasons.push({ code: 'acl-line', names: [...new Set(lines.map((b) => b.line))] });
        }
        const elsewhere = [
          ...new Set(
            acl.bindings.flatMap((b) =>
              b.kind === 'interface' || b.kind === 'line' ? [] : [b.kind],
            ),
          ),
        ];
        if (elsewhere.length > 0) reasons.push({ code: 'acl-binding', names: elsewhere });
        this.add('acl', s.key, acl.name, name, reasons, acl.src);
      }
    }
  }

  /**
   * The rules of a FortiSwitch are of its ports, let through what they do not name, and go by
   * groups: a list is not carried line by line, and says it.
   */
  private portRules() {
    for (const s of this.sources) {
      for (const g of this.context(s)?.objectGroups ?? [])
        this.add('object-group', s.key, g.name, undefined, ['acl-ports'], g.src);
      for (const a of this.context(s)?.acls ?? [])
        this.add(
          'acl',
          s.key,
          a.name,
          undefined,
          [a.bindings.length > 0 ? 'acl-ports' : 'acl-unbound'],
          a.src,
        );
    }
  }

  /** IOS: a number says the kind of the list, and a name does not start with one. */
  private aclName(name: string, standard: boolean): string {
    const clean = cleanName(name, 60) || 'ACL';
    if (!/^\d/.test(clean)) return clean;
    const n = /^\d+$/.test(clean) ? Number(clean) : -1;
    const own = standard
      ? (n >= 1 && n <= 99) || (n >= 1300 && n <= 1999)
      : (n >= 100 && n <= 199) || (n >= 2000 && n <= 2699);
    return this.os === 'ios-xe' && own ? clean : `ACL-${clean}`;
  }

  /** The lists of a port or of a VLAN interface, under their new names. */
  private aclsOf(
    device: string,
    names: readonly string[],
    reasons: ReasonInput[],
  ): { aclIn?: string; aclOut?: string } {
    const out: { aclIn?: string; aclOut?: string } = {};
    const lost: string[] = [];
    if (this.meraki || this.fortigate) {
      // The lists of the VLANs are in the list of the network; a port has none.
      const at = names.flatMap((n) => Object.values(this.bound.get(portId(device, n)) ?? {}));
      if (at.length > 0 && !names.some((n) => this.vlanOf(device, n)))
        reasons.push({ code: this.meraki ? 'acl-port' : 'acl-ports', names: [...new Set(at)] });
      return out;
    }
    for (const name of names) {
      const own = this.bound.get(portId(device, name));
      for (const [side, field] of [
        ['in', 'aclIn'],
        ['out', 'aclOut'],
      ] as const) {
        const acl = own?.[side];
        if (!acl) continue;
        const target = this.acls.get(portId(device, acl));
        if (target) out[field] ??= target;
        else lost.push(acl);
      }
    }
    if (lost.length > 0) reasons.push({ code: 'acl-binding', names: [...new Set(lost)] });
    return out;
  }

  // ---- ports --------------------------------------------------------------------------

  private readonly lagIds = new Map<string, number>();

  private place(device: string, port: string): string | undefined {
    const name = this.choices[portId(device, port)]?.port;
    if (!name || !this.next.target.ports.some((p) => p.name === name && !p.mgmt)) return undefined;
    return this.owner.get(name) === portId(device, port) ? name : undefined;
  }

  private aggregates() {
    for (const p of this.ports) {
      const name = this.choices[portId(p.device, p.port)]?.port;
      if (name && !this.owner.has(name)) this.owner.set(name, portId(p.device, p.port));
    }
    const limit = this.os === 'aos-cx' ? 256 : 128;
    const used = new Set<number>();
    const shared = new Map<string, NewLag>();
    const all = this.sources.flatMap((s) =>
      s.model.interfaces
        .filter((i) => i.kind === 'lag')
        .map((i) => ({ s, i, members: s.model.interfaces.filter((x) => x.lag?.group === i.name) })),
    );
    // The numbers the user knows first; the names of a FortiSwitch take what is left.
    const known = (i: Interface) => (STANDARD_LAG.test(i.name) ? numberOf(i.name) : 0);
    all.sort((a, b) => Number(known(a.i) === 0) - Number(known(b.i) === 0));
    // On a Meraki an aggregate has no number: the app counts them.
    const wanted = (i: Interface) => (this.meraki ? 0 : known(i));
    if (this.meraki) all.sort((a, b) => known(a.i) - known(b.i));
    const keyOf = (s: SwitchSource, i: Interface) =>
      this.peers.has(s.key) && i.trunkRole === 'mclag'
        ? `pair|${i.mclag?.id ?? i.name}`
        : undefined;
    const size = new Map<string, number>();
    for (const { s, i, members } of all) {
      const key = keyOf(s, i) ?? portId(s.key, i.name);
      const placed = members.filter((m) => this.place(s.key, m.name)).length;
      size.set(key, (size.get(key) ?? 0) + placed);
    }
    for (const { s, i, members } of all) {
      const placed = members.flatMap((m) => this.place(s.key, m.name) ?? []);
      const merged = this.peers.has(s.key);
      const key = keyOf(s, i);
      if (placed.length === 0) {
        const inside =
          members.length > 0 &&
          members.every((m) =>
            this.ports.some((p) => p.device === s.key && p.port === m.name && p.internal),
          );
        this.add('lag', s.key, i.name, undefined, [inside ? 'internal' : 'no-members'], i.src);
        continue;
      }
      // The link to the FortiGate: it makes this trunk by itself.
      if (
        this.fortigate &&
        (i.trunkRole === 'fortilink' || members.every((m) => this.uplink(s.key, m.name)))
      ) {
        for (const m of members) this.cabled.add(portId(s.key, m.name));
        this.add('lag', s.key, i.name, 'FortiLink', ['fortilink-cable'], i.src);
        continue;
      }
      const reasons: ReasonInput[] = [];
      if (placed.length < members.length)
        reasons.push({
          code: 'lag-partial',
          names: members.filter((m) => !this.place(s.key, m.name)).map((m) => m.name),
        });
      if (this.meraki && size.get(key ?? portId(s.key, i.name)) === 1) {
        this.add('lag', s.key, i.name, undefined, ['lag-single'], i.src);
        continue;
      }
      const modes = members.map((m) => lagMode(m.lag?.mode));
      if (this.meraki && modes.some((m) => m !== 'active')) reasons.push('lag-lacp');
      if (members.some((m) => /desirable|auto/.test(m.lag?.mode ?? ''))) reasons.push('pagp');
      const together = key ? shared.get(key) : undefined;
      if (together) {
        this.join(together, placed, reasons);
        // The two halves should be the same, and sometimes they are not: the first one stays.
        const { l2 } = this.portOf(s, i, together.name, [], reasons);
        if (JSON.stringify(vlansOf(l2)) !== JSON.stringify(vlansOf(together.l2)))
          reasons.push('lag-differs');
        if (!i.mtu) this.mtu(members[0]?.mtu, reasons);
        this.names.set(portId(s.key, i.name), together.name);
        this.lagIds.set(portId(s.key, i.name), together.id);
        reasons.push({ code: 'merged', names: [together.name] });
        this.add('lag', s.key, i.name, together.name, reasons, i.src);
        continue;
      }
      let id = wanted(i);
      if (id < 1 || id > limit || used.has(id)) {
        id = 1;
        while (used.has(id) || all.some((x) => wanted(x.i) === id)) id++;
      }
      used.add(id);
      if (wanted(i) && wanted(i) !== id) reasons.push({ code: 'renumbered', names: [String(id)] });
      const mclag = i.trunkRole === 'mclag' && !merged;
      if (mclag && !this.vsx) reasons.push('mclag-lost');
      if (mclag && this.vsx && String(id) !== i.mclag?.id)
        reasons.push({ code: 'mclag-number', names: [String(id)] });
      if (i.trunkRole === 'fortilink') reasons.push('fortilink');
      if (this.fortiswitch && i.shutdown) reasons.push('lag-off');
      const own = {
        ...i,
        // What some systems write only on the members.
        stp: i.stp ?? members[0]?.stp,
        mtu: i.mtu ?? members[0]?.mtu,
      } as Interface;
      const lag: NewLag = {
        ...this.portOf(s, own, this.lagName(id), [i.name, ...members.map((m) => m.name)], reasons),
        id,
        mode: this.meraki
          ? 'active'
          : (modes.find((m) => m === 'on') ?? modes.find((m) => m === 'active') ?? 'passive'),
        ...(mclag && this.vsx ? { multiChassis: true } : {}),
        members: [],
      };
      this.join(lag, placed, reasons);
      if (!lag.description && !STANDARD_LAG.test(i.name)) lag.description = i.name;
      if (key) shared.set(key, lag);
      this.next.lags.push(lag);
      this.names.set(portId(s.key, i.name), lag.name);
      this.lagIds.set(portId(s.key, i.name), id);
      this.add('lag', s.key, i.name, lag.name, reasons, i.src);
    }
    this.next.lags.sort((a, b) => a.id - b.id);
  }

  /** The ports whose cable goes to the FortiGate: no command is for them (#137). */
  private readonly cabled = new Set<string>();

  private uplink(device: string, port: string): boolean {
    return !!this.fortigate && !!this.input.uplinks?.includes(portId(device, port));
  }

  /** The ports in an aggregate: a Meraki takes eight of them, and the others stay alone. */
  private join(lag: NewLag, ports: readonly string[], reasons: ReasonInput[]) {
    const room = this.meraki ? MERAKI_LAG_PORTS - lag.members.length : ports.length;
    lag.members.push(...ports.slice(0, room));
    if (ports.length > room) reasons.push({ code: 'lag-limit', names: ports.slice(room) });
  }

  /** What a port and an aggregate have in common. */
  private portOf(
    s: SwitchSource,
    i: Interface,
    name: string,
    bindings: readonly string[],
    reasons: ReasonInput[],
  ): NewInterface {
    const vlans = this.layer2(s, i, reasons);
    const routed = switchportOf(s.model, i)?.switchport?.mode === 'routed';
    const addressed = i.ipv4.length > 0 || !!i.dhcpClient;
    // A port of a Meraki has no address, and few FortiSwitches have one that does: without VLANs
    // either, nothing has to pass.
    const switched = this.meraki || this.fortiswitch;
    const closed = switched && !vlans;
    if (closed) reasons.push(addressed ? 'routed-port' : 'port-empty');
    const l3 = routed && !switched ? this.address(s, i, reasons) : undefined;
    return {
      name,
      ...this.description(i.description, reasons),
      shutdown: i.shutdown || closed,
      ...(vlans ? { l2: vlans } : {}),
      ...(l3 ? { l3 } : {}),
      ...this.mtu(i.mtu, reasons),
      ...this.aclsOf(s.key, bindings, reasons),
      ...(i.stp?.portfast ? { edge: true } : {}),
      ...(i.stp?.bpduguard ? { bpduguard: true } : {}),
    };
  }

  private layer2(s: SwitchSource, i: Interface, reasons: ReasonInput[]): NewLayer2 | undefined {
    const own = layer2(s.model, i);
    if (!own) return undefined;
    // A port nobody touched is born so: there is nothing to check.
    if (own.dynamic && !i.shutdown && (i.description || own.untagged !== 1))
      reasons.push('dynamic-mode');
    if (own.others.length > 0)
      reasons.push({ code: 'multi-untagged', names: own.others.map(String) });
    const native = this.os === 'ios-xe' || this.fortiswitch;
    if (own.untagged === undefined && vlanSetHas(own.tagged, 1) && native)
      reasons.push('native-tagged');
    const access = isAccess(s.model, i, own);
    const voice = typeof access === 'number' ? access : undefined;
    const wasAccess = switchportOf(s.model, i)?.switchport?.mode !== 'trunk';
    const trunks = this.os === 'aos-cx' || this.fortiswitch;
    if (voice !== undefined && trunks && wasAccess) reasons.push('voice-tagged');
    if (voice !== undefined && !trunks && !wasAccess) reasons.push('voice-access');
    return {
      access: access !== false,
      ...(own.untagged !== undefined ? { untagged: own.untagged } : {}),
      ...(own.blocked ? { blocked: true } : {}),
      tagged: own.tagged,
      ...(voice !== undefined ? { voice } : {}),
      ...(i.switchport?.nonegotiate ? { nonegotiate: true } : {}),
    };
  }

  private physical() {
    const targets = new Map(this.next.target.ports.map((p) => [p.name, p]));
    for (const p of this.ports) {
      const s = this.sources.find((x) => x.key === p.device)!;
      const i = s.model.interfaces.find((x) => x.name === p.port)!;
      const choice = this.choices[portId(p.device, p.port)] ?? {};
      const target = this.place(p.device, p.port);
      if (!target) {
        const chosen = this.input.plan.ports[p.device]?.[p.port];
        const reason: ReasonInput = choice.skip
          ? chosen?.skip
            ? 'user'
            : p.internal
              ? 'internal'
              : 'unused'
          : choice.port && this.owner.has(choice.port) && targets.has(choice.port)
            ? { code: 'port-twice', names: [choice.port] }
            : 'no-port';
        this.add('port', p.device, p.port, undefined, [reason], i.src);
        continue;
      }
      const hardware = targets.get(target)!;
      const reasons: ReasonInput[] = [];
      if (this.uplink(p.device, p.port) || this.cabled.has(portId(p.device, p.port))) {
        if (p.medium && p.medium !== hardware.medium)
          reasons.push({ code: 'medium', names: [p.medium, hardware.medium] });
        this.add('port', p.device, p.port, target, ['fortilink-cable', ...reasons], i.src);
        continue;
      }
      const ownLag = i.lag && this.lagIds.get(portId(p.device, i.lag.group));
      const lagId = this.next.lags.some((l) => l.id === ownLag && l.members.includes(target))
        ? ownLag
        : undefined;
      // A member says nothing by itself, unless its aggregate is not there (Meraki).
      const inLag = !!i.lag && (ownLag !== undefined || !this.meraki);
      const lag = i.lag && s.model.interfaces.find((x) => x.name === i.lag!.group);
      const alone = { ...i, mtu: i.mtu ?? lag?.mtu, stp: i.stp ?? lag?.stp } as Interface;
      const base = inLag
        ? this.portOf(s, i, target, [], [])
        : this.portOf(s, alone, target, [i.name], reasons);
      if (i.lag) this.description(i.description, reasons);
      if (p.medium && p.medium !== hardware.medium)
        reasons.push({ code: 'medium', names: [p.medium, hardware.medium] });
      if (p.poe && !hardware.poe && !p.uplink) reasons.push('poe-lost');
      const [from, to] = [speedClass(p.port), speedClass(target)];
      if (from > 0 && to > 0 && to < from)
        reasons.push({ code: 'slower', names: [p.port, target] });
      const speed = fixedSpeed(i.speed);
      if (speed) reasons.push({ code: this.meraki ? 'speed-auto' : 'speed', names: [i.speed!] });
      const port: NewPort = {
        ...base,
        ...(i.lag && lagId !== undefined ? { lag: { id: lagId, mode: this.lagMode(lagId) } } : {}),
        ...(i.poe?.mode === 'never' && hardware.poe ? { poeOff: true } : {}),
        ...(speed && !this.meraki ? { speed } : {}),
        ...(!this.meraki && i.duplex && /^(full|half)$/.test(i.duplex) ? { duplex: i.duplex } : {}),
        ...(i.discovery ? { discovery: { ...i.discovery } } : {}),
      };
      if (!i.lag) this.security(i, port, reasons);
      if (this.meraki && port.edge && port.l2?.access && !i.lag) reasons.push('edge-auto');
      this.next.ports.push(port);
      this.names.set(portId(p.device, p.port), target);
      if (i.fex !== undefined) reasons.push('internal');
      this.add('port', p.device, p.port, target, reasons, i.src);
    }
    const order = new Map(this.next.target.ports.map((p, n) => [p.name, n]));
    this.next.ports.sort((a, b) => order.get(a.name)! - order.get(b.name)!);
  }

  private lagMode = (id: number) => this.next.lags.find((l) => l.id === id)?.mode ?? 'active';

  private security(i: Interface, port: NewPort, reasons: ReasonInput[]) {
    if (i.dot1x?.dot1x || i.dot1x?.mab) {
      port.dot1x = { dot1x: i.dot1x.dot1x, mab: i.dot1x.mab };
      if (i.dot1x.roles?.length)
        reasons.push({
          code: 'dot1x-roles',
          names: i.dot1x.roles.map((r) => `${r.role}${r.vlan ? ` (VLAN ${r.vlan})` : ''}`),
        });
    }
    const ps = i.portSecurity;
    if (ps?.enabled)
      port.security = {
        ...(ps.maximum !== undefined ? { maximum: ps.maximum } : {}),
        sticky: ps.sticky,
        macs: ps.macs.map((m) => ({ ...m })),
      };
    if (this.fortiswitch && port.security) reasons.push('mac-limit');
    if (!this.meraki) return;
    const lost: string[] = [];
    // One protection for a port, and only where there is one VLAN.
    const access = port.l2?.access ?? true;
    if (port.security && (!access || port.dot1x)) {
      lost.push('port security');
      delete port.security;
    }
    if (port.dot1x && !access) {
      lost.unshift('802.1X');
      delete port.dot1x;
    }
    if (lost.length > 0) reasons.push({ code: 'security-lost', names: lost });
    if (port.dot1x) reasons.push('dot1x-policy');
    if (port.security) {
      const { macs, maximum } = port.security;
      // A list of addresses is for those that are all written; the others are learned.
      port.security.sticky =
        port.security.sticky || macs.length === 0 || (maximum ?? 0) > macs.length;
      reasons.push('security-list');
    }
  }

  // ---- addresses ------------------------------------------------------------------------

  private address(s: SwitchSource, i: Interface, reasons: ReasonInput[]): NewLayer3 {
    const vrf = this.vrf(i.vrf);
    const ospf = this.context(s)
      ?.routing.ospf.map((o) => ({ o, at: o.interfaces.find((x) => x.name === i.name) }))
      .find((x) => x.at);
    const virtual = i.virtualIps ?? [];
    let addresses: NewLayer3['addresses'] = i.ipv4.map((a) => ({ ...a }));
    let gateways: NewGateway[] = [];
    if (virtual.length > 0 && (this.peers.has(s.key) || this.fortigate)) {
      // One switch where there were two, or the FortiGate: the address of the gateway is its own.
      const prefix = i.ipv4[0]?.prefix ?? 24;
      const ips = [...virtual].sort((a, b) => Number(!!a.secondary) - Number(!!b.secondary));
      addresses = ips.map((v, n) => ({ ip: v.ip, prefix, ...(n > 0 ? { secondary: true } : {}) }));
      reasons.push({
        code: 'gateway-single',
        names: [...ips.map((v) => v.ip), ...i.ipv4.map((a) => a.ip)],
      });
    } else if (this.meraki && virtual.length > 0) {
      // The two switches of a warm spare have one address, answered by the one that is on.
      const prefix = i.ipv4[0]?.prefix ?? 24;
      const ip = (virtual.find((v) => !v.secondary) ?? virtual[0]!).ip;
      addresses = [{ ip, prefix }];
      reasons.push({
        code: 'gateway-warm-spare',
        names: [ip, ...i.ipv4.map((a) => a.ip).filter((a) => a !== ip)],
      });
    } else gateways = virtual.map((v) => this.gateway(s, i, v, reasons));
    if (this.fortiswitch && gateways.length > 0) gateways = this.groups(gateways, reasons);
    if (this.meraki && addresses.length > 1) {
      const [first, ...others] = [...addresses].sort(
        (a, b) => Number(!!a.secondary) - Number(!!b.secondary),
      );
      addresses = [{ ip: first!.ip, prefix: first!.prefix }];
      reasons.push({ code: 'secondary-lost', names: others.map(formatPrefix) });
    }
    return {
      ...(vrf ? { vrf } : {}),
      addresses,
      ...(i.dhcpClient ? { dhcp: true } : {}),
      gateways,
      helpers: [...(i.helperAddresses ?? [])],
      ...(ospf?.at?.area !== undefined && !this.fortiswitch
        ? {
            ospf: {
              process: this.process(ospf.o.process),
              area: this.area(ospf.at.area),
              ...(ospf.at.cost !== undefined ? { cost: ospf.at.cost } : {}),
              passive: ospf.at.passive && i.kind !== 'loopback',
            },
          }
        : {}),
    };
  }

  /** A VRRP group of a FortiSwitch has one address, and the series 100 has no VRRP at all. */
  private groups(gateways: NewGateway[], reasons: ReasonInput[]): NewGateway[] {
    const ips = gateways.map((g) => g.ip);
    if (fortiswitchSeries(this.next.target.members[0]!.model).softwareRouting) {
      reasons.push({ code: 'no-vrrp', names: ips });
      return [];
    }
    const own = [...gateways]
      .sort((a, b) => Number(!!a.secondary) - Number(!!b.secondary))
      .filter((g, n, all) => all.findIndex((x) => x.group === g.group) === n);
    const lost = gateways.filter((g) => !own.includes(g));
    if (lost.length > 0) reasons.push({ code: 'gateway-group', names: lost.map((g) => g.ip) });
    return own;
  }

  /** "0.0.0.10" is 10 on a Meraki. */
  private area(id: string): string {
    return this.meraki ? String(ipToInt(id) ?? id) : id;
  }

  private process(name: string | undefined): string {
    if (this.meraki) return '1';
    const n = Number(name);
    return Number.isInteger(n) && n >= 1 && n <= 63 ? String(n) : '1';
  }

  private gateway(s: SwitchSource, i: Interface, v: VirtualIp, reasons: ReasonInput[]): NewGateway {
    const say = (code: SwitchReasonCode, group?: number) => {
      if (!reasons.some((r) => typeof r !== 'string' && r.code === code))
        reasons.push({ code, names: [v.ip, ...(group !== undefined ? [String(group)] : [])] });
    };
    if (this.vsx && (s.model.pair || v.protocol === 'active-gateway')) {
      if (v.protocol !== 'active-gateway') say('gateway-active');
      return {
        protocol: 'active-gateway',
        ip: v.ip,
        mac: v.mac ?? GATEWAY_MAC,
        ...(v.secondary ? { secondary: true } : {}),
      };
    }
    const rest = {
      ip: v.ip,
      ...(v.secondary ? { secondary: true } : {}),
      ...(v.priority !== undefined ? { priority: Math.min(v.priority, 254) } : {}),
      ...(v.preempt ? { preempt: true } : {}),
    };
    if (this.os === 'ios-xe') {
      if (v.protocol === 'vrrp') return { protocol: 'vrrp', group: v.group ?? 1, ...rest };
      const group = v.group ?? i.vlanId ?? 1;
      if (v.protocol === 'active-gateway') say('gateway-hsrp', group);
      return { protocol: 'hsrp', group, ...rest };
    }
    const wanted = v.group ?? i.vlanId ?? 1;
    const group = wanted >= 1 && wanted <= 255 ? wanted : (wanted % 255) + 1;
    if (v.protocol !== 'vrrp') say('gateway-vrrp', group);
    return { protocol: 'vrrp', group, ...rest };
  }

  private layer3() {
    const svis = new Map<number, { device: string; virtual: string[]; name: string }>();
    const loopbacks = new Set<number>();
    const mgmt = this.next.target.ports.find((p) => p.mgmt);
    const management = this.sources.flatMap((s) =>
      s.model.interfaces.filter((i) => i.kind === 'management').map((i) => ({ s, i })),
    );
    // The address of the first switch that has one.
    const chosen =
      management.find(({ i }) => !i.shutdown && i.ipv4.length > 0) ??
      management.find(({ i }) => i.dhcpClient) ??
      management[0];
    for (const s of this.sources) {
      for (const i of s.model.interfaces) {
        const reasons: ReasonInput[] = [];
        if (i.kind === 'svi' && i.vlanId !== undefined) {
          const vlan = i.vlanId;
          if (this.noVrf && (i.ipv4.length > 0 || i.dhcpClient)) {
            const vrf = this.lostVrf(i.vrf);
            if (vrf || (this.meraki && i.shutdown)) {
              this.add(
                'svi',
                s.key,
                i.name,
                undefined,
                [vrf ? { code: 'no-vrf', names: [i.vrf!] } : 'svi-off'],
                i.src,
              );
              continue;
            }
          }
          if (i.ipv4.length === 0 && !i.dhcpClient) {
            // A name for the VLAN, or an access list on its traffic.
            const lists = this.aclsOf(s.key, [i.name], reasons);
            if (lists.aclIn || lists.aclOut)
              this.vlanAcls.push({ vlan, device: s.key, name: i.name, src: i.src, ...lists });
            else this.add('svi', s.key, i.name, undefined, ['empty'], i.src);
            continue;
          }
          const there = svis.get(vlan);
          const virtual = (i.virtualIps ?? []).map((v) => v.ip);
          if (there) {
            const same = virtual.length > 0 && virtual.every((ip) => there.virtual.includes(ip));
            this.add(
              'svi',
              s.key,
              i.name,
              there.name,
              [
                same && this.peers.get(s.key) === there.device
                  ? 'pair-merged'
                  : { code: 'address-merged', names: i.ipv4.map((a) => `${a.ip}/${a.prefix}`) },
              ],
              i.src,
            );
            continue;
          }
          const name = this.sviName(vlan);
          svis.set(vlan, { device: s.key, virtual, name });
          this.names.set(portId(s.key, i.name), name);
          this.next.svis.push({
            vlan,
            name,
            ...this.description(i.description, reasons),
            shutdown: i.shutdown,
            l3: this.address(s, i, reasons),
            ...this.mtu(i.mtu, reasons),
            ...this.aclsOf(s.key, [i.name], reasons),
          });
          if (i.policyRouteMap) reasons.push({ code: 'acl-binding', names: [i.policyRouteMap] });
          this.add('svi', s.key, i.name, name, reasons, i.src);
        } else if (i.kind === 'loopback') {
          if (i.ipv4.length === 0) {
            this.add('loopback', s.key, i.name, undefined, ['empty'], i.src);
            continue;
          }
          if (this.meraki || (this.noVrf && this.lostVrf(i.vrf))) {
            this.add(
              'loopback',
              s.key,
              i.name,
              undefined,
              [this.meraki ? 'no-loopback' : { code: 'no-vrf', names: [i.vrf!] }],
              i.src,
            );
            continue;
          }
          let n = numberOf(i.name);
          while (loopbacks.has(n)) n++;
          loopbacks.add(n);
          const name = this.loopbackName(n);
          if (n !== numberOf(i.name)) reasons.push({ code: 'renumbered', names: [String(n)] });
          this.names.set(portId(s.key, i.name), name);
          this.next.loopbacks.push({
            name,
            ...this.description(i.description, reasons),
            shutdown: i.shutdown,
            l3: this.address(s, i, reasons),
          });
          this.add('loopback', s.key, i.name, name, reasons, i.src);
        } else if (i.kind === 'management') {
          const configured = !i.shutdown && (i.ipv4.length > 0 || i.dhcpClient);
          if (chosen?.i !== i) {
            this.add(
              'management',
              s.key,
              i.name,
              configured ? mgmt?.name : undefined,
              [
                configured
                  ? { code: 'address-merged', names: i.ipv4.map((a) => `${a.ip}/${a.prefix}`) }
                  : 'empty',
              ],
              i.src,
            );
            continue;
          }
          if (!mgmt) {
            this.add(
              'management',
              s.key,
              i.name,
              undefined,
              [configured ? (this.meraki ? 'cloud-management' : 'no-mgmt') : 'empty'],
              i.src,
            );
            continue;
          }
          const vrf = this.fortiswitch ? undefined : MANAGEMENT_VRF[this.os];
          if (vrf) this.vrfs.add(vrf);
          this.names.set(portId(s.key, i.name), mgmt.name);
          this.next.management = {
            name: mgmt.name,
            ...this.description(i.description, reasons),
            shutdown: i.shutdown,
            l3: {
              ...(vrf ? { vrf } : {}),
              addresses: i.shutdown ? [] : i.ipv4.slice(0, 1).map((a) => ({ ...a })),
              ...(i.dhcpClient && !i.shutdown ? { dhcp: true } : {}),
              gateways: [],
              helpers: [],
            },
          };
          this.add('management', s.key, i.name, mgmt.name, reasons, i.src);
        } else if (i.kind === 'tunnel' || i.kind === 'subinterface') {
          this.add('routing', s.key, i.name, undefined, [i.kind], i.src);
        } else if (i.kind !== 'physical' && i.kind !== 'lag') {
          if (i.src.length > 0 && !/^null\s*0$/i.test(i.name))
            this.add('other', s.key, i.name, undefined, ['interface-other'], i.src);
        }
      }
    }
    this.next.svis.sort((a, b) => a.vlan - b.vlan);
  }

  // ---- a FortiSwitch managed by a FortiGate (#137) ------------------------------------------

  /** A switch that is the gateway of its VLANs; the address of any other is only to manage it. */
  private isGateway(s: SwitchSource): boolean {
    const svis = s.model.interfaces.filter(
      (i) => i.kind === 'svi' && !i.shutdown && (i.ipv4.length > 0 || i.dhcpClient),
    );
    const routing = this.context(s)?.routing;
    return (
      svis.length > 1 ||
      svis.some((i) => i.helperAddresses?.length || i.virtualIps?.length) ||
      !!routing?.bgp ||
      !!routing?.ospf.length ||
      !!routing?.statics.some(
        (r) => r.enabled && r.dst.prefix > 0 && !MANAGEMENT_VRFS.test(r.vrf ?? ''),
      )
    );
  }

  /** The addresses of the VLANs: on the FortiGate if the user wants them there, or left. */
  private managedLayer3() {
    const fgt = this.fortigate!;
    const svis = new Map<number, { device: string; virtual: string[] }>();
    const left: number[] = [];
    for (const s of this.sources) {
      const gateway = this.isGateway(s);
      for (const i of s.model.interfaces) {
        const reasons: ReasonInput[] = [];
        const say = (kind: SwitchItemKind, reason: ReasonInput) =>
          this.add(kind, s.key, i.name, undefined, [...reasons, reason], i.src);
        if (i.kind === 'management') {
          say('management', i.ipv4.length > 0 || i.dhcpClient ? 'managed-address' : 'empty');
        } else if (i.kind === 'loopback') {
          say(
            'loopback',
            i.ipv4.length === 0 ? 'empty' : this.moves ? 'fortigate-routing' : 'gateway-stays',
          );
        } else if (i.kind === 'tunnel' || i.kind === 'subinterface') {
          say('routing', this.moves ? i.kind : 'gateway-stays');
        } else if (i.kind === 'svi' && i.vlanId !== undefined) {
          const vlan = i.vlanId;
          const vrf = this.lostVrf(i.vrf);
          const there = svis.get(vlan);
          if (i.ipv4.length === 0 && !i.dhcpClient) say('svi', 'empty');
          else if (!gateway) say('svi', 'managed-address');
          else if (!this.moves) {
            say('svi', 'gateway-stays');
            if (!i.shutdown) left.push(vlan);
          } else if (i.shutdown) say('svi', 'svi-off');
          else if (vrf) say('svi', { code: 'no-vrf', names: [i.vrf!] });
          else if (i.ipv4.length === 0) say('svi', 'svi-dhcp');
          else if (there) {
            const virtual = (i.virtualIps ?? []).map((v) => v.ip);
            const same = virtual.length > 0 && virtual.every((ip) => there.virtual.includes(ip));
            say(
              'svi',
              same && this.peers.get(s.key) === there.device
                ? 'pair-merged'
                : { code: 'address-merged', names: i.ipv4.map(formatPrefix) },
            );
          } else {
            const l3 = this.address(s, i, reasons);
            const own = fgt.vlan(vlan);
            const taken = own?.ipv4[0];
            const other = l3.addresses
              .map((a) => ({ a, at: fgt.connected(networkOf(a), vlan) }))
              .find((x) => x.at);
            if (taken) {
              if (l3.addresses.some((a) => a.ip === taken.ip)) say('svi', 'gateway-existing');
              else say('svi', { code: 'gateway-taken', names: [own.name, formatPrefix(taken)] });
              continue;
            }
            if (other) {
              say('svi', {
                code: 'subnet-fortigate',
                names: [formatPrefix(other.a), other.at!.name],
              });
              continue;
            }
            svis.set(vlan, { device: s.key, virtual: (i.virtualIps ?? []).map((v) => v.ip) });
            const name = this.sviName(vlan);
            this.names.set(portId(s.key, i.name), name);
            this.next.svis.push({
              vlan,
              name,
              ...this.description(i.description, reasons),
              shutdown: false,
              l3,
            });
            reasons.push({ code: 'gateway-moved', names: l3.addresses.map((a) => a.ip) });
            if (i.policyRouteMap) reasons.push({ code: 'acl-binding', names: [i.policyRouteMap] });
            this.add('svi', s.key, i.name, name, reasons, i.src);
          }
        } else if (i.kind !== 'physical' && i.kind !== 'lag' && i.kind !== 'svi') {
          if (i.src.length > 0 && !/^null\s*0$/i.test(i.name)) say('other', 'interface-other');
        }
      }
    }
    this.next.svis.sort((a, b) => a.vlan - b.vlan);
    if (left.length > 0)
      this.issues.push({
        code: 'gateways-left',
        names: [...new Set(left)].sort((a, b) => a - b).map(String),
      });
  }

  /** The names on the FortiGate, then what refers to them: ports, routes and policies. */
  private fortilink(fgt: KnownFortigate) {
    const { next } = this;
    const { target } = this.input.plan;
    const vlans = fgt.vlanNames(next.vlans);
    // Those it has already can pass on the ports too.
    const more = fgt.ids
      .filter((id) => !vlans.some((v) => v.id === id))
      .map((id): NewFortilinkVlan => ({ id, name: fgt.vlan(id)!.name, existing: true }));
    const all = [...vlans, ...more].sort((a, b) => a.id - b.id);
    const nameOf = new Map(all.map((v) => [v.id, v]));
    for (const item of this.items) {
      if (item.kind === 'vlan' && item.target) {
        const own = nameOf.get(Number(item.target))!;
        item.target = own.name;
        if (own.existing) this.more(item, { code: 'vlan-existing', names: [own.name] });
        else if (own.alias) this.more(item, { code: 'renamed', names: [own.name] });
      }
    }
    for (const i of next.svis) {
      const own = nameOf.get(i.vlan)!.name;
      for (const item of this.items)
        if (item.kind === 'svi' && item.target === i.name) item.target = own;
      i.name = own;
    }
    for (const p of [...next.ports, ...next.lags]) {
      const ids = p.l2 && !('lag' in p && p.lag) ? unlisted(p.l2, all) : [];
      if (ids.length > 0)
        for (const item of this.items)
          if ((item.kind === 'port' || item.kind === 'lag') && item.target === p.name)
            this.more(item, {
              code: 'vlan-unlisted',
              names: [formatVlanSet(vlanSetFrom(ids.map((id) => ({ from: id, to: id }))))],
            });
    }
    const serial = target.serial?.trim().toUpperCase();
    const objects = new PolicyObjects(fgt.context);
    next.fortilink = {
      name: fgt.name,
      vdom: fgt.vdom,
      ...((fgt.model?.contexts.length ?? 0) > 1 ? { multiVdom: true } : {}),
      ...(fgt.model?.hostname ? { hostname: fgt.model.hostname } : {}),
      ...(serial ? { serial } : {}),
      vlans: all,
      addresses: objects.addresses,
      addressGroups: objects.addressGroups,
      services: objects.services,
      policies: [],
    };
    this.managedSwitch(fgt, serial);
    const elsewhere = vlans.flatMap((v) => (v.id === 1 ? [] : (fgt.elsewhere(v.id) ?? [])));
    if (elsewhere.length > 0)
      this.issues.push({
        code: 'vlan-elsewhere',
        names: elsewhere.map((i) => `${i.name}${i.parent ? ` (${i.parent})` : ''}`),
      });
    this.managedRoutes(fgt);
    this.managedRules(fgt, objects);
  }

  /** The name and the serial number, and what the FortiGate says about them. */
  private managedSwitch(fgt: KnownFortigate, serial: string | undefined) {
    const { target } = this.next;
    const say = (code: SwitchConversion['issues'][number]['code'], ...names: string[]) =>
      this.issues.push({ code, names });
    const release = fgt.model?.version ?? '';
    const [major = 0, minor = 0, patch = 0] = release.split('.').map(Number);
    const at = major * 10_000 + minor * 100 + patch;
    // 35 characters from 7.6.4, 16 before.
    const limit = at >= 70_604 ? 35 : 16;
    const name =
      target.hostname
        .trim()
        .replace(/[^A-Za-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, limit) || 'FortiSwitch';
    if (name !== target.hostname) say('name-cut', name);
    target.hostname = name;
    if (!fgt.model) {
      if (this.input.plan.target.fortigate)
        say('fortigate-missing', this.input.plan.target.fortigate);
      else say('no-fortigate');
    } else {
      const host = fgt.model.hostname ?? this.input.fortigate!.key;
      if (at > 0 && at < 70_400) say('fortigate-old', host, release);
      if (!fgt.ready) say('no-fortilink', host);
    }
    const switches = fgt.model?.managedSwitches ?? [];
    if (switches.some((s) => s.name.toLowerCase() === name.toLowerCase())) say('name-used', name);
    if (!serial) {
      say('no-serial');
      return;
    }
    if (!/^[A-Z0-9]{16}$/.test(serial)) say('serial-format', serial);
    const model = target.members[0]?.model ?? '';
    const own = /^S(\d{3}[A-Z])/.exec(serial)?.[1];
    const wanted = /^FS-(\d{3}[A-Z])/.exec(model)?.[1];
    if (own && wanted && own !== wanted) say('serial-model', serial, model);
    const there = switches.find((s) => s.serial.toUpperCase() === serial);
    if (there) say('serial-used', serial, there.name);
  }

  private managedRoutes(fgt: KnownFortigate) {
    const own = new Set(
      this.sources.flatMap((s) =>
        s.model.interfaces.flatMap((i) => [
          ...i.ipv4.map((a) => a.ip),
          ...(i.virtualIps ?? []).map((v) => v.ip),
        ]),
      ),
    );
    const known = fgt.context?.routing.statics ?? [];
    const behind = (ip: string) => {
      const n = ipToInt(ip) ?? -1;
      return (
        this.next.svis.find((i) => i.l3!.addresses.some((a) => prefixContains(a, n)))?.name ??
        fgt.model?.interfaces.find((i) => i.ipv4.some((a) => prefixContains(a, n)))?.name
      );
    };
    for (const s of this.sources) {
      const gateway = this.isGateway(s);
      const routing = this.context(s)?.routing;
      for (const r of routing?.statics ?? []) {
        if (!r.enabled) continue;
        const label = formatPrefix(r.dst);
        const say = (reasons: ReasonInput[], target?: string) =>
          this.add('route', s.key, label, target, reasons, r.src);
        if (!gateway || MANAGEMENT_VRFS.test(r.vrf ?? '')) say(['managed-address']);
        else if (!this.moves) say(['gateway-stays']);
        else if (this.lostVrf(r.vrf)) say([{ code: 'no-vrf', names: [r.vrf!] }]);
        else if (r.dst.prefix === 0) say(['route-default']);
        else if (r.gateway && fgt.has(r.gateway)) say(['route-fortigate']);
        else if (r.gateway && own.has(r.gateway)) say([{ code: 'route-peer', names: [r.gateway] }]);
        else if (!r.gateway && !r.blackhole)
          say([{ code: 'route-device', names: r.device ? [r.device] : [] }]);
        else {
          const device = r.gateway && behind(r.gateway);
          const same = (x: { gateway?: string; blackhole?: boolean }) =>
            x.gateway === r.gateway && !!x.blackhole === !!r.blackhole;
          const there = this.next.routes.filter(
            (x) => x.ip === r.dst.ip && x.prefix === r.dst.prefix,
          );
          if (r.gateway && !device) say([{ code: 'route-gateway', names: [r.gateway] }]);
          else if (there.some(same) || known.some((x) => formatPrefix(x.dst) === label && same(x)))
            say(['merged'], label);
          else {
            this.next.routes.push({
              ip: r.dst.ip,
              prefix: r.dst.prefix,
              ...(r.gateway ? { gateway: r.gateway } : {}),
              ...(device ? { device } : {}),
              ...(r.blackhole ? { blackhole: true } : {}),
              ...(r.distance !== undefined && r.distance !== 1 ? { distance: r.distance } : {}),
              ...(r.name ? { name: cleanName(r.name, 50) } : {}),
            });
            say([], label);
          }
        }
      }
      for (const o of routing?.ospf ?? [])
        this.add(
          'routing',
          s.key,
          `OSPF ${o.process ?? ''}`.trim(),
          undefined,
          [this.moves ? 'fortigate-routing' : 'gateway-stays'],
          o.src,
        );
    }
    // Without a word a route has a distance of 10 here, and it was 1: next to another one for the
    // same network it is written, or the backup one could win.
    for (const r of this.next.routes)
      if (
        r.distance === undefined &&
        [...this.next.routes, ...known.map((x) => ({ ...x.dst, gateway: x.gateway }))].some(
          (x) => x.ip === r.ip && x.prefix === r.prefix && x.gateway !== r.gateway,
        )
      )
        r.distance = 1;
    // What it sent to the old switch is now on its own interfaces.
    const back = known.filter((r) => r.enabled && r.gateway && own.has(r.gateway));
    if (this.moves && back.length > 0)
      this.issues.push({
        code: 'fortigate-routes',
        names: [...new Set(back.map((r) => formatPrefix(r.dst)))],
      });
  }

  /** The access lists of the VLANs that moved, as policies of the FortiGate: all off. */
  private managedRules(fgt: KnownFortigate, objects: PolicyObjects) {
    const { next } = this;
    const zones = fgt.context?.zones ?? [];
    // The FortiGate wants the zone of an interface that is in one.
    const zoned = (name: string) => zones.find((z) => z.interfaces.includes(name))?.name ?? name;
    const known = [
      ...next.svis.map((i) => ({ name: i.name, nets: i.l3!.addresses })),
      ...(fgt.model?.interfaces ?? []).map((i) => ({ name: i.name, nets: i.ipv4 })),
      ...next.routes.flatMap((r) => (r.device ? [{ name: r.device, nets: [r] }] : [])),
    ].flatMap(({ name, nets }) =>
      nets.map((n) => ({ name, net: networkOf({ ip: n.ip, prefix: n.prefix }) })),
    );
    known.sort((a, b) => b.net.prefix - a.net.prefix);
    const behind = (list: readonly { ip: string; prefix: number }[]) => {
      const names = new Set(
        list.map(
          (p) =>
            known.find(
              ({ net }) => net.prefix <= p.prefix && prefixContains(net, ipToInt(p.ip) ?? -1),
            )?.name,
        ),
      );
      const [only] = names;
      return names.size === 1 && only ? zoned(only) : 'any';
    };
    const listed = new Set<number>();
    const lostRules: NonNullable<NewSwitchConfig['lostRules']> = [];
    for (const s of this.sources) {
      const ctx = this.context(s);
      for (const acl of ctx?.acls ?? []) {
        const reasons: ReasonInput[] = [];
        const say = (code: SwitchReasonCode, names: Iterable<string>) => {
          const list = [...new Set(names)];
          if (list.length > 0) reasons.push({ code, names: list });
        };
        const ports: string[] = [];
        const other: string[] = [];
        const lost: string[] = [];
        let made = 0;
        let stateful = 0;
        let local = 0;
        let bound = false;
        const typed = acl.type === 'standard' || acl.type === 'extended';
        for (const b of acl.bindings) {
          if (b.kind !== 'interface') {
            // Who manages the switch goes through the FortiGate.
            if (!/^(line|snmp|management)$/.test(b.kind)) other.push(b.kind);
            continue;
          }
          bound = true;
          const vlan = this.vlanOf(s.key, b.interface);
          if (vlan === undefined) {
            ports.push(b.interface);
            continue;
          }
          const svi = next.svis.find((i) => i.vlan === vlan);
          if (!svi || !typed) continue;
          if (b.direction === 'in') listed.add(vlan);
          const out = aclPolicies(
            acl,
            ctx!.objectGroups,
            {
              interface: zoned(svi.name),
              networks: svi.l3!.addresses.map((a) => networkOf(a)),
              direction: b.direction,
            },
            behind,
            objects,
            { key: s.key, hostname: s.model.hostname ?? s.key },
          );
          next.fortilink!.policies.push(...out.policies);
          made += out.policies.length;
          stateful += out.stateful;
          local += out.local;
          for (const text of out.lost) {
            lost.push(text);
            lostRules.push({ vlan, text });
          }
        }
        if (made > 0) say('acl-policies', [String(made)]);
        if (stateful > 0) say('acl-stateful', [String(stateful)]);
        if (local > 0) say('acl-local', [String(local)]);
        if (made > 0 && acl.implicit === 'permit') reasons.push('acl-permit');
        say('acl-entry', lost);
        say('acl-ports', ports);
        if (this.moves) say('acl-binding', other);
        if (reasons.length === 0)
          reasons.push(
            bound && !this.moves
              ? 'gateway-stays'
              : bound && !typed
                ? { code: 'acl-type', names: [acl.type] }
                : bound
                  ? 'acl-gateway'
                  : acl.bindings.length === 0
                    ? 'acl-unbound'
                    : 'managed-address',
          );
        this.add(
          'acl',
          s.key,
          acl.name,
          made > 0 ? `${acl.name} (${made})` : undefined,
          reasons,
          acl.src,
        );
      }
      for (const g of ctx?.objectGroups ?? []) {
        const name = objects.group(s.key, g.name);
        const reason: ReasonInput[] = !this.moves
          ? ['gateway-stays']
          : !name
            ? ['group-inline']
            : name !== g.name
              ? [{ code: 'acl-name', names: [name] }]
              : [];
        this.add('object-group', s.key, g.name, name, reason, g.src);
      }
    }
    if (lostRules.length > 0) next.lostRules = lostRules;
    if (next.fortilink!.policies.length > 0)
      this.issues.push({ code: 'policies-off', names: [String(next.fortilink!.policies.length)] });
    // On the old switch everything passed from these: here nothing, until a policy says so.
    const open = next.svis.filter((i) => !listed.has(i.vlan)).map((i) => i.name);
    if (open.length > 0) this.issues.push({ code: 'open-vlans', names: open });
  }

  /** The VRF of an interface, when the new switch cannot keep it apart from the others. */
  private lostVrf(name: string | undefined): string | undefined {
    if (!name || name === 'default' || name === 'global') return undefined;
    return this.meraki || !MANAGEMENT_VRFS.test(name) ? name : undefined;
  }

  // ---- VLANs ------------------------------------------------------------------------------

  private readonly vlanAcls: {
    vlan: number;
    device: string;
    name: string;
    src: Src;
    aclIn?: string;
    aclOut?: string;
  }[] = [];

  private vlans() {
    const voice = new Set<number>();
    for (const s of this.sources) {
      for (const v of s.model.vlans) {
        if (v.voice) voice.add(v.id);
        const reasons: ReasonInput[] = [];
        const reserved = RESERVED_VLANS[this.os];
        if (reserved && v.id >= reserved.from && v.id <= reserved.to) {
          this.add('vlan', s.key, String(v.id), undefined, ['vlan-reserved'], v.src);
          continue;
        }
        const wanted = v.id === 1 && v.implicit ? '' : cleanName(v.name ?? '', 32);
        const there = this.next.vlans.find((x) => x.id === v.id);
        if (v.implicit && v.id !== 1) reasons.push('vlan-implicit');
        if (this.meraki && wanted) reasons.push('vlan-list');
        else if (wanted && wanted !== v.name && !this.fortigate)
          reasons.push({ code: 'renamed', names: [wanted] });
        if (there) {
          reasons.push('merged');
          if (
            !this.meraki &&
            wanted &&
            there.name &&
            wanted.toLowerCase() !== there.name.toLowerCase()
          )
            reasons.push({ code: 'vlan-name', names: [there.name, wanted] });
          if (wanted && !there.name) there.name = wanted;
        } else this.next.vlans.push({ id: v.id, ...(wanted ? { name: wanted } : {}) });
        // VLAN 1 is in every switch: it is in the list only when it has a name of its own.
        if (!(v.id === 1 && v.implicit))
          this.add('vlan', s.key, String(v.id), String(v.id), reasons, v.src);
      }
      this.boundVlans(s);
    }
    // What a port needs is there, even when no switch wrote it.
    const need = (id: number) => {
      if (!this.next.vlans.some((v) => v.id === id)) this.next.vlans.push({ id });
    };
    for (const p of [...this.next.ports, ...this.next.lags]) {
      if (!p.l2) continue;
      if (p.l2.untagged !== undefined) need(p.l2.untagged);
      if (p.l2.voice !== undefined) {
        need(p.l2.voice);
        voice.add(p.l2.voice);
      }
    }
    for (const i of this.next.svis) need(i.vlan);
    for (const v of this.next.vlans) if (voice.has(v.id)) v.voice = true;
    this.next.vlans.sort((a, b) => a.id - b.id);
    for (const own of this.vlanAcls) {
      const svi = this.next.svis.find((i) => i.vlan === own.vlan);
      const vlan = this.next.vlans.find((v) => v.id === own.vlan);
      const lists = {
        ...(own.aclIn ? { aclIn: own.aclIn } : {}),
        ...(own.aclOut ? { aclOut: own.aclOut } : {}),
      };
      if (svi) Object.assign(svi, { ...lists, ...svi });
      else if (this.os === 'aos-cx' && vlan) Object.assign(vlan, lists);
      const done = !!svi || (this.os === 'aos-cx' && !!vlan);
      this.add(
        'svi',
        own.device,
        own.name,
        done ? this.sviName(own.vlan) : undefined,
        done ? [] : [{ code: 'acl-binding', names: Object.values(lists) }],
        own.src,
      );
    }
  }

  /** The lists some systems put on a VLAN that has no interface of its own. */
  private boundVlans(s: SwitchSource) {
    for (const [at, own] of this.bound) {
      const name = at.startsWith(`${s.key}|`) ? at.slice(s.key.length + 1) : '';
      const vlan = /^vlan\s*(\d+)$/i.exec(name)?.[1];
      if (!vlan || s.model.interfaces.some((i) => i.name === name)) continue;
      const reasons: ReasonInput[] = [];
      const lists = this.aclsOf(s.key, [name], reasons);
      if (!lists.aclIn && !lists.aclOut) continue;
      const src = (this.context(s)?.acls ?? [])
        .filter((a) => a.name === own.in || a.name === own.out)
        .flatMap((a) =>
          a.bindings.flatMap((b) => (b.kind === 'interface' && b.interface === name ? b.src : [])),
        );
      this.vlanAcls.push({ vlan: Number(vlan), device: s.key, name, src, ...lists });
    }
  }

  // ---- the pair ---------------------------------------------------------------------------

  private pair() {
    for (const s of this.sources) {
      const pair = s.model.pair;
      const icl = s.model.interfaces.find((i) => i.trunkRole === 'icl');
      if (!pair && !icl) continue;
      const label = pair
        ? `${pair.kind === 'vpc' ? 'vPC' : 'VSX'} ${pair.domain}`.trim()
        : icl!.name;
      const src = pair?.src ?? icl!.src;
      if (this.peers.has(s.key)) {
        this.add('pair', s.key, label, undefined, ['pair-merged'], src);
        continue;
      }
      const link = pair?.peerLink ?? icl?.name;
      const peerLink = link && this.names.get(portId(s.key, link));
      if (!this.vsx || !peerLink || this.next.pair) {
        this.add('pair', s.key, label, undefined, ['pair-lost'], src);
        continue;
      }
      const reasons: ReasonInput[] = [];
      let systemMac = pair?.kind === 'vsx' ? pair.domain : '';
      if (!systemMac) {
        const n = (Number(pair?.domain) || 1) % 65536;
        const hex = n.toString(16).padStart(4, '0');
        systemMac = `02:00:00:00:${hex.slice(0, 2)}:${hex.slice(2)}`;
        reasons.push({ code: 'vsx-mac', names: [systemMac] });
      }
      const role = this.role(s, reasons);
      const keepalive = pair?.keepalive;
      const vrf = keepalive && this.vrf(keepalive.vrf);
      this.next.pair = {
        systemMac,
        role,
        peerLink,
        ...(keepalive
          ? {
              keepalive: {
                destination: keepalive.destination,
                ...(keepalive.source ? { source: keepalive.source } : {}),
                ...(vrf ? { vrf } : {}),
              },
            }
          : {}),
      };
      this.add('pair', s.key, label, 'VSX', reasons, src);
    }
  }

  private role(s: SwitchSource, reasons: ReasonInput[]): 'primary' | 'secondary' {
    const own = s.model.pair;
    if (own?.role === 'primary' || own?.role === 'secondary') return own.role;
    const peer = this.input.peer?.model.pair;
    const [a, b] = [own?.rolePriority ?? 32667, peer?.rolePriority ?? 32667];
    // The lowest priority of a vPC is the primary.
    if (peer && a !== b) return a < b ? 'primary' : 'secondary';
    reasons.push('vsx-role');
    return 'primary';
  }

  // ---- routing ----------------------------------------------------------------------------

  private routes() {
    const own = new Set(
      this.sources.flatMap((s) => s.model.interfaces.flatMap((i) => i.ipv4.map((a) => a.ip))),
    );
    const managed = this.next.management?.l3?.addresses[0];
    const inside = (a: { ip: string; prefix: number }, ip: string) =>
      prefixContains(a, ipToInt(ip) ?? -1);
    for (const s of this.sources) {
      for (const r of this.context(s)?.routing.statics ?? []) {
        if (!r.enabled) continue;
        const label = `${r.dst.ip}/${r.dst.prefix}`;
        const say = (reasons: ReasonInput[], target?: string) =>
          this.add('route', s.key, label, target, reasons, r.src);
        if (r.gateway && this.sources.length > 1 && own.has(r.gateway)) {
          say([{ code: 'route-peer', names: [r.gateway] }]);
          continue;
        }
        const device = !r.gateway && !r.blackhole && r.device;
        const target = device ? this.names.get(portId(s.key, device)) : undefined;
        if ((device && !target) || (!r.gateway && !r.blackhole && !device)) {
          say([{ code: 'route-device', names: device ? [device] : [] }]);
          continue;
        }
        if (this.fortiswitch && this.noVrf && this.lostVrf(r.vrf)) {
          say([{ code: 'no-vrf', names: [r.vrf!] }]);
          continue;
        }
        let vrf = this.vrf(r.vrf);
        // The gateway of a management port without a VRF of its own goes with the port.
        if (
          !vrf &&
          r.gateway &&
          managed &&
          inside(managed, r.gateway) &&
          !this.next.svis.some((i) => i.l3!.addresses.some((a) => inside(a, r.gateway!)))
        )
          vrf = MANAGEMENT_VRF[this.os];
        if (this.fortiswitch && vrf === MANAGEMENT_VRF[this.os]) {
          this.managementRoute(r, say, label);
          continue;
        }
        const there = this.next.routes.filter(
          (x) => x.ip === r.dst.ip && x.prefix === r.dst.prefix && x.vrf === vrf,
        );
        const equal = there.some(
          (x) =>
            x.gateway === r.gateway &&
            x.device === target &&
            !!x.blackhole === !!r.blackhole &&
            x.distance === r.distance,
        );
        if (equal) {
          say(['merged'], label);
          continue;
        }
        const others = this.sources.indexOf(s) > 0 && there.some((x) => x.distance === r.distance);
        if (others) {
          say([{ code: 'route-merged', names: [r.gateway ?? target ?? 'blackhole'] }]);
          continue;
        }
        this.next.routes.push({
          ip: r.dst.ip,
          prefix: r.dst.prefix,
          ...(r.gateway ? { gateway: r.gateway } : {}),
          ...(target ? { device: target } : {}),
          ...(r.blackhole ? { blackhole: true } : {}),
          ...(r.distance !== undefined && r.distance !== 1 ? { distance: r.distance } : {}),
          ...(r.name ? { name: cleanName(r.name, 50) } : {}),
          ...(vrf ? { vrf } : {}),
        });
        say([], label);
      }
      this.ospf(s);
    }
    const interfaces = [
      ...this.next.svis,
      ...[...this.next.ports, ...this.next.lags].filter((p) => p.l3?.addresses.length),
    ].filter((i) => !i.shutdown);
    this.next.routing =
      this.sources.some((s) => s.model.features.includes('ip-routing')) ||
      this.next.ospf.length > 0 ||
      interfaces.length > 1 ||
      this.next.routes.some((r) => !r.vrf && r.prefix > 0);
  }

  /** The management port of a FortiSwitch is in the same table as the rest: its route says so. */
  private managementRoute(
    r: StaticRoute,
    say: (reasons: ReasonInput[], target?: string) => void,
    label: string,
  ) {
    const port = this.next.management;
    if (!port || port.shutdown || !r.gateway) say(['no-mgmt']);
    else if (this.next.routes.some((x) => x.device === port.name && x.gateway === r.gateway))
      say(['merged'], label);
    else {
      this.next.routes.push({
        ip: r.dst.ip,
        prefix: r.dst.prefix,
        gateway: r.gateway,
        device: port.name,
        ...(r.name ? { name: cleanName(r.name, 50) } : {}),
      });
      say([{ code: 'management-route', names: [r.gateway] }], label);
    }
  }

  /** What the model cannot do, or does with a licence; and where the switch is managed from. */
  private fortiswitchLimits() {
    const { next } = this;
    next.vrfs = next.vrfs.filter((v) => v !== MANAGEMENT_VRF.fortiswitchos);
    const at = next.management?.name;
    for (const i of next.svis) if (i.l3!.vrf === MANAGEMENT_VRF.fortiswitchos) delete i.l3!.vrf;
    // Next to a route of the network, that of the management port is the second choice.
    for (const r of next.routes)
      if (
        at &&
        r.device === at &&
        next.routes.some((x) => x !== r && x.ip === r.ip && x.prefix === r.prefix && !x.vrf)
      )
        r.distance = 200;
    const model = next.target.members[0]?.model ?? '';
    const routed = next.svis.filter((i) => !i.shutdown).length > 1;
    if (routed && fortiswitchSeries(model).softwareRouting)
      this.issues.push({ code: 'software-routing', names: [model] });
    const licensed = [
      ...(next.svis.some((i) => i.l3!.gateways.length > 0) ? ['VRRP'] : []),
      ...(next.vrfs.length > 0 ? ['VRF'] : []),
    ];
    if (licensed.length > 0) this.issues.push({ code: 'advanced-license', names: licensed });

    // The other systems answer on every address: here it is written one by one.
    const old = this.sources[0]!;
    const name = old.model.management?.interface;
    const own = name && this.names.get(portId(old.key, name));
    const managed =
      next.management && !next.management.shutdown
        ? next.management
        : (next.svis.find((i) => i.name === own) ?? next.svis.find((i) => !i.shutdown));
    if (!managed) return;
    managed.manage = true;
    this.more(
      this.items.find(
        (i) => (i.kind === 'svi' || i.kind === 'management') && i.target === managed.name,
      ),
      { code: 'management-access' },
    );
  }

  private ospf(s: SwitchSource) {
    for (const o of this.context(s)?.routing.ospf ?? []) {
      if (this.fortiswitch) {
        const label = `OSPF ${o.process ?? ''}`.trim();
        this.add('routing', s.key, label, undefined, ['ospf-license'], o.src);
        continue;
      }
      const reasons: ReasonInput[] = ['ospf-check'];
      const process = this.process(o.process);
      const vrf = o.interfaces
        .map((x) => s.model.interfaces.find((i) => i.name === x.name)?.vrf)
        .find((v) => v);
      const redistribute: string[] = [];
      const lost: string[] = [];
      for (const r of o.redistribute) {
        const protocol = /^(connected|direct)$/.test(r.protocol)
          ? this.meraki
            ? undefined
            : 'connected'
          : r.protocol === 'static'
            ? 'static'
            : undefined;
        if (protocol && !r.routeMap) redistribute.push(protocol);
        else lost.push(r.routeMap ? `${r.protocol} (${r.routeMap})` : r.protocol);
      }
      if (this.meraki) {
        if (o.defaultOriginate) lost.push('default');
        reasons.push({ code: 'ospf-network', names: o.routerId ? [o.routerId] : [] });
      }
      if (lost.length > 0) reasons.push({ code: 'redistribute', names: lost });
      const areas = new Map<string, string | undefined>();
      for (const i of o.interfaces)
        if (i.area !== undefined) areas.set(this.area(i.area), undefined);
      for (const a of o.areas) {
        const id = this.area(a.id);
        areas.set(id, a.type === 'stub' || a.type === 'nssa' ? a.type : areas.get(id));
      }
      const label = `OSPF ${o.process ?? ''}`.trim();
      const there = this.next.ospf.find((x) => x.process === process);
      if (there) {
        for (const [id, type] of areas)
          if (!there.areas.some((a) => a.id === id))
            there.areas.push({ id, ...(type ? { type } : {}) });
        this.add('routing', s.key, label, label, ['merged', ...reasons], o.src);
        continue;
      }
      const own = this.vrf(vrf);
      this.next.ospf.push({
        process,
        ...(own ? { vrf: own } : {}),
        ...(o.routerId ? { routerId: o.routerId } : {}),
        areas: [...areas].map(([id, type]) => ({ id, ...(type ? { type } : {}) })),
        redistribute,
        ...(o.defaultOriginate ? { defaultOriginate: true } : {}),
      });
      this.add('routing', s.key, label, `OSPF ${process}`, reasons, o.src);
    }
  }

  // ---- Meraki (#124) ------------------------------------------------------------------------

  /** The VLAN a name of the old switch is about: its interface, or the VLAN itself. */
  private vlanOf(device: string, name: string): number | undefined {
    const i = this.sources
      .find((s) => s.key === device)
      ?.model.interfaces.find((x) => x.name === name);
    if (i) return i.kind === 'svi' ? i.vlanId : undefined;
    const id = /^vlan\s*(\d+)$/i.exec(name)?.[1];
    return id ? Number(id) : undefined;
  }

  /** Another reason for an element that is already in the list. */
  private more(item: SwitchItem | undefined, reason: SwitchReason) {
    if (!item) return;
    item.reasons.push(reason);
    const states = item.reasons.map((r): SwitchItemStatus => SWITCH_REASONS[r.code]);
    item.status = WORST.find((s) => states.includes(s)) ?? 'translated';
  }

  private merakiRoutes() {
    const { next } = this;
    const own = new Set(
      this.sources.flatMap((s) => s.model.interfaces.flatMap((i) => i.ipv4.map((a) => a.ip))),
    );
    const all = this.sources.flatMap((s, order) =>
      (this.context(s)?.routing.statics ?? [])
        .filter((r) => r.enabled)
        .map((r) => ({ s, r, order })),
    );
    all.sort((a, b) => a.order - b.order || (a.r.distance ?? 1) - (b.r.distance ?? 1));
    const itemOf = (vlan: number) =>
      this.items.find((i) => i.kind === 'svi' && i.target === this.sviName(vlan));
    const [only] = next.svis;
    const routes =
      next.svis.length > 1 ||
      this.sources.some((s) => this.context(s)?.routing.ospf.length) ||
      !!only?.l3?.helpers.length ||
      this.sources.some((s) =>
        s.model.interfaces.some((i) => i.kind === 'svi' && !i.shutdown && i.virtualIps?.length),
      ) ||
      all.some(({ r }) => r.dst.prefix > 0 && !this.vrf(r.vrf));
    this.vrfs.clear();
    // One address, and nothing goes through it: it is where the switch is managed.
    const cloud = only && !routes ? only : undefined;
    const inside = (ip: string) => {
      const n = ipToInt(ip) ?? -1;
      return next.svis.some((i) => i.l3!.addresses.some((a) => prefixContains(a, n)));
    };
    if (!cloud)
      next.svis = next.svis.filter((i) => {
        if (i.l3!.addresses.length > 0) return true;
        const item = itemOf(i.vlan);
        delete item?.target;
        this.more(item, { code: 'svi-dhcp' });
        return false;
      });
    for (const { s, r } of all) {
      const label = formatPrefix(r.dst);
      const say = (reasons: ReasonInput[], target?: string) =>
        this.add('route', s.key, label, target, reasons, r.src);
      const vrf = this.vrf(r.vrf);
      const there = next.routes.find((x) => x.ip === r.dst.ip && x.prefix === r.dst.prefix);
      if (r.gateway && this.sources.length > 1 && own.has(r.gateway))
        say([{ code: 'route-peer', names: [r.gateway] }]);
      else if (vrf)
        say([
          MANAGEMENT_VRFS.test(r.vrf!) ? 'cloud-management' : { code: 'no-vrf', names: [r.vrf!] },
        ]);
      else if (r.blackhole) say(['route-blackhole']);
      else if (!r.gateway) say([{ code: 'route-device', names: r.device ? [r.device] : [] }]);
      else if (!inside(r.gateway)) say([{ code: 'route-gateway', names: [r.gateway] }]);
      else if (there?.gateway === r.gateway) say(['merged'], label);
      else if (there) say([{ code: 'route-distance', names: [r.gateway] }]);
      else {
        next.routes.push({
          ip: r.dst.ip,
          prefix: r.dst.prefix,
          gateway: r.gateway,
          ...(r.name ? { name: r.name } : {}),
        });
        const far = r.distance !== undefined && r.distance !== 1;
        say(far && !cloud ? [{ code: 'distance-lost', names: [String(r.distance)] }] : [], label);
      }
    }
    for (const s of this.sources)
      if (merakiRouting(next.target) === 'ospf') this.ospf(s);
      else
        for (const o of this.context(s)?.routing.ospf ?? [])
          this.add(
            'routing',
            s.key,
            `OSPF ${o.process ?? ''}`.trim(),
            undefined,
            ['no-ospf'],
            o.src,
          );
    if (merakiRouting(next.target) !== 'ospf') for (const i of next.svis) delete i.l3!.ospf;
    this.vrfs.clear();

    const [first] = next.routes;
    if (cloud) {
      const [address] = cloud.l3!.addresses;
      next.cloud = {
        vlan: cloud.vlan,
        ...(address ? { address: { ip: address.ip, prefix: address.prefix } } : {}),
        ...(address && first ? { gateway: first.gateway! } : {}),
      };
      next.svis = [];
      next.routes = [];
      const item = itemOf(cloud.vlan);
      if (item) item.target = 'Management';
      if (address) this.more(item, { code: 'cloud-address', names: [formatPrefix(address)] });
      return;
    }
    next.routing = next.svis.length > 0;
    if (!next.routing) return;
    const names = [...new Set(next.target.members.map((m) => m.model))];
    const support = merakiRouting(next.target);
    if (support === 'unknown') this.issues.push({ code: 'layer3-check', names });
    const statics = next.routes.filter((r) => r.prefix > 0).length;
    if (
      support !== 'ospf' &&
      (next.svis.length > MERAKI_STATIC_LIMIT || statics > MERAKI_STATIC_LIMIT)
    )
      this.issues.push({ code: 'layer3-limit', names: [String(MERAKI_STATIC_LIMIT)] });
    if (!next.routes.some((r) => r.prefix === 0))
      this.issues.push({ code: 'no-gateway', names: [] });
  }

  /** The access lists of the VLANs, in the only list of the network. */
  private networkRules() {
    const done = new Map<number, string>();
    const rules: NonNullable<NewSwitchConfig['rules']> = [];
    const lostRules: NonNullable<NewSwitchConfig['lostRules']> = [];
    for (const s of this.sources) {
      const ctx = this.context(s);
      for (const g of ctx?.objectGroups ?? [])
        this.add('object-group', s.key, g.name, undefined, ['group-inline'], g.src);
      for (const acl of ctx?.acls ?? []) {
        if (acl.type !== 'standard' && acl.type !== 'extended') {
          this.add(
            'acl',
            s.key,
            acl.name,
            undefined,
            [{ code: 'acl-type', names: [acl.type] }],
            acl.src,
          );
          continue;
        }
        const reasons: ReasonInput[] = [];
        const at: Record<'out' | 'ports' | 'cloud' | 'taken' | 'other' | 'lines', string[]> = {
          out: [],
          ports: [],
          cloud: [],
          taken: [],
          other: [],
          lines: [],
        };
        const applied: number[] = [];
        const lost = new Set<string>();
        let same = false;
        for (const b of acl.bindings) {
          if (b.kind === 'line') at.lines.push(b.line);
          else if (b.kind !== 'interface') at.other.push(b.kind);
          else {
            const vlan = this.vlanOf(s.key, b.interface);
            const i = s.model.interfaces.find((x) => x.name === b.interface);
            const addressed = !!i && (i.ipv4.length > 0 || !!i.dhcpClient);
            const svi = this.next.svis.find((x) => x.vlan === vlan);
            if (vlan === undefined) at.ports.push(b.interface);
            else if (addressed && this.next.cloud?.vlan === vlan) at.cloud.push(b.interface);
            // Its interface is not on the new switch, and says so.
            else if (addressed && !svi) continue;
            else if (b.direction === 'out') at.out.push(b.interface);
            else {
              const made = networkRules(
                acl,
                ctx!.objectGroups,
                vlan,
                addressed
                  ? i.ipv4.map((a) => formatPrefix(networkOf({ ip: a.ip, prefix: a.prefix })))
                  : [],
              );
              const body = JSON.stringify(made.rules);
              if (done.has(vlan) && done.get(vlan) !== body) {
                at.taken.push(b.interface);
                continue;
              }
              applied.push(vlan);
              if (done.has(vlan)) {
                same = true;
                continue;
              }
              done.set(vlan, body);
              rules.push(...made.rules);
              for (const text of made.lost) {
                lost.add(text);
                lostRules.push({ vlan, text });
              }
            }
          }
        }
        const say = (code: SwitchReasonCode, names: Iterable<string>) => {
          const list = [...new Set(names)];
          if (list.length > 0) reasons.push({ code, names: list });
        };
        if (applied.length > 0) reasons.push('acl-network');
        if (same) reasons.push('merged');
        say('acl-entry', lost);
        say('acl-out', at.out);
        say('acl-port', at.ports);
        say('acl-line', at.lines);
        say('acl-binding', [...at.other, ...at.taken]);
        say('acl-cloud', at.cloud);
        if (reasons.length === 0) reasons.push('acl-unbound');
        this.add(
          'acl',
          s.key,
          acl.name,
          applied.length > 0 ? [...new Set(applied)].map((v) => `VLAN ${v}`).join(', ') : undefined,
          reasons,
          acl.src,
        );
      }
    }
    if (rules.length === 0) return;
    this.next.rules = rules;
    if (lostRules.length > 0) this.next.lostRules = lostRules;
    if (rules.length > MERAKI_RULES)
      this.issues.push({ code: 'acl-limit', names: [String(MERAKI_RULES)] });
    const without = this.next.target.members.filter((m) => /^MS390/.test(m.model));
    if (without.length > 0)
      this.issues.push({ code: 'acl-vlan', names: [...new Set(without.map((m) => m.model))] });
  }

  // ---- what stays out -----------------------------------------------------------------------

  private leftovers() {
    // On the switch that stays, or to do again on the FortiGate.
    const stays = !!this.fortigate && !this.moves;
    const say = (code: SwitchReasonCode): SwitchReasonCode => (stays ? 'gateway-stays' : code);
    for (const s of this.sources) {
      const access = s.model.interfaces.filter((i) => i.dot1x?.dot1x || i.dot1x?.mab);
      if (access.length > 0)
        this.add(
          'other',
          s.key,
          '802.1X',
          '802.1X',
          [this.fortigate ? 'dot1x-group' : 'dot1x-radius'],
          access[0]!.src,
        );
      const r = this.context(s)?.routing;
      if (r?.bgp)
        this.add('routing', s.key, `BGP ${r.bgp.asn}`, undefined, [say('bgp')], r.bgp.src);
      for (const m of r?.routeMaps ?? [])
        this.add('routing', s.key, m.name, undefined, [say('route-map')], m.src);
      for (const p of r?.prefixLists ?? [])
        this.add('routing', s.key, p.name, undefined, [say('route-map')], p.src);
      for (const p of r?.policyRoutes ?? [])
        this.add(
          'routing',
          s.key,
          p.routeMap ?? p.interface ?? 'PBR',
          undefined,
          [say('pbr')],
          p.src,
        );
      for (const c of s.model.coverage.sections)
        this.add(
          'other',
          s.key,
          c.section,
          undefined,
          [{ code: 'not-carried', names: [String(c.lines)] }],
          [[c.firstLine, c.firstLine]],
        );
    }
  }
}

/** Converts the switches of a plan; the first source is the one the plan is of. */
export function convertSwitch(input: SwitchConversionInput): SwitchConversion {
  return new Converter(input).convert();
}
