// Aruba AOS-CX (#79). The blocks look like those of IOS and what is the same is read by the IOS
// reader: route maps, prefix lists, OSPF, BGP. The rest has its own words: the ports are
// "1/1/5", the LAG has the VLANs and the LACP mode of its members, two switches make a VSX pair
// with gateways that both of them answer for.

import { isIpv4, maskToPrefix, parsePrefix } from '../model/ip';
import { aoscxInterfaceKind, aoscxInterfaceName, normalizeMac } from '../model/names';
import type {
  AclEntry,
  AddressMatch,
  DeviceModel,
  Interface,
  ObjectGroup,
  ObjectGroupEntry,
  PortMatch,
  StackMember,
  StaticRoute,
  SwitchPair,
  SwitchportMode,
  VlanSet,
} from '../model/types';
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
import { CiscoReader, parsePortMatch, type DriverInput } from './cisco';
import { lineSrc, nodeSrc } from './context';
import { AOS_CX_SERIES } from './defaults';

/** Reads an Aruba AOS-CX configuration into the neutral model. */
export function buildAoscxModel(input: DriverInput): DeviceModel {
  return new AoscxReader(input).read();
}

/** What an interface block does not say, completed when the whole file is read. */
interface PortFacts {
  layer?: 2 | 3;
  /** "shutdown" or "no shutdown" is written. */
  admin?: boolean;
  mode?: SwitchportMode;
  access?: number;
  native?: number;
  /** "vlan trunk native 1 tag": the native VLAN has its tag as the others. */
  nativeTagged?: boolean;
  allowed?: VlanSet;
  /** "interface lag": active, passive, or on when LACP is not written. */
  lacp?: string;
}

/** The roles of port-access an interface can point to, by the event that gives them. */
const ROLE =
  /^aaa authentication port-access (auth|critical|critical-voice|preauth|reject)-role\s+(\S+)$/;

/** Options that are part of a feature the model already says: nothing more to show. */
const KNOWN_OPTIONS =
  /^(?:vsx-sync|vsx active-forwarding|exit|lacp (?:rate|port-id|port-priority|fallback)|ip ospf (?:network|hello-interval|dead-interval)|power-over-ethernet (?:priority|allocate-by|pre-std-detect|assigned-class)|spanning-tree port-type admin-network)\b/;

class AoscxReader extends CiscoReader {
  protected override readonly vendor = 'hpe' as const;
  private readonly facts = new Map<string, PortFacts>();
  private readonly members = new Map<number, StackMember>();
  /** The VLAN of every role of port-access. */
  private readonly roles = new Map<string, string>();
  private pair?: SwitchPair;

  protected override interfaceName(raw: string): string {
    return aoscxInterfaceName(raw);
  }

  protected override readTop(node: SyntaxNode): void {
    const t = node.text;
    let m: RegExpExecArray | null;
    if (node.kind === 'comment') this.ctx.ignoredAll(node);
    else if (/^Current configuration:/.test(t)) this.ctx.ignoredAll(node);
    else if ((m = /^vlan\s+([\d,-]+)$/.exec(t))) this.readVlan(node, m[1]!);
    else if ((m = /^vsf member\s+(\d+)$/.exec(t))) this.readVsfMember(node, Number(m[1]));
    else if (/^vsf (secondary-member|split-detect)\b/.test(t)) this.ctx.understood(node);
    else if (t === 'vsx') this.readVsx(node);
    else if (/^vrf\s+\S+$/.test(t)) this.ctx.understood(node);
    else if (/^ip route\s/.test(t)) this.readRoute(node);
    else if ((m = /^router ospf\s+(\S+)(?:\s+vrf\s+(\S+))?$/.exec(t)))
      this.readAoscxOspf(node, m[1]!);
    else if ((m = /^route-map\s+(\S+)\s+(permit|deny)(?:\s+seq)?(?:\s+(\d+))?$/.exec(t)))
      this.readRouteMap(node, m[1]!, m[2] as 'permit' | 'deny', m[3] ? Number(m[3]) : undefined);
    else if ((m = /^access-list\s+(ip|ipv6|mac)\s+(\S+)$/.exec(t)))
      this.readAccessList(node, m[2]!, m[1] as 'ip' | 'ipv6' | 'mac');
    else if ((m = /^apply access-list\s+(?:ip|ipv6)\s+(\S+)\s+control-plane\b/.exec(t))) {
      this.bindings.push({ acl: m[1]!, binding: { kind: 'management', src: nodeSrc(node) } });
      this.ctx.ref(node.line, m[1]!, 'acl', 'apply access-list ip'.length);
      this.ctx.understood(node);
    } else if ((m = /^object-group\s+(ip address|port)\s+(\S+)$/.exec(t)))
      this.readGroup(node, m[2]!, m[1] === 'port' ? 'service' : 'network');
    else if ((m = /^port-access role\s+(\S+)$/.exec(t))) this.readRole(node, m[1]!);
    else if (/^aaa authentication port-access (dot1x authenticator|mac-auth)$/.test(t)) {
      // On for the whole switch: each port still has to ask for it.
      this.ctx.understood(node);
      for (const child of node.children) if (child.text === 'enable') this.ctx.understood(child);
    } else if (/^port-access port-security (?:enable|disable)$/.test(t)) this.ctx.understood(node);
    else if ((m = /^(no )?lldp$/.exec(t))) {
      this.lldpRun = { on: !m[1], line: node.line };
      this.ctx.understood(node);
    } else if ((m = /^snmp-server system-location\s+(.+)$/.exec(t))) {
      this.location = { text: m[1]!.trim(), src: nodeSrc(node) };
      this.ctx.understood(node);
    } else if (/^(hostname|interface|router bgp|ip prefix-list)\s/.test(t)) super.readTop(node);
  }

  // ---- VLANs, VSF and VSX ----------------------------------------------------------

  private readVlan(node: SyntaxNode, list: string) {
    this.readVlanBlock(node, list);
    const id = /^\d+$/.test(list) ? Number(list) : undefined;
    const vlan = id === undefined ? undefined : this.vlans.get(id);
    for (const child of node.children) {
      const t = child.text;
      let m: RegExpExecArray | null;
      if ((m = /^description\s+(.+)$/.exec(t))) {
        // The name when there is none: many write only the description.
        if (vlan && !vlan.name) vlan.name = m[1]!.trim();
      } else if (t === 'voice') {
        if (vlan) vlan.voice = true;
        this.features.add('voice-vlan');
      } else if ((m = /^apply access-list\s+(?:ip|ipv6|mac)\s+(\S+)\s+(in|out)$/.exec(t))) {
        this.bindings.push({
          acl: m[1]!,
          binding: {
            kind: 'interface',
            interface: `vlan${list}`,
            direction: m[2] as 'in' | 'out',
            src: lineSrc(child.line),
          },
        });
        this.refAcl(child, m[1]!);
      } else if (t !== 'vsx-sync' && !/^(no )?shutdown$/.test(t)) continue;
      this.ctx.understood(child);
    }
  }

  private readVsfMember(node: SyntaxNode, member: number) {
    const entry: StackMember = { member, src: nodeSrc(node) };
    this.ctx.understood(node);
    for (const child of node.children) {
      const type = /^type\s+(\S+)$/.exec(child.text);
      const link = /^link\s+\d+\s+(\S+)$/.exec(child.text);
      if (type) entry.model = type[1]!.toUpperCase();
      else if (link)
        for (const port of link[1]!.split(',')) this.refInterfaceName(child.line, port);
      else continue;
      this.ctx.understood(child);
    }
    this.members.set(member, entry);
  }

  private readVsx(node: SyntaxNode) {
    const pair: SwitchPair = { kind: 'vsx', domain: '', src: nodeSrc(node) };
    this.ctx.understood(node);
    for (const child of node.children) {
      const t = child.text;
      let m: RegExpExecArray | null;
      if ((m = /^system-mac\s+(\S+)$/.exec(t))) pair.domain = normalizeMac(m[1]!) ?? m[1]!;
      else if ((m = /^inter-switch-link\s+(lag\s*\d+|\d\S*)$/.exec(t))) {
        pair.peerLink = this.interfaceName(m[1]!);
        this.refInterfaceName(child.line, m[1]!);
      } else if ((m = /^role\s+(primary|secondary)$/.exec(t))) pair.role = m[1]!;
      else if ((m = /^keepalive peer\s+(\S+)(?:\s+source\s+(\S+))?(?:\s+vrf\s+(\S+))?/.exec(t)))
        pair.keepalive = {
          destination: m[1]!,
          ...(m[2] ? { source: m[2] } : {}),
          vrf: m[3] ?? 'default',
          src: lineSrc(child.line),
        };
      else if (
        !/^(vsx-sync|no split-recovery|split-recovery|linkup-delay-timer|inter-switch-link|keepalive|config-sync)\b/.test(
          t,
        )
      )
        continue;
      this.ctx.understood(child);
    }
    this.pair = pair;
    this.features.add('vsx');
  }

  /** "port-access role VOICE": the VLANs of its clients, tagged and not. */
  private readRole(node: SyntaxNode, name: string) {
    this.ctx.define('role', name, node.line);
    this.ctx.understood(node);
    const vlans: string[] = [];
    for (const child of node.children) {
      const m = /^vlan\s+(?:access|trunk (native|allowed))\s+(.+)$/.exec(child.text);
      if (m) {
        if (!vlans.includes(m[2]!)) vlans.push(m[2]!);
        for (const id of m[2]!.split(/[,-]/)) this.ctx.ref(child.line, id, 'vlan');
      } else if (
        !/^(description|reauth-period|auth-mode|poe-priority|trust-mode|mtu)\b/.test(child.text)
      )
        continue;
      this.ctx.understood(child);
    }
    this.roles.set(name, vlans.join(', '));
  }

  // ---- interfaces -----------------------------------------------------------------

  protected override readInterface(node: SyntaxNode, rawName: string): void {
    // "interface lag 10 multi-chassis": the LAG is on both switches of the pair.
    const multi = /^(lag\s*(\d+))\s+multi-chassis(?:\s+static)?$/.exec(rawName);
    const name = this.interfaceName(multi?.[1] ?? rawName);
    this.ctx.understood(node);
    this.ctx.define('interface', name, node.line);
    const iface: Interface = {
      name,
      kind: aoscxInterfaceKind(name),
      shutdown: false,
      ipv4: [],
      src: nodeSrc(node),
    };
    if (iface.kind === 'svi') iface.vlanId = Number(/\d+$/.exec(name)![0]);
    if (iface.kind === 'subinterface') iface.parent = name.replace(/\.\d+$/, '');
    if (iface.kind === 'management') iface.vrf = 'mgmt';
    if (multi) {
      iface.mclag = { id: multi[2]! };
      iface.trunkRole = 'mclag';
    }
    const facts: PortFacts = {};
    for (const child of node.children) {
      if (child.kind === 'comment') this.ctx.ignoredAll(child);
      else if (this.readInterfaceLine(iface, facts, child)) this.ctx.understood(child);
    }
    this.facts.set(name, facts);
    if (iface.dot1x?.dot1x || iface.dot1x?.mab) this.features.add('dot1x');
    if (iface.portSecurity) this.features.add('port-security');
    this.interfaces.set(name, iface);
  }

  private readInterfaceLine(iface: Interface, facts: PortFacts, child: SyntaxNode): boolean {
    const t = child.text;
    const vlanRef = (id: string) => this.ctx.ref(child.line, id, 'vlan');
    let m: RegExpExecArray | null;
    if ((m = /^description\s+(.*)$/.exec(t))) iface.description = m[1]!.trim();
    else if (/^(no )?shutdown$/.test(t)) {
      facts.admin = true;
      iface.shutdown = t === 'shutdown';
    } else if (t === 'no routing') facts.layer = 2;
    else if (t === 'routing') facts.layer = 3;
    else if ((m = /^vlan access\s+(\d+)$/.exec(t))) {
      facts.layer = 2;
      facts.mode = 'access';
      facts.access = Number(m[1]);
      vlanRef(m[1]!);
    } else if ((m = /^vlan trunk native\s+(\d+)(\s+tag)?$/.exec(t))) {
      facts.layer = 2;
      facts.mode = 'trunk';
      facts.native = Number(m[1]);
      facts.nativeTagged = !!m[2];
      vlanRef(m[1]!);
    } else if ((m = /^(no )?vlan trunk allowed\s+(\S+)$/.exec(t))) {
      facts.layer = 2;
      facts.mode = 'trunk';
      if (m[2] === 'all') facts.allowed = m[1] ? vlanSetNone() : vlanSetAll();
      else {
        const list = parseVlanList(m[2]!);
        if (!list) return false;
        if (m[1]) facts.allowed = vlanSetRemove(facts.allowed ?? vlanSetAll(), list);
        else facts.allowed = facts.allowed ? vlanSetAdd(facts.allowed, list) : vlanSetFrom(list);
      }
    } else if ((m = /^lag\s+(\d+)$/.exec(t))) {
      const group = `lag${m[1]}`;
      iface.lag = { group, mode: 'on' };
      const raw = this.input.lines[child.line - 1]!;
      const from = raw.lastIndexOf(m[1]!);
      this.ctx.refAt(child.line, from, from + m[1]!.length, 'interface', group);
    } else if ((m = /^lacp mode\s+(active|passive)$/.exec(t))) facts.lacp = m[1]!;
    else if ((m = /^ip (?:address|static)\s+(\S+)(\s+secondary)?$/.exec(t))) {
      const prefix = parsePrefix(m[1]!);
      if (!prefix || !m[1]!.includes('/')) return false;
      iface.ipv4.push({ ...prefix, ...(m[2] ? { secondary: true } : {}) });
    } else if (/^ip (?:address )?dhcp$/.test(t)) iface.dhcpClient = true;
    else if ((m = /^default-gateway\s+(\S+)$/.exec(t)) && isIpv4(m[1]!)) {
      // The gateway of the management port is the default route of its VRF.
      this.context.routing.statics.push({
        dst: { ip: '0.0.0.0', prefix: 0 },
        gateway: m[1]!,
        vrf: iface.vrf ?? 'mgmt',
        enabled: true,
        kind: 'default-gateway',
        src: lineSrc(child.line),
      });
      this.features.add('static-routes');
    } else if ((m = /^vrf attach\s+(\S+)$/.exec(t))) iface.vrf = m[1]!;
    else if ((m = /^encapsulation dot1q\s+(\d+)$/i.exec(t))) iface.vlanId = Number(m[1]);
    else if ((m = /^ip helper-address\s+(\S+)/.exec(t))) (iface.helperAddresses ??= []).push(m[1]!);
    else if (/^active-gateway ip\s/.test(t)) return this.readActiveGateway(iface, child);
    else if ((m = /^vrrp\s+(\d+)\s+address-family ipv4$/.exec(t)))
      this.readGatewayGroup(iface, 'vrrp', Number(m[1]), child);
    else if ((m = /^apply access-list\s+(?:ip|ipv6|mac)\s+(\S+)\s+(?:routed-)?(in|out)$/.exec(t)))
      this.bindInterface(iface, m[1]!, m[2] as 'in' | 'out', child);
    else if ((m = /^ip ospf\s+(\S+)\s+area\s+(\S+)$/.exec(t)))
      iface.ospf = { ...iface.ospf, process: m[1]!, area: m[2]! };
    else if ((m = /^ip ospf cost\s+(\d+)$/.exec(t)))
      iface.ospf = { ...iface.ospf, cost: Number(m[1]) };
    else if ((m = /^(no )?ip ospf passive$/.exec(t))) this.passive.set(iface.name, !m[1]);
    else if ((m = /^spanning-tree port-type\s+(admin-edge|admin-network)(?: trunk)?$/.exec(t)))
      iface.stp = { ...iface.stp, portfast: m[1] === 'admin-edge' };
    else if (t === 'spanning-tree bpdu-guard') iface.stp = { ...iface.stp, bpduguard: true };
    else if (/^(no )?power-over-ethernet$/.test(t))
      iface.poe = { mode: t.startsWith('no') ? 'never' : 'auto' };
    else if (/^aaa authentication port-access dot1x authenticator\b/.test(t)) {
      if (!this.enabled(child)) return true;
      iface.dot1x = { ...iface.dot1x, dot1x: true, mab: iface.dot1x?.mab ?? false };
    } else if (/^aaa authentication port-access mac-auth\b/.test(t)) {
      if (!this.enabled(child)) return true;
      iface.dot1x = { ...iface.dot1x, dot1x: iface.dot1x?.dot1x ?? false, mab: true };
    } else if ((m = ROLE.exec(t))) {
      const dot1x = (iface.dot1x ??= { dot1x: false, mab: false });
      (dot1x.roles ??= []).push({ event: m[1]!, role: m[2]! });
      this.ctx.ref(child.line, m[2]!, 'role');
    } else if (/^aaa authentication port-access (client-limit|auth-mode|auth-precedence)\b/.test(t))
      return true;
    else if ((m = /^port-access port-security(?:\s+(.+))?$/.exec(t)))
      return this.readPortSecurity(iface, child, m[1]);
    else if ((m = /^speed\s+(.+)$/.exec(t))) iface.speed = m[1]!;
    else if ((m = /^(?:ip )?mtu\s+(\d+)$/.exec(t))) iface.mtu = Number(m[1]);
    else if ((m = /^(no )?lldp (transmit|receive)$/.exec(t)))
      iface.discovery = {
        ...iface.discovery,
        ...(m[2] === 'transmit' ? { lldpTransmit: !m[1] } : { lldpReceive: !m[1] }),
      };
    else return KNOWN_OPTIONS.test(t);
    return true;
  }

  /** "enable" on the line or inside the block of an option; the block is understood. */
  private enabled(node: SyntaxNode): boolean {
    let on = / enable$/.test(node.text);
    for (const child of node.children) {
      if (child.text === 'enable') on = true;
      this.ctx.understood(child);
    }
    return on;
  }

  private readPortSecurity(iface: Interface, node: SyntaxNode, rest: string | undefined): boolean {
    const ps = (iface.portSecurity ??= { enabled: false, sticky: false, macs: [] });
    const option = (text: string): boolean => {
      let m: RegExpExecArray | null;
      if (text === 'enable') ps.enabled = true;
      else if ((m = /^client-limit\s+(\d+)$/.exec(text))) ps.maximum = Number(m[1]);
      else if (/^sticky-learn\b/.test(text)) ps.sticky = true;
      else if ((m = /^(sticky-)?mac-address\s+(\S+)(?:\s+(?:vlan\s+)?(\d+))?$/.exec(text))) {
        const mac = normalizeMac(m[2]!);
        if (!mac) return false;
        ps.macs.push({ mac, sticky: !!m[1], ...(m[3] ? { vlan: Number(m[3]) } : {}) });
      } else return /^violation\b/.test(text);
      return true;
    };
    for (const child of node.children)
      if (child.text === 'exit' || option(child.text)) this.ctx.understood(child);
    return rest === undefined || option(rest);
  }

  /** "active-gateway ip 192.0.2.1", with its MAC on the same line or on one of its own. */
  private readActiveGateway(iface: Interface, node: SyntaxNode): boolean {
    const m = /^active-gateway ip(?:\s+(\d+\.\d+\.\d+\.\d+))?(?:\s+mac\s+(\S+))?$/.exec(node.text);
    if (!m) return false;
    const own = (iface.virtualIps ??= []);
    if (m[1]) own.push({ protocol: 'active-gateway', ip: m[1], src: lineSrc(node.line) });
    const mac = normalizeMac(m[2] ?? '');
    // One MAC for the interface, written before or after the addresses.
    if (mac) this.gatewayMacs.set(iface.name, { mac, line: node.line });
    this.features.add('fhrp');
    return true;
  }

  private readonly gatewayMacs = new Map<string, { mac: string; line: number }>();

  protected override finishInterfaces(): void {
    const ports = [...this.interfaces.values()].filter(
      (i) => i.kind === 'physical' || i.kind === 'lag',
    );
    const facts = (i: Interface) => this.facts.get(i.name) ?? {};
    const series = AOS_CX_SERIES[/^([A-Z]{2})\./.exec(this.input.version ?? '')?.[1] ?? ''];
    // Without the series: the layer is written where it is not the one the switch is born with.
    const routedByDefault = series
      ? series === 'core'
      : ports.some((i) => facts(i).layer === 2 && !facts(i).mode);
    const mark = (i: Interface, field: string) => {
      if (!i.defaults?.includes(field)) i.defaults = [...(i.defaults ?? []), field];
      if (!series && !i.unverified?.includes(field))
        i.unverified = [...(i.unverified ?? []), field];
    };
    for (const i of ports) {
      const f = facts(i);
      if (i.lag) continue;
      const layer = f.layer ?? (i.ipv4.length > 0 || i.vrf ? 3 : undefined);
      if ((layer ?? (routedByDefault ? 3 : 2)) === 3) i.switchport = { mode: 'routed' };
      else {
        const sp = {
          mode: f.mode ?? 'access',
          ...(f.access !== undefined ? { access: f.access } : {}),
          ...(f.native !== undefined ? { native: f.native } : {}),
        } as const;
        i.switchport = this.switchport(i, sp, f.allowed, undefined, undefined, undefined);
        // "vlan trunk native 1 tag": every VLAN has its tag, the native one too.
        if (f.nativeTagged) delete i.switchport.nativeVlan;
      }
      if (layer === undefined) mark(i, 'switchport.mode');
    }
    for (const i of ports) {
      if (facts(i).admin || !(series === 'core')) continue;
      i.shutdown = true;
      mark(i, 'shutdown');
    }
    for (const i of ports) {
      // A member of a LAG carries the VLANs of the LAG, with its LACP mode.
      const lag = i.lag && this.interfaces.get(i.lag.group);
      if (!i.lag) continue;
      i.lag.mode = this.facts.get(i.lag.group)?.lacp ?? 'on';
      i.switchport = lag?.switchport ?? { mode: 'access', accessVlan: 1 };
    }
    const link = this.pair?.peerLink && this.interfaces.get(this.pair.peerLink);
    if (link) link.trunkRole = 'icl';
    super.finishInterfaces();
    for (const i of this.interfaces.values()) {
      const gateway = this.gatewayMacs.get(i.name);
      for (const v of i.virtualIps ?? []) {
        if (v.protocol !== 'active-gateway' || !gateway) continue;
        v.mac = gateway.mac;
        if (gateway.line !== v.src[0]![0]) v.src = [...v.src, [gateway.line, gateway.line]];
      }
      // A MAC alone is not a gateway.
      if (i.virtualIps?.length === 0) delete i.virtualIps;
      for (const r of i.dot1x?.roles ?? []) {
        const vlan = this.roles.get(r.role);
        if (vlan) r.vlan = vlan;
      }
      if (i.kind === 'svi' && i.ipv4.length > 0) this.features.add('svi');
    }
    // It routes when it has an address on more than one network, the management port apart.
    const routed = [...this.interfaces.values()].filter(
      (i) => i.ipv4.length > 0 && !i.shutdown && !['management', 'loopback'].includes(i.kind),
    );
    if (routed.length > 1) this.features.add('ip-routing');
  }

  protected override hasPoe(): boolean {
    const model = this.input.model ?? this.members.values().next().value?.model;
    return deviceType(model)?.ports.some((p) => p.poe) ?? false;
  }

  /**
   * "1/1/5" is the member of the VSF stack, the slot and the port: a fixed switch has only slot
   * 1, a 6400 has its line cards on the others, drawn like the modules of a Nexus. The ports
   * past the 48th (or the 32nd, the 24th...) of a fixed switch are the uplinks.
   */
  protected override placePorts(physical: readonly Interface[]): void {
    const at = physical.flatMap((i) => {
      const m = /^(\d+)\/(\d+)\/(\d+)$/.exec(i.name);
      return m ? [{ i, member: Number(m[1]), slot: Number(m[2]), port: Number(m[3]) }] : [];
    });
    this.chassis = at.some((p) => p.slot > 1);
    const last = new Map<number, number>();
    for (const p of at) last.set(p.member, Math.max(last.get(p.member) ?? 0, p.port));
    for (const { i, member, slot, port } of at) {
      if (this.chassis) i.position = { member: slot, slot: 0, port, uplink: false };
      else {
        const top = last.get(member)!;
        const front = [48, 32, 24, 16, 12].find((n) => top > n && top <= n * 1.34) ?? top;
        i.position = { member, slot: 0, port, uplink: port > front };
      }
    }
  }

  private chassis = false;

  protected override stackMembers(): StackMember[] {
    if (this.members.size > 0)
      return [...this.members.values()].sort((a, b) => a.member - b.member);
    const first = { member: 1, ...(this.input.model ? { model: this.input.model } : {}), src: [] };
    if (!this.chassis) return [first];
    const slots = new Set<number>();
    for (const i of this.interfaces.values()) if (i.position) slots.add(i.position.member);
    return [
      first,
      ...[...slots]
        .filter((n) => n !== 1)
        .sort((a, b) => a - b)
        .map((n) => ({ member: n, kind: 'module' as const, src: [] })),
    ];
  }

  /** LLDP is on unless "no lldp" is written; a CX only listens to CDP. */
  protected override discovery(): NonNullable<DeviceModel['discovery']> {
    return {
      lldp: this.lldpRun?.on ?? true,
      cdp: false,
      src: this.lldpRun ? lineSrc(this.lldpRun.line) : [],
      ...(this.lldpRun ? {} : { defaults: ['lldp'] }),
    };
  }

  protected override management(): ReturnType<CiscoReader['management']> {
    const port = this.interfaces.get('mgmt');
    if (port && !port.shutdown && port.ipv4[0])
      return { management: { ip: port.ipv4[0].ip, interface: port.name } };
    return super.management();
  }

  protected override extra(): Partial<DeviceModel> {
    return this.pair ? { pair: this.pair } : {};
  }

  protected override finish(): void {
    this.resolvePortGroups();
  }

  // ---- routing --------------------------------------------------------------------

  /** "ip route 10.0.0.0/8 192.0.2.1 vrf BACKUP distance 200". */
  private readRoute(node: SyntaxNode) {
    const toks = node.text.split(/\s+/).slice(2);
    const dst = parsePrefix(toks[0] ?? '');
    if (!dst || !toks[1]) return;
    const route: StaticRoute = { dst, enabled: true, kind: 'route', src: nodeSrc(node) };
    if (isIpv4(toks[1])) route.gateway = toks[1];
    else if (/^(blackhole|nullroute|reject)$/.test(toks[1])) route.blackhole = true;
    else {
      route.device = this.interfaceName(toks[1]);
      this.refInterfaceName(node.line, toks[1]);
    }
    for (let i = 2; i < toks.length; i++) {
      const value = toks[i + 1];
      if (toks[i] === 'vrf' && value) route.vrf = value;
      else if (toks[i] === 'distance' && value) route.distance = Number(value);
      else if (toks[i] === 'name' && value) route.name = value;
      else continue;
      i++;
    }
    this.context.routing.statics.push(route);
    this.features.add('static-routes');
    this.ctx.understood(node);
  }

  private readAoscxOspf(node: SyntaxNode, process: string) {
    this.readOspf(node, process);
    const ospf = this.context.routing.ospf.at(-1)!;
    for (const child of node.children) {
      const area = /^area\s+(\S+)$/.exec(child.text);
      if (area) ospf.areas.push({ id: area[1]!, src: lineSrc(child.line) });
      else if (!/^(graceful-restart|max-metric|reference-bandwidth|timers|trap)\b/.test(child.text))
        continue;
      this.ctx.understood(child);
    }
  }

  protected override finishOspf(): void {
    super.finishOspf();
    this.passiveLoopbacks();
  }

  // ---- access lists and groups ------------------------------------------------------

  private refAcl(child: SyntaxNode, name: string) {
    this.ctx.ref(child.line, name, 'acl');
  }

  private readAccessList(node: SyntaxNode, name: string, type: 'ip' | 'ipv6' | 'mac') {
    const acl = this.aclFor(name, type === 'ip' ? 'extended' : type, node.line);
    acl.src.push([node.line, node.endLine]);
    this.ctx.understood(node);
    for (const child of node.children) {
      const entry = parseAoscxEntry(child.text, type);
      if (!entry) continue;
      acl.entries.push({ ...entry, src: lineSrc(child.line) });
      this.ctx.understood(child);
      this.refObjectGroups(child, entry);
    }
  }

  /** "10 192.0.2.0/255.255.255.0", "20 192.0.2.10" and, in a group of ports, "10 eq 443". */
  private readGroup(node: SyntaxNode, name: string, type: ObjectGroup['type']) {
    const group: ObjectGroup = { name, type, entries: [], src: nodeSrc(node) };
    this.ctx.define('object-group', name, node.line);
    this.ctx.understood(node);
    for (const child of node.children) {
      const toks = child.text.split(/\s+/);
      if (/^\d+$/.test(toks[0]!)) toks.shift();
      let entry: ObjectGroupEntry | null = null;
      if (type === 'service') {
        const port = parsePortMatch(toks, 0)?.match;
        if (port) entry = { kind: 'service', protocol: 'tcp-udp', port };
      } else {
        const match = addressOf(toks[0]);
        if (match?.kind === 'host' || match?.kind === 'subnet') entry = match;
      }
      if (!entry) continue;
      group.entries.push({ ...entry, src: lineSrc(child.line) });
      this.ctx.understood(child);
    }
    this.context.objectGroups.push(group);
  }
}

/** "any", "192.0.2.1", "192.0.2.0/24", "192.0.2.0/255.255.255.0", or the name of a group. */
function addressOf(token: string | undefined): AddressMatch | null {
  if (!token) return null;
  if (token === 'any') return { kind: 'any' };
  if (isIpv4(token)) return { kind: 'host', ip: token };
  const [ip, mask] = token.split('/');
  if (mask && isIpv4(ip!)) {
    const prefix = mask.includes('.') ? maskToPrefix(mask) : Number(mask);
    if (prefix === null) return { kind: 'other', text: token };
    return prefix === 32 ? { kind: 'host', ip: ip! } : { kind: 'subnet', ip: ip!, prefix };
  }
  return /^[A-Za-z_]/.test(token) ? { kind: 'object-group', name: token } : null;
}

/** "20 permit tcp OG-SERVER any eq 443 log", "10 comment ...". */
export function parseAoscxEntry(
  text: string,
  type: 'ip' | 'ipv6' | 'mac',
): Omit<AclEntry, 'src'> | null {
  let toks = text.trim().split(/\s+/);
  const seq = /^\d+$/.test(toks[0] ?? '') ? { seq: Number(toks[0]) } : {};
  if ('seq' in seq) toks = toks.slice(1);
  const action = toks[0];
  if (action === 'comment')
    return { action: 'remark', remark: toks.slice(1).join(' '), options: [], text, ...seq };
  if (action !== 'permit' && action !== 'deny') return null;
  if (type !== 'ip') return { action, options: toks.slice(1), text, ...seq };
  if (!toks[1]) return null;
  // "any" is every protocol, as "ip" of the others.
  const protocol = toks[1] === 'any' ? 'ip' : toks[1];
  let i = 2;
  const ports = (): PortMatch | undefined => {
    const found = parsePortMatch(toks, i);
    if (found) i = found.next;
    return found?.match;
  };
  const source = addressOf(toks[i++]);
  const sourcePort = ports();
  const destination = addressOf(toks[i++]);
  const destinationPort = ports();
  if (!source || !destination) return null;
  return {
    action,
    protocol,
    source,
    destination,
    ...(sourcePort ? { sourcePort } : {}),
    ...(destinationPort ? { destinationPort } : {}),
    options: toks.slice(i),
    text,
    ...seq,
  };
}
