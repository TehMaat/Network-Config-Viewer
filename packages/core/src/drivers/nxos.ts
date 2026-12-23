// Cisco Nexus, NX-OS (#77). The syntax is close to IOS and what is the same is read by the IOS
// reader: VLANs, route maps, prefix lists, access lists. The rest has its own blocks: the VRFs
// hold their routes, the BGP neighbours their options, the interfaces their HSRP groups, and
// two switches make a vPC pair.

import { isIpv4, maskToPrefix, parsePrefix, wildcardToPrefix } from '../model/ip';
import {
  ciscoInterfaceKind,
  normalizeInterfaceName,
  normalizeMac,
  parsePortNumbers,
} from '../model/names';
import type {
  Bgp,
  BgpNeighbor,
  DeviceModel,
  Interface,
  ObjectGroup,
  ObjectGroupEntry,
  Ospf,
  PortMatch,
  StackMember,
  StaticRoute,
  SwitchPair,
  SwitchportMode,
  VirtualIp,
  VlanSet,
} from '../model/types';
import {
  parseVlanList,
  vlanSetAdd,
  vlanSetAll,
  vlanSetExcept,
  vlanSetFrom,
  vlanSetNone,
  vlanSetRemove,
} from '../model/vlans';
import type { SyntaxNode } from '../syntax/types';
import { CiscoReader, parsePortMatch, type DriverInput } from './cisco';
import { lineSrc, nodeSrc } from './context';

/** Reads a Cisco NX-OS configuration into the neutral model. */
export function buildNxosModel(input: DriverInput): DeviceModel {
  return new NxosReader(input).read();
}

/** What an interface block does not say, completed when the whole file is read. */
interface PortFacts {
  /** "switchport" or an option of it, "no switchport", or nothing written. */
  layer?: 2 | 3;
  /** "switchport" alone on its line: the layer is written because it is not the default. */
  explicitLayer2?: boolean;
  /** "shutdown" or "no shutdown" is written. */
  admin?: boolean;
  sp: { mode?: SwitchportMode; access?: number; voice?: number; native?: number };
  allowed?: VlanSet;
}

/** The first number of a port of a fabric extender: "Ethernet101/1/5". */
const FIRST_FEX = 100;

class NxosReader extends CiscoReader {
  private readonly facts = new Map<string, PortFacts>();
  private readonly passive = new Map<string, boolean>();
  private readonly fexes = new Map<number, { description?: string; line: number }>();
  private pair?: SwitchPair;
  /** "system default switchport" and "system default switchport shutdown". */
  private systemLayer2?: boolean;
  private systemShutdown?: boolean;

  protected override readTop(node: SyntaxNode): void {
    const t = node.text;
    let m: RegExpExecArray | null;
    if (node.kind === 'comment') this.ctx.ignoredAll(node);
    else if ((m = /^(?:hostname|switchname)\s+(\S+)$/.exec(t))) {
      this.hostname = m[1]!;
      this.ctx.understood(node);
    } else if ((m = /^(no\s+)?feature\s+(\S+)$/.exec(t))) {
      if (m[2] === 'lldp') this.lldpRun = { on: !m[1], line: node.line };
      this.ctx.understood(node);
    } else if (/^vdc\s/.test(t)) {
      // The resources of the virtual device context: the switch writes them by itself.
      this.ctx.ignoredAll(node);
    } else if ((m = /^(no\s+)?cdp enable$/.exec(t))) {
      this.cdpRun = { on: !m[1], line: node.line };
      this.ctx.understood(node);
    } else if ((m = /^(no\s+)?system default switchport(\s+shutdown)?$/.exec(t))) {
      if (m[2]) this.systemShutdown = !m[1];
      else this.systemLayer2 = !m[1];
      this.ctx.understood(node);
    } else if ((m = /^vpc domain\s+(\d+)$/.exec(t))) this.readVpcDomain(node, m[1]!);
    else if ((m = /^vrf context\s+(\S+)$/.exec(t))) this.readVrf(node, m[1]!);
    else if ((m = /^fex\s+(\d+)$/.exec(t))) this.readFex(node, Number(m[1]));
    else if (/^ip route\s/.test(t)) this.readRoute(node);
    else if ((m = /^router ospf\s+(\S+)$/.exec(t))) this.readNxosOspf(node, m[1]!);
    else if ((m = /^router bgp\s+(\S+)$/.exec(t))) this.readNxosBgp(node, m[1]!);
    else if ((m = /^(ip|ipv6|mac) access-list\s+(\S+)$/.exec(t))) {
      this.readNamedAcl(node, m[2]!, m[1] === 'ip' ? 'extended' : (m[1] as 'ipv6' | 'mac'));
      for (const child of node.children)
        if (child.text === 'statistics per-entry') this.ctx.understood(child);
    } else if ((m = /^object-group\s+(ip address|ip port)\s+(\S+)$/.exec(t)))
      this.readGroup(node, m[2]!, m[1] === 'ip address' ? 'network' : 'service');
    else if ((m = /^snmp-server community\s+\S+\s+use-ipv4acl\s+(\S+)$/.exec(t)))
      this.snmpAcls.push({ acl: m[1]!, line: node.line });
    else super.readTop(node);
  }

  // ---- interfaces -----------------------------------------------------------------

  protected override readInterface(node: SyntaxNode, rawName: string): void {
    const name = normalizeInterfaceName(rawName);
    this.ctx.understood(node);
    this.ctx.define('interface', name, node.line);
    const iface: Interface = {
      name,
      kind: ciscoInterfaceKind(name),
      shutdown: false,
      ipv4: [],
      src: nodeSrc(node),
    };
    if (iface.kind === 'svi') iface.vlanId = Number(/\d+$/.exec(name)![0]);
    if (iface.kind === 'subinterface') iface.parent = name.replace(/\.\d+$/, '');
    // The management port of a Nexus is always in the VRF of the same name.
    if (iface.kind === 'management') iface.vrf = 'management';
    const facts: PortFacts = { sp: {} };
    for (const child of node.children) {
      if (child.kind === 'comment') this.ctx.ignoredAll(child);
      else if (this.readInterfaceLine(iface, facts, child)) this.ctx.understood(child);
    }
    this.facts.set(name, facts);
    if (iface.dot1x) this.features.add('dot1x');
    if (iface.portSecurity) this.features.add('port-security');
    this.interfaces.set(name, iface);
  }

  private readInterfaceLine(iface: Interface, facts: PortFacts, child: SyntaxNode): boolean {
    const t = child.text;
    const indent = this.indent(child);
    const vlanRef = (id: string) =>
      this.ctx.ref(child.line, id, 'vlan', t.lastIndexOf(id) - 1 + indent);
    let m: RegExpExecArray | null;
    if ((m = /^description\s+(.*)$/.exec(t))) iface.description = m[1]!.trim();
    else if (t === 'switchport') {
      facts.layer = 2;
      facts.explicitLayer2 = true;
    } else if (t === 'no switchport') facts.layer = 3;
    else if ((m = /^switchport mode\s+(access|trunk|fex-fabric)$/.exec(t))) {
      facts.layer = 2;
      // The ports towards a fabric extender carry what its ports need, like a trunk.
      facts.sp.mode = m[1] === 'access' ? 'access' : 'trunk';
    } else if ((m = /^switchport access vlan\s+(\d+)$/.exec(t))) {
      facts.layer = 2;
      facts.sp.access = Number(m[1]);
      vlanRef(m[1]!);
    } else if ((m = /^switchport voice vlan\s+(\d+)$/.exec(t))) {
      facts.layer = 2;
      facts.sp.voice = Number(m[1]);
      vlanRef(m[1]!);
    } else if ((m = /^switchport trunk native vlan\s+(\d+)$/.exec(t))) {
      facts.sp.native = Number(m[1]);
      vlanRef(m[1]!);
    } else if ((m = /^switchport trunk allowed vlan\s+(?:(add|remove|except)\s+)?(.+)$/.exec(t))) {
      const arg = m[2]!.trim();
      const base = facts.allowed ?? vlanSetAll();
      if (arg === 'all') facts.allowed = vlanSetAll();
      else if (arg === 'none') facts.allowed = vlanSetNone();
      else {
        const list = parseVlanList(arg);
        if (!list) return false;
        facts.allowed =
          m[1] === 'add'
            ? vlanSetAdd(base, list)
            : m[1] === 'remove'
              ? vlanSetRemove(base, list)
              : m[1] === 'except'
                ? vlanSetExcept(list)
                : vlanSetFrom(list);
      }
    } else if (/^(no )?shutdown( force)?$/.test(t)) {
      facts.admin = true;
      iface.shutdown = !t.startsWith('no');
    } else if ((m = /^ip address\s+(\S+)(?:\s+(\d+\.\d+\.\d+\.\d+))?(\s+secondary)?/.exec(t))) {
      if (m[1] === 'dhcp') {
        iface.dhcpClient = true;
        return true;
      }
      const prefix = m[2]
        ? { ip: m[1]!, prefix: maskToPrefix(m[2]) ?? -1 }
        : (parsePrefix(m[1]!) ?? { ip: '', prefix: -1 });
      if (!isIpv4(prefix.ip) || prefix.prefix < 0) return false;
      iface.ipv4.push({ ...prefix, ...(m[3] ? { secondary: true } : {}) });
    } else if ((m = /^vrf member\s+(\S+)$/.exec(t))) iface.vrf = m[1]!;
    else if ((m = /^encapsulation dot1q\s+(\d+)$/i.exec(t))) iface.vlanId = Number(m[1]);
    else if ((m = /^ip dhcp relay address\s+(\S+)/.exec(t)))
      (iface.helperAddresses ??= []).push(m[1]!);
    else if ((m = /^(?:ip|mac)(?: port)? access-group\s+(\S+)(?:\s+(in|out))?$/.exec(t)))
      this.bindInterface(iface, m[1]!, (m[2] as 'in' | 'out') ?? 'in', child);
    else if ((m = /^ip policy route-map\s+(\S+)$/.exec(t))) {
      iface.policyRouteMap = m[1]!;
      this.context.routing.policyRoutes.push({
        inputDevices: [iface.name],
        srcaddr: [],
        dstaddr: [],
        routeMap: m[1]!,
        interface: iface.name,
        src: lineSrc(child.line),
      });
      this.features.add('pbr');
      this.ctx.ref(child.line, m[1]!, 'route-map', indent + 'ip policy route-map'.length);
    } else if ((m = /^ip router ospf\s+(\S+)\s+area\s+(\S+)$/.exec(t)))
      iface.ospf = { ...iface.ospf, process: m[1]!, area: m[2]! };
    else if ((m = /^ip ospf cost\s+(\d+)$/.exec(t)))
      iface.ospf = { ...iface.ospf, cost: Number(m[1]) };
    else if ((m = /^(no )?ip ospf passive-interface$/.exec(t))) this.passive.set(iface.name, !m[1]);
    else if (/^ip ospf network\s/.test(t) || t === 'medium p2p') return true;
    else if ((m = /^channel-group\s+(\d+)(?:\s+force)?(?:\s+mode\s+(\S+))?$/.exec(t))) {
      const group = `Port-channel${m[1]}`;
      iface.lag = { group, mode: m[2] ?? 'on' };
      this.refInterface(child.line, m[1]!, group);
    } else if (t === 'vpc peer-link') {
      iface.trunkRole = 'icl';
      this.features.add('vpc');
    } else if ((m = /^vpc\s+(\d+)$/.exec(t))) {
      iface.trunkRole = 'mclag';
      iface.mclag = { id: m[1]! };
      this.features.add('vpc');
    } else if (/^vpc orphan-port\b/.test(t)) return true;
    else if ((m = /^fex associate\s+(\d+)$/.exec(t))) {
      iface.fex = Number(m[1]);
      this.features.add('fex');
    } else if ((m = /^spanning-tree port type\s+(edge|network|normal)(?: trunk)?$/.exec(t)))
      iface.stp = { ...iface.stp, portfast: m[1] === 'edge' };
    else if (t === 'spanning-tree bpduguard enable') iface.stp = { ...iface.stp, bpduguard: true };
    else if (t === 'dot1x port-control auto')
      iface.dot1x = { dot1x: true, mab: iface.dot1x?.mab ?? false };
    else if (t === 'dot1x mac-auth-bypass')
      iface.dot1x = { dot1x: iface.dot1x?.dot1x ?? false, mab: true };
    else if ((m = /^switchport port-security(?:\s+(.*))?$/.exec(t)))
      return this.readPortSecurity(iface, m[1]?.trim());
    else if ((m = /^speed\s+(\S+)$/.exec(t))) iface.speed = m[1]!;
    else if ((m = /^duplex\s+(\S+)$/.exec(t))) iface.duplex = m[1]!;
    else if ((m = /^mtu\s+(\d+)$/.exec(t))) iface.mtu = Number(m[1]);
    else if ((m = /^(no )?cdp enable$/.exec(t)))
      iface.discovery = { ...iface.discovery, cdp: !m[1] };
    else if ((m = /^(no )?lldp (transmit|receive)$/.exec(t)))
      iface.discovery = {
        ...iface.discovery,
        ...(m[2] === 'transmit' ? { lldpTransmit: !m[1] } : { lldpReceive: !m[1] }),
      };
    else if (/^hsrp version\s/.test(t)) return true;
    else if ((m = /^(hsrp|vrrp|vrrpv3)\s+(\d+)(?:\s+(?:address-family )?ipv4)?$/.exec(t)))
      this.readGatewayGroup(iface, m[1] === 'hsrp' ? 'hsrp' : 'vrrp', Number(m[2]), child);
    else return false;
    return true;
  }

  private readPortSecurity(iface: Interface, rest: string | undefined): boolean {
    const ps = (iface.portSecurity ??= { enabled: false, sticky: false, macs: [] });
    let m: RegExpExecArray | null;
    if (!rest) ps.enabled = true;
    else if ((m = /^maximum\s+(\d+)/.exec(rest))) ps.maximum = Number(m[1]);
    else if (rest === 'mac-address sticky') ps.sticky = true;
    else if ((m = /^mac-address\s+(\S+)(?:\s+vlan\s+(\d+))?$/.exec(rest))) {
      const mac = normalizeMac(m[1]!);
      if (!mac) return false;
      ps.macs.push({ mac, sticky: false, ...(m[2] ? { vlan: Number(m[2]) } : {}) });
    } else return /^(violation|aging)\b/.test(rest);
    return true;
  }

  /** "hsrp 10" and "vrrp 10" with their addresses, priority and preemption. */
  private readGatewayGroup(
    iface: Interface,
    protocol: VirtualIp['protocol'],
    group: number,
    node: SyntaxNode,
  ) {
    const own: VirtualIp[] = [];
    let priority: number | undefined;
    let preempt = false;
    for (const child of node.children) {
      const t = child.text;
      let m: RegExpExecArray | null;
      if ((m = /^(?:ip|address)\s+(\d+\.\d+\.\d+\.\d+)(\s+secondary)?/.exec(t)))
        own.push({
          protocol,
          group,
          ip: m[1]!,
          ...(m[2] ? { secondary: true } : {}),
          src: nodeSrc(node),
        });
      else if ((m = /^priority\s+(\d+)/.exec(t))) priority = Number(m[1]);
      else if (/^preempt\b/.test(t)) preempt = true;
      else if (!/^(timers|authentication|track|name|description|(no )?shutdown|vrrpv2)\b/.test(t))
        continue;
      this.ctx.understood(child);
    }
    for (const v of own) {
      if (priority !== undefined) v.priority = priority;
      if (preempt) v.preempt = true;
    }
    if (own.length === 0) return;
    (iface.virtualIps ??= []).push(...own);
    this.features.add('fhrp');
  }

  protected override finishInterfaces(): void {
    const ports = [...this.interfaces.values()].filter(
      (i) => i.kind === 'physical' || i.kind === 'lag',
    );
    const facts = (i: Interface) => this.facts.get(i.name) ?? { sp: {} };
    // Layer 2 or 3 when nothing is written: "system default switchport", or else the other
    // ports of the file, since the switch writes the layer only where it is not the default.
    const physical = ports.filter((i) => i.kind === 'physical');
    const layer3Written = physical.some((i) => facts(i).layer === 3);
    const layer2Written = physical.some((i) => facts(i).explicitLayer2);
    const layer2 = this.systemLayer2 ?? (layer3Written || !layer2Written);
    const certain = this.systemLayer2 !== undefined || layer3Written || layer2Written;
    for (const i of ports) {
      const f = facts(i);
      const layer = f.layer ?? (i.ipv4.length > 0 ? 3 : i.lag || i.kind === 'lag' ? 2 : undefined);
      const routed = (layer ?? (layer2 ? 2 : 3)) === 3;
      if (routed) i.switchport = { mode: 'routed' };
      else {
        i.switchport = this.switchport(i, f.sp, f.allowed, undefined, undefined, undefined);
        if (i.switchport.voiceVlan !== undefined) this.features.add('voice-vlan');
      }
      if (layer === undefined) {
        const field = 'switchport.mode';
        if (!i.defaults?.includes(field)) i.defaults = [...(i.defaults ?? []), field];
        if (!certain) i.unverified = [...(i.unverified ?? []), field];
      }
    }
    // On or off when nothing is written: "no shutdown" is written where the default is off. The
    // default differs between layer 2 and layer 3 ports.
    for (const mode of ['routed', 'layer2'] as const) {
      const group = physical.filter(
        (i) => (i.switchport!.mode === 'routed') === (mode === 'routed'),
      );
      const off =
        (mode === 'layer2' ? this.systemShutdown : undefined) ??
        group.some((i) => facts(i).admin && !i.shutdown);
      if (!off) continue;
      for (const i of group) {
        if (facts(i).admin) continue;
        i.shutdown = true;
        i.defaults = [...(i.defaults ?? []), 'shutdown'];
      }
    }
    for (const i of this.interfaces.values()) {
      // A VLAN interface is off until "no shutdown" is written.
      if (i.kind === 'svi' && !facts(i).admin) {
        i.shutdown = true;
        i.defaults = [...(i.defaults ?? []), 'shutdown'];
      }
    }
    super.finishInterfaces();
    // The LAGs that exist only because of their members are layer 2.
    for (const i of this.interfaces.values()) {
      if (i.kind === 'svi' && i.ipv4.length > 0) this.features.add('svi');
      if (i.ipv4.length > 0 && !i.shutdown && !['management', 'loopback'].includes(i.kind))
        this.features.add('ip-routing');
    }
  }

  /**
   * The front of a Nexus: the module of the chassis, or the fabric extender, and the port. A
   * fixed switch has one module: its ports past the 48th (or the 96th) are the uplinks.
   */
  protected override placePorts(physical: readonly Interface[]): void {
    const at = physical.flatMap((i) => {
      const m = /^Ethernet(\d+)\/(\d+)(?:\/(\d+))?$/.exec(i.name);
      if (!m) return [];
      const [module, second, third] = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
      // "Ethernet101/1/5" is a port of FEX 101, "Ethernet1/49/2" a lane of a breakout port.
      const fex = module >= FIRST_FEX && third > 0;
      return [{ i, member: module, port: fex ? third : second }];
    });
    const last = new Map<number, number>();
    for (const p of at) last.set(p.member, Math.max(last.get(p.member) ?? 0, p.port));
    for (const { i, member, port } of at) {
      const top = last.get(member)!;
      const front = top > 96 && top <= 112 ? 96 : top > 48 && top <= 64 ? 48 : top;
      i.position = { member, slot: 0, port, uplink: port > front };
    }
    for (const i of physical) {
      if (i.position) continue;
      const pos = parsePortNumbers(i.name);
      if (pos) i.position = { ...pos, uplink: false };
    }
  }

  protected override stackMembers(): StackMember[] {
    const members = new Set<number>();
    for (const i of this.interfaces.values()) if (i.position) members.add(i.position.member);
    const modules = [...members].filter((n) => n < FIRST_FEX).sort((a, b) => a - b);
    const out: StackMember[] = [
      { member: 1, ...(this.input.model ? { model: this.input.model } : {}), src: [] },
      ...modules
        .filter((n) => n !== 1)
        .map((n) => ({ member: n, kind: 'module' as const, src: [] })),
    ];
    for (const n of new Set(
      [...members].filter((x) => x >= FIRST_FEX).concat([...this.fexes.keys()]),
    ))
      out.push({
        member: n,
        kind: 'fex',
        src: this.fexes.has(n) ? lineSrc(this.fexes.get(n)!.line) : [],
      });
    return out.sort((a, b) => a.member - b.member);
  }

  protected override management(): ReturnType<CiscoReader['management']> {
    const port = this.interfaces.get('mgmt0');
    if (port && !port.shutdown && port.ipv4[0])
      return { management: { ip: port.ipv4[0].ip, interface: port.name } };
    return super.management();
  }

  protected override extra(): Partial<DeviceModel> {
    if (!this.pair) return {};
    const link = [...this.interfaces.values()].find((i) => i.trunkRole === 'icl');
    return { pair: { ...this.pair, ...(link ? { peerLink: link.name } : {}) } };
  }

  // ---- vPC, VRFs and fabric extenders ------------------------------------------------

  private readVpcDomain(node: SyntaxNode, domain: string) {
    const pair: SwitchPair = { kind: 'vpc', domain, src: nodeSrc(node) };
    this.ctx.understood(node);
    for (const child of node.children) {
      const t = child.text;
      let m: RegExpExecArray | null;
      if (
        (m = /^peer-keepalive destination\s+(\S+)(?:\s+source\s+(\S+))?(?:.*?\svrf\s+(\S+))?/.exec(
          t,
        ))
      )
        pair.keepalive = {
          destination: m[1]!,
          ...(m[2] ? { source: m[2] } : {}),
          vrf: m[3] ?? 'management',
          src: lineSrc(child.line),
        };
      else if ((m = /^role priority\s+(\d+)$/.exec(t))) pair.rolePriority = Number(m[1]);
      else if (t === 'peer-gateway') pair.peerGateway = true;
      else if (t === 'peer-switch') pair.peerSwitch = true;
      else if (
        !/^(no )?(system-priority|system-mac|delay restore|auto-recovery|graceful|ip arp synchronize|ipv6 nd synchronize|layer3 peer-router|dual-active)\b/.test(
          t,
        )
      )
        continue;
      this.ctx.understood(child);
    }
    this.pair = pair;
    this.features.add('vpc');
  }

  private readVrf(node: SyntaxNode, vrf: string) {
    this.ctx.understood(node);
    for (const child of node.children)
      if (/^ip route\s/.test(child.text)) this.readRoute(child, vrf);
  }

  private readFex(node: SyntaxNode, number: number) {
    this.fexes.set(number, { line: node.line });
    this.features.add('fex');
    this.ctx.understood(node);
    for (const child of node.children)
      if (/^(description|type|pinning)\s/.test(child.text)) this.ctx.understood(child);
  }

  // ---- routing --------------------------------------------------------------------

  /** "ip route 10.0.0.0/8 Vlan10 192.0.2.1 name CORE tag 5 200". */
  private readRoute(node: SyntaxNode, vrf?: string) {
    const toks = node.text.split(/\s+/).slice(2);
    let i = 1;
    let dst = parsePrefix(toks[0] ?? '');
    if (!dst && isIpv4(toks[0] ?? '')) {
      const prefix = maskToPrefix(toks[1] ?? '');
      if (prefix !== null) dst = { ip: toks[0]!, prefix };
      i = 2;
    }
    if (!dst) return;
    const route: StaticRoute = {
      dst,
      enabled: true,
      kind: 'route',
      ...(vrf ? { vrf } : {}),
      src: nodeSrc(node),
    };
    const words = new Set(['name', 'tag', 'track', 'vrf']);
    if (toks[i] && /^[A-Za-z]/.test(toks[i]!) && !words.has(toks[i]!)) {
      this.refInterfaceName(node.line, toks[i]!);
      route.device = normalizeInterfaceName(toks[i++]!);
      if (/^Null0$/i.test(route.device)) route.blackhole = true;
    }
    // The next hop may be written with its length: "192.0.2.1/32".
    const gateway = /^(\d+\.\d+\.\d+\.\d+)(?:\/32)?$/.exec(toks[i] ?? '');
    if (gateway) {
      route.gateway = gateway[1]!;
      i++;
    }
    for (; i < toks.length; i++) {
      if (/^\d+$/.test(toks[i]!)) route.distance = Number(toks[i]);
      else if (toks[i] === 'name') route.name = toks[++i];
      else if (words.has(toks[i]!)) i++;
    }
    this.context.routing.statics.push(route);
    this.features.add('static-routes');
    this.ctx.understood(node);
  }

  private readNxosOspf(node: SyntaxNode, process: string) {
    this.readOspf(node, process);
    // The options of a VRF of the process are inside its block.
    for (const child of node.children) {
      if (!/^vrf\s+\S+$/.test(child.text)) continue;
      this.ctx.understood(child);
      for (const c of child.children)
        if (/^(router-id|log-adjacency-changes|auto-cost|passive-interface default)\b/.test(c.text))
          this.ctx.understood(c);
    }
  }

  protected override finishOspf(): void {
    for (const ospf of this.context.routing.ospf) {
      for (const [name, passive] of this.passive) {
        if (this.interfaces.get(name)?.ospf?.process !== ospf.process) continue;
        (passive ? ospf.passive : ospf.notPassive).push(name);
      }
    }
    super.finishOspf();
    for (const ospf of this.context.routing.ospf) this.passiveLoopbacks(ospf);
  }

  /** A loopback has nobody to talk to: it is announced, and never a neighbour. */
  private passiveLoopbacks(ospf: Ospf) {
    for (const i of ospf.interfaces) if (/^Loopback/.test(i.name)) i.passive = true;
  }

  private readNxosBgp(node: SyntaxNode, asn: string) {
    const bgp: Bgp = {
      asn,
      neighbors: [],
      groups: [],
      ranges: [],
      networks: [],
      redistribute: [],
      src: nodeSrc(node),
    };
    this.ctx.understood(node);
    const routeMapRef = (child: SyntaxNode, name: string) =>
      this.ctx.ref(
        child.line,
        name,
        'route-map',
        child.text.indexOf('route-map') + this.indent(child),
      );

    /** The options of a neighbour or of a template, also inside its address family. */
    const readOptions = (n: BgpNeighbor, children: readonly SyntaxNode[]) => {
      for (const child of children) {
        const t = child.text;
        let m: RegExpExecArray | null;
        if (/^address-family\s+ipv4 unicast$/.test(t)) readOptions(n, child.children);
        else if ((m = /^inherit peer(?:-session|-policy)?\s+(\S+)/.exec(t))) {
          n.group ??= m[1]!;
          this.ctx.ref(child.line, m[1]!, 'peer-group', this.indent(child) + 'inherit peer'.length);
        } else if ((m = /^remote-as\s+(\S+)$/.exec(t))) n.remoteAs = m[1]!;
        else if ((m = /^description\s+(.+)$/.exec(t))) n.description = m[1]!;
        else if ((m = /^update-source\s+(\S+)$/.exec(t))) {
          n.updateSource = normalizeInterfaceName(m[1]!);
          this.refInterfaceName(child.line, m[1]!);
        } else if ((m = /^route-map\s+(\S+)\s+(in|out)$/.exec(t))) {
          if (m[2] === 'in') n.routeMapIn = m[1]!;
          else n.routeMapOut = m[1]!;
          routeMapRef(child, m[1]!);
        } else if ((m = /^prefix-list\s+(\S+)\s+(in|out)$/.exec(t))) {
          if (m[2] === 'in') n.prefixListIn = m[1]!;
          else n.prefixListOut = m[1]!;
          this.ctx.ref(child.line, m[1]!, 'prefix-list', this.indent(child) + 'prefix-list'.length);
        } else if (t === 'route-reflector-client') n.routeReflectorClient = true;
        else if (/^next-hop-self\b/.test(t)) n.nextHopSelf = true;
        else if (t === 'shutdown') n.shutdown = true;
        else if (
          !/^(send-community|soft-reconfiguration|password|timers|ebgp-multihop|bfd|log-neighbor-changes|maximum-prefix|no shutdown)\b/.test(
            t,
          )
        )
          continue;
        this.ctx.understood(child);
      }
    };

    const readBlock = (children: readonly SyntaxNode[], vrf?: string) => {
      for (const child of children) {
        const t = child.text;
        let m: RegExpExecArray | null;
        if (/^address-family\s+ipv4 unicast$/.test(t)) readBlock(child.children, vrf);
        else if ((m = /^vrf\s+(\S+)$/.exec(t))) readBlock(child.children, m[1]!);
        else if ((m = /^router-id\s+(\S+)$/.exec(t))) {
          if (!vrf) bgp.routerId = m[1]!;
        } else if ((m = /^template peer(?:-session|-policy)?\s+(\S+)$/.exec(t))) {
          const n: BgpNeighbor = { address: m[1]!, src: nodeSrc(child) };
          bgp.groups.push(n);
          this.ctx.define('peer-group', m[1]!, child.line);
          readOptions(n, child.children);
        } else if ((m = /^neighbor\s+(\S+)(?:\s+remote-as\s+(\S+))?$/.exec(t))) {
          const address = m[1]!.replace(/\/32$/, '');
          const n: BgpNeighbor = {
            address,
            ...(m[2] ? { remoteAs: m[2] } : {}),
            ...(vrf ? { vrf } : {}),
            src: nodeSrc(child),
          };
          readOptions(n, child.children);
          const range = parsePrefix(address);
          if (range && address.includes('/')) {
            // Any peer of a network ("neighbor 10.0.0.0/24"): with its options as a group.
            if (!n.group || n.remoteAs) {
              bgp.groups.push({ ...n, address });
              n.group = address;
            }
            bgp.ranges.push({ prefix: address, group: n.group, src: n.src });
          } else if (isIpv4(address)) bgp.neighbors.push(n);
          else continue;
        } else if ((m = /^network\s+(\S+)(?:\s+route-map\s+(\S+))?$/.exec(t))) {
          bgp.networks.push({
            prefix: m[1]!,
            ...(m[2] ? { routeMap: m[2] } : {}),
            src: lineSrc(child.line),
          });
          if (m[2]) routeMapRef(child, m[2]);
        } else if ((m = /^redistribute\s+(\S+(?:\s+\d+)?)(?:.*\broute-map\s+(\S+))?/.exec(t))) {
          bgp.redistribute.push({
            protocol: m[1]!,
            ...(m[2] ? { routeMap: m[2] } : {}),
            src: lineSrc(child.line),
          });
          if (m[2]) routeMapRef(child, m[2]);
        } else if (
          !/^(log-neighbor-changes|bestpath|maximum-paths|graceful-restart|timers|cluster-id|reconnect-interval)\b/.test(
            t,
          )
        )
          continue;
        this.ctx.understood(child);
      }
    };
    readBlock(node.children);
    this.context.routing.bgp = bgp;
    this.features.add('bgp');
  }

  // ---- object groups --------------------------------------------------------------

  /** "10 host 192.0.2.1", "20 10.0.0.0/24" and, in a group of ports, "10 eq 443". */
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
      } else if (toks[0] === 'host' && isIpv4(toks[1] ?? ''))
        entry = { kind: 'host', ip: toks[1]! };
      else if (isIpv4(toks[0] ?? '') && isIpv4(toks[1] ?? '')) {
        const prefix = wildcardToPrefix(toks[1]!);
        entry =
          prefix === null
            ? { kind: 'other', text: toks.join(' ') }
            : { kind: 'subnet', ip: toks[0]!, prefix };
      } else {
        const prefix = parsePrefix(toks[0] ?? '');
        if (prefix && toks[0]!.includes('/'))
          entry =
            prefix.prefix === 32 ? { kind: 'host', ip: prefix.ip } : { kind: 'subnet', ...prefix };
      }
      if (!entry) continue;
      group.entries.push({ ...entry, src: lineSrc(child.line) });
      this.ctx.understood(child);
    }
    this.context.objectGroups.push(group);
  }

  protected override finish(): void {
    // "eq" with a group of ports: its ports, when one condition says them all. A group with a
    // range and more is kept by name, and an entry with it is "maybe" in the lookups.
    const resolve = (match: PortMatch | undefined, line: number): PortMatch | undefined => {
      const name = /^portgroup:(.+)$/.exec(match?.ports[0] ?? '')?.[1];
      if (!name) return match;
      this.ctx.ref(line, name, 'object-group');
      const ports = this.context.objectGroups
        .find((g) => g.name === name)
        ?.entries.flatMap((e) => (e.kind === 'service' && e.port ? [e.port] : []));
      if (ports?.length === 1) return ports[0]!;
      if (ports && ports.length > 0 && ports.every((p) => p.op === 'eq'))
        return { op: 'eq', ports: ports.flatMap((p) => p.ports) };
      return { op: 'eq', ports: [name] };
    };
    for (const acl of this.context.acls) {
      for (const e of acl.entries) {
        const line = e.src[0]?.[0] ?? 0;
        const source = resolve(e.sourcePort, line);
        const destination = resolve(e.destinationPort, line);
        if (source) e.sourcePort = source;
        if (destination) e.destinationPort = destination;
      }
    }
  }
}
