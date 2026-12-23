// HPE Comware (#83): FlexNetwork 1950, 5120, 5130, 5140, 5510, FlexFabric 5700, 5900 and the
// H3C switches with the same system, 5.20 and 7.1. Blocks end with "#", "undo" is the "no" of
// IOS, a LAG is a "Bridge-Aggregation" (or a "Route-Aggregation", layer 3) and a stack is an
// IRF fabric. A trunk carries only the VLANs that "permit" lists, with VLAN 1 until it is taken
// away, and a hybrid port has a list of tagged VLANs and one of untagged ones.

import { isIpv4, maskToPrefix } from '../model/ip';
import { comwareInterfaceKind, comwareInterfaceName, normalizeMac } from '../model/names';
import type {
  Acl,
  AclEntry,
  AddressMatch,
  Bgp,
  BgpNeighbor,
  DeviceModel,
  Interface,
  Ospf,
  PortMatch,
  StackMember,
  StaticRoute,
  Switchport,
  VirtualIp,
  Vlan,
  VlanRange,
  VlanSet,
} from '../model/types';
import { vlanSetAdd, vlanSetAll, vlanSetFrom, vlanSetHas, vlanSetRemove } from '../model/vlans';
import type { SyntaxNode } from '../syntax/types';
import { CiscoReader, wildcardText, type DriverInput } from './cisco';
import { lineSrc, nodeSrc, type SymbolKind } from './context';

/** Reads a Comware configuration into the neutral model. */
export function buildComwareModel(input: DriverInput): DeviceModel {
  return new ComwareReader(input).read();
}

const ONLY_VLAN_1 = () => vlanSetFrom([{ from: 1, to: 1 }]);

/** What the lines of a port say of its VLANs, before knowing its type. */
interface PortVlans {
  type?: 'access' | 'trunk' | 'hybrid';
  access?: number;
  trunkPvid?: number;
  hybridPvid?: number;
  permit?: VlanSet;
  tagged?: VlanSet;
  untagged?: VlanSet;
  voice?: number;
}

/** What a port asks its clients, before knowing what runs on the switch. */
interface PortAccess {
  dot1x: boolean;
  mab: boolean;
  /** Asked by "port-security port-mode", which needs only port security on the switch. */
  byMode?: { dot1x: boolean; mab: boolean };
  roles: { event: string; role: string }[];
}

class ComwareReader extends CiscoReader {
  protected override readonly vendor = 'hpe' as const;
  private readonly members = new Map<number, StackMember>();
  /** The ports of the IRF links: they are in no VLAN. */
  private readonly stackLinks = new Set<string>();
  private readonly access = new Map<string, PortAccess>();
  /** The LAGs with LACP, and the members that only answer. */
  private readonly dynamic = new Set<string>();
  private readonly lacpPassive = new Set<string>();
  private readonly global = { dot1x: false, mab: false, portSecurity: false };
  private bpduProtection = false;
  private filterDeny = false;
  private routerId?: string;

  protected override interfaceName(raw: string): string {
    return comwareInterfaceName(raw);
  }

  protected override readTop(node: SyntaxNode): void {
    const t = node.text;
    let m: RegExpExecArray | null;
    if (node.kind === 'comment' || /^return$|^header\s/.test(t)) this.ctx.ignoredAll(node);
    else if ((m = /^sysname\s+(\S+)$/.exec(t))) {
      this.hostname = m[1]!;
      this.ctx.understood(node);
    } else if (/^version\s/.test(t)) this.ctx.understood(node);
    else if ((m = /^irf member\s+(\d+)\s+(priority|renumber|description)\b/.exec(t))) {
      const member = Number(m[1]);
      if (m[2] !== 'renumber') this.member(member, node);
      this.ctx.understood(node);
    } else if (/^(undo )?irf\s/.test(t)) this.ctx.understood(node);
    else if (/^irf-port\s?\d+\/\d+$/.test(t)) this.readIrfPort(node);
    else if ((m = /^vlan\s+(\d[\d\sto]*)$/.exec(t))) this.readVlan(node, m[1]!);
    else if ((m = /^interface\s+(.+)$/.exec(t))) this.readInterface(node, m[1]!);
    else if (/^ip route-static\s/.test(t)) this.readRoute(node);
    else if ((m = /^router id\s+(\S+)$/.exec(t))) {
      this.routerId = m[1]!;
      this.ctx.understood(node);
    } else if ((m = /^ospf\s+(\d+)?(.*)$/.exec(t) ?? /^(ospf)$/.exec(t)))
      this.readComwareOspf(node, m[2] === undefined ? '1' : (m[1] ?? '1'), m[2] ?? '');
    else if ((m = /^bgp\s+(\S+)/.exec(t))) this.readComwareBgp(node, m[1]!);
    else if (/^acl\s/.test(t)) this.readAccessList(node);
    else if ((m = /^route-policy\s+(\S+)\s+(permit|deny)\s+node\s+(\d+)$/.exec(t)))
      this.readPolicy(node, m[1]!, m[2] as 'permit' | 'deny', Number(m[3]));
    else if ((m = /^policy-based-route\s+(\S+)(?:\s+(permit|deny))?(?:\s+node\s+(\d+))?$/.exec(t)))
      this.readPolicy(node, m[1]!, (m[2] as 'permit' | 'deny') ?? 'permit', Number(m[3] ?? 0));
    else if ((m = /^ip (?:ip-)?prefix(?:-list)?\s+(\S+)\s+(.+)$/.exec(t)))
      this.readPrefixes(node, m[1]!, m[2]!);
    else if ((m = /^(?:user-interface|line)\s+(.+)$/.exec(t))) this.readLines(node, m[1]!);
    else if (/^ip vpn-instance\s+\S+$/.test(t)) {
      this.ctx.understood(node);
      for (const child of node.children)
        if (/^(description|route-distinguisher|vpn-target)\s/.test(child.text))
          this.ctx.understood(child);
    } else this.readGlobal(node);
  }

  private readGlobal(node: SyntaxNode) {
    const t = node.text;
    let m: RegExpExecArray | null;
    if (/^dot1x$/.test(t)) this.global.dot1x = true;
    else if (/^mac-authentication$/.test(t)) this.global.mab = true;
    else if (/^port-security enable$/.test(t)) this.global.portSecurity = true;
    else if (/^stp bpdu-protection$/.test(t)) this.bpduProtection = true;
    else if (/^packet-filter default deny$/.test(t)) this.filterDeny = true;
    else if ((m = /^(undo )?lldp (?:global )?enable$/.exec(t)))
      this.lldpRun = { on: !m[1], line: node.line };
    else if ((m = /^snmp-agent sys-info\s+(?:contact\s.*\s)?location\s+(.+)$/.exec(t)))
      this.location = {
        text: m[1]!
          .trim()
          .replace(/^"(.*)"$/, '$1')
          .trim(),
        src: nodeSrc(node),
      };
    else if ((m = /^snmp-agent\s.*\sacl\s+(\d+)\b/.exec(t))) {
      this.snmpAcls.push({ acl: m[1]!, line: node.line });
      return;
    } else if (
      (m = /^(?:ssh|telnet) server acl\s+(\S+)$/.exec(t) ?? /^ip https? acl\s+(\S+)$/.exec(t))
    ) {
      this.bindings.push({ acl: m[1]!, binding: { kind: 'management', src: nodeSrc(node) } });
      this.refIn(node, m[1]!, 'acl', 'acl');
    } else if (
      (m =
        /^(?:snmp-agent trap source|info-center loghost source|ntp-service source|ssh client source interface|(?:hwtacacs|radius) nas-ip interface)\s+(\S+(?:\s\d+)?)$/.exec(
          t,
        ))
    ) {
      this.sourceInterfaces.push(this.interfaceName(m[1]!));
      this.refInterfaceName(node.line, m[1]!);
    } else if (!/^(undo )?stp (global )?enable$/.test(t)) return;
    this.ctx.understood(node);
  }

  /** A name after a word of the line: "packet-filter 3000 inbound", "pvid vlan 99". */
  private refIn(node: SyntaxNode, name: string, kind: SymbolKind, after = '') {
    const at = after ? node.text.indexOf(after) + after.length : 0;
    this.ctx.ref(node.line, name, kind, this.indent(node) + Math.max(0, at - 1));
  }

  // ---- stack ----------------------------------------------------------------------

  private member(id: number, node: SyntaxNode) {
    if (!this.members.has(id)) this.members.set(id, { member: id, src: nodeSrc(node) });
  }

  /** "irf-port 1/2" with "port group interface Ten-GigabitEthernet1/0/49". */
  private readIrfPort(node: SyntaxNode) {
    this.ctx.understood(node);
    for (const child of node.children) {
      const m = /^port group (?:interface )?(\S+)(?:\s+mode\s+\S+)?$/.exec(child.text);
      if (!m) continue;
      this.stackLinks.add(this.interfaceName(m[1]!));
      this.refInterfaceName(child.line, m[1]!);
      this.ctx.understood(child);
    }
  }

  protected override stackMembers(): StackMember[] {
    const model = this.input.model;
    for (const { member } of super.stackMembers())
      if (!this.members.has(member)) this.members.set(member, { member, src: [] });
    if (this.members.size === 0) this.members.set(1, { member: 1, src: [] });
    const all = [...this.members.values()].sort((a, b) => a.member - b.member);
    return all.map((s, i) => (i === 0 && model ? { ...s, model } : s));
  }

  // ---- VLANs ----------------------------------------------------------------------

  /** "vlan 10" with its name, or "vlan 20 to 30" for those without one. */
  private readVlan(node: SyntaxNode, list: string) {
    const ranges = comwareVlans(list);
    if (!ranges) return;
    this.ctx.understood(node);
    let name: string | undefined;
    for (const child of node.children) {
      const m = /^(name|description)\s+(.+)$/.exec(child.text);
      if (!m) continue;
      if (m[1] === 'name') name = m[2]!.trim();
      this.ctx.understood(child);
    }
    const one = ranges.length === 1 && ranges[0]!.from === ranges[0]!.to;
    for (const r of ranges)
      for (let id = r.from; id <= r.to; id++) {
        const vlan: Vlan = { id, src: nodeSrc(node) };
        if (one && name) vlan.name = name;
        this.vlans.set(id, vlan);
        this.ctx.define('vlan', String(id), node.line);
      }
  }

  /** The VLANs of a list, each number a link to its VLAN. */
  private vlanList(child: SyntaxNode, list: string): VlanRange[] | null {
    const ranges = comwareVlans(list);
    if (!ranges) return null;
    let at = this.indent(child) + child.text.lastIndexOf(list);
    for (const token of list.split(/(\s+)/)) {
      if (/^\d+$/.test(token)) this.ctx.refAt(child.line, at, at + token.length, 'vlan', token);
      at += token.length;
    }
    return ranges;
  }

  // ---- interfaces -----------------------------------------------------------------

  protected override readInterface(node: SyntaxNode, rawName: string): void {
    const name = this.interfaceName(rawName);
    this.ctx.understood(node);
    this.ctx.define('interface', name, node.line);
    const kind = comwareInterfaceKind(name);
    const iface: Interface = { name, kind, shutdown: false, ipv4: [], src: nodeSrc(node) };
    if (kind === 'svi') iface.vlanId = Number(/\d+$/.exec(name)![0]);
    if (kind === 'subinterface') iface.parent = name.replace(/\.\d+$/, '');
    const vlans: PortVlans = {};
    let routed = /^Route-Aggregation/.test(name);
    for (const child of node.children) {
      const t = child.text;
      if (child.kind === 'comment') this.ctx.ignoredAll(child);
      else if (t === 'port link-mode route') {
        routed = true;
        this.ctx.understood(child);
      } else if (this.readPortVlans(vlans, child) || this.readInterfaceLine(iface, child))
        this.ctx.understood(child);
    }
    if (routed) iface.switchport = { mode: 'routed' };
    else if (kind === 'physical' || kind === 'lag') this.applyVlans(iface, vlans);
    if (kind === 'svi' && iface.ipv4.length > 0) this.features.add('svi');
    if (vlans.voice !== undefined) this.features.add('voice-vlan');
    if (iface.portSecurity) this.features.add('port-security');
    this.interfaces.set(name, iface);
  }

  private readPortVlans(own: PortVlans, child: SyntaxNode): boolean {
    const t = child.text;
    let m: RegExpExecArray | null;
    if ((m = /^port link-type\s+(access|trunk|hybrid)$/.exec(t)))
      own.type = m[1] as 'access' | 'trunk' | 'hybrid';
    else if ((m = /^port access vlan\s+(\d+)$/.exec(t))) own.access = Number(m[1]);
    else if ((m = /^port trunk pvid vlan\s+(\d+)$/.exec(t))) own.trunkPvid = Number(m[1]);
    else if ((m = /^port hybrid pvid vlan\s+(\d+)$/.exec(t))) own.hybridPvid = Number(m[1]);
    else if ((m = /^voice[- ]vlan\s+(\d+)\s+enable$/.exec(t))) own.voice = Number(m[1]);
    else if ((m = /^(undo )?port trunk permit vlan\s+(.+)$/.exec(t))) {
      if (m[2] === 'all') own.permit = m[1] ? vlanSetFrom([]) : vlanSetAll();
      else {
        const list = this.vlanList(child, m[2]!);
        if (!list) return false;
        const before = own.permit ?? ONLY_VLAN_1();
        own.permit = m[1] ? vlanSetRemove(before, list) : vlanSetAdd(before, list);
      }
      return true;
    } else if ((m = /^port hybrid vlan\s+(.+?)\s+(tagged|untagged)$/.exec(t))) {
      const list = this.vlanList(child, m[1]!);
      if (!list) return false;
      const untagged = own.untagged ?? ONLY_VLAN_1();
      const tagged = own.tagged ?? vlanSetFrom([]);
      own.tagged = m[2] === 'tagged' ? vlanSetAdd(tagged, list) : vlanSetRemove(tagged, list);
      own.untagged = m[2] === 'tagged' ? vlanSetRemove(untagged, list) : vlanSetAdd(untagged, list);
      return true;
    } else if ((m = /^undo port hybrid vlan\s+(.+)$/.exec(t))) {
      const list = this.vlanList(child, m[1]!);
      if (!list) return false;
      own.untagged = vlanSetRemove(own.untagged ?? ONLY_VLAN_1(), list);
      own.tagged = vlanSetRemove(own.tagged ?? vlanSetFrom([]), list);
      return true;
    } else return t === 'port link-mode bridge';
    if (/\d/.test(m[1]!)) this.refIn(child, m[1]!, 'vlan', 'vlan ');
    return true;
  }

  /** The VLANs of a port, once all its lines are read: the type can come after them. */
  private applyVlans(iface: Interface, own: PortVlans) {
    const nothing = Object.keys(own).length === 0;
    if (nothing && this.stackLinks.has(iface.name)) return;
    const defaults: string[] = [];
    const type = own.type ?? 'access';
    // "port link-type access" is never written: "port access vlan" says it as well.
    if (!own.type && own.access === undefined) defaults.push('switchport.mode');
    let sp: Switchport;
    /** The VLAN of the port, when its untagged traffic is let through. */
    const native = (pvid: number | undefined, carried: VlanSet) => {
      const vlan = pvid ?? 1;
      if (!vlanSetHas(carried, vlan)) return {};
      if (pvid === undefined) defaults.push('switchport.nativeVlan');
      return { nativeVlan: vlan };
    };
    if (type === 'access') {
      sp = { mode: 'access', accessVlan: own.access ?? 1 };
      if (own.access === undefined) defaults.push('switchport.accessVlan');
    } else if (type === 'trunk') {
      const allowed = own.permit ?? ONLY_VLAN_1();
      if (!own.permit) defaults.push('switchport.allowed');
      sp = { mode: 'trunk', ...native(own.trunkPvid, allowed), allowed };
    } else {
      const untagged = own.untagged ?? ONLY_VLAN_1();
      const tagged = own.tagged ?? vlanSetFrom([]);
      const pvid = own.hybridPvid ?? 1;
      const only = (set: VlanSet, vlan: number | undefined) =>
        vlan !== undefined &&
        set.ranges.length === 1 &&
        set.ranges[0]!.from === vlan &&
        set.ranges[0]!.to === vlan;
      // One VLAN without a tag, and at most the voice VLAN with it: a computer behind a phone,
      // not a link to another switch.
      if (only(untagged, pvid) && (tagged.ranges.length === 0 || only(tagged, own.voice)))
        sp = { mode: 'access', accessVlan: pvid };
      else
        sp = {
          mode: 'general',
          ...native(own.hybridPvid, vlanSetAdd(untagged, tagged.ranges)),
          allowed: tagged,
          untagged,
        };
    }
    if (own.voice !== undefined) sp.voiceVlan = own.voice;
    iface.switchport = sp;
    if (defaults.length > 0) iface.defaults = [...(iface.defaults ?? []), ...defaults];
  }

  private accessOf(name: string): PortAccess {
    let own = this.access.get(name);
    if (!own) this.access.set(name, (own = { dot1x: false, mab: false, roles: [] }));
    return own;
  }

  private readInterfaceLine(i: Interface, child: SyntaxNode): boolean {
    const t = child.text;
    let m: RegExpExecArray | null;
    if ((m = /^description\s+(.*)$/.exec(t))) i.description = m[1]!.trim();
    else if (/^(undo )?shutdown$/.test(t)) i.shutdown = t === 'shutdown';
    else if ((m = /^port link-aggregation group\s+(\d+)\b/.exec(t))) {
      // The number is one for the two kinds of LAG: the one of the port, known at the end.
      i.lag = { group: m[1]!, mode: 'on' };
      if (/mode passive/.test(t)) this.lacpPassive.add(i.name);
      this.lagLines.set(i.name, child);
    } else if (t === 'lacp mode passive') this.lacpPassive.add(i.name);
    else if (t === 'link-aggregation mode dynamic') this.dynamic.add(i.name);
    else if (/^(link-aggregation|lacp)\s/.test(t)) return true;
    else if ((m = /^ip address\s+(\S+)\s+(\S+)(\s+sub)?$/.exec(t))) {
      const prefix = maskOrLength(m[2]!);
      if (!isIpv4(m[1]!) || prefix === null) return false;
      i.ipv4.push({ ip: m[1]!, prefix, ...(m[3] ? { secondary: true } : {}) });
    } else if (/^ip address (dhcp|bootp)-alloc$/.test(t)) i.dhcpClient = true;
    else if ((m = /^ip binding vpn-instance\s+(\S+)$/.exec(t))) i.vrf = m[1]!;
    else if (/^dhcp select relay\b/.test(t)) return true;
    else if ((m = /^dhcp relay server-address\s+(\d+\.\S+)/.exec(t)))
      (i.helperAddresses ??= []).push(m[1]!);
    else if ((m = /^vrrp vrid\s+(\d+)\s+(.+)$/.exec(t))) return this.readVrrp(i, m, child);
    else if ((m = /^undo vrrp vrid\s+(\d+)\s+preempt-mode$/.exec(t))) {
      for (const v of i.virtualIps ?? []) if (v.group === Number(m[1])) v.preempt = false;
    } else if (
      (m = /^packet-filter\s+(?:name\s+)?((?:ipv6\s+|mac\s+)?\S+)\s+(inbound|outbound)\b/.exec(t))
    ) {
      const acl = m[1]!.replace(/^mac\s+/, '').replace(/\s+/, ' ');
      this.bindInterface(i, acl, m[2] === 'inbound' ? 'in' : 'out', child);
    } else if ((m = /^ip policy-based-route\s+(\S+)$/.exec(t))) {
      i.policyRouteMap = m[1]!;
      this.context.routing.policyRoutes.push({
        inputDevices: [i.name],
        srcaddr: [],
        dstaddr: [],
        routeMap: m[1]!,
        interface: i.name,
        src: lineSrc(child.line),
      });
      this.features.add('pbr');
      this.refIn(child, m[1]!, 'route-map', 'policy-based-route');
    } else if ((m = /^ospf\s+(\d+)\s+area\s+(\S+)/.exec(t)))
      i.ospf = { ...i.ospf, process: m[1]!, area: areaId(m[2]!) };
    else if ((m = /^ospf cost\s+(\d+)$/.exec(t))) i.ospf = { ...i.ospf, cost: Number(m[1]) };
    else if (/^ospf\s+(network-type|timer|dr-priority|authentication-mode)\b/.test(t)) return true;
    else if (/^(undo )?stp edged-port( enable| disable)?$/.test(t))
      i.stp = { ...i.stp, portfast: !/^undo|disable$/.test(t) };
    else if (/^stp port bpdu-protection( enable)?$/.test(t)) i.stp = { ...i.stp, bpduguard: true };
    else if (/^(undo )?poe enable$/.test(t))
      i.poe = { mode: t === 'poe enable' ? 'auto' : 'never' };
    else if (/^poe\s+(priority|max-power|mode|pd-description)\b/.test(t)) return true;
    else if ((m = /^speed\s+(\S+)$/.exec(t))) i.speed = m[1]!;
    else if ((m = /^duplex\s+(\S+)$/.exec(t))) i.duplex = m[1]!;
    else if ((m = /^mtu\s+(\d+)$/.exec(t))) i.mtu = Number(m[1]);
    else if (/^undo lldp enable$/.test(t))
      i.discovery = { ...i.discovery, lldpTransmit: false, lldpReceive: false };
    else if (
      (m = /^lldp (?:agent \S+ )?admin-status\s+(disable|rx|tx|txrx)$/.exec(t)) &&
      !/agent nearest-(?:non|cust)/.test(t)
    )
      i.discovery = {
        ...i.discovery,
        lldpTransmit: /^tx/.test(m[1]!),
        lldpReceive: /rx$/.test(m[1]!),
      };
    else return this.readAccess(i, child);
    return true;
  }

  private readonly lagLines = new Map<string, SyntaxNode>();

  private readVrrp(i: Interface, m: RegExpExecArray, child: SyntaxNode): boolean {
    const group = Number(m[1]);
    const rest = m[2]!;
    const own = () => (i.virtualIps ?? []).filter((v) => v.group === group);
    let o: RegExpExecArray | null;
    if ((o = /^virtual-ip\s+(\d+\.\S+)$/.exec(rest))) {
      const before = own()[0];
      const vip: VirtualIp = {
        protocol: 'vrrp',
        group,
        ip: o[1]!,
        // The switch takes back its role unless told not to.
        preempt: before?.preempt ?? true,
        ...(before?.priority !== undefined ? { priority: before.priority } : {}),
        ...(before ? { secondary: true } : {}),
        src: lineSrc(child.line),
      };
      (i.virtualIps ??= []).push(vip);
      this.features.add('fhrp');
    } else if ((o = /^priority\s+(\d+)$/.exec(rest)))
      for (const v of own()) v.priority = Number(o[1]);
    else return /^(preempt-mode|timer|track|authentication-mode|source-interface)\b/.test(rest);
    return true;
  }

  /** 802.1X, MAC authentication and port security of a port. */
  private readAccess(i: Interface, child: SyntaxNode): boolean {
    const t = child.text;
    let m: RegExpExecArray | null;
    if (t === 'dot1x') this.accessOf(i.name).dot1x = true;
    else if (t === 'mac-authentication') this.accessOf(i.name).mab = true;
    else if (
      (m =
        /^(dot1x|mac-authentication)\s+(guest-vlan|auth-fail vlan|critical vlan|critical-vlan)\s+(\d+)/.exec(
          t,
        ))
    ) {
      const event = m[2]!.replace(/[- ]vlan$/, '');
      this.accessOf(i.name).roles.push({ event, role: `VLAN ${m[3]}` });
      this.refIn(child, m[3]!, 'vlan', 'vlan ');
    } else if (/^(undo )?(dot1x|mac-authentication)\s/.test(t)) return true;
    else if ((m = /^port-security port-mode\s+(\S+)$/.exec(t))) {
      const mode = m[1]!;
      const byMode = { dot1x: /userlogin/.test(mode), mab: /\bmac\b/.test(mode) };
      if (byMode.dot1x || byMode.mab) this.accessOf(i.name).byMode = byMode;
      else this.security(i).enabled = true;
    } else if ((m = /^port-security max-mac-count\s+(\d+)/.exec(t)))
      this.security(i).maximum = Number(m[1]);
    else if (
      (m = /^port-security mac-address security\s+(sticky\s+)?(\S+)(?:\s+vlan\s+(\d+))?$/.exec(t))
    ) {
      const mac = normalizeMac(m[2]!);
      if (!mac) return false;
      const own = this.security(i);
      if (m[1]) own.sticky = true;
      own.macs.push({ mac, sticky: !!m[1], ...(m[3] ? { vlan: Number(m[3]) } : {}) });
    } else return /^port-security (intrusion-mode|ntk-mode|authorization|mac-move)\b/.test(t);
    return true;
  }

  private security(i: Interface) {
    return (i.portSecurity ??= { enabled: false, sticky: false, macs: [] });
  }

  protected override finishInterfaces(): void {
    for (const i of this.interfaces.values()) {
      const line = this.lagLines.get(i.name);
      if (i.lag && line) {
        const id = i.lag.group;
        const kind = i.switchport?.mode === 'routed' ? 'Route' : 'Bridge';
        const group = `${kind}-Aggregation${id}`;
        const mode = !this.dynamic.has(group)
          ? 'on'
          : this.lacpPassive.has(i.name)
            ? 'passive'
            : 'active';
        i.lag = { group, mode };
        const from = this.indent(line) + line.text.indexOf(' group ') + ' group '.length;
        this.ctx.refAt(line.line, from, from + id.length, 'interface', group);
      }
      const own = this.access.get(i.name);
      if (own) {
        const dot1x =
          (own.dot1x && this.global.dot1x) || (!!own.byMode?.dot1x && this.global.portSecurity);
        const mab = (own.mab && this.global.mab) || (!!own.byMode?.mab && this.global.portSecurity);
        if (dot1x || mab) {
          i.dot1x = { dot1x, mab, ...(own.roles.length > 0 ? { roles: own.roles } : {}) };
          this.features.add('dot1x');
        }
      }
      if (i.portSecurity) i.portSecurity.enabled &&= this.global.portSecurity;
      // The whole switch protects its edge ports from other switches.
      if (this.bpduProtection && i.stp?.portfast) i.stp.bpduguard = true;
    }
    super.finishInterfaces();
    // Every Comware switch routes: it matters when it has more than its own address.
    const routing = [...this.interfaces.values()].filter(
      (i) => i.kind !== 'management' && i.kind !== 'loopback' && i.ipv4.length > 0,
    );
    if (routing.length > 1) this.features.add('ip-routing');
  }

  /** The model is not in the configuration: a switch with PoE has it on for some port. */
  protected override hasPoe(): boolean {
    return [...this.interfaces.values()].some((i) => i.poe?.mode === 'auto');
  }

  /** LLDP runs when "lldp global enable" is written, on 5.20 unless "undo lldp enable" is. */
  protected override discovery(): NonNullable<DeviceModel['discovery']> {
    const old = /^[1-5]\./.test(this.input.version ?? '');
    return {
      lldp: this.lldpRun?.on ?? old,
      cdp: false,
      src: this.lldpRun ? lineSrc(this.lldpRun.line) : [],
      ...(this.lldpRun ? {} : { defaults: ['lldp'] }),
    };
  }

  // ---- routing --------------------------------------------------------------------

  /**
   * "ip route-static 10.0.0.0 8 192.0.2.1 preference 80 description Sede", with a VPN instance
   * before the network or after the next hop, an interface or NULL0.
   */
  private readRoute(node: SyntaxNode) {
    const toks = node.text.split(/\s+/).slice(2);
    let i = 0;
    let vrf: string | undefined;
    if (toks[0] === 'vpn-instance') {
      vrf = toks[1];
      i = 2;
    }
    const ip = toks[i++] ?? '';
    const prefix = maskOrLength(toks[i++] ?? '');
    if (!isIpv4(ip) || prefix === null) return;
    const route: StaticRoute = {
      dst: { ip, prefix },
      enabled: true,
      kind: 'route',
      ...(vrf ? { vrf } : {}),
      src: nodeSrc(node),
    };
    // The next hop can be in another VPN instance.
    if (toks[i] === 'vpn-instance') i += 2;
    if (toks[i] && !isIpv4(toks[i]!)) {
      const raw = /\d$/.test(toks[i]!) ? toks[i]! : `${toks[i]} ${toks[++i] ?? ''}`;
      i++;
      route.device = this.interfaceName(raw);
      if (/^NULL0$/i.test(route.device)) route.blackhole = true;
      this.refInterfaceName(node.line, raw);
    }
    if (toks[i] && isIpv4(toks[i]!)) route.gateway = toks[i++]!;
    if (!route.device && !route.gateway) return;
    for (; i < toks.length; i++) {
      if (toks[i] === 'preference') route.distance = Number(toks[++i]);
      else if (toks[i] === 'description') {
        route.name = toks.slice(i + 1).join(' ');
        break;
      }
    }
    this.context.routing.statics.push(route);
    this.features.add('static-routes');
    this.ctx.understood(node);
  }

  private readComwareOspf(node: SyntaxNode, process: string, options: string) {
    const ospf: Ospf = {
      process,
      networks: [],
      areas: [],
      interfaces: [],
      passiveDefault: false,
      passive: [],
      notPassive: [],
      redistribute: [],
      src: nodeSrc(node),
    };
    const id = /\brouter-id\s+(\S+)/.exec(options)?.[1];
    if (id) ospf.routerId = id;
    this.ctx.understood(node);
    for (const child of node.children) {
      const t = child.text;
      let m: RegExpExecArray | null;
      if (child.kind === 'comment') {
        this.ctx.ignoredAll(child);
        continue;
      }
      if ((m = /^area\s+(\S+)$/.exec(t))) this.readArea(ospf, areaId(m[1]!), child);
      else if (t === 'silent-interface all') ospf.passiveDefault = true;
      else if ((m = /^(undo )?silent-interface\s+(\S+(?:\s\d+)?)$/.exec(t))) {
        (m[1] ? ospf.notPassive : ospf.passive).push(this.interfaceName(m[2]!));
        this.refInterfaceName(child.line, m[2]!);
      } else if (/^default-route-advertise\b/.test(t)) ospf.defaultOriginate = true;
      else if ((m = /^import-route\s+(\S+(?:\s+\d+)?)/.exec(t)))
        ospf.redistribute.push({ ...this.imported(m[1]!, child), src: lineSrc(child.line) });
      else if (
        !/^(bandwidth-reference|description|log-peer-change|preference|graceful-restart|enable)\b/.test(
          t,
        )
      )
        continue;
      this.ctx.understood(child);
    }
    this.context.routing.ospf.push(ospf);
    this.features.add('ospf');
  }

  private imported(protocol: string, child: SyntaxNode) {
    const map = /\broute-policy\s+(\S+)/.exec(child.text)?.[1];
    if (map) this.refIn(child, map, 'route-map', 'route-policy');
    return { protocol, ...(map ? { routeMap: map } : {}) };
  }

  private readArea(ospf: Ospf, area: string, node: SyntaxNode) {
    const type = node.children
      .map((c) => /^(stub|nssa)\b/.exec(c.text)?.[1])
      .find((x) => x !== undefined);
    ospf.areas.push({ id: area, ...(type ? { type } : {}), src: nodeSrc(node) });
    for (const child of node.children) {
      const m = /^network\s+(\S+)\s+(\S+)/.exec(child.text);
      if (m) {
        const wildcard = m[2] === '0' ? '0.0.0.0' : m[2]!;
        ospf.networks.push({
          prefix: wildcardText(m[1]!, wildcard),
          area,
          src: lineSrc(child.line),
        });
        this.ospfNetworks.push({ ospf, ip: m[1]!, wildcard, area });
      } else if (!/^(stub|nssa|abr-summary|description|authentication-mode)\b/.test(child.text))
        continue;
      this.ctx.understood(child);
    }
  }

  protected override finishOspf(): void {
    for (const ospf of this.context.routing.ospf)
      if (this.routerId && !ospf.routerId) ospf.routerId = this.routerId;
    super.finishOspf();
    this.passiveLoopbacks();
  }

  private readComwareBgp(node: SyntaxNode, asn: string) {
    const bgp: Bgp = {
      asn,
      ...(this.routerId ? { routerId: this.routerId } : {}),
      neighbors: [],
      groups: [],
      ranges: [],
      networks: [],
      redistribute: [],
      src: nodeSrc(node),
    };
    this.ctx.understood(node);
    const peer = (address: string, line: number, vrf?: string): BgpNeighbor => {
      const list = isIpv4(address) ? bgp.neighbors : bgp.groups;
      let n = list.find((x) => x.address === address && x.vrf === vrf);
      if (!n) list.push((n = { address, src: lineSrc(line), ...(vrf ? { vrf } : {}) }));
      else n.src = [...n.src, [line, line]];
      return n;
    };
    const read = (children: SyntaxNode[], vrf?: string) => {
      for (const child of children) {
        const t = child.text;
        let m: RegExpExecArray | null;
        if (child.kind === 'comment') {
          this.ctx.ignoredAll(child);
          continue;
        }
        // The addresses of 7.1 and of 5.20.
        if (/^address-family ipv4( unicast)?$|^ipv4-family( unicast)?$/.test(t)) {
          this.ctx.understood(child);
          read(child.children, vrf);
          continue;
        }
        if ((m = /^(?:ip |ipv4-family )vpn-instance\s+(\S+)$/.exec(t))) {
          this.ctx.understood(child);
          read(child.children, m[1]);
          continue;
        }
        if ((m = /^router-id\s+(\S+)$/.exec(t))) bgp.routerId = m[1]!;
        else if ((m = /^group\s+(\S+)(?:\s+(?:external|internal))?$/.exec(t))) {
          peer(m[1]!, child.line, vrf);
          this.ctx.define('peer-group', m[1]!, child.line);
        } else if ((m = /^peer\s+(\S+)\s+(.+)$/.exec(t))) {
          const n = peer(m[1]!, child.line, vrf);
          if (!this.readPeer(n, m[2]!, child)) continue;
        } else if ((m = /^network\s+(\S+)(?:\s+(\d\S*))?(?:\s+route-policy\s+(\S+))?$/.exec(t))) {
          const length = m[2] ? maskOrLength(m[2]) : null;
          bgp.networks.push({
            prefix: length !== null ? `${m[1]}/${length}` : m[1]!,
            ...(m[3] ? { routeMap: m[3] } : {}),
            src: lineSrc(child.line),
          });
          if (m[3]) this.refIn(child, m[3], 'route-map', 'route-policy');
        } else if ((m = /^import-route\s+(\S+(?:\s+\d+)?)/.exec(t)))
          bgp.redistribute.push({ ...this.imported(m[1]!, child), src: lineSrc(child.line) });
        else if (!/^(undo synchronization|log-peer-change|balance|graceful-restart)\b/.test(t))
          continue;
        this.ctx.understood(child);
      }
    };
    read(node.children);
    this.context.routing.bgp = bgp;
    this.features.add('bgp');
  }

  private readPeer(n: BgpNeighbor, rest: string, child: SyntaxNode): boolean {
    let m: RegExpExecArray | null;
    if ((m = /^as-number\s+(\S+)$/.exec(rest))) n.remoteAs = m[1]!;
    else if ((m = /^description\s+(.+)$/.exec(rest))) n.description = m[1]!;
    else if ((m = /^group\s+(\S+)/.exec(rest))) {
      n.group = m[1]!;
      this.refIn(child, m[1]!, 'peer-group', ' group');
    } else if ((m = /^connect-interface\s+(\S+(?:\s\d+)?)/.exec(rest))) {
      n.updateSource = this.interfaceName(m[1]!);
      this.refInterfaceName(child.line, m[1]!);
    } else if ((m = /^route-policy\s+(\S+)\s+(import|export)$/.exec(rest))) {
      if (m[2] === 'import') n.routeMapIn = m[1]!;
      else n.routeMapOut = m[1]!;
      this.refIn(child, m[1]!, 'route-map', 'route-policy');
    } else if ((m = /^(?:ip-)?prefix(?:-list)?\s+(\S+)\s+(import|export)$/.exec(rest))) {
      if (m[2] === 'import') n.prefixListIn = m[1]!;
      else n.prefixListOut = m[1]!;
      this.refIn(child, m[1]!, 'prefix-list', 'prefix');
    } else if (/^reflect-client$/.test(rest)) n.routeReflectorClient = true;
    else if (/^next-hop-local$/.test(rest)) n.nextHopSelf = true;
    else if (/^ignore$/.test(rest)) n.shutdown = true;
    else
      return /^(enable|password|timer|ebgp-max-hop|advertise-community|keep-all-routes|bfd|low-memory-exempt|preferred-value)\b/.test(
        rest,
      );
    return true;
  }

  /** "route-policy" (routes) and "policy-based-route" (packets): the route maps of IOS. */
  private readPolicy(node: SyntaxNode, name: string, action: 'permit' | 'deny', seq: number) {
    const maps = this.context.routing.routeMaps;
    let map = maps.find((r) => r.name === name);
    if (!map) {
      maps.push((map = { name, entries: [], src: [] }));
      this.ctx.define('route-map', name, node.line);
    }
    map.src.push([node.line, node.endLine]);
    this.ctx.understood(node);
    const match: string[] = [];
    const set: string[] = [];
    for (const child of node.children) {
      const m = /^(if-match|apply|description|continue)\s*(.*)$/.exec(child.text);
      if (!m) continue;
      this.ctx.understood(child);
      if (m[1] === 'apply') set.push(m[2]!);
      if (m[1] !== 'if-match') continue;
      match.push(m[2]!);
      const acl = /\bacl\s+(?:name\s+)?(\S+)/.exec(m[2]!)?.[1];
      const list = /\b(?:ip-prefix|prefix-list)\s+(\S+)/.exec(m[2]!)?.[1];
      if (acl) {
        const binding = { kind: 'route-map' as const, name, src: lineSrc(child.line) };
        this.bindings.push({ acl, binding });
        this.refIn(child, acl, 'acl', 'acl');
      }
      if (list) this.refIn(child, list, 'prefix-list', 'prefix');
    }
    map.entries.push({ seq, action, match, set, src: nodeSrc(node) });
  }

  /** "ip prefix-list X index 10 permit 10.0.0.0 8 greater-equal 9 less-equal 24". */
  private readPrefixes(node: SyntaxNode, name: string, rest: string) {
    const m =
      /^(?:index\s+(\d+)\s+)?(permit|deny)\s+(\d+\.\S+)\s+(\d+)(?:\s+greater-equal\s+(\d+))?(?:\s+less-equal\s+(\d+))?$/.exec(
        rest,
      );
    if (!m) return;
    const lists = this.context.routing.prefixLists;
    let list = lists.find((p) => p.name === name);
    if (!list) {
      lists.push((list = { name, entries: [], src: [] }));
      this.ctx.define('prefix-list', name, node.line);
    }
    list.src.push([node.line, node.line]);
    list.entries.push({
      ...(m[1] ? { seq: Number(m[1]) } : {}),
      action: m[2] as 'permit' | 'deny',
      prefix: `${m[3]}/${m[4]}`,
      ...(m[5] ? { ge: Number(m[5]) } : {}),
      ...(m[6] ? { le: Number(m[6]) } : {}),
      src: nodeSrc(node),
    });
    this.ctx.understood(node);
  }

  // ---- access lists ---------------------------------------------------------------

  /**
   * "acl advanced 3000", "acl advanced name OSPITI", and on older releases "acl number 3000
   * name OSPITI". The numbers say the type, and those of IPv6 are apart.
   */
  private readAccessList(node: SyntaxNode) {
    const m =
      /^acl\s+(ipv6\s+)?(?:(number|basic|advanced|mac)\s+)?(?:(\d+)(?:\s+name\s+(\S+))?|name\s+(\S+))(?:\s+match-order\s+\S+)?$/.exec(
        node.text,
      );
    if (!m) return;
    const [, six, word, number, alias, own] = m;
    const n = Number(number);
    const type: Acl['type'] = six
      ? 'ipv6'
      : word === 'mac' || (n >= 4000 && n < 5000)
        ? 'mac'
        : word === 'basic' || (n >= 2000 && n < 3000)
          ? 'standard'
          : 'extended';
    const name = `${six ? 'ipv6 ' : ''}${number ?? own}`;
    const acl = this.aclFor(name, type, node.line);
    acl.src.push([node.line, node.endLine]);
    if (alias) this.aliases.set(alias, name);
    this.ctx.understood(node);
    for (const child of node.children) {
      if (child.kind === 'comment') this.ctx.ignoredAll(child);
      else if (/^(description|step)\s/.test(child.text)) this.ctx.understood(child);
      else {
        const entry = parseComwareRule(child.text, type);
        if (!entry) continue;
        acl.entries.push({ ...entry, src: lineSrc(child.line) });
        this.ctx.understood(child);
        for (const a of [entry.source, entry.destination])
          if (a?.kind === 'object-group') this.ctx.ref(child.line, a.name, 'object-group');
      }
    }
  }

  /** ACLs with a number and a name, used by either. */
  private readonly aliases = new Map<string, string>();

  protected override attachBindings(): void {
    for (const b of this.bindings) b.acl = this.aliases.get(b.acl) ?? b.acl;
    for (const i of this.interfaces.values()) {
      if (i.aclIn) i.aclIn = this.aliases.get(i.aclIn) ?? i.aclIn;
      if (i.aclOut) i.aclOut = this.aliases.get(i.aclOut) ?? i.aclOut;
    }
    super.attachBindings();
    // On an interface, what no rule matches passes, unless the switch is told to deny it.
    for (const acl of this.context.acls)
      if (!this.filterDeny && acl.bindings.some((b) => b.kind === 'interface'))
        acl.implicit = 'permit';
  }

  /** "acl 2000 inbound" on the lines of the remote access. */
  private readLines(node: SyntaxNode, name: string) {
    for (const child of node.children) {
      const m = /^acl\s+(?:(?:basic|advanced)\s+)?(\S+)\s+(inbound|outbound)$/.exec(child.text);
      if (!m) continue;
      this.bindings.push({
        acl: m[1]!,
        binding: {
          kind: 'line',
          line: name,
          direction: m[2] === 'inbound' ? 'in' : 'out',
          src: lineSrc(child.line),
        },
      });
      this.refIn(child, m[1]!, 'acl', 'acl');
      this.ctx.understood(child);
      this.ctx.understood(node);
    }
  }
}

/** "255.255.255.0" or "24": the switch takes both, and writes both. */
function maskOrLength(text: string): number | null {
  if (/^\d{1,2}$/.test(text)) return Number(text) <= 32 ? Number(text) : null;
  return maskToPrefix(text);
}

/** "0" is the area 0.0.0.0, as the switch writes it. */
function areaId(text: string): string {
  if (!/^\d+$/.test(text)) return text;
  const n = Number(text);
  return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
}

/** "10 20 to 30 99": the VLANs of a list, or null when it is not one. */
export function comwareVlans(list: string): VlanRange[] | null {
  const toks = list.trim().split(/\s+/);
  const out: VlanRange[] = [];
  for (let i = 0; i < toks.length; i++) {
    const from = Number(toks[i]);
    const range = toks[i + 1] === 'to';
    const to = range ? Number(toks[i + 2]) : from;
    if (!(from >= 1 && to >= from && to <= 4094)) return null;
    if (range) i += 2;
    out.push({ from, to });
  }
  return out;
}

function addressOf(toks: string[], i: number): { match: AddressMatch; next: number } | null {
  const tok = toks[i];
  if (tok === 'any') return { match: { kind: 'any' }, next: i + 1 };
  if (tok === 'object-group' && toks[i + 1])
    return { match: { kind: 'object-group', name: toks[i + 1]! }, next: i + 2 };
  const wildcard = toks[i + 1];
  if (!tok || !isIpv4(tok) || !wildcard) return null;
  if (wildcard === '0' || wildcard === '0.0.0.0')
    return { match: { kind: 'host', ip: tok }, next: i + 2 };
  if (!isIpv4(wildcard)) return null;
  if (wildcard === '255.255.255.255') return { match: { kind: 'any' }, next: i + 2 };
  return { match: { kind: 'wildcard', ip: tok, wildcard }, next: i + 2 };
}

function portOf(toks: string[], i: number): { match: PortMatch; next: number } | null {
  const op = toks[i] as PortMatch['op'];
  if (!['eq', 'neq', 'lt', 'gt', 'range'].includes(op) || !toks[i + 1]) return null;
  const count = op === 'range' ? 2 : 1;
  return { match: { op, ports: toks.slice(i + 1, i + 1 + count) }, next: i + 1 + count };
}

/** Options with a value after them. */
const OPTION_NAMES: Record<string, string> = { logging: 'log', fragment: 'fragments' };

/**
 * "rule 5 permit tcp source 192.0.2.0 0.0.0.255 destination 198.51.100.10 0 destination-port eq
 * 443 logging": every condition has its word, in any order, and what is not written is any.
 */
export function parseComwareRule(text: string, type: Acl['type']): Omit<AclEntry, 'src'> | null {
  const head = /^rule\s+(?:(\d+)\s+)?(permit|deny|comment)(?:\s+(.*))?$/.exec(text.trim());
  if (!head) return null;
  const seq = head[1] ? { seq: Number(head[1]) } : {};
  const rest = head[3] ?? '';
  if (head[2] === 'comment') return { action: 'remark', remark: rest, options: [], text, ...seq };
  const action = head[2] as 'permit' | 'deny';
  const toks = rest.split(/\s+/).filter(Boolean);
  if (type === 'mac' || type === 'ipv6') return { action, options: toks, text, ...seq };
  const entry: Omit<AclEntry, 'src'> = { action, options: [], text, ...seq };
  let i = 0;
  if (type === 'extended') {
    entry.protocol = toks[i++] ?? 'ip';
    entry.destination = { kind: 'any' };
  }
  entry.source = { kind: 'any' };
  while (i < toks.length) {
    const word = toks[i++]!;
    if (word === 'source' || word === 'destination') {
      const a = addressOf(toks, i);
      if (!a) return null;
      entry[word] = a.match;
      i = a.next;
    } else if (word === 'source-port' || word === 'destination-port') {
      const p = portOf(toks, i);
      if (!p) return null;
      entry[word === 'source-port' ? 'sourcePort' : 'destinationPort'] = p.match;
      i = p.next;
    } else if (word === 'icmp-type') entry.options.unshift(toks[i++] ?? '');
    // "counting" only counts: it changes nothing of what passes.
    else if (word !== 'counting') entry.options.push(OPTION_NAMES[word] ?? word);
  }
  return entry;
}
