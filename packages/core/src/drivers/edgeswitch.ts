// Ubiquiti EdgeSwitch (#91), a FASTPATH system. Every port has a list of VLANs ("vlan
// participation include"), which of them have a tag ("vlan tagging") and a PVID, and it stays in
// VLAN 1 until "vlan participation exclude 1". Only what is not a default is written, so a port
// with nothing of its own is missing from the file: it is added when the model is known.

import { isIpv4, maskToPrefix } from '../model/ip';
import { edgeswitchInterfaceKind, edgeswitchInterfaceName, normalizeMac } from '../model/names';
import type { Acl, DeviceModel, Interface, StackMember, VlanRange, VlanSet } from '../model/types';
import {
  parseVlanList,
  vlanSetAdd,
  vlanSetAll,
  vlanSetFrom,
  vlanSetNone,
  vlanSetRemove,
} from '../model/vlans';
import { deviceType } from '../rack/devicetypes';
import type { SyntaxNode } from '../syntax/types';
import { CiscoReader, parseAclEntry, type DriverInput } from './cisco';
import { lineSrc, nodeSrc } from './context';
import { switchportOfLists } from './portvlans';

/** Reads an EdgeSwitch configuration into the neutral model. */
export function buildEdgeswitchModel(input: DriverInput): DeviceModel {
  return new EdgeswitchReader(input).read();
}

/** The interface of "network parms": the address of the switch itself. */
const NETWORK = 'network';

/** What the lines of a port say of its VLANs, before knowing the rest of the file. */
interface PortVlans {
  /** Only on the newer firmware; without it the port is a "general" one. */
  mode?: 'access' | 'trunk' | 'general';
  access?: number;
  native?: number;
  allowed?: VlanSet;
  pvid?: number;
  /** The VLANs it carries, and those it would send with a tag. */
  member: VlanSet;
  tagged: VlanSet;
  /** "vlan acceptframe vlanonly": what comes without a tag is thrown away. */
  taggedOnly?: boolean;
  voice?: number;
  written: boolean;
}

interface PortAccess {
  /** "dot1x port-control force-authorized": nobody is asked anything. */
  control?: string;
  mab: boolean;
  roles: { event: string; role: string }[];
}

/** 'Uffici', "Uffici" and Uffici: the switch writes the quotes. */
const plain = (text: string) =>
  text
    .trim()
    .replace(/^(["'])(.*)\1$/, '$2')
    .trim();

const NAME = String.raw`("[^"]+"|'[^']+'|\S+)`;
const ACCESS_GROUP = new RegExp(
  String.raw`^(?:ip|ipv6|mac) (?:access-group|traffic-filter)\s+${NAME}(?:\s+vlan\s+(\d+))?\s+(in|out)(?:\s+(?:sequence\s+)?(\d+))?$`,
);

class EdgeswitchReader extends CiscoReader {
  protected override readonly vendor = 'ubiquiti' as const;
  private readonly portVlans = new Map<string, PortVlans>();
  private readonly access = new Map<string, PortAccess>();
  /** "vlan routing 10 1": the VLAN of the interface 4/1, with the line. */
  private readonly routingVlans = new Map<string, { vlan: number; line: number }>();
  private readonly staticLags = new Map<string, boolean>();
  /** The commands for every port at once. */
  private readonly allPorts: ((own: PortVlans) => void)[] = [];
  private readonly allBinds: { acl: string; direction: 'in' | 'out'; line: number }[] = [];
  private readonly helpers: { ip: string; line: number }[] = [];
  private network?: Interface;
  private dot1xRuns = false;
  private dot1xAll?: string;
  private portSecurityRuns = false;
  private bpduguardLine?: number;
  private lldpLine?: number;

  protected override interfaceName(raw: string): string {
    const name = edgeswitchInterfaceName(raw);
    const routed = this.routingVlans.get(name);
    return routed ? `vlan${routed.vlan}` : name;
  }

  protected override readTop(node: SyntaxNode): void {
    const t = node.text;
    let m: RegExpExecArray | null;
    if (node.kind === 'comment') {
      // The first lines have the model and the version of the switch.
      if (/^!\s?System (?:Description|Software Version)\s/.test(t)) this.ctx.understood(node);
      else this.ctx.ignoredAll(node);
    } else if (/^(?:configure|exit|enable|stack)$/.test(t)) this.ctx.ignoredAll(node);
    else if ((m = /^(?:hostname|snmp-server sysname)\s+(.+)$/.exec(t))) {
      this.hostname ??= plain(m[1]!);
      this.ctx.understood(node);
    } else if ((m = /^snmp-server location\s+(.+)$/.exec(t))) {
      const text = plain(m[1]!);
      if (text) this.location = { text, src: nodeSrc(node) };
      this.ctx.understood(node);
    } else if (t === 'vlan database') this.readVlanDatabase(node);
    else if (/^network\s/.test(t)) this.readNetwork(node);
    else if (/^(?:no )?voice vlan$|^set igmp(?:\s|$)/.test(t)) this.ctx.understood(node);
    else if (t === 'dot1x system-auth-control') {
      this.dot1xRuns = true;
      this.ctx.understood(node);
    } else if ((m = /^dot1x port-control all\s+(\S+)$/.exec(t))) {
      this.dot1xAll = m[1]!;
      this.ctx.understood(node);
    } else if (t === 'port-security') {
      this.portSecurityRuns = true;
      this.ctx.understood(node);
    } else if (t === 'spanning-tree bpduguard') {
      this.bpduguardLine = node.line;
      this.ctx.understood(node);
    } else if ((m = /^vlan participation all (include|exclude)\s+([\d,-]+)$/.exec(t))) {
      const list = this.vlanList(node, m[2]!);
      if (!list) return;
      const change = m[1] === 'include' ? vlanSetAdd : vlanSetRemove;
      this.allPorts.push((own) => (own.member = change(own.member, list)));
      this.ctx.understood(node);
    } else if ((m = /^vlan port (pvid|tagging) all\s+([\d,-]+)$/.exec(t))) {
      const list = this.vlanList(node, m[2]!);
      if (!list) return;
      if (m[1] === 'pvid') this.allPorts.push((own) => (own.pvid = list[0]!.from));
      else this.allPorts.push((own) => (own.tagged = vlanSetAdd(own.tagged, list)));
      this.ctx.understood(node);
    } else if ((m = /^interface\s+(.+)$/.exec(t))) this.readInterface(node, m[1]!);
    else if ((m = /^port-channel name\s+(\S+(?:\s+\d+)?)\s+(\S+)$/.exec(t))) {
      this.lag(this.interfaceName(m[1]!)).description = plain(m[2]!);
      this.ctx.understood(node);
    } else if (/^ip route\s/.test(t)) this.readRoute(node);
    else if ((m = /^ip helper-address\s+(\S+)(?:\s+dhcp)?$/.exec(t))) {
      this.helpers.push({ ip: m[1]!, line: node.line });
      this.ctx.understood(node);
    } else if ((m = new RegExp(String.raw`^ip access-list\s+${NAME}$`).exec(t)))
      this.readRules(node, plain(m[1]!), 'extended');
    else if ((m = new RegExp(String.raw`^mac access-list extended\s+${NAME}$`).exec(t)))
      this.readRules(node, plain(m[1]!), 'mac');
    else if ((m = new RegExp(String.raw`^ipv6 access-list\s+${NAME}$`).exec(t)))
      this.readRules(node, plain(m[1]!), 'ipv6');
    else if ((m = /^access-list\s+(\d+)\s+(.+)$/.exec(t))) {
      const standard = Number(m[1]) < 100;
      this.readNumberedAcl(node, m[1]!, everything(m[2]!, standard));
      const entry = this.context.acls.find((a) => a.name === m![1])?.entries.at(-1);
      if (entry?.src[0]?.[0] === node.line) entry.text = m[2]!;
    } else if ((m = ACCESS_GROUP.exec(t))) this.readGlobalBind(node, m);
    else if (/^(?:ip default-gateway\s.*|(?:no )?ip routing)$/.test(t)) super.readTop(node);
  }

  // ---- references -----------------------------------------------------------------

  private vlanRef(node: SyntaxNode, id: string, after = 0) {
    this.ctx.ref(node.line, id, 'vlan', this.indent(node) + after);
  }

  /** The VLANs of a list, every number that points to its line; null when it is not a list. */
  private vlanList(node: SyntaxNode, list: string): VlanRange[] | null {
    const ranges = parseVlanList(list);
    if (!ranges || ranges.length === 0) return null;
    const start = (this.input.lines[node.line - 1] ?? '').lastIndexOf(list);
    for (const n of list.matchAll(/\d+/g))
      this.ctx.refAt(node.line, start + n.index, start + n.index + n[0].length, 'vlan', n[0]);
    return ranges;
  }

  // ---- the switch -----------------------------------------------------------------

  protected override readVlanDatabase(node: SyntaxNode): void {
    super.readVlanDatabase(node);
    for (const child of node.children) {
      const name = /^vlan name\s+(\d+)\s+(.+)$/.exec(child.text);
      const routing = /^vlan routing\s+(\d+)(?:\s+(\d+))?$/.exec(child.text);
      if (name) {
        const id = Number(name[1]);
        const vlan = this.vlans.get(id);
        if (vlan) {
          vlan.name = plain(name[2]!);
          vlan.src = [...vlan.src, [child.line, child.line]];
        } else this.vlans.set(id, { id, name: plain(name[2]!), src: lineSrc(child.line) });
      } else if (routing) {
        const place = routing[2] ?? String(this.routingVlans.size + 1);
        this.routingVlans.set(`4/${place}`, { vlan: Number(routing[1]), line: child.line });
      } else continue;
      this.vlanRef(child, (name ?? routing)![1]!);
      this.ctx.understood(child);
    }
  }

  /** "network parms 192.0.2.5 255.255.255.0 192.0.2.1", "network mgmt_vlan 99". */
  private readNetwork(node: SyntaxNode) {
    const i = (this.network ??= {
      name: NETWORK,
      kind: 'svi',
      vlanId: 1,
      shutdown: false,
      ipv4: [],
      src: [],
      defaults: ['vlanId'],
    });
    const parms = /^network parms\s+(\S+)\s+(\S+)(?:\s+(\S+))?$/.exec(node.text);
    const vlan = /^network mgmt_vlan\s+(\d+)$/.exec(node.text);
    const protocol = /^network protocol\s+(none|dhcp|bootp)$/.exec(node.text);
    if (parms) {
      const prefix = maskToPrefix(parms[2]!);
      if (!isIpv4(parms[1]!) || prefix === null) return;
      if (parms[1] !== '0.0.0.0') i.ipv4 = [{ ip: parms[1]!, prefix }];
      const gateway = parms[3];
      if (gateway && isIpv4(gateway) && gateway !== '0.0.0.0') {
        this.context.routing.statics.push({
          dst: { ip: '0.0.0.0', prefix: 0 },
          gateway,
          enabled: true,
          kind: 'default-gateway',
          src: nodeSrc(node),
        });
        this.features.add('static-routes');
      }
    } else if (vlan) {
      i.vlanId = Number(vlan[1]);
      delete i.defaults;
      this.vlanRef(node, vlan[1]!);
    } else if (protocol) {
      if (protocol[1] !== 'none') i.dhcpClient = true;
    } else return;
    i.src = [...i.src, [node.line, node.line]];
    this.ctx.understood(node);
    if (i.src.length === 1) this.ctx.define('interface', NETWORK, node.line);
  }

  // ---- ports ----------------------------------------------------------------------

  private vlansOf(name: string): PortVlans {
    let own = this.portVlans.get(name);
    if (!own) {
      own = { member: vlanSetFrom([{ from: 1, to: 1 }]), tagged: vlanSetNone(), written: false };
      for (const change of this.allPorts) change(own);
      this.portVlans.set(name, own);
    }
    return own;
  }

  /** An aggregate, also when a line speaks of it before its block. */
  private lag(name: string): Interface {
    let i = this.interfaces.get(name);
    if (!i) {
      i = { name, kind: 'lag', shutdown: false, ipv4: [], src: [], defaults: ['name'] };
      this.interfaces.set(name, i);
    }
    return i;
  }

  protected override readInterface(node: SyntaxNode, rawName: string): void {
    const name = this.interfaceName(rawName);
    // "interface 0/1-0/8" is only typed: the switch writes every port by itself.
    if (!/^(?:\d+\/\d+|(?:lag|vlan|loopback|tunnel)\d+)$/.test(name)) return;
    const kind = edgeswitchInterfaceKind(name);
    const i: Interface = {
      name,
      kind,
      shutdown: false,
      ipv4: [],
      ...(this.interfaces.get(name) ?? {}),
      src: nodeSrc(node),
    };
    delete i.defaults;
    if (kind === 'svi' && name.startsWith('vlan')) i.vlanId = Number(name.slice(4));
    this.ctx.understood(node);
    this.ctx.understoodClosing(node);
    this.ctx.define('interface', name, node.line);
    const vlans = this.vlansOf(name);
    for (const child of node.children) {
      if (child.kind === 'comment') this.ctx.ignoredAll(child);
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
    if ((m = /^vlan participation (include|exclude|auto)\s+([\d,-]+)$/.exec(t))) {
      const list = this.vlanList(child, m[2]!);
      if (!list) return false;
      own.member = (m[1] === 'include' ? vlanSetAdd : vlanSetRemove)(own.member, list);
    } else if ((m = /^(no )?vlan tagging\s+([\d,-]+)$/.exec(t))) {
      const list = this.vlanList(child, m[2]!);
      if (!list) return false;
      own.tagged = (m[1] ? vlanSetRemove : vlanSetAdd)(own.tagged, list);
    } else if ((m = /^vlan pvid\s+(\d+)$/.exec(t))) {
      own.pvid = Number(m[1]);
      this.vlanRef(child, m[1]!);
    } else if ((m = /^vlan acceptframe\s+(\S+)$/.exec(t))) own.taggedOnly = m[1] === 'vlanonly';
    else if ((m = /^switchport mode\s+(access|trunk|general)$/.exec(t)))
      own.mode = m[1] as 'access' | 'trunk' | 'general';
    else if ((m = /^switchport (access|trunk native) vlan\s+(\d+)$/.exec(t))) {
      own[m[1] === 'access' ? 'access' : 'native'] = Number(m[2]);
      this.vlanRef(child, m[2]!);
    } else if (
      (m = /^switchport trunk allowed vlan\s+(?:(add|remove|except)\s+)?(all|none|[\d,-]+)$/.exec(
        t,
      ))
    ) {
      if (m[2] === 'all') own.allowed = vlanSetAll();
      else if (m[2] === 'none') own.allowed = vlanSetNone();
      else {
        const list = this.vlanList(child, m[2]!);
        if (!list) return false;
        const before = own.allowed ?? vlanSetAll();
        own.allowed =
          m[1] === 'add'
            ? vlanSetAdd(before, list)
            : m[1] === 'remove'
              ? vlanSetRemove(before, list)
              : m[1] === 'except'
                ? vlanSetRemove(vlanSetAll(), list)
                : vlanSetFrom(list);
      }
    } else return false;
    return true;
  }

  private readInterfaceLine(i: Interface, vlans: PortVlans, child: SyntaxNode): boolean {
    const t = child.text;
    let m: RegExpExecArray | null;
    if ((m = /^(?:description|port-channel name)\s+(.*)$/.exec(t))) {
      if (t.startsWith('description') || !i.description) i.description = plain(m[1]!);
    } else if (/^(no )?shutdown$/.test(t)) i.shutdown = t === 'shutdown';
    else if ((m = /^addport\s+(\S+(?:\s+\d+)?)$/.exec(t))) {
      const group = this.interfaceName(m[1]!);
      i.lag = { group, mode: 'on' };
      this.refInterfaceName(child.line, m[1]!);
    } else if ((m = /^(no )?port-channel static$/.exec(t))) this.staticLags.set(i.name, !m[1]);
    else if (/^(?:port lacpmode|port lacptimeout|lacp|no lacp|port-channel)\s/.test(t)) return true;
    else if ((m = /^speed\s+(auto|\d+G?)\b.*?(?:\s(half|full)-duplex)?$/.exec(t))) {
      i.speed = m[1]!;
      if (m[1] !== 'auto' && m[2]) i.duplex = m[2];
    } else if (/^(no )?auto-negotiate$/.test(t)) return true;
    else if ((m = /^(?:ip )?mtu\s+(\d+)$/.exec(t))) i.mtu = Number(m[1]);
    else if (t === 'routing') return true;
    else if ((m = /^ip address\s+(\S+)\s+(\S+)(\s+secondary)?$/.exec(t))) {
      const slash = /^\/(\d+)$/.exec(m[2]!);
      const prefix = slash ? Number(slash[1]) : maskToPrefix(m[2]!);
      if (!isIpv4(m[1]!) || prefix === null) return false;
      i.ipv4.push({ ip: m[1]!, prefix, ...(m[3] ? { secondary: true } : {}) });
    } else if (t === 'ip address dhcp') i.dhcpClient = true;
    else if ((m = /^ip helper-address\s+(\S+)(?:\s+dhcp)?$/.exec(t)))
      (i.helperAddresses ??= []).push(m[1]!);
    else if ((m = /^poe opmode\s+(\S+)$/.exec(t)))
      i.poe = { mode: m[1] === 'shutdown' ? 'never' : m[1]!.toLowerCase() };
    else if (/^poe (?:priority|reset)\b/.test(t)) return true;
    else if ((m = /^(no )?spanning-tree (edgeport|bpduguard)$/.exec(t)))
      i.stp = { ...i.stp, [m[2] === 'edgeport' ? 'portfast' : 'bpduguard']: !m[1] };
    else if (/^(no )?spanning-tree (?:port mode|auto-edge)$|^vlan ingressfilter$/.test(t))
      return true;
    else if ((m = /^(no )?lldp (receive|transmit)$/.exec(t))) {
      this.lldpLine ??= child.line;
      i.discovery = {
        ...i.discovery,
        ...(m[2] === 'transmit' ? { lldpTransmit: !m[1] } : { lldpReceive: !m[1] }),
      };
    } else if (/^lldp (?:transmit-tlv|transmit-mgmt|notification|med)\b/.test(t)) return true;
    else if ((m = /^voice vlan\s+(?:vlan-id\s+)?(\d+)$/.exec(t))) {
      vlans.voice = Number(m[1]);
      this.vlanRef(child, m[1]!);
    } else if (/^voice vlan\s/.test(t)) return true;
    else if (/^(?:no )?dot1x\s/.test(t)) return this.readDot1x(i, child);
    else if (/^port-security(?:\s|$)/.test(t)) return this.readPortSecurity(i, t);
    else if ((m = ACCESS_GROUP.exec(t)) && !m[2])
      return this.bindPort(i, plain(m[1]!), m[3] as 'in' | 'out', child);
    else return false;
    return true;
  }

  /** More than one access list can be on a port: the app shows the first, and lists them all. */
  private bindPort(i: Interface, acl: string, direction: 'in' | 'out', child: SyntaxNode): boolean {
    const before = direction === 'in' ? i.aclIn : i.aclOut;
    this.bindInterface(i, acl, direction, child);
    if (before) i[direction === 'in' ? 'aclIn' : 'aclOut'] = before;
    return true;
  }

  private readDot1x(i: Interface, child: SyntaxNode): boolean {
    const t = child.text;
    let own = this.access.get(i.name);
    if (!own) this.access.set(i.name, (own = { mab: false, roles: [] }));
    const control = /^dot1x port-control\s+(\S+)$/.exec(t);
    const vlan = /^dot1x (guest-vlan|unauthenticated-vlan)\s+(\d+)$/.exec(t);
    if (control) own.control = control[1]!;
    else if (t === 'dot1x mac-auth-bypass') own.mab = true;
    else if (vlan) {
      own.roles.push({ event: vlan[1]!, role: `VLAN ${vlan[2]}` });
      this.vlanRef(child, vlan[2]!);
    } else return /^dot1x (?:timeout|max-req|max-users|re-authentication|pae)\b/.test(t);
    return true;
  }

  private readPortSecurity(i: Interface, t: string): boolean {
    const own = (i.portSecurity ??= { enabled: false, sticky: false, macs: [] });
    const max = /^port-security max-dynamic\s+(\d+)$/.exec(t);
    const mac = /^port-security mac-address\s+(sticky\s+)?(\S+)\s+(\d+)$/.exec(t);
    if (t === 'port-security') own.enabled = true;
    else if (t === 'port-security mac-address sticky') own.sticky = true;
    else if (max) own.maximum = Number(max[1]);
    else if (mac) {
      const address = normalizeMac(mac[2]!);
      if (!address) return false;
      own.macs.push({ mac: address, vlan: Number(mac[3]), sticky: !!mac[1] });
    } else return /^port-security (?:max-static|violation)\b/.test(t);
    return true;
  }

  // ---- everything read ------------------------------------------------------------

  protected override finishInterfaces(): void {
    this.addMissing();
    super.finishInterfaces();
    const all = [...this.interfaces.values()];
    for (const i of all) {
      // An aggregate is static until "no port-channel static", that turns LACP on.
      if (i.lag && this.staticLags.get(i.lag.group) === false) i.lag.mode = 'active';
      if (i.kind === 'physical' || i.kind === 'lag') this.setSwitchport(i);
      if (i.kind === 'physical') this.setAccess(i);
      // The guard of the whole switch works on the edge ports.
      if (this.bpduguardLine && i.stp?.portfast && i.stp.bpduguard === undefined) {
        i.stp.bpduguard = true;
        i.src = [...i.src, [this.bpduguardLine, this.bpduguardLine]];
      }
    }
    // The VLANs of a member are those of its aggregate.
    for (const i of all) {
      const lag = i.lag && this.interfaces.get(i.lag.group);
      if (lag?.switchport) i.switchport = lag.switchport;
    }
    for (const i of all) {
      if (i.kind !== 'svi' || i.ipv4.length === 0) continue;
      this.features.add('svi');
      if (i.name === NETWORK || i.helperAddresses || this.helpers.length === 0) continue;
      i.helperAddresses = this.helpers.map((h) => h.ip);
      i.src = [...i.src, ...this.helpers.map((h) => [h.line, h.line] as const)];
    }
    for (const { acl, direction, line } of this.allBinds) {
      for (const i of all) {
        if (i.kind !== 'physical' || i.lag) continue;
        if (direction === 'in') i.aclIn ??= acl;
        else i.aclOut ??= acl;
        this.bindings.push({
          acl,
          binding: { kind: 'interface', interface: i.name, direction, src: lineSrc(line) },
        });
      }
    }
  }

  /** The ports and the VLAN interfaces with nothing of their own in the file, all in order. */
  private addMissing() {
    const type = this.input.model ? deviceType(this.input.model) : undefined;
    for (const p of type?.ports ?? []) {
      if (p.mgmt || this.interfaces.has(p.name)) continue;
      this.interfaces.set(p.name, {
        name: p.name,
        kind: 'physical',
        shutdown: false,
        ipv4: [],
        src: [],
        defaults: ['name'],
      });
    }
    for (const { vlan, line } of this.routingVlans.values()) {
      const name = `vlan${vlan}`;
      if (this.interfaces.has(name)) continue;
      this.interfaces.set(name, {
        name,
        kind: 'svi',
        vlanId: vlan,
        shutdown: false,
        ipv4: [],
        src: lineSrc(line),
      });
    }
    if (this.network && (this.network.ipv4.length > 0 || this.network.dhcpClient))
      this.interfaces.set(NETWORK, this.network);
    const port = (i: Interface) => (i.kind === 'physical' ? Number(i.name.split('/')[1]) : 1e6);
    const sorted = [...this.interfaces.values()].sort((a, b) => port(a) - port(b));
    this.interfaces.clear();
    for (const i of sorted) this.interfaces.set(i.name, i);
  }

  private setSwitchport(i: Interface) {
    // "routing" on a port: its address says it is not a port of the VLANs.
    if (i.ipv4.length > 0) {
      i.switchport = { mode: 'routed' };
      return;
    }
    const own = this.vlansOf(i.name);
    const defaults: string[] = [];
    if (own.mode === 'access') {
      i.switchport = { mode: 'access', accessVlan: own.access ?? 1 };
      if (own.access === undefined) defaults.push('switchport.accessVlan');
      if (own.voice !== undefined) i.switchport.voiceVlan = own.voice;
    } else if (own.mode === 'trunk') {
      i.switchport = {
        mode: 'trunk',
        nativeVlan: own.native ?? 1,
        allowed: own.allowed ?? vlanSetAll(),
        ...(own.voice !== undefined ? { voiceVlan: own.voice } : {}),
      };
      if (own.native === undefined) defaults.push('switchport.nativeVlan');
      if (!own.allowed) defaults.push('switchport.allowed');
    } else {
      // A tag counts only for the VLANs the port carries.
      const untagged = vlanSetRemove(own.member, own.tagged.ranges);
      const tagged = vlanSetRemove(own.member, untagged.ranges);
      const sp = switchportOfLists({
        tagged,
        untagged,
        pvid: own.pvid ?? 1,
        ...(own.voice !== undefined ? { voice: own.voice } : {}),
      });
      if (own.taggedOnly && sp.mode !== 'access') delete sp.nativeVlan;
      if (own.pvid === undefined && sp.mode === 'access') defaults.push('switchport.accessVlan');
      if (own.pvid === undefined && sp.nativeVlan) defaults.push('switchport.nativeVlan');
      if (sp.mode === 'access' && !own.written) defaults.push('switchport.mode');
      i.switchport = sp;
    }
    // Those of a member are the ones of its aggregate.
    if (defaults.length > 0 && !i.lag) i.defaults = [...(i.defaults ?? []), ...defaults];
  }

  /** With 802.1X on, every port asks for it unless told otherwise. */
  private setAccess(i: Interface) {
    const own = this.access.get(i.name);
    const control = own?.control ?? this.dot1xAll ?? 'auto';
    if (this.dot1xRuns && /^(?:auto|mac-based)$/.test(control) && !i.lag) {
      i.dot1x = {
        dot1x: true,
        mab: own?.mab ?? false,
        ...(own && own.roles.length > 0 ? { roles: own.roles } : {}),
      };
      this.features.add('dot1x');
    }
    if (!i.portSecurity) return;
    // Without the global command the one of the port does nothing.
    i.portSecurity.enabled &&= this.portSecurityRuns;
    this.features.add('port-security');
  }

  /** LLDP is off on every port until "lldp transmit"; the switch does not know CDP. */
  protected override discovery(): NonNullable<DeviceModel['discovery']> {
    const lldp = [...this.interfaces.values()].some((i) => i.discovery?.lldpTransmit);
    for (const i of this.interfaces.values())
      if (i.kind === 'physical')
        i.discovery = { lldpTransmit: false, lldpReceive: false, ...i.discovery };
    return {
      lldp,
      cdp: false,
      src: this.lldpLine ? lineSrc(this.lldpLine) : [],
      // The guide says off; some firmware may be born with it on.
      ...(this.lldpLine ? {} : { defaults: ['lldp'], unverified: ['lldp'] }),
    };
  }

  protected override management(): ReturnType<CiscoReader['management']> {
    const ip = this.network?.ipv4[0]?.ip;
    return ip ? { management: { ip, interface: NETWORK } } : super.management();
  }

  /** The watts in the name are those for the devices: "ES-24-250W". */
  protected override hasPoe(): boolean {
    return /^ES-\d+-\d+W$/.test(this.input.model ?? '');
  }

  protected override stackMembers(): StackMember[] {
    return [{ member: 1, ...(this.input.model ? { model: this.input.model } : {}), src: [] }];
  }

  /** "0/25": the uplinks are the ports after the last 8, 16, 24 or 48. */
  protected override placePorts(physical: readonly Interface[]): void {
    const number = (i: Interface) => Number(/^0\/(\d+)$/.exec(i.name)?.[1]);
    const top = Math.max(0, ...physical.map(number).filter((n) => !Number.isNaN(n)));
    const front = [48, 24, 16, 8].find((n) => top > n && top <= n * 1.34) ?? top;
    for (const i of physical) {
      const port = number(i);
      if (!Number.isNaN(port)) i.position = { member: 1, slot: 0, port, uplink: port > front };
    }
  }

  // ---- routing --------------------------------------------------------------------

  /** "ip route default 192.0.2.1", and the description at the end of a route. */
  private readRoute(node: SyntaxNode) {
    const description = /\s+description\s+(.+)$/.exec(node.text);
    const text = (description ? node.text.slice(0, description.index) : node.text).replace(
      /^ip route default\s/,
      'ip route 0.0.0.0 0.0.0.0 ',
    );
    const before = this.context.routing.statics.length;
    this.readStaticRoute({ ...node, text });
    const route = this.context.routing.statics[before];
    if (route && description) route.name = plain(description[1]!);
  }

  // ---- access lists ---------------------------------------------------------------

  private readRules(node: SyntaxNode, name: string, type: Acl['type']) {
    const acl = this.aclFor(name, type, node.line);
    acl.src.push([node.line, node.endLine]);
    this.ctx.understood(node);
    this.ctx.understoodClosing(node);
    for (const child of node.children) {
      const entry = parseAclEntry(everything(child.text, false), type, false);
      if (!entry) continue;
      acl.entries.push({ ...entry, text: child.text, src: lineSrc(child.line) });
      this.ctx.understood(child);
    }
  }

  /** "ip access-group OSPITI vlan 20 in 1" outside the ports; without the VLAN, on all of them. */
  private readGlobalBind(node: SyntaxNode, m: RegExpExecArray) {
    const acl = plain(m[1]!);
    const direction = m[3] as 'in' | 'out';
    this.ctx.understood(node);
    this.ctx.ref(node.line, acl, 'acl', node.text.indexOf('access-group'));
    if (!m[2]) {
      this.allBinds.push({ acl, direction, line: node.line });
      return;
    }
    this.vlanRef(node, m[2], node.text.lastIndexOf(' vlan '));
    const name = `vlan${m[2]}`;
    const i = this.interfaces.get(name);
    if (i) {
      if (direction === 'in') i.aclIn ??= acl;
      else i.aclOut ??= acl;
      i.src = [...i.src, [node.line, node.line]];
    }
    this.bindings.push({
      acl,
      binding: { kind: 'interface', interface: name, direction, src: lineSrc(node.line) },
    });
  }
}

/** "permit every" is "permit ip any any", or "permit any" in a list of addresses only. */
function everything(rule: string, standard: boolean): string {
  return rule.replace(
    /^((?:\d+\s+)?(?:permit|deny))\s+every\b/,
    `$1 ${standard ? 'any' : 'ip any any'}`,
  );
}
