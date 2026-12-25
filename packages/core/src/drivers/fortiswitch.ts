// FortiSwitchOS 7.6 driver (#41): the configuration of a FortiSwitch read on the switch itself,
// standalone or managed by a FortiGate. The syntax is the "config / edit / set" of FortiOS; the
// model is the one of a switch: ports with their VLANs, trunks, VLANs, management interfaces
// and static routes. The VLANs of the ports are numbers here, not the names of the FortiGate.

import { parsePrefix } from '../model/ip';
import { vlanSetFrom } from '../model/vlans';
import {
  emptyContext,
  type DeviceModel,
  type FeatureCode,
  type Interface,
  type PortSecurityMac,
  type StaticRoute,
  type VirtualIp,
  type Vlan,
  type VlanRange,
} from '../model/types';
import type { SyntaxNode } from '../syntax/types';
import { LineReader } from '../syntax/wrap';
import type { DriverInput } from './cisco';
import { DriverContext, nodeSrc } from './context';
import { Entry, tokenize } from './fortios';

/** Reads a FortiSwitchOS configuration into the neutral model. */
export function buildFortiswitchModel(input: DriverInput): DeviceModel {
  return new FortiswitchReader(input).read();
}

/** "FortiSwitch 124F-FPOE" → 24 front ports: the ports after them are the uplinks. */
export function fortiswitchDownlinks(model: string | undefined): number {
  const m = /(\d)(\d{2})[A-Z]/.exec(model ?? '');
  return m ? Number(m[2]) : Number.MAX_SAFE_INTEGER;
}

/** "110,120-125 130" → ranges; a value that is not a VLAN is left out. */
function vlanList(values: readonly string[]): VlanRange[] {
  const out: VlanRange[] = [];
  for (const part of values.join(',').split(/[,\s]+/)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) continue;
    const from = Number(m[1]);
    const to = Number(m[2] ?? m[1]);
    if (from >= 1 && to <= 4094 && from <= to) out.push({ from, to });
  }
  return out;
}

/** The Ethernet header and the checksum: what a frame has around the MTU. */
export const FRAME_OVERHEAD = 18;

interface PortVlans {
  native?: number;
  /** "discard-mode all-untagged": what comes in without a tag is dropped. */
  noUntagged: boolean;
  allowed: VlanRange[];
  untagged: VlanRange[];
  all: boolean;
  src: Entry;
}

class FortiswitchReader {
  private readonly ctx: DriverContext;
  private readonly reader: LineReader;
  private readonly ports = new Map<string, Interface>();
  private readonly system = new Map<string, Interface>();
  private readonly vlans = new Map<number, Vlan>();
  private readonly vlanOf = new Map<string, PortVlans>();
  private readonly trunks: { entry: Entry; iface: Interface; mode?: string }[] = [];
  private readonly statics: StaticRoute[] = [];
  private readonly features = new Set<FeatureCode>();
  /** The VLANs an LLDP profile gives to the phones, by the name of the profile. */
  private readonly voice = new Map<string, number>();
  private readonly access = new Map<string, Pick<Interface, 'stp' | 'dot1x' | 'portSecurity'>>();
  private readonly macs = new Map<string, PortSecurityMac[]>();
  private readonly sections = new Map<number, string>();
  private hostname?: string;
  private location?: DeviceModel['location'];
  private discovery?: DeviceModel['discovery'];

  constructor(private readonly input: DriverInput) {
    this.reader = new LineReader(input.lines, input.tree.wrapWidth);
    this.ctx = new DriverContext(input.lines);
  }

  read(): DeviceModel {
    for (const node of this.input.tree.nodes) {
      this.assignSections(node, '');
      if (node.kind === 'comment') this.ctx.ignoredAll(node);
      else this.readConfig(node);
    }
    const interfaces = this.finish();
    const context = emptyContext('default');
    context.routing.statics = this.statics;
    const model = this.input.model;
    return {
      vendor: 'fortinet',
      os: 'fortiswitchos',
      ...(this.input.version ? { version: this.input.version } : {}),
      ...(model ? { model } : {}),
      ...((this.hostname ?? this.input.hostname)
        ? { hostname: this.hostname ?? this.input.hostname }
        : {}),
      stack: [{ member: 1, ...(model ? { model } : {}), src: [] }],
      interfaces,
      vlans: [...this.vlans.values()].sort((a, b) => a.id - b.id),
      contexts: [context],
      ...this.management(),
      ...(this.location ? { location: this.location } : {}),
      // LLDP runs on a FortiSwitch unless it is turned off.
      discovery: this.discovery ?? { lldp: true, cdp: false, src: [], defaults: ['lldp'] },
      features: [...this.features].sort(),
      references: this.ctx.references(),
      coverage: this.ctx.coverage((line) => this.sections.get(line) ?? 'other'),
      warnings: [],
    };
  }

  // ---- structure ------------------------------------------------------------------

  private assignSections(node: SyntaxNode, parent: string) {
    const key = node.text.startsWith('config ')
      ? parent
        ? `${parent} › ${node.text}`
        : node.text
      : parent;
    for (let l = node.line; l <= node.endLine; l++) this.sections.set(l, key || node.text);
    for (const child of node.children) this.assignSections(child, key);
  }

  private structure(node: SyntaxNode) {
    this.ctx.understood(node);
    this.ctx.understoodClosing(node);
  }

  private entries(table: SyntaxNode): Entry[] {
    const out: Entry[] = [];
    for (const child of table.children) {
      if (!child.text.startsWith('edit ')) continue;
      const name = tokenize(this.reader.text(child.line))[1]?.value;
      if (name !== undefined) out.push(new Entry(child, name, this.reader));
    }
    return out;
  }

  private begin(entry: Entry) {
    this.ctx.understood(entry.node);
    this.ctx.understoodClosing(entry.node);
  }

  private get(entry: Entry, key: string): string[] | undefined {
    const set = entry.sets.get(key);
    if (!set) return undefined;
    this.ctx.understoodAll(set.node);
    return set.values.map((v) => v.value);
  }

  private one(entry: Entry, key: string): string | undefined {
    return this.get(entry, key)?.[0];
  }

  private readConfig(node: SyntaxNode) {
    if (!node.text.startsWith('config ')) return;
    const path = node.text.slice('config '.length).trim();
    const handlers: Record<string, () => void> = {
      'system global': () => this.readGlobal(node),
      'system snmp sysinfo': () => this.readSysinfo(node),
      'system interface': () => this.readSystemInterfaces(node),
      'system admin': () => this.ctx.ignoredAll(node),
      'user radius': () => this.ctx.ignoredAll(node),
      'user group': () => this.ctx.ignoredAll(node),
      'switch vlan': () => this.readVlans(node),
      'switch physical-port': () => this.readPhysicalPorts(node),
      'switch interface': () => this.readSwitchInterfaces(node),
      'switch trunk': () => this.readTrunks(node),
      'switch lldp settings': () => this.readLldp(node),
      'switch lldp profile': () => this.readLldpProfiles(node),
      'switch static-mac': () => this.readStaticMacs(node),
      'switch global': () => this.readSwitchGlobal(node),
      'router vrf': () => this.readVrfs(node),
      'router static': () => this.readStatics(node),
    };
    handlers[path]?.();
  }

  // ---- system ---------------------------------------------------------------------

  private readGlobal(node: SyntaxNode) {
    this.structure(node);
    const s = new Entry(node, '', this.reader);
    const hostname = this.one(s, 'hostname');
    if (hostname) this.hostname = hostname;
    for (const key of ['timezone', 'admintimeout', 'language']) this.get(s, key);
  }

  private readSysinfo(node: SyntaxNode) {
    const s = new Entry(node, '', this.reader);
    const set = s.sets.get('location');
    const text = this.one(s, 'location')?.trim();
    if (!set || !text) return;
    this.structure(node);
    this.get(s, 'status');
    this.get(s, 'description');
    this.get(s, 'contact-info');
    this.location = { text, src: nodeSrc(set.node) };
  }

  private readLldp(node: SyntaxNode) {
    this.structure(node);
    const s = new Entry(node, '', this.reader);
    const status = this.one(s, 'status');
    for (const key of ['tx-hold', 'tx-interval', 'fast-start-interval', 'management-interface'])
      this.get(s, key);
    this.discovery = {
      lldp: status !== 'disable',
      cdp: false,
      src: nodeSrc(node),
      ...(status === undefined ? { defaults: ['lldp'] } : {}),
    };
  }

  /** The VLAN of the phones is in the profile of their ports, announced with LLDP-MED (#136). */
  private readLldpProfiles(node: SyntaxNode) {
    this.structure(node);
    for (const e of this.entries(node)) {
      this.begin(e);
      this.get(e, 'med-tlvs');
      const policies = e.configs.get('med-network-policy');
      if (!policies) continue;
      this.structure(policies);
      for (const p of this.entries(policies)) {
        this.begin(p);
        const on = this.one(p, 'status') === 'enable';
        const vlan = Number(this.one(p, 'vlan') ?? 0);
        for (const key of ['assign-vlan', 'dscp', 'priority']) this.get(p, key);
        if (on && p.name === 'voice' && vlan > 0) this.voice.set(e.name, vlan);
      }
    }
  }

  /** The addresses written for a port: "sticky" are those it learned and keeps. */
  private readStaticMacs(node: SyntaxNode) {
    this.structure(node);
    for (const e of this.entries(node)) {
      this.begin(e);
      const port = this.one(e, 'interface');
      this.refs(e, 'interface');
      const mac = this.one(e, 'mac');
      const vlan = this.one(e, 'vlan-id');
      const sticky = this.one(e, 'type') === 'sticky';
      const drop = this.one(e, 'action') === 'drop';
      this.get(e, 'description');
      if (!port || !mac || drop) continue;
      this.macs.set(port, [
        ...(this.macs.get(port) ?? []),
        { mac, sticky, ...(vlan ? { vlan: Number(vlan) } : {}) },
      ]);
    }
  }

  /** The series 100 has one size of the frames for the whole switch. */
  private readSwitchGlobal(node: SyntaxNode) {
    this.structure(node);
    this.get(new Entry(node, '', this.reader), 'max-frame-size');
  }

  private readVrfs(node: SyntaxNode) {
    this.structure(node);
    for (const e of this.entries(node)) {
      this.begin(e);
      this.get(e, 'vrfid');
    }
  }

  /**
   * The interfaces of the system: the out-of-band management port, the "internal" interface
   * towards the switch and the VLAN interfaces with the addresses of the switch.
   */
  private readSystemInterfaces(node: SyntaxNode) {
    this.structure(node);
    for (const e of this.entries(node)) {
      this.begin(e);
      this.ctx.define('interface', e.name, e.node.line);
      const ip = this.get(e, 'ip');
      const prefix = ip ? parsePrefix(ip.join(' ')) : null;
      const vlanId = this.one(e, 'vlanid');
      const parent = this.one(e, 'interface');
      const access = this.get(e, 'allowaccess');
      const description = this.one(e, 'description');
      const mode = this.one(e, 'mode');
      const type = this.one(e, 'type');
      const vrf = this.one(e, 'vrf');
      const relay = this.one(e, 'dhcp-relay-service') === 'enable';
      const helpers = this.get(e, 'dhcp-relay-ip') ?? [];
      const secondary = this.one(e, 'secondary-IP') === 'enable';
      for (const key of ['snmp-index', 'alias', 'defaultgw', 'vrrp-virtual-mac']) this.get(e, key);
      const others = this.secondaryAddresses(e);
      const virtualIps = this.virtualAddresses(e);
      const kind =
        vlanId !== undefined
          ? 'svi'
          : /^mgmt\d*$/.test(e.name)
            ? 'management'
            : e.name === 'internal'
              ? 'virtual'
              : type === 'loopback'
                ? 'loopback'
                : 'other';
      this.system.set(e.name, {
        name: e.name,
        kind,
        shutdown: this.one(e, 'status') === 'down',
        ipv4: [
          ...(prefix && prefix.ip !== '0.0.0.0' ? [prefix] : []),
          ...(secondary ? others.map((a) => ({ ...a, secondary: true })) : []),
        ],
        src: nodeSrc(e.node),
        ...(vrf ? { vrf } : {}),
        ...(relay && helpers.length > 0 ? { helperAddresses: helpers } : {}),
        ...(virtualIps.length > 0 ? { virtualIps } : {}),
        ...(mode === 'dhcp' ? { dhcpClient: true } : {}),
        ...(description ? { description } : {}),
        ...(vlanId !== undefined ? { vlanId: Number(vlanId) } : {}),
        ...(parent ? { parent } : {}),
        ...(access ? { allowAccess: access } : {}),
      });
    }
  }

  private secondaryAddresses(e: Entry) {
    const node = e.configs.get('secondaryip');
    if (!node) return [];
    this.structure(node);
    return this.entries(node).flatMap((s) => {
      this.begin(s);
      const prefix = parsePrefix((this.get(s, 'ip') ?? []).join(' '));
      this.get(s, 'allowaccess');
      return prefix ? [prefix] : [];
    });
  }

  private virtualAddresses(e: Entry): VirtualIp[] {
    const node = e.configs.get('vrrp');
    if (!node) return [];
    this.structure(node);
    return this.entries(node).flatMap((v): VirtualIp[] => {
      this.begin(v);
      const ip = this.one(v, 'vrip');
      const priority = this.one(v, 'priority');
      const preempt = this.one(v, 'preempt') !== 'disable';
      const off = this.one(v, 'status') === 'disable';
      for (const key of ['adv-interval', 'version', 'vrgrp', 'start-time', 'vrdst'])
        this.get(v, key);
      if (!ip || off) return [];
      return [
        {
          protocol: 'vrrp',
          group: Number(v.name),
          ip,
          ...(priority ? { priority: Number(priority) } : {}),
          ...(preempt ? { preempt } : {}),
          src: nodeSrc(v.node),
        },
      ];
    });
  }

  private readVlans(node: SyntaxNode) {
    this.structure(node);
    for (const e of this.entries(node)) {
      this.begin(e);
      const id = Number(e.name);
      if (!Number.isInteger(id) || id < 1 || id > 4094) continue;
      this.ctx.define('vlan', e.name, e.node.line);
      const description = this.one(e, 'description');
      for (const key of [
        'private-vlan',
        'learning',
        'rspan-mode',
        'igmp-snooping',
        'dhcp-snooping',
      ])
        this.get(e, key);
      this.vlans.set(id, {
        id,
        ...(description ? { name: description } : {}),
        src: nodeSrc(e.node),
      });
    }
  }

  // ---- ports ----------------------------------------------------------------------

  private port(name: string, entry: Entry): Interface {
    let p = this.ports.get(name);
    if (!p) {
      p = { name, kind: 'physical', shutdown: false, ipv4: [], src: [] };
      this.ports.set(name, p);
    }
    p.src.push(...nodeSrc(entry.node));
    return p;
  }

  private readonly profileOf = new Map<string, string>();

  /** Physical settings of the ports: state, speed, description, PoE, LLDP. */
  private readPhysicalPorts(node: SyntaxNode) {
    this.structure(node);
    for (const e of this.entries(node)) {
      this.begin(e);
      this.ctx.define('interface', e.name, e.node.line);
      const p = this.port(e.name, e);
      const description = this.one(e, 'description');
      if (description) p.description = description;
      if (this.one(e, 'status') === 'down') p.shutdown = true;
      const speed = this.one(e, 'speed');
      if (speed && speed !== 'auto') p.speed = speed;
      const poe = this.one(e, 'poe-status');
      if (poe) {
        p.poe = { mode: poe === 'enable' ? 'auto' : 'never' };
        this.features.add('poe');
      }
      const lldp = this.one(e, 'lldp-status');
      if (lldp) {
        p.discovery = {
          lldpTransmit: lldp === 'tx-rx' || lldp === 'tx-only',
          lldpReceive: lldp === 'tx-rx' || lldp === 'rx-only',
        };
      }
      const mtu = this.one(e, 'max-frame-size');
      if (mtu) p.mtu = Number(mtu) - FRAME_OVERHEAD;
      const voice = this.one(e, 'lldp-profile');
      if (voice) this.profileOf.set(e.name, voice);
      for (const key of ['flow-control', 'medium', 'poe-priority', 'poe-port-mode', 'eee'])
        this.get(e, key);
    }
  }

  /** The switch side of the ports and trunks: native VLAN, VLANs allowed and untagged. */
  private readSwitchInterfaces(node: SyntaxNode) {
    this.structure(node);
    for (const e of this.entries(node)) {
      this.begin(e);
      const native = this.one(e, 'native-vlan');
      const allowed = this.get(e, 'allowed-vlans');
      const untagged = this.get(e, 'untagged-vlans');
      const all = this.one(e, 'allowed-vlans-all') === 'enable';
      const noUntagged = this.one(e, 'discard-mode') === 'all-untagged';
      this.access.set(e.name, this.readAccess(e));
      for (const key of [
        'stp-state',
        'loop-guard',
        'lldp-profile',
        'snmp-index',
        'type',
        'auto-discovery-fortilink',
        'dhcp-snooping',
        'arp-inspection-trust',
        'igmp-snooping-flood-reports',
        'mcast-snooping-flood-traffic',
        'learning-limit-action',
        'security-groups',
      ])
        this.get(e, key);
      this.vlanOf.set(e.name, {
        ...(native !== undefined ? { native: Number(native) } : {}),
        allowed: vlanList(allowed ?? []),
        untagged: vlanList(untagged ?? []),
        all,
        noUntagged,
        src: e,
      });
    }
  }

  /** Who can use a port: the edge of the spanning tree, 802.1X and MAC, how many addresses. */
  private readAccess(e: Entry): Pick<Interface, 'stp' | 'dot1x' | 'portSecurity'> {
    const portfast = this.one(e, 'edge-port') === 'enabled';
    const bpduguard = this.one(e, 'stp-bpdu-guard') === 'enabled';
    const maximum = Number(this.one(e, 'learning-limit') ?? 0);
    const sticky = this.one(e, 'sticky-mac') === 'enable';
    const node = e.configs.get('port-security');
    let dot1x: Interface['dot1x'];
    if (node) {
      this.structure(node);
      const s = new Entry(node, '', this.reader);
      const mode = this.one(s, 'port-security-mode') ?? 'none';
      const mab = this.one(s, 'mac-auth-bypass') === 'enable';
      const only = this.one(s, 'auth-order') === 'MAB';
      for (const key of s.sets.keys()) this.get(s, key);
      if (mode !== 'none') dot1x = { dot1x: !(mab && only), mab };
    }
    return {
      ...(portfast || bpduguard
        ? {
            stp: {
              ...(portfast ? { portfast } : {}),
              ...(bpduguard ? { bpduguard } : {}),
            },
          }
        : {}),
      ...(dot1x ? { dot1x } : {}),
      ...(maximum > 0 || sticky
        ? { portSecurity: { enabled: true, ...(maximum ? { maximum } : {}), sticky, macs: [] } }
        : {}),
    };
  }

  /** Trunks: link aggregations, the inter-chassis link of MCLAG, the FortiLink. */
  private readTrunks(node: SyntaxNode) {
    this.structure(node);
    for (const e of this.entries(node)) {
      this.begin(e);
      this.ctx.define('interface', e.name, e.node.line);
      const members = this.get(e, 'members') ?? [];
      this.refs(e, 'members');
      const mode = this.one(e, 'mode');
      const icl = this.one(e, 'mclag-icl') === 'enable';
      const mclag = this.one(e, 'mclag') === 'enable';
      const fortilink =
        this.one(e, 'fortilink') === '1' ||
        this.one(e, 'auto-isl') === '1' ||
        /fortilink/i.test(e.name);
      const description = this.one(e, 'description');
      for (const key of ['lacp-speed', 'port-selection-criteria', 'static-isl', 'isl-fortilink'])
        this.get(e, key);
      const role = icl ? 'icl' : fortilink ? 'fortilink' : mclag ? 'mclag' : undefined;
      const iface: Interface = {
        name: e.name,
        kind: 'lag',
        shutdown: false,
        ipv4: [],
        members,
        src: nodeSrc(e.node),
        ...(description ? { description } : {}),
        ...(role ? { trunkRole: role } : {}),
      };
      this.trunks.push({ entry: e, iface, ...(mode ? { mode: mode.replace(/^lacp-/, '') } : {}) });
      this.features.add('lag');
      if (icl) this.features.add('mclag');
    }
  }

  private refs(entry: Entry, key: string) {
    const set = entry.sets.get(key);
    if (!set) return;
    for (const token of set.values) {
      const at = this.reader.span(set.node.line, token.from, token.to);
      this.ctx.refAt(at.line, at.from, at.to, 'interface', token.value);
    }
  }

  private readStatics(node: SyntaxNode) {
    this.structure(node);
    for (const e of this.entries(node)) {
      this.begin(e);
      const dst = this.get(e, 'dst');
      const gateway = this.one(e, 'gateway');
      const device = this.one(e, 'device');
      this.refs(e, 'device');
      const distance = this.one(e, 'distance');
      const blackhole = this.one(e, 'blackhole') === 'enable';
      const name = this.one(e, 'comment');
      const vrf = this.one(e, 'vrf');
      this.statics.push({
        ...(name ? { name } : {}),
        ...(vrf ? { vrf } : {}),
        dst: (dst && parsePrefix(dst.join(' '))) || { ip: '0.0.0.0', prefix: 0 },
        enabled: this.one(e, 'status') !== 'disable',
        kind: 'route',
        src: nodeSrc(e.node),
        ...(gateway ? { gateway } : {}),
        ...(device ? { device } : {}),
        ...(distance ? { distance: Number(distance) } : {}),
        ...(blackhole ? { blackhole } : {}),
        ...(dst ? {} : { defaults: ['dst'] }),
      });
    }
  }

  // ---- model ------------------------------------------------------------------------

  private finish(): Interface[] {
    const downlinks = fortiswitchDownlinks(this.input.model);
    // Ports only in "switch interface" are ports too ("port1" with its VLANs and nothing else).
    for (const [name, v] of this.vlanOf) {
      if (/^port\d+$/.test(name) && !this.ports.has(name)) this.port(name, v.src);
    }
    for (const p of this.ports.values()) {
      const n = /^port(\d+)$/.exec(p.name)?.[1];
      if (n) {
        p.position = { member: 1, slot: 0, port: Number(n), uplink: Number(n) > downlinks };
      }
    }
    const trunks = this.trunks.map(({ iface, mode }) => {
      for (const member of iface.members ?? []) {
        const port = this.ports.get(member);
        if (port) port.lag = { group: iface.name, ...(mode ? { mode } : {}) };
      }
      return iface;
    });
    const switched = [...this.ports.values(), ...trunks];
    for (const iface of switched) {
      // The members of a trunk follow the trunk.
      if (iface.lag) continue;
      const v = this.vlanOf.get(iface.name);
      if (v) iface.src.push(...nodeSrc(v.src.node));
      iface.switchport = switchport(v);
      Object.assign(iface, this.access.get(iface.name));
      const macs = this.macs.get(iface.name);
      if (macs && iface.portSecurity) iface.portSecurity.macs = macs;
      this.implicitVlans(iface);
    }
    for (const [port, profile] of this.profileOf) {
      const vlan = this.vlans.get(this.voice.get(profile) ?? 0);
      if (vlan && this.ports.has(port)) vlan.voice = true;
    }
    const ordered = [...this.ports.values()].sort(
      (a, b) => (a.position?.port ?? 0) - (b.position?.port ?? 0),
    );
    return [...ordered, ...trunks, ...this.system.values()];
  }

  /** VLANs used by the ports and not defined: VLAN 1 always is. */
  private implicitVlans(iface: Interface) {
    const sp = iface.switchport;
    const ids = [sp?.accessVlan, sp?.nativeVlan, 1].filter((v): v is number => v !== undefined);
    for (const id of ids) {
      if (!this.vlans.has(id)) this.vlans.set(id, { id, implicit: true, src: [] });
    }
  }

  private management(): { management?: { ip: string; interface?: string } } {
    const all = [...this.system.values()].filter((i) => i.ipv4.length > 0 && !i.shutdown);
    const pick =
      all.find((i) => (i.allowAccess ?? []).some((a) => a === 'https' || a === 'ssh')) ?? all[0];
    return pick ? { management: { ip: pick.ipv4[0]!.ip, interface: pick.name } } : {};
  }
}

/**
 * The VLANs of a port as a switchport: an access port carries its native VLAN alone; a port
 * that carries other VLANs is a trunk. Without settings a port is in VLAN 1.
 */
function switchport(v: PortVlans | undefined): Interface['switchport'] {
  const native = v?.native ?? 1;
  const others = [...(v?.allowed ?? []), ...(v?.untagged ?? [])].some(
    (r) => r.from !== native || r.to !== native,
  );
  if (!v || (!v.all && !others && !v.noUntagged)) return { mode: 'access', accessVlan: native };
  return {
    mode: 'trunk',
    ...(v.noUntagged ? {} : { nativeVlan: native }),
    allowed: v.all ? { all: true, ranges: [] } : vlanSetFrom(v.allowed),
    ...(v.untagged.length > 0 ? { untagged: vlanSetFrom(v.untagged) } : {}),
  };
}
