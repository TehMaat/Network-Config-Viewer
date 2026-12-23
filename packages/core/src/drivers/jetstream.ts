// TP-Link JetStream and Omada managed switches (#89): T1500, T1600G, T2600G, T3700G and the
// TL-SG, TL-SL, TL-SX that came after them. The commands are close to those of IOS, whose reader
// reads what is the same. The VLANs are not: a port has a list of tagged VLANs, one of untagged
// ones and a PVID, and it stays untagged in VLAN 1 until "no switchport general allowed vlan 1".
// The older firmware (T3700G) has "switchport mode access|trunk|general" instead.

import { isIpv4, maskToPrefix } from '../model/ip';
import { ciscoInterfaceKind, jetstreamInterfaceName } from '../model/names';
import type {
  Acl,
  AclEntry,
  AddressMatch,
  DeviceModel,
  Interface,
  PortMatch,
  StackMember,
  Switchport,
  VirtualIp,
  Vlan,
  VlanSet,
} from '../model/types';
import {
  parseVlanList,
  vlanSetAdd,
  vlanSetFrom,
  vlanSetHas,
  vlanSetNone,
  vlanSetRemove,
} from '../model/vlans';
import { deviceType } from '../rack/devicetypes';
import { tplinkModel } from '../detect/tplink';
import type { SyntaxNode } from '../syntax/types';
import { CiscoReader, wildcardText, type DriverInput } from './cisco';
import { lineSrc, nodeSrc } from './context';

/** Reads a JetStream configuration into the neutral model. */
export function buildJetstreamModel(input: DriverInput): DeviceModel {
  return new JetstreamReader(input).read();
}

/** The name of the VLAN 1 of the switch, that cannot be changed. */
const VLAN_1 = 'System-VLAN';

/** What the lines of a port say of its VLANs, before knowing the rest of the file. */
interface PortVlans {
  /** Only on the older firmware: the newer one has a single kind of port. */
  mode?: 'access' | 'trunk' | 'general';
  access?: number;
  pvid?: number;
  tagged: VlanSet;
  untagged: VlanSet;
  /** "voice vlan" on the port: the VLAN is the one of the switch. */
  voice?: boolean;
  /** "auto-voip 20". */
  voipVlan?: number;
  /** A line says something of its VLANs. */
  written: boolean;
}

interface PortAccess {
  dot1x: boolean;
  mab: boolean;
  /** "dot1x port-control authorized-force": nobody is asked anything. */
  forced: boolean;
  roles: { event: string; role: string }[];
}

interface PendingAcl {
  /** The number or the name in the line. */
  acl: string;
  target: string;
  line: number;
}

const only = (set: VlanSet, vlan: number | undefined) =>
  vlan !== undefined &&
  set.ranges.length === 1 &&
  set.ranges[0]!.from === vlan &&
  set.ranges[0]!.to === vlan;

/** "\"Uffici\"" and "Uffici": the switch writes the quotes when there are spaces. */
const plain = (text: string) =>
  text
    .trim()
    .replace(/^"(.*)"$/, '$1')
    .trim();

class JetstreamReader extends CiscoReader {
  protected override readonly vendor = 'tplink' as const;
  private readonly portVlans = new Map<string, PortVlans>();
  private readonly access = new Map<string, PortAccess>();
  private readonly aclIds = new Map<string, Acl>();
  private readonly aclBinds: PendingAcl[] = [];
  private readonly helpers: { vlan: number; ip: string; line: number }[] = [];
  private managementVlan?: number;
  private dot1xRuns = false;
  private routed = new Set<string>();

  protected override interfaceName(raw: string): string {
    return jetstreamInterfaceName(raw);
  }

  protected override readTop(node: SyntaxNode): void {
    const t = node.text;
    let m: RegExpExecArray | null;
    if (node.kind === 'comment') {
      // The first line has the model of the switch.
      if (t.startsWith('!') && this.input.model && t.includes(this.input.model))
        this.ctx.understood(node);
      else this.ctx.ignoredAll(node);
    } else if (/^Press any key to continue/.test(t)) this.ctx.ignoredAll(node);
    else if ((m = /^hostname\s+(.+)$/.exec(t))) {
      this.hostname = plain(m[1]!);
      this.ctx.understood(node);
    } else if ((m = /^location\s+(.+)$/.exec(t))) {
      const text = plain(m[1]!);
      if (text) this.location = { text, src: nodeSrc(node) };
      this.ctx.understood(node);
    } else if ((m = /^switch\s+(\d+)\s+provision\s+(\S+)$/.exec(t))) {
      this.provision.push({
        member: Number(m[1]),
        model: tplinkModel(m[2]!),
        src: nodeSrc(node),
      });
      this.ctx.understood(node);
    } else if ((m = /^vlan\s+([\d,\s-]+)$/.exec(t))) {
      this.readVlanBlock(node, m[1]!);
      for (const v of this.vlans.values()) if (v.name) v.name = plain(v.name);
    } else if ((m = /^ip management-vlan\s+(\d+)$/.exec(t))) {
      this.managementVlan = Number(m[1]);
      this.vlanRef(node, m[1]!);
      this.ctx.understood(node);
    } else if ((m = /^voice vlan\s+(\d+)$/.exec(t))) {
      this.voiceVlanGlobal = Number(m[1]);
      this.vlanRef(node, m[1]!);
      this.ctx.understood(node);
    } else if (/^voice vlan (?:priority|aging)\s|^auto-voip$/.test(t)) this.ctx.understood(node);
    else if ((m = /^(no )?lldp$/.exec(t))) {
      this.lldpRun = { on: !m[1], line: node.line };
      this.ctx.understood(node);
    } else if (/^dot1x(?: system-auth-control)?$/.test(t)) {
      this.dot1xRuns = true;
      this.ctx.understood(node);
    } else if (
      (m = /^mac address-table static\s+(\S+)\s+vid\s+(\d+)\s+interface\s+(.+)$/.exec(t))
    ) {
      this.vlanRef(node, m[2]!, t.indexOf(' vid '));
      this.portRef(node, m[3]!);
      this.ctx.understood(node);
    } else if ((m = /^ip dhcp relay vlan\s+(\d+)\s+helper-address\s+(\S+)$/.exec(t))) {
      this.helpers.push({ vlan: Number(m[1]), ip: m[2]!, line: node.line });
      this.vlanRef(node, m[1]!);
      this.ctx.understood(node);
    } else if (/^service dhcp relay$/.test(t)) this.ctx.understood(node);
    else if ((m = /^interface\s+(.+)$/.exec(t))) this.readInterface(node, m[1]!);
    else if ((m = /^router ospf(?:\s+(\S+))?$/.exec(t))) this.readJetstreamOspf(node, m[1] ?? '');
    else if (/^access-list\s/.test(t)) this.readAccessList(node);
    else if (/^(?:end|exit|no ip routing|ip routing|ip route\s.*)$/.test(t)) super.readTop(node);
  }

  // ---- references -----------------------------------------------------------------

  private vlanRef(node: SyntaxNode, id: string, after = 0) {
    this.ctx.ref(node.line, id, 'vlan', this.indent(node) + after);
  }

  /** The VLANs of a list, every number that points to its block; null when it is not a list. */
  private vlanList(node: SyntaxNode, list: string) {
    const ranges = parseVlanList(list);
    if (!ranges) return null;
    const raw = this.input.lines[node.line - 1] ?? '';
    const start = raw.indexOf(list);
    for (const n of list.matchAll(/\d+/g))
      this.ctx.refAt(node.line, start + n.index, start + n.index + n[0].length, 'vlan', n[0]);
    return ranges;
  }

  /** "gigabitEthernet 1/0/5" at the end of a line. */
  private portRef(node: SyntaxNode, name: string) {
    const from = (this.input.lines[node.line - 1] ?? '').lastIndexOf(name);
    if (from >= 0)
      this.ctx.refAt(node.line, from, from + name.length, 'interface', this.interfaceName(name));
  }

  // ---- ports ----------------------------------------------------------------------

  protected override readInterface(node: SyntaxNode, rawName: string): void {
    // "interface range ..." is only typed: the switch writes every port by itself.
    if (/^range\s/.test(rawName)) return;
    const name = this.interfaceName(rawName);
    const i: Interface = {
      name,
      kind: ciscoInterfaceKind(name),
      shutdown: false,
      ipv4: [],
      src: nodeSrc(node),
    };
    if (i.kind === 'svi') i.vlanId = Number(/\d+$/.exec(name)![0]);
    this.ctx.understood(node);
    this.ctx.define('interface', name, node.line);
    const vlans: PortVlans = {
      tagged: vlanSetNone(),
      untagged: vlanSetFrom([{ from: 1, to: 1 }]),
      written: false,
    };
    this.portVlans.set(name, vlans);
    for (const child of node.children) {
      if (child.kind === 'comment') this.ctx.ignoredAll(child);
      else if (child.text === 'exit' || /^Press any key to continue/.test(child.text))
        this.ctx.ignored(child.line);
      else if (this.readPortVlans(vlans, child)) {
        vlans.written = true;
        this.ctx.understood(child);
      } else if (this.readInterfaceLine(i, vlans, child)) this.ctx.understood(child);
    }
    this.interfaces.set(name, i);
  }

  private readPortVlans(own: PortVlans, child: SyntaxNode): boolean {
    const t = child.text;
    let m: RegExpExecArray | null;
    if (
      (m = /^switchport (?:general|trunk) allowed vlan\s+([\d,-]+)(?:\s+(tagged|untagged))?$/.exec(
        t,
      ))
    ) {
      const list = this.vlanList(child, m[1]!);
      if (!list) return false;
      const untagged = m[2] === 'untagged';
      own.tagged = untagged ? vlanSetRemove(own.tagged, list) : vlanSetAdd(own.tagged, list);
      own.untagged = untagged ? vlanSetAdd(own.untagged, list) : vlanSetRemove(own.untagged, list);
    } else if ((m = /^no switchport (?:general|trunk) allowed vlan\s+([\d,-]+)$/.exec(t))) {
      const list = this.vlanList(child, m[1]!);
      if (!list) return false;
      own.tagged = vlanSetRemove(own.tagged, list);
      own.untagged = vlanSetRemove(own.untagged, list);
    } else if ((m = /^switchport (?:pvid|trunk native vlan)\s+(\d+)$/.exec(t))) {
      own.pvid = Number(m[1]);
      this.vlanRef(child, m[1]!);
    } else if ((m = /^switchport access vlan\s+(\d+)$/.exec(t))) {
      own.access = Number(m[1]);
      this.vlanRef(child, m[1]!);
    } else if ((m = /^switchport mode\s+(access|trunk|general)$/.exec(t)))
      own.mode = m[1] as 'access' | 'trunk' | 'general';
    else return false;
    return true;
  }

  private readInterfaceLine(i: Interface, vlans: PortVlans, child: SyntaxNode): boolean {
    const t = child.text;
    let m: RegExpExecArray | null;
    if ((m = /^description\s+(.*)$/.exec(t))) i.description = plain(m[1]!);
    else if (/^(no )?shutdown$/.test(t)) i.shutdown = t === 'shutdown';
    else if (t === 'no switchport') this.routed.add(i.name);
    else if (/^switchport$|^(no )?switchport (?:acceptable frame|check ingress)\b/.test(t))
      return true;
    else if ((m = /^channel-group\s+(\d+)\s+mode\s+(on|active|passive)$/.exec(t))) {
      const group = `Port-channel${m[1]}`;
      i.lag = { group, mode: m[2]! };
      this.refInterface(child.line, m[1]!, group);
    } else if ((m = /^speed\s+(\S+)$/.exec(t))) i.speed = m[1]!;
    else if ((m = /^duplex\s+(\S+)$/.exec(t))) i.duplex = m[1]!;
    else if ((m = /^ip address\s+(\S+)\s+(\S+)(\s+secondary)?$/.exec(t))) {
      const prefix = maskToPrefix(m[2]!);
      if (!isIpv4(m[1]!) || prefix === null) return false;
      i.ipv4.push({ ip: m[1]!, prefix, ...(m[3] ? { secondary: true } : {}) });
    } else if (/^ip address-alloc (?:dhcp|bootp)$/.test(t)) i.dhcpClient = true;
    else if ((m = /^ip helper-address\s+(\S+)$/.exec(t))) (i.helperAddresses ??= []).push(m[1]!);
    else if ((m = /^ip vrrp vrid\s+(\d+)(?:\s+(.+))?$/.exec(t))) return this.readVrrp(i, m, child);
    else if ((m = /^ip ospf cost\s+(\d+)$/.exec(t))) i.ospf = { ...i.ospf, cost: Number(m[1]) };
    else if ((m = /^power inline supply\s+(enable|disable)$/.exec(t)))
      i.poe = { mode: m[1] === 'enable' ? 'auto' : 'never' };
    else if (/^power inline (?:priority|consumption)\s/.test(t)) return true;
    else if (t === 'spanning-tree') return true;
    else if ((m = /^spanning-tree common-config\b(?:.*\bportfast (enable|disable)\b)?/.exec(t))) {
      if (m[1]) i.stp = { ...i.stp, portfast: m[1] === 'enable' };
    } else if (t === 'spanning-tree bpduguard') i.stp = { ...i.stp, bpduguard: true };
    else if ((m = /^(no )?lldp (receive|transmit)$/.exec(t)))
      i.discovery = {
        ...i.discovery,
        ...(m[2] === 'transmit' ? { lldpTransmit: !m[1] } : { lldpReceive: !m[1] }),
      };
    else if (t === 'voice vlan') vlans.voice = true;
    else if ((m = /^auto-voip\s+(\d+)$/.exec(t))) {
      vlans.voipVlan = Number(m[1]);
      this.vlanRef(child, m[1]!);
    } else if (/^dot1x(?:\s|$)/.test(t)) return this.readDot1x(i, child);
    else if ((m = /^mac address-table max-mac-count\s+(.+)$/.exec(t))) this.readMaxMacs(i, m[1]!);
    else if ((m = /^access-list bind(?: acl)?\s+(.+)$/.exec(t)))
      this.aclBinds.push({ acl: plain(m[1]!), target: i.name, line: child.line });
    else return false;
    return true;
  }

  private readVrrp(i: Interface, m: RegExpExecArray, child: SyntaxNode): boolean {
    const group = Number(m[1]);
    const rest = m[2] ?? '';
    const own = (i.virtualIps ?? []).filter((v) => v.group === group);
    const ip = /^virtual-ip\s+(\d+\.\S+)(\s+secondary)?$/.exec(rest);
    const priority = /^priority\s+(\d+)$/.exec(rest);
    if (ip) {
      const like = own[0];
      const v: VirtualIp = {
        protocol: 'vrrp',
        group,
        ip: ip[1]!,
        ...(ip[2] ? { secondary: true } : {}),
        ...(like?.priority !== undefined ? { priority: like.priority } : {}),
        ...(like?.preempt ? { preempt: true } : {}),
        src: lineSrc(child.line),
      };
      (i.virtualIps ??= []).push(v);
      this.features.add('fhrp');
    } else if (priority) for (const v of own) v.priority = Number(priority[1]);
    else if (/^preempt-mode\b/.test(rest)) for (const v of own) v.preempt = true;
    else return /^$|^(?:description|timer-advertise|authentication-mode)\s/.test(rest);
    return true;
  }

  private readDot1x(i: Interface, child: SyntaxNode): boolean {
    const t = child.text;
    let own = this.access.get(i.name);
    if (!own)
      this.access.set(i.name, (own = { dot1x: false, mab: false, forced: false, roles: [] }));
    const guest = /^dot1x guest-vlan\s+(\d+)$/.exec(t);
    const control = /^dot1x port-control\s+(\S+)$/.exec(t);
    if (t === 'dot1x') own.dot1x = true;
    else if (t === 'dot1x mab') own.mab = true;
    else if (guest) {
      own.roles.push({ event: 'guest-vlan', role: `VLAN ${guest[1]}` });
      this.vlanRef(child, guest[1]!);
    } else if (control) own.forced = control[1] === 'authorized-force';
    else return /^dot1x (?:port-method|max-req|quiet-period|timeout)\b/.test(t);
    return true;
  }

  /** "max-number 2 exceed-max-learned enable mode permanent status drop". */
  private readMaxMacs(i: Interface, rest: string) {
    const word = (key: string) => new RegExp(String.raw`\b${key}\s+(\S+)`).exec(rest)?.[1];
    const status = word('status');
    const before = i.portSecurity;
    const max = word('max-number');
    i.portSecurity = {
      enabled: status ? status !== 'disable' : (before?.enabled ?? false),
      // The addresses learnt stay in the configuration also after a restart.
      sticky: word('mode') === 'permanent' || (before?.sticky ?? false),
      macs: [],
      ...((max ?? before?.maximum) !== undefined
        ? { maximum: max !== undefined ? Number(max) : before!.maximum! }
        : {}),
    };
  }

  // ---- everything read ------------------------------------------------------------

  protected override finishInterfaces(): void {
    super.finishInterfaces();
    const ports = [...this.interfaces.values()].filter(
      (i) => i.kind === 'physical' || i.kind === 'lag',
    );
    for (const i of ports) this.setSwitchport(i);
    for (const i of ports) {
      const lag = i.lag && this.interfaces.get(i.lag.group);
      if (lag) {
        // The VLANs of a member are those of its LAG; a LAG without lines of its own has those
        // written on its members.
        if (!this.portVlans.get(lag.name)?.written && this.portVlans.get(i.name)?.written)
          lag.switchport = i.switchport!;
        else i.switchport = lag.switchport ?? i.switchport!;
      }
      const own = this.access.get(i.name);
      if (own && this.dot1xRuns && !own.forced && (own.dot1x || own.mab)) {
        i.dot1x = {
          dot1x: own.dot1x,
          mab: own.mab,
          ...(own.roles.length > 0 ? { roles: own.roles } : {}),
        };
        this.features.add('dot1x');
      }
      if (i.portSecurity) this.features.add('port-security');
    }
    for (const { vlan, ip, line } of this.helpers) {
      const svi = this.interfaces.get(`Vlan${vlan}`);
      if (!svi) continue;
      (svi.helperAddresses ??= []).push(ip);
      svi.src = [...svi.src, [line, line]];
    }
    for (const i of this.interfaces.values())
      if (i.kind === 'svi' && i.ipv4.length > 0) this.features.add('svi');
    this.finishAcls();
  }

  /** The two lists and the PVID, in the words of the app. */
  private setSwitchport(i: Interface) {
    if (this.routed.has(i.name)) {
      i.switchport = { mode: 'routed' };
      return;
    }
    const own = this.portVlans.get(i.name) ?? {
      tagged: vlanSetNone(),
      untagged: vlanSetFrom([{ from: 1, to: 1 }]),
      written: false,
    };
    const defaults: string[] = [];
    if (own.mode === 'access') {
      i.switchport = { mode: 'access', accessVlan: own.access ?? 1 };
      if (own.access === undefined) defaults.push('switchport.accessVlan');
    } else {
      const { tagged, untagged } = own;
      const pvid = own.pvid ?? 1;
      const wanted = own.voipVlan ?? (own.voice ? this.voiceVlanGlobal : undefined);
      const phones = wanted ?? this.voiceVlanGlobal;
      let sp: Switchport;
      if (
        own.mode !== 'trunk' &&
        only(untagged, pvid) &&
        (tagged.ranges.length === 0 || only(tagged, phones))
      ) {
        // One VLAN without a tag, and at most the one of the phones with it: a computer.
        sp = { mode: 'access', accessVlan: pvid };
        const voice = wanted ?? (tagged.ranges.length > 0 ? phones : undefined);
        if (voice !== undefined) sp.voiceVlan = voice;
        if (own.pvid === undefined) defaults.push('switchport.accessVlan');
        if (!own.mode && !own.written) defaults.push('switchport.mode');
      } else {
        // Without its PVID in the lists, what comes without a tag is thrown away.
        const carried = vlanSetAdd(untagged, tagged.ranges);
        const native = vlanSetHas(carried, pvid) ? { nativeVlan: pvid } : {};
        if (own.pvid === undefined && native.nativeVlan) defaults.push('switchport.nativeVlan');
        sp =
          own.mode === 'trunk' || untagged.ranges.length === 0 || only(untagged, pvid)
            ? { mode: 'trunk', ...native, allowed: carried }
            : { mode: 'general', ...native, allowed: tagged, untagged };
        if (wanted !== undefined) sp.voiceVlan = wanted;
      }
      i.switchport = sp;
    }
    if (defaults.length > 0) i.defaults = [...(i.defaults ?? []), ...defaults];
  }

  protected override finishVlans(): Vlan[] {
    const vlans = super.finishVlans();
    const first = vlans.find((v) => v.id === 1);
    if (first && (first.implicit || !first.name)) first.name = VLAN_1;
    return vlans;
  }

  /** LLDP is off until "lldp" is written; the switch knows nothing of CDP. */
  protected override discovery(): NonNullable<DeviceModel['discovery']> {
    return {
      lldp: this.lldpRun?.on ?? false,
      cdp: false,
      src: this.lldpRun ? lineSrc(this.lldpRun.line) : [],
      ...(this.lldpRun ? {} : { defaults: ['lldp'] }),
    };
  }

  protected override management(): ReturnType<CiscoReader['management']> {
    const i = this.interfaces.get(`Vlan${this.managementVlan}`);
    if (i && !i.shutdown && i.ipv4[0])
      return { management: { ip: i.ipv4[0].ip, interface: i.name } };
    return super.management();
  }

  protected override hasPoe(): boolean {
    const model = this.input.model ?? this.provision[0]?.model;
    if (!model) return false;
    // The library has not marked the ports of every PoE model, but the name says it: 28PS,
    // 28MPS, 2428P, 3428XMP.
    return !!deviceType(model)?.ports.some((p) => p.poe) || /\d[A-Z]{0,2}P/.test(model);
  }

  protected override stackMembers(): StackMember[] {
    const members = super.stackMembers();
    return members.length > 0
      ? members
      : [{ member: 1, ...(this.input.model ? { model: this.input.model } : {}), src: [] }];
  }

  /** "1/0/25": the uplinks are the last ports, also when they are as fast as the others. */
  protected override placePorts(physical: readonly Interface[]): void {
    super.placePorts(physical);
    const last = new Map<number, number>();
    for (const { position: p } of physical)
      if (p) last.set(p.member, Math.max(last.get(p.member) ?? 0, p.port));
    for (const { position: p } of physical) {
      if (!p) continue;
      const top = last.get(p.member)!;
      const front = [48, 24, 16, 8].find((n) => top > n && top <= n * 1.34);
      if (front && p.port > front) p.uplink = true;
    }
  }

  // ---- routing --------------------------------------------------------------------

  private readJetstreamOspf(node: SyntaxNode, process: string) {
    this.readOspf(node, process);
    const ospf = this.context.routing.ospf.at(-1)!;
    if (!process) delete ospf.process;
    // "network" takes a wildcard mask and a subnet mask too.
    this.ospfNetworks
      .filter((n) => n.ospf === ospf)
      .forEach((n, k) => {
        if (maskToPrefix(n.wildcard) === null || n.wildcard === '0.0.0.0') return;
        n.wildcard = invert(n.wildcard);
        ospf.networks[k]!.prefix = wildcardText(n.ip, n.wildcard);
      });
  }

  protected override finishOspf(): void {
    super.finishOspf();
    this.passiveLoopbacks();
  }

  // ---- access lists ---------------------------------------------------------------

  /**
   * "access-list create 500 name \"Ospiti\"", then its rules, "access-list ip 500 rule 10 deny
   * ...", and the ports it is bound to. The older firmware creates it with its first rule.
   */
  private readAccessList(node: SyntaxNode) {
    const t = node.text;
    const id = String.raw`("[^"]+"|\S+)`;
    let m: RegExpExecArray | null;
    if ((m = new RegExp(String.raw`^access-list create\s+(\d+)(?:\s+name\s+${id})?$`).exec(t))) {
      const acl = this.aclOf(m[1]!, node.line, m[2] ? plain(m[2]) : undefined);
      acl.type = aclType(Number(m[1]));
      acl.src.push([node.line, node.line]);
    } else if (
      (m = new RegExp(
        String.raw`^access-list (ip|mac|combined|ipv6|standard|extended)\s+${id}\s+(.+)$`,
      ).exec(t))
    ) {
      const type = m[1] === 'mac' || m[1] === 'ipv6' ? m[1] : 'extended';
      const entry = parseJetstreamRule(m[3]!, type, t);
      if (!entry) return;
      const acl = this.aclOf(plain(m[2]!), node.line);
      acl.type = type;
      acl.src.push([node.line, node.line]);
      acl.entries.push({ ...entry, src: nodeSrc(node) });
    } else if ((m = new RegExp(String.raw`^access-list bind\s+${id}\s+(.+)$`).exec(t))) {
      const targets = bindTargets(m[2]!);
      if (!targets) return;
      for (const target of targets)
        this.aclBinds.push({ acl: plain(m[1]!), target, line: node.line });
    } else return;
    this.ctx.understood(node);
  }

  /** An access list by its number or by its name. */
  private aclOf(key: string, line: number, name?: string): Acl {
    const known = this.aclIds.get(key) ?? this.context.acls.find((a) => a.name === key);
    if (known) return known;
    const acl = this.aclFor(name ?? key, 'extended', line);
    this.aclIds.set(key, acl);
    if (name) this.ctx.define('acl', key, line);
    return acl;
  }

  /** An access list filters what comes in from a port, or from a VLAN. */
  private finishAcls() {
    for (const { acl: key, target, line } of this.aclBinds) {
      const acl = this.aclIds.get(key) ?? this.context.acls.find((a) => a.name === key);
      const name = acl?.name ?? key;
      const i = this.interfaces.get(target);
      if (i) {
        i.aclIn ??= name;
        if (!i.src.some((r) => r[0] <= line && line <= r[1])) i.src = [...i.src, [line, line]];
      }
      this.bindings.push({
        acl: name,
        binding: { kind: 'interface', interface: target, direction: 'in', src: lineSrc(line) },
      });
      const raw = this.input.lines[line - 1] ?? '';
      this.ctx.ref(line, key, 'acl', raw.indexOf('bind') + 4);
      for (const p of raw.matchAll(/\d+\/\d+\/\d+(?=$|[\s,])/g)) {
        const own = [...this.interfaces.keys()].find((n) => n.endsWith(`t${p[0]}`));
        if (own) this.ctx.refAt(line, p.index, p.index + p[0].length, 'interface', own);
      }
    }
  }
}

/** 0–499 MAC, 500–999 IP, 1000–1499 combined, 1500–1999 IPv6, 2000–2499 content of the packet. */
function aclType(id: number): Acl['type'] {
  return id < 500 ? 'mac' : id >= 1500 && id < 2000 ? 'ipv6' : 'extended';
}

/** "interface vlan 4 gigabitEthernet 1/0/3,1/0/5-6": the names of the ports and of the VLANs. */
function bindTargets(text: string): string[] | null {
  const words = text.replace(/^interface\s+/, '').split(/\s+/);
  const out: string[] = [];
  for (let k = 0; k < words.length; k += 2) {
    const [kind, list] = [words[k]!, words[k + 1]];
    if (!list) return null;
    if (kind === 'vlan') {
      const ranges = parseVlanList(list);
      if (!ranges) return null;
      for (const r of ranges) for (let id = r.from; id <= r.to; id++) out.push(`Vlan${id}`);
      continue;
    }
    for (const token of list.split(',')) {
      const run = /^((?:\d+\/\d+\/)?)(\d+)(?:-(?:\d+\/\d+\/)?(\d+))?$/.exec(token);
      if (!run) return null;
      for (let n = Number(run[2]); n <= Number(run[3] ?? run[2]); n++)
        out.push(jetstreamInterfaceName(`${kind} ${run[1]}${n}`));
    }
  }
  return out.length > 0 ? out : null;
}

function invert(mask: string): string {
  return mask
    .split('.')
    .map((b) => 255 - Number(b))
    .join('.');
}

const PROTOCOLS: Record<string, string> = {
  '1': 'icmp',
  '2': 'igmp',
  '6': 'tcp',
  '17': 'udp',
  '47': 'gre',
  '50': 'esp',
  '51': 'ahp',
  '89': 'ospf',
};

function address(ip: string | undefined, mask: string | undefined): AddressMatch {
  if (!ip) return { kind: 'any' };
  if (!isIpv4(ip)) return { kind: 'other', text: mask ? `${ip} ${mask}` : ip };
  const prefix = mask ? maskToPrefix(mask) : 32;
  if (prefix === null) return { kind: 'wildcard', ip, wildcard: invert(mask!) };
  if (prefix === 0) return { kind: 'any' };
  return prefix === 32 ? { kind: 'host', ip } : { kind: 'subnet', ip, prefix };
}

/** "d-port 1024 d-port-mask fc00" is 1024-2047; a mask with holes is kept as it is written. */
function port(value: string, mask: string | undefined): PortMatch | null {
  const bits = mask === undefined ? 0xffff : parseInt(mask, 16);
  const rest = ~bits & 0xffff;
  if (!/^\d+$/.test(value) || Number.isNaN(bits) || (rest & (rest + 1)) !== 0) return null;
  const from = Number(value) & bits;
  return rest === 0
    ? { op: 'eq', ports: [String(from)] }
    : { op: 'range', ports: [String(from), String(from + rest)] };
}

/**
 * A rule: "rule 10 permit logging disable sip 192.0.2.0 sip-mask 255.255.255.0 protocol 6 d-port
 * 443 d-port-mask ffff". The masks are subnet masks, and what is not written is anything.
 */
export function parseJetstreamRule(
  text: string,
  type: 'extended' | 'mac' | 'ipv6',
  full = text,
): Omit<AclEntry, 'src'> | null {
  const toks: string[] = text.match(/"[^"]*"|\S+/g) ?? [];
  const at = toks.indexOf('rule');
  const action = toks.find((w) => w === 'permit' || w === 'deny') as 'permit' | 'deny' | undefined;
  if (at < 0 || !action) return null;
  const seq = Number(toks[at + 1]);
  const values = new Map<string, string>();
  const options: string[] = [];
  let before = '';
  const from = toks.indexOf(action) + 1;
  for (let k = from; k < toks.length; k += 2) {
    const value = toks[k + 1];
    if (value === undefined) return null;
    // The older firmware and "show access-list" write "smask" and "dmask" after sip and dip.
    const key = toks[k]!.replace(/^([sd])mask$/, (_, x: string) =>
      before.endsWith('mac') ? `${x}mac-mask` : `${x}ip-mask`,
    );
    before = key;
    values.set(key, value);
  }
  const take = (key: string) => {
    const v = values.get(key);
    values.delete(key);
    return v;
  };
  if (take('logging') === 'enable') options.push('log');
  const base = {
    ...(Number.isNaN(seq) ? {} : { seq }),
    action,
    text: full,
  };
  if (type !== 'extended') {
    for (const [k, v] of values) options.push(k, v);
    return { ...base, options };
  }
  const source = address(take('sip'), take('sip-mask'));
  const destination = address(take('dip'), take('dip-mask'));
  const protocol = take('protocol');
  const ports: Partial<Pick<AclEntry, 'sourcePort' | 'destinationPort'>> = {};
  for (const [key, field] of [
    ['s-port', 'sourcePort'],
    ['d-port', 'destinationPort'],
  ] as const) {
    const value = take(key);
    const mask = take(`${key}-mask`);
    if (value === undefined) continue;
    const match = port(value, mask);
    if (match) ports[field] = match;
    else options.push(key, value, `${key}-mask`, mask!);
  }
  if (take('frag') === 'enable') options.push('fragments');
  const time = take('tseg');
  if (time && !/^"?no limit"?$/i.test(time)) options.push('time-range', plain(time));
  const names: Record<string, string> = { pre: 'precedence' };
  for (const [k, v] of values) options.push(names[k] ?? k, v);
  return {
    ...base,
    protocol: protocol ? (PROTOCOLS[protocol] ?? protocol) : 'ip',
    source,
    destination,
    ...ports,
    options,
  };
}
