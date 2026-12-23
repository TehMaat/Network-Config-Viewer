// ArubaOS-Switch, formerly HP ProCurve (#81): 2530, 2540, 2930, 3810, 5400R. The VLANs list
// their ports ("untagged 1-24,Trk1"), so the reader turns them round into the VLANs of every
// port. A "trunk" here is a group of ports, a LAG in the words of the app. Route maps, prefix
// lists and BGP are those of IOS and are read by its reader.

import { isIpv4, maskToPrefix, parsePrefix } from '../model/ip';
import { arubaosInterfaceKind, arubaosInterfaceName, normalizeMac } from '../model/names';
import type {
  AclEntry,
  AddressMatch,
  DeviceModel,
  Interface,
  LineRange,
  StackMember,
  StaticRoute,
  Vlan,
} from '../model/types';
import { vlanSetFrom } from '../model/vlans';
import { deviceType } from '../rack/devicetypes';
import type { SyntaxNode } from '../syntax/types';
import { CiscoReader, parseAclEntry, type DriverInput } from './cisco';
import { lineSrc, nodeSrc } from './context';

/** Reads an ArubaOS-Switch configuration into the neutral model. */
export function buildArubaosModel(input: DriverInput): DeviceModel {
  return new ArubaosReader(input).read();
}

/** The VLANs that list a port. */
interface PortVlans {
  untagged?: number;
  tagged: number[];
}

/** What "aaa port-access" says of a port, before knowing whether 802.1X runs on the switch. */
interface PortAccess {
  dot1x: boolean;
  mab: boolean;
  roles: { event: string; role: string; vlan?: string }[];
}

/** Options of "aaa port-access" that only tune what the model already says. */
const ACCESS_OPTIONS =
  /^(?:client-limit|addr-limit|addr-format|addr-moves|auth-order|auth-priority|(?:cached-)?reauth-period|controlled-direction|logoff-period|max-requests|quiet-period|server-timeout|supplicant-timeout|tx-period|unauth-period)\b/;

class ArubaosReader extends CiscoReader {
  protected override readonly vendor = 'hpe' as const;
  private readonly portVlans = new Map<string, PortVlans>();
  /** The lines that say something of a port outside its own block. */
  private readonly portLines = new Map<string, LineRange[]>();
  private readonly members = new Map<number, StackMember>();
  /** The ports that join the members of a VSF stack: they are in no VLAN. */
  private readonly stackLinks = new Set<string>();
  private readonly access = new Map<string, PortAccess>();
  /** The VLAN of every user role. */
  private readonly roles = new Map<string, string>();
  private authenticator = false;
  private managementVlan?: number;
  private routerId?: string;
  private chassis = false;

  protected override interfaceName(raw: string): string {
    return arubaosInterfaceName(raw);
  }

  protected override readTop(node: SyntaxNode): void {
    const t = node.text;
    let m: RegExpExecArray | null;
    if (/^;|^Running configuration:|^exit$|^banner\s/.test(t)) this.ctx.ignoredAll(node);
    else if ((m = /^hostname\s+(?:"([^"]+)"|(\S+))$/.exec(t))) {
      this.hostname = (m[1] ?? m[2]!).trim();
      this.ctx.understood(node);
    } else if (/^(?:flexible-)?module\s+\S+\s+type\s/.test(t)) this.ctx.understood(node);
    else if (t === 'stacking' || t === 'vsf') this.readStack(node);
    else if ((m = /^trunk\s+(\S+)\s+(trk\d+)(?:\s+(\S+))?$/i.exec(t)))
      this.readTrunk(node, m[1]!, m[2]!, m[3] ?? 'trunk');
    else if ((m = /^interface\s+(.+)$/.exec(t))) this.readInterface(node, m[1]!);
    else if ((m = /^vlan\s+(\d+)$/.exec(t))) this.readVlan(node, Number(m[1]));
    else if (t === 'oobm') this.readInterface(node, 'oobm');
    else if ((m = /^management-vlan\s+(\d+)$/.exec(t))) {
      this.managementVlan = Number(m[1]);
      this.ctx.ref(node.line, m[1]!, 'vlan');
      this.ctx.understood(node);
    } else if (/^ip route\s/.test(t)) this.readRoute(node);
    else if ((m = /^ip router-id\s+(\S+)$/.exec(t))) {
      this.routerId = m[1]!;
      this.ctx.understood(node);
    } else if (t === 'router ospf') this.readArubaosOspf(node);
    else if (/^router vrrp(?: ipv4)? enable$/.test(t)) this.ctx.understood(node);
    else if ((m = /^ip access-list\s+(standard|extended)\s+(?:"([^"]+)"|(\S+))$/.exec(t)))
      this.readAccessList(node, m[2] ?? m[3]!, m[1] as 'standard' | 'extended');
    else if ((m = /^aaa authorization user-role name\s+(?:"([^"]+)"|(\S+))$/.exec(t)))
      this.readRole(node, m[1] ?? m[2]!);
    else if ((m = /^aaa port-access\s+(.+)$/.exec(t))) this.readPortAccess(node, m[1]!);
    else if ((m = /^port-security\s+(\S+)\s+(.+)$/.exec(t)))
      this.readPortSecurity(node, m[1]!, m[2]!);
    else if ((m = /^spanning-tree\s+(\S+)\s+(admin-edge-port|bpdu-protection)$/.exec(t))) {
      const option = m[2] === 'admin-edge-port' ? { portfast: true } : { bpduguard: true };
      this.onPorts(node, m[1]!, (i) => (i.stp = { ...i.stp, ...option }));
    } else if ((m = /^lldp admin-status\s+(\S+)\s+(txonly|rxonly|tx_rx|disable)$/.exec(t))) {
      const discovery = {
        lldpTransmit: m[2] === 'txonly' || m[2] === 'tx_rx',
        lldpReceive: m[2] === 'rxonly' || m[2] === 'tx_rx',
      };
      this.onPorts(node, m[1]!, (i) => (i.discovery = { ...i.discovery, ...discovery }));
    } else if (
      (m = /^snmp-server contact\s+(?:"[^"]*"|\S+)\s+location\s+(?:"([^"]+)"|(\S+))$/.exec(t))
    ) {
      // The contact and the place can be on one line.
      this.location = { text: (m[1] ?? m[2]!).trim(), src: nodeSrc(node) };
      this.ctx.understood(node);
    } else if (
      /^(no )?lldp run$|^(no )?ip routing$|^ip default-gateway\s|^snmp-server location\s|^router bgp\s|^route-map\s|^ip prefix-list\s/.test(
        t,
      )
    )
      super.readTop(node);
  }

  // ---- ports ----------------------------------------------------------------------

  /** A port of the switch: those without a block of their own are only in the VLANs. */
  private port(raw: string): Interface {
    const name = this.interfaceName(raw);
    let i = this.interfaces.get(name);
    if (!i) {
      i = { name, kind: arubaosInterfaceKind(name), shutdown: false, ipv4: [], src: [] };
      this.interfaces.set(name, i);
    }
    return i;
  }

  /** The ports of a list, with the line that names them; false when the list is not one. */
  private onPorts(node: SyntaxNode, list: string, use: (i: Interface) => void): boolean {
    const names = expandPorts(list);
    if (!names) return false;
    for (const name of names) {
      const i = this.port(name);
      use(i);
      this.lineOf(i.name, node.line);
    }
    // The names written one by one point to the block of the port, or to its trunk.
    const raw = this.input.lines[node.line - 1] ?? '';
    let from = raw.indexOf(list);
    for (const token of list.split(',')) {
      if (from >= 0 && !token.includes('-'))
        this.ctx.refAt(
          node.line,
          from,
          from + token.length,
          'interface',
          this.interfaceName(token),
        );
      from += token.length + 1;
    }
    this.ctx.understood(node);
    return true;
  }

  private lineOf(name: string, line: number) {
    const own = this.portLines.get(name) ?? [];
    if (!own.some((r) => r[0] === line)) own.push([line, line]);
    this.portLines.set(name, own);
  }

  /** "trunk 47-48 trk1 lacp": the LAG and its members. */
  private readTrunk(node: SyntaxNode, list: string, name: string, type: string) {
    const group = this.port(name);
    const known = this.onPorts(node, list, (i) => {
      i.lag = { group: group.name, mode: /lacp$/.test(type) ? 'active' : 'on' };
    });
    if (!known) return;
    group.src = nodeSrc(node);
    this.ctx.define('interface', group.name, node.line);
  }

  protected override readInterface(node: SyntaxNode, rawName: string): void {
    const i = this.port(rawName);
    this.ctx.understood(node);
    this.ctx.define('interface', i.name, node.line);
    i.src = [...nodeSrc(node), ...i.src];
    for (const child of node.children) {
      if (child.text === 'exit') this.ctx.ignored(child.line);
      else if (this.readInterfaceLine(i, child)) this.ctx.understood(child);
    }
  }

  private readInterfaceLine(i: Interface, child: SyntaxNode): boolean {
    const t = child.text;
    let m: RegExpExecArray | null;
    if ((m = /^name\s+(?:"([^"]*)"|(.+))$/.exec(t))) i.description = (m[1] ?? m[2]!).trim();
    else if (/^(disable|enable)$/.test(t)) i.shutdown = t === 'disable';
    else if ((m = /^speed-duplex\s+(\S+)$/.exec(t))) {
      // "auto", "auto-1000", "1000-full".
      const [speed, duplex] = m[1]!.split('-');
      i.speed = speed === 'auto' && duplex ? `auto ${duplex}` : speed!;
      if (duplex === 'full' || duplex === 'half') i.duplex = duplex;
    } else if (/^no power-over-ethernet$/.test(t)) i.poe = { mode: 'never' };
    else if (/^power-over-ethernet(\s+(critical|high|low))?$/.test(t)) i.poe = { mode: 'auto' };
    else if ((m = /^(un)?tagged vlan\s+([\d,-]+)$/.exec(t))) {
      // Newer releases can write the VLANs on the port too.
      const own = this.vlansOf(i.name);
      for (const id of expandPorts(m[2]!) ?? []) {
        if (m[1]) own.untagged = Number(id);
        else if (!own.tagged.includes(Number(id))) own.tagged.push(Number(id));
        this.ctx.ref(child.line, id, 'vlan');
      }
    } else if ((m = /^ip access-group\s+(?:"([^"]+)"|(\S+))\s+(in|out)$/.exec(t)))
      this.bindInterface(i, m[1] ?? m[2]!, m[3] as 'in' | 'out', child);
    else if (/^ip address\s/.test(t)) return this.readAddress(i, t);
    else if ((m = /^ip default-gateway\s+(\S+)$/.exec(t)) && isIpv4(m[1]!)) {
      // The gateway of the management port, which has a routing table of its own.
      this.context.routing.statics.push({
        dst: { ip: '0.0.0.0', prefix: 0 },
        gateway: m[1]!,
        vrf: 'oobm',
        enabled: true,
        kind: 'default-gateway',
        src: lineSrc(child.line),
      });
      this.features.add('static-routes');
    } else return t === 'no ip address';
    return true;
  }

  private readAddress(i: Interface, text: string): boolean {
    if (/^ip address dhcp(-bootp)?$/.test(text)) {
      i.dhcpClient = true;
      return true;
    }
    const m = /^ip address\s+(\S+)(?:\s+(\S+))?$/.exec(text);
    if (!m) return false;
    const mask = m[2] ? maskToPrefix(m[2]) : null;
    const address = m[2]
      ? isIpv4(m[1]!) && mask !== null
        ? { ip: m[1]!, prefix: mask }
        : null
      : parsePrefix(m[1]!);
    if (!address) return false;
    // A VLAN can have more than one address, all the same for the switch.
    i.ipv4.push({ ...address, ...(i.ipv4.length > 0 ? { secondary: true } : {}) });
    return true;
  }

  // ---- VLANs ----------------------------------------------------------------------

  private vlansOf(name: string): PortVlans {
    let own = this.portVlans.get(name);
    if (!own) this.portVlans.set(name, (own = { tagged: [] }));
    return own;
  }

  private readVlan(node: SyntaxNode, id: number) {
    // The same VLAN can have more than one block.
    let vlan: Vlan | undefined = this.vlans.get(id);
    if (vlan) vlan.src = [...vlan.src, ...nodeSrc(node)];
    else this.vlans.set(id, (vlan = { id, src: nodeSrc(node) }));
    this.ctx.define('vlan', String(id), node.line);
    this.ctx.understood(node);
    /** The interface of the VLAN exists when something of layer 3 is written. */
    const svi = () => {
      const i = this.port(`vlan ${id}`);
      if (i.vlanId === undefined) {
        i.vlanId = id;
        i.src = nodeSrc(node);
        this.ctx.define('interface', i.name, node.line);
      }
      return i;
    };
    for (const child of node.children) {
      const t = child.text;
      let m: RegExpExecArray | null;
      if (t === 'exit') {
        this.ctx.ignored(child.line);
        continue;
      }
      if ((m = /^name\s+(?:"([^"]*)"|(.+))$/.exec(t))) vlan.name = (m[1] ?? m[2]!).trim();
      else if ((m = /^(no )?(untagged|tagged)\s+(\S+)$/.exec(t))) {
        const [, no, how] = m;
        // "no untagged" only says that the ports are not in this VLAN: they are in others.
        this.onPorts(child, m[3]!, (i) => {
          const own = this.vlansOf(i.name);
          if (no) return;
          if (how === 'untagged') own.untagged = id;
          else if (!own.tagged.includes(id)) own.tagged.push(id);
        });
        continue;
      } else if (t === 'voice') vlan.voice = true;
      else if (/^ip address\s/.test(t)) {
        if (!this.readAddress(svi(), t)) continue;
      } else if ((m = /^ip helper-address\s+(\S+)$/.exec(t)))
        (svi().helperAddresses ??= []).push(m[1]!);
      else if (
        (m = /^ip access-group\s+(?:"([^"]+)"|(\S+))\s+(in|out|vlan|vlan-in|vlan-out)$/.exec(t))
      )
        this.bindVlan(svi(), m[1] ?? m[2]!, m[3]!, child);
      else if ((m = /^ip ospf(?:\s+(?:all|\d+\.\d+\.\d+\.\d+))?\s+area\s+(\S+)$/.exec(t))) {
        const i = svi();
        i.ospf = { ...i.ospf, area: areaId(m[1]!) };
      } else if ((m = /^ip ospf(?:\s+(?:all|\d+\.\d+\.\d+\.\d+))?\s+cost\s+(\d+)$/.exec(t))) {
        const i = svi();
        i.ospf = { ...i.ospf, cost: Number(m[1]) };
      } else if (/^ip ospf(\s+\S+)?\s+passive$/.test(t)) this.passive.set(svi().name, true);
      else if ((m = /^vrrp vrid\s+(\d+)$/.exec(t)))
        this.readGatewayGroup(svi(), 'vrrp', Number(m[1]), child);
      else if (t !== 'no ip address') continue;
      this.ctx.understood(child);
    }
  }

  /** "in" and "out" filter what is routed; "vlan-in" everything that enters the VLAN. */
  private bindVlan(i: Interface, acl: string, how: string, child: SyntaxNode) {
    const direction = how === 'out' || how === 'vlan-out' ? 'out' : 'in';
    const before = { aclIn: i.aclIn, aclOut: i.aclOut };
    this.bindInterface(i, acl, direction, child);
    // With both, the one on the routed traffic stays the ACL of the interface.
    if (how.startsWith('vlan')) {
      if (before.aclIn) i.aclIn = before.aclIn;
      if (before.aclOut) i.aclOut = before.aclOut;
    }
  }

  // ---- stack ----------------------------------------------------------------------

  /** "stacking" (2920, 2930M, 3810M) and "vsf" (2930F, 5400R). */
  private readStack(node: SyntaxNode) {
    this.ctx.understood(node);
    const member = (id: number, line: SyntaxNode): StackMember => {
      let s = this.members.get(id);
      if (!s) this.members.set(id, (s = { member: id, src: nodeSrc(line) }));
      return s;
    };
    for (const child of node.children) {
      const m = /^member\s+(\d+)(?:\s+(.+))?$/.exec(child.text);
      if (!m) {
        if (child.text === 'exit') this.ctx.ignored(child.line);
        else if (/^(enable domain|port-speed|split-detect|lldp-mad)\b/.test(child.text))
          this.ctx.understood(child);
        continue;
      }
      const own = member(Number(m[1]), child);
      // On one line in "stacking", in a block in "vsf".
      const lines = m[2] ? [{ node: child, text: m[2] }] : [];
      for (const c of child.children) lines.push({ node: c, text: c.text });
      this.ctx.understood(child);
      for (const { node: line, text } of lines) {
        const type = /^type\s+"?([A-Za-z0-9]+)"?/.exec(text);
        if (type) own.model = type[1]!.toUpperCase();
        const link = /^link\s+\d+\s+(\d+\/\S+)$/.exec(text);
        if (text === 'exit') this.ctx.ignored(line.line);
        else if (link) this.onPorts(line, link[1]!, (i) => this.stackLinks.add(i.name));
        else if (type || /^(priority|link|flexible-module|remove|shutdown)\b/.test(text))
          this.ctx.understood(line);
      }
    }
  }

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

  protected override hasPoe(): boolean {
    const model = this.members.values().next().value?.model ?? this.input.model;
    const type = deviceType(model);
    // The library has not marked the ports of every PoE model, but its name says it.
    return !!type && (type.ports.some((p) => p.poe) || /PoE/i.test(type.name));
  }

  /**
   * "5" and "A1", with the member in front on a stack: "2/5", "1/A1". The letters are the
   * modules: the uplinks of a fixed switch, the line cards of a 5400R.
   */
  protected override placePorts(physical: readonly Interface[]): void {
    const at = physical.flatMap((i) => {
      const m = /^(?:(\d+)\/)?([A-Z])?(\d+)$/.exec(i.name);
      if (!m) return [];
      const slot = m[2] ? m[2].charCodeAt(0) - 64 : 0;
      return [{ i, member: Number(m[1] ?? 1), slot, port: Number(m[3]) }];
    });
    const cards = at.length > 0 && at.every((p) => p.slot > 0);
    this.chassis = cards && this.members.size === 0;
    const last = new Map<number, number>();
    for (const p of at)
      if (p.slot === 0) last.set(p.member, Math.max(last.get(p.member) ?? 0, p.port));
    for (const { i, member, slot, port } of at) {
      if (this.chassis) i.position = { member: slot, slot: 0, port, uplink: false };
      else {
        const top = last.get(member) ?? 0;
        const front = [48, 24, 12, 8].find((n) => top > n && top <= n * 1.34) ?? top;
        i.position = { member, slot, port, uplink: !cards && (slot > 0 || port > front) };
      }
    }
  }

  // ---- access of the clients ------------------------------------------------------

  private readRole(node: SyntaxNode, name: string) {
    this.ctx.define('role', name, node.line);
    this.ctx.understood(node);
    const vlans: string[] = [];
    for (const child of node.children) {
      const m = /^vlan-id(?:-tagged)?\s+(\S+)$/.exec(child.text);
      if (child.text === 'exit') this.ctx.ignored(child.line);
      else if (m) {
        vlans.push(m[1]!);
        this.ctx.ref(child.line, m[1]!, 'vlan');
        this.ctx.understood(child);
      }
    }
    this.roles.set(name, vlans.join(', '));
  }

  private accessOf(name: string): PortAccess {
    let own = this.access.get(name);
    if (!own) this.access.set(name, (own = { dot1x: false, mab: false, roles: [] }));
    return own;
  }

  private readPortAccess(node: SyntaxNode, rest: string) {
    if (rest === 'authenticator active') {
      this.authenticator = true;
      this.ctx.understood(node);
      return;
    }
    const m = /^(?:(authenticator|mac-based)\s+)?(\S+)(?:\s+(.+))?$/.exec(rest);
    if (!m) return;
    const [, how, list, option = ''] = m;
    if (!how && !option) return;
    const vlan = /^(auth-vid|unauth-vid)\s+(\d+)$/.exec(option);
    const role = /^(critical-auth|initial-role)(?:\s+user-role)?\s+(?:"([^"]+)"|(\S+))$/.exec(
      option,
    );
    const critical = /^critical-auth (data|voice)-vlan\s+(\d+)$/.exec(option);
    if (option && !vlan && !role && !critical && !ACCESS_OPTIONS.test(option)) return;
    const known = this.onPorts(node, list!, (i) => {
      const own = this.accessOf(i.name);
      if (how === 'authenticator') own.dot1x = true;
      else if (how === 'mac-based') own.mab = true;
      if (vlan) own.roles.push({ event: vlan[1]!, role: `VLAN ${vlan[2]}` });
      else if (critical) own.roles.push({ event: 'critical-auth', role: `VLAN ${critical[2]}` });
      else if (role) own.roles.push({ event: role[1]!, role: role[2] ?? role[3]! });
    });
    if (!known) return;
    const id = vlan?.[2] ?? critical?.[2];
    if (id) this.ctx.ref(node.line, id, 'vlan', node.text.lastIndexOf(' '));
    else if (role) this.ctx.ref(node.line, role[2] ?? role[3]!, 'role');
  }

  /** "port-security 5 learn-mode static address-limit 2 mac-address 00005e-005301". */
  private readPortSecurity(node: SyntaxNode, list: string, rest: string) {
    const toks = rest.split(/\s+/);
    this.onPorts(node, list, (i) => {
      const ps = (i.portSecurity ??= { enabled: false, sticky: false, macs: [] });
      for (let k = 0; k < toks.length; k++) {
        if (toks[k] === 'learn-mode') {
          const mode = toks[++k] ?? '';
          ps.enabled = mode !== 'continuous';
          // "static" keeps in the configuration what it learns up to the limit.
          ps.sticky = mode === 'static';
        } else if (toks[k] === 'address-limit') ps.maximum = Number(toks[++k]);
        else {
          const mac = normalizeMac(toks[k]!);
          if (mac) ps.macs.push({ mac, sticky: false });
        }
      }
    });
  }

  // ---- everything read ------------------------------------------------------------

  protected override finishInterfaces(): void {
    const ports = [...this.interfaces.values()].filter(
      (i) => i.kind === 'physical' || i.kind === 'lag',
    );
    const voice = new Set([...this.vlans.values()].filter((v) => v.voice).map((v) => v.id));
    for (const i of ports) {
      const { untagged, tagged } = this.vlansOf(i.name);
      if (i.lag) continue;
      if (tagged.length === 0 && untagged === undefined && this.stackLinks.has(i.name)) continue;
      if (tagged.length === 0) {
        i.switchport = { mode: 'access', accessVlan: untagged ?? 1 };
        if (untagged === undefined) i.defaults = ['switchport.accessVlan'];
      } else if (untagged !== undefined && tagged.length === 1 && voice.has(tagged[0]!)) {
        // A computer with a phone in front of it, not a link to another switch.
        i.switchport = { mode: 'access', accessVlan: untagged, voiceVlan: tagged[0]! };
      } else {
        const all = [...tagged, ...(untagged !== undefined ? [untagged] : [])];
        all.sort((a, b) => a - b);
        i.switchport = {
          mode: 'trunk',
          ...(untagged !== undefined ? { nativeVlan: untagged } : {}),
          allowed: vlanSetFrom(all.map((id) => ({ from: id, to: id }))),
        };
      }
    }
    for (const i of ports) {
      // A member of a trunk carries the VLANs of the trunk: its own are gone.
      if (i.lag)
        i.switchport = this.interfaces.get(i.lag.group)?.switchport ?? {
          mode: 'access',
          accessVlan: 1,
        };
      const own = this.access.get(i.name);
      const dot1x = own?.dot1x && this.authenticator;
      if (own && (dot1x || own.mab)) {
        i.dot1x = { dot1x: !!dot1x, mab: own.mab };
        if (own.roles.length > 0)
          i.dot1x.roles = own.roles.map((r) => {
            const vlan = this.roles.get(r.role);
            return vlan ? { ...r, vlan } : r;
          });
        this.features.add('dot1x');
      }
      if (i.portSecurity) this.features.add('port-security');
      i.src = [
        ...i.src,
        ...(this.portLines.get(i.name) ?? []).filter(
          ([line]) => !i.src.some((r) => r[0] <= line && line <= r[1]),
        ),
      ];
    }
    super.finishInterfaces();
    this.sortInterfaces();
    for (const i of this.interfaces.values())
      if (i.kind === 'svi' && i.ipv4.length > 0) this.features.add('svi');
    if (voice.size > 0) this.features.add('voice-vlan');
  }

  /** The ports come from the trunks and the VLANs too: back in the order of the switch. */
  private sortInterfaces() {
    const order = ['physical', 'lag', 'svi', 'loopback', 'management'];
    const sorted = [...this.interfaces].sort(
      ([a, x], [b, y]) =>
        order.indexOf(x.kind) - order.indexOf(y.kind) ||
        a.localeCompare(b, 'en', { numeric: true }),
    );
    this.interfaces.clear();
    for (const [name, i] of sorted) this.interfaces.set(name, i);
  }

  /** LLDP is on unless "no lldp run" is written; the switch only listens to CDP. */
  protected override discovery(): NonNullable<DeviceModel['discovery']> {
    return {
      lldp: this.lldpRun?.on ?? true,
      cdp: false,
      src: this.lldpRun ? lineSrc(this.lldpRun.line) : [],
      ...(this.lldpRun ? {} : { defaults: ['lldp'] }),
    };
  }

  protected override management(): ReturnType<CiscoReader['management']> {
    for (const name of [`vlan${this.managementVlan}`, 'oobm']) {
      const i = this.interfaces.get(name);
      if (i && !i.shutdown && i.ipv4[0])
        return { management: { ip: i.ipv4[0].ip, interface: i.name } };
    }
    return super.management();
  }

  // ---- routing --------------------------------------------------------------------

  /** "ip route 10.0.0.0 255.0.0.0 192.0.2.1 distance 5", "... reject", "... vlan 20". */
  private readRoute(node: SyntaxNode) {
    const toks = node.text.split(/\s+/).slice(2);
    let dst = parsePrefix(toks[0] ?? '');
    let i = 1;
    if (!toks[0]?.includes('/')) {
      const prefix = maskToPrefix(toks[i++] ?? '');
      dst = isIpv4(toks[0] ?? '') && prefix !== null ? { ip: toks[0]!, prefix } : null;
    }
    const to = toks[i++];
    if (!dst || !to) return;
    const route: StaticRoute = { dst, enabled: true, kind: 'route', src: nodeSrc(node) };
    if (isIpv4(to)) route.gateway = to;
    else if (to === 'reject' || to === 'blackhole') route.blackhole = true;
    else if (to === 'vlan' && toks[i]) {
      route.device = this.interfaceName(`vlan ${toks[i]}`);
      this.ctx.ref(node.line, toks[i++]!, 'vlan', node.text.indexOf(' vlan '));
    } else return;
    for (; i < toks.length; i++) {
      if (toks[i] === 'distance') route.distance = Number(toks[++i]);
      else if (toks[i] === 'name') {
        route.name = toks
          .slice(i + 1)
          .join(' ')
          .replace(/^"([^"]*)".*$/, '$1');
        break;
      }
    }
    this.context.routing.statics.push(route);
    this.features.add('static-routes');
    this.ctx.understood(node);
  }

  private readArubaosOspf(node: SyntaxNode) {
    this.readOspf(node, '');
    const ospf = this.context.routing.ospf.at(-1)!;
    // The switch runs one OSPF, without a number.
    delete ospf.process;
    for (const child of node.children) {
      const area = /^area\s+(\S+)(?:\s+(stub|nssa)\b.*)?$/.exec(child.text);
      if (area) {
        if (!area[2]) ospf.areas.push({ id: areaId(area[1]!), src: lineSrc(child.line) });
      } else if (child.text === 'exit') {
        this.ctx.ignored(child.line);
        continue;
      } else if (!/^(enable|default-metric|metric-type|distance|spf-throttling)\b/.test(child.text))
        continue;
      this.ctx.understood(child);
    }
    for (const a of ospf.areas) a.id = areaId(a.id);
  }

  protected override finishOspf(): void {
    for (const ospf of this.context.routing.ospf) if (this.routerId) ospf.routerId = this.routerId;
    super.finishOspf();
    this.passiveLoopbacks();
  }

  // ---- access lists ---------------------------------------------------------------

  private readAccessList(node: SyntaxNode, name: string, type: 'standard' | 'extended') {
    const acl = this.aclFor(name, type, node.line);
    acl.src.push([node.line, node.endLine]);
    this.ctx.understood(node);
    for (const child of node.children) {
      if (child.text === 'exit') {
        this.ctx.ignored(child.line);
        continue;
      }
      const entry = parseArubaosEntry(child.text, type);
      if (!entry) continue;
      acl.entries.push({ ...entry, src: lineSrc(child.line) });
      this.ctx.understood(child);
    }
  }
}

/** "backbone" is the area 0. */
function areaId(text: string): string {
  return text === 'backbone' ? '0.0.0.0' : text;
}

/**
 * The names in a list of ports: "1-24,Trk1", "1/1-1/24,2/A1", "A1-A4"; null when a piece of it
 * is not one.
 */
export function expandPorts(list: string): string[] | null {
  const out: string[] = [];
  for (const token of list.split(',')) {
    const run = /^((?:\d+\/)?[A-Za-z]*)(\d+)-((?:\d+\/)?[A-Za-z]*)(\d+)$/.exec(token);
    if (run) {
      const [from, to] = [Number(run[2]), Number(run[4])];
      if (run[1]!.toLowerCase() !== run[3]!.toLowerCase() || to < from || to - from > 4094)
        return null;
      for (let n = from; n <= to; n++) out.push(`${run[1]}${n}`);
    } else if (/^(?:\d+\/)?[A-Za-z]*\d+$/.test(token)) out.push(token);
    else return null;
  }
  return out;
}

/** "0.0.0.0 255.255.255.255" is any and "192.0.2.10 0.0.0.0" a host: the switch writes both so. */
function plainAddress(match: AddressMatch | undefined): AddressMatch | undefined {
  if (match?.kind !== 'wildcard') return match;
  if (match.wildcard === '255.255.255.255') return { kind: 'any' };
  if (match.wildcard === '0.0.0.0') return { kind: 'host', ip: match.ip };
  return match;
}

/** An entry of an access list: the one of IOS, with the comments between quotes. */
export function parseArubaosEntry(
  text: string,
  type: 'standard' | 'extended',
): Omit<AclEntry, 'src'> | null {
  const entry = parseAclEntry(text, type, false);
  if (!entry) return null;
  if (entry.remark !== undefined) entry.remark = entry.remark.replace(/^"(.*)"$/, '$1');
  const source = plainAddress(entry.source);
  const destination = plainAddress(entry.destination);
  if (source) entry.source = source;
  if (destination) entry.destination = destination;
  return entry;
}
