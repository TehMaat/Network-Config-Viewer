// Aruba Instant (#85): the configuration of a cluster of access points, kept by the one that acts
// as virtual controller. It is one file for all of them: the SSIDs with their VLANs, the access
// rules (the roles of the users), the profiles of the wired ports and the DHCP scopes. The access
// points are in it only with their MAC address, unless "per-ap-settings" names them: names,
// addresses and models come from "show aps".

import { isIpv4, maskToPrefix } from '../model/ip';
import { normalizeMac } from '../model/names';
import type {
  AccessPoint,
  AclEntry,
  AddressMatch,
  DeviceModel,
  Interface,
  StackMember,
  WifiSsid,
  WirelessController,
} from '../model/types';
import { parseVlanList, vlanSetAll, vlanSetFrom, vlanSetIds } from '../model/vlans';
import type { SyntaxNode } from '../syntax/types';
import { CiscoReader, type DriverInput } from './cisco';
import { lineSrc, nodeSrc } from './context';

/** Reads the configuration of an Aruba Instant cluster into the neutral model. */
export function buildInstantModel(input: DriverInput): DeviceModel {
  return new InstantReader(input).read();
}

/** The interface of the address the cluster answers to, whichever access point leads it. */
export const VIRTUAL_CONTROLLER = 'virtual-controller';

/** The VLAN of the clients behind the NAT of the virtual controller, never on the wire. */
const NAT_VLAN = 3333;

/** Options of an SSID that only tune the radio and the quality of service. */
const SSID_OPTIONS =
  /^(?:no )?(?:index|dtim-period|broadcast-filter|inactivity-timeout|(?:g|a)-(?:min|max)-tx-rate|(?:g|a)-basic-rates|dmo-channel-utilization-threshold|local-probe-req-thresh|max-clients-threshold|max-authentication-failures|dot11[krv]|multicast-rate-optimization|dynamic-multicast-optimization|wmm-\S+|air-time-limit|bandwidth-limit|per-user-bandwidth-limit|okc(?:-disable)?|leap-use-session-key|radius-(?:accounting|interim-accounting-interval|reauth-interval|accounting-mode)|server-load-balancing|blacklist|denylist|key-duration|content-filtering|wispr|auth-survivability|auth-pkt-mac-format|l2-auth-failthrough|mac-authentication-\S+|high-(?:throughput|efficiency)-disable|very-high-throughput-disable|rts-threshold|mfp-\S+|explicit-ageout-client|enforce-dhcp|work-without-uplink|cluster-pmk\S*|out-of-service|utf8|strict-svp|advertise-ap-name|time-range|okc)\b/;

/** What an access point writes above an output that Aruba Central asked for: no configuration (#120). */
const OUTPUT_HEADER =
  /^(?:## Command: .*|={20,}|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) \w{3} +\d+ \d\d:\d\d:\d\d\.\d+ \d{4})$/;

/** What a profile of the wired ports says. */
interface PortProfile {
  name: string;
  line: number;
  mode: 'access' | 'trunk';
  allowed: string;
  native?: string;
  shutdown: boolean;
  poe?: { mode: string };
  speed?: string;
  duplex?: string;
  dot1x: boolean;
  mab: boolean;
  spanningTree?: boolean;
  rule?: { name: string; line: number };
}

class InstantReader extends CiscoReader {
  protected override readonly vendor = 'hpe' as const;
  private readonly wireless: WirelessController = {
    platform: 'instant',
    ssids: [],
    profiles: [],
    accessPoints: [],
  };
  private readonly profiles = new Map<string, PortProfile>();
  /** "enet1-port-profile name": the profile of every port, with its line. */
  private readonly ports = new Map<number, { profile: string; line: number }>();
  private readonly servers = new Map<string, string>();
  /** The RADIUS servers of an SSID: resolved once they are all read. */
  private readonly ssidServers = new Map<WifiSsid, string[]>();
  /** The VLANs with a DHCP scope of the cluster. */
  private readonly scopes = new Set<number>();
  private bridging = false;
  private controller?: { ip: string; line: number };
  private controllerVlan?: { id: number; prefix: number; gateway: string; line: number };

  protected override interfaceName(raw: string): string {
    return raw;
  }

  protected override readTop(node: SyntaxNode): void {
    const t = node.text;
    let m: RegExpExecArray | null;
    if (node.kind === 'comment' || OUTPUT_HEADER.test(t)) return this.ctx.ignoredAll(node);
    if ((m = /^name\s+(?:"([^"]+)"|(\S+))$/.exec(t))) {
      this.hostname = (m[1] ?? m[2]!).trim();
      this.ctx.understood(node);
    } else if (/^version\s+\S+$|^virtual-controller-(?:country|key)\s|^organization\s/.test(t))
      this.ctx.understood(node);
    else if ((m = /^virtual-controller-ip\s+(\S+)$/.exec(t)) && isIpv4(m[1]!)) {
      this.controller = { ip: m[1]!, line: node.line };
      this.ctx.understood(node);
    } else if ((m = /^virtual-controller-vlan\s+(\d+)\s+(\S+)\s+(\S+)$/.exec(t))) {
      const prefix = maskToPrefix(m[2]!);
      if (prefix === null || !isIpv4(m[3]!)) return;
      this.controllerVlan = { id: Number(m[1]), prefix, gateway: m[3]!, line: node.line };
      this.useVlan(this.controllerVlan.id, node.line);
      this.ctx.understood(node);
    } else if (/^syslocation\s/.test(t)) {
      const text = unquote(t.slice('syslocation'.length));
      if (text) this.location = { text, src: nodeSrc(node) };
      this.ctx.understood(node);
    } else if (/^(?:no )?allow-new-aps$/.test(t)) this.ctx.understood(node);
    else if ((m = /^allowed-ap\s+(\S+)$/.exec(t))) {
      if (this.accessPoint(m[1]!, node)) this.ctx.understood(node);
    } else if (/^per-ap-settings\s/.test(t)) this.readAccessPoint(node);
    else if ((m = /^wlan ssid-profile\s+(.+)$/.exec(t))) this.readSsid(node, unquote(m[1]!));
    else if ((m = /^wlan access-rule\s+(.+)$/.exec(t))) this.readRule(node, unquote(m[1]!));
    else if ((m = /^wlan (auth|acct|ldap|tacacs)-server\s+(.+)$/.exec(t)))
      this.readServer(node, unquote(m[2]!));
    else if ((m = /^wired-port-profile\s+(.+)$/.exec(t))) this.readProfile(node, unquote(m[1]!));
    else if ((m = /^enet(\d+)-port-profile\s+(.+)$/.exec(t))) {
      const profile = unquote(m[2]!);
      this.ports.set(Number(m[1]), { profile, line: node.line });
      this.ctx.ref(node.line, profile, 'port-profile', 'enet0-port-profile'.length);
      this.ctx.understood(node);
    } else if (t === 'enet0-bridging') {
      this.bridging = true;
      this.ctx.understood(node);
    } else if ((m = /^ip dhcp\s+(.+)$/.exec(t)) && m[1] !== 'pool')
      this.readScope(node, unquote(m[1]!));
    else if (t === 'routing-profile') this.readRoutingProfile(node);
  }

  /** A VLAN the cluster uses: Instant has no list of them. */
  private useVlan(id: number, line: number, name?: string): void {
    const known = this.vlans.get(id);
    if (!known) {
      this.vlans.set(id, { id, ...(name ? { name } : {}), src: lineSrc(line) });
      this.ctx.define('vlan', String(id), line);
      return;
    }
    if (name) known.name ??= name;
    if (!known.src.some((r) => r[0] === line)) known.src = [...known.src, ...lineSrc(line)];
  }

  // ---- access points --------------------------------------------------------------

  private accessPoint(text: string, node: SyntaxNode): AccessPoint | undefined {
    const mac = normalizeMac(text);
    if (!mac) return undefined;
    let ap = this.wireless.accessPoints.find((a) => a.mac === mac);
    if (!ap) {
      ap = { serial: '', name: mac, mac, enabled: true, src: [] };
      this.wireless.accessPoints.push(ap);
    }
    ap.src = [...ap.src, ...nodeSrc(node)];
    return ap;
  }

  /** "per-ap-settings d8:c7:c8:00:00:01": what belongs to one access point only. */
  private readAccessPoint(node: SyntaxNode) {
    const ap = this.accessPoint(node.text.split(/\s+/)[1] ?? '', node);
    if (!ap) return;
    this.ctx.understood(node);
    for (const child of node.children) {
      const t = child.text;
      let m: RegExpExecArray | null;
      if ((m = /^hostname\s+(.+)$/.exec(t))) ap.name = unquote(m[1]!) || ap.name;
      else if ((m = /^ip-address\s+(\S+)\s/.exec(t))) {
        if (isIpv4(m[1]!) && m[1] !== '0.0.0.0') ap.ip = m[1]!;
      } else if ((m = /^zone(?:name)?\s+(.+)$/.exec(t))) {
        const zone = unquote(m[1]!);
        if (zone) ap.zone = zone;
      } else if ((m = /^uplink-vlan\s+(\d+)$/.exec(t))) {
        const vlan = Number(m[1]);
        if (vlan > 0) this.useVlan(vlan, child.line);
      } else if (
        !/^(?:swarm-mode|wifi\d-mode|(?:g|a|6g)-channel|(?:g|a|6g)-external-antenna|dot11\S+|installation-type)\b/.test(
          t,
        )
      )
        continue;
      this.ctx.understood(child);
    }
  }

  // ---- SSIDs ----------------------------------------------------------------------

  private readSsid(node: SyntaxNode, name: string) {
    this.ctx.understood(node);
    const ssid: WifiSsid = { name, ssid: name, localBridging: true, src: nodeSrc(node) };
    const servers: string[] = [];
    const roles: { name: string; line: number }[] = [];
    let opmode: string | undefined;
    const others = new Set<number>();
    for (const child of node.children) {
      const t = child.text;
      let m: RegExpExecArray | null;
      if ((m = /^essid\s+(.+)$/.exec(t))) ssid.ssid = unquote(m[1]!);
      else if (t === 'enable') delete ssid.disabled;
      else if (t === 'disable') ssid.disabled = true;
      else if ((m = /^type\s+(\S+)$/.exec(t))) ssid.usage = m[1]!;
      else if ((m = /^opmode\s+(.+)$/.exec(t))) opmode = m[1]!.replace(/\s*,\s*/g, ', ');
      else if ((m = /^vlan\s+(\S+)$/.exec(t))) this.readSsidVlan(ssid, m[1]!, child.line, others);
      else if ((m = /^set-vlan\s+.*?(\d+)$/.exec(t))) {
        // "set-vlan Filter-Id equals staff 30": the VLAN is the last word.
        const id = Number(m[1]);
        others.add(id);
        this.useVlan(id, child.line);
        this.ctx.refAt(
          child.line,
          this.at(child, t.length - m[1]!.length),
          this.at(child, t.length),
          'vlan',
          m[1]!,
        );
      } else if ((m = /^auth-server\s+(.+)$/.exec(t))) {
        const server = unquote(m[1]!);
        servers.push(server);
        this.ctx.ref(child.line, server, 'auth-server', this.at(child, 'auth-server'.length));
      } else if ((m = /^rf-band\s+(\S+)$/.exec(t))) {
        if (m[1] !== 'all') ssid.band = /^2\.4/.test(m[1]!) ? '2.4 GHz' : `${m[1]![0]} GHz`;
      } else if ((m = /^captive-portal\s+(\S+)/.exec(t))) {
        if (m[1] !== 'disable') ssid.captivePortal = m[1]!;
      } else if (t === 'hide-ssid') ssid.hidden = true;
      else if ((m = /^zone\s+(.+)$/.exec(t))) {
        const zones = unquote(m[1]!)
          .split(/\s*,\s*/)
          .filter(Boolean);
        if (zones.length > 0) ssid.zones = zones;
      } else if (
        (m = /^set-role(?:-pre-auth|-mac-auth|-machine-auth)?\s+(?:.*\s)?(\S+)$/.exec(t)) &&
        m[1] !== 'value-of'
      ) {
        const role = unquote(m[1]!);
        roles.push({ name: role, line: child.line });
        this.ctx.ref(child.line, role, 'acl', this.at(child, t.lastIndexOf(m[1]!) - 1));
      } else if (
        !SSID_OPTIONS.test(t) &&
        !/^(?:wpa-passphrase|wep-key|termination|external-server|mac-authentication|deny-inter-user-bridging|deny-local-routing|set-role-by-ssid|set-role-unrestricted|set-(?:role|vlan)\b.*\bvalue-of)\b/.test(
          t,
        )
      )
        continue;
      this.ctx.understood(child);
    }
    if (opmode) ssid.security = opmode;
    if (ssid.vlanId !== undefined) others.delete(ssid.vlanId);
    if (others.size > 0) ssid.otherVlans = [...others].sort((a, b) => a - b);
    this.ssidServers.set(ssid, servers);
    this.wireless.ssids.push(ssid);
    // The role of the users is the access rule with the name of the profile, unless a rule says
    // another one.
    this.bindings.push({ acl: name, binding: { kind: 'ssid', name: ssid.ssid, src: ssid.src } });
    this.ctx.ref(node.line, name, 'acl', 'wlan ssid-profile'.length);
    for (const role of roles)
      if (role.name !== name)
        this.bindings.push({
          acl: role.name,
          binding: { kind: 'ssid', name: ssid.ssid, src: lineSrc(role.line) },
        });
  }

  /** "vlan 10", "vlan 10,20-22", "vlan guest" (the addresses are those of the cluster). */
  private readSsidVlan(ssid: WifiSsid, text: string, line: number, others: Set<number>) {
    const ranges = parseVlanList(text);
    const ids = ranges ? vlanSetIds(vlanSetFrom(ranges)) : [];
    if (text === 'guest' || (ids.length === 1 && ids[0] === NAT_VLAN)) {
      ssid.inside = true;
      return;
    }
    for (const id of ids) {
      this.useVlan(id, line);
      others.add(id);
      this.ctx.ref(line, String(id), 'vlan');
    }
    if (ids.length > 0) ssid.vlanId = ids[0]!;
  }

  private readServer(node: SyntaxNode, name: string) {
    this.ctx.define('auth-server', name, node.line);
    this.ctx.understood(node);
    for (const child of node.children) {
      const m = /^ip\s+(\S+)$/.exec(child.text);
      if (m) this.servers.set(name, m[1]!);
      else if (
        !/^(?:port|acctport|key|timeout|retry-count|deadtime|nas-id|nas-ip|rfc3576|cppm-\S+|drp-ip|radsec|admin-dn|admin-password|base-dn|filter|key-attribute|service-type-\S+)\b/.test(
          child.text,
        )
      )
        continue;
      this.ctx.understood(child);
    }
  }

  // ---- access rules ---------------------------------------------------------------

  private readRule(node: SyntaxNode, name: string) {
    const acl = this.aclFor(name, 'extended', node.line);
    acl.src.push([node.line, node.endLine]);
    this.ctx.understood(node);
    for (const child of node.children) {
      const t = child.text;
      if (/^rule\s/.test(t)) {
        const entry = parseInstantRule(t);
        if (!entry) continue;
        acl.entries.push({ ...entry, seq: acl.entries.length + 1, src: lineSrc(child.line) });
      } else if (/^vlan\s+(\d+)$/.test(t)) {
        // The role moves its users to a VLAN.
        const id = t.split(/\s+/)[1]!;
        this.useVlan(Number(id), child.line);
        this.ctx.ref(child.line, id, 'vlan');
      } else if (!/^(?:index|bandwidth-limit|captive-portal|calea)\b/.test(t)) continue;
      this.ctx.understood(child);
    }
  }

  // ---- wired ports ----------------------------------------------------------------

  private readProfile(node: SyntaxNode, name: string) {
    this.ctx.define('port-profile', name, node.line);
    this.ctx.understood(node);
    const p: PortProfile = {
      name,
      line: node.line,
      mode: 'access',
      allowed: 'all',
      shutdown: false,
      dot1x: false,
      mab: false,
    };
    for (const child of node.children) {
      const t = child.text;
      let m: RegExpExecArray | null;
      if ((m = /^switchport-mode\s+(access|trunk)$/.exec(t))) p.mode = m[1] as 'access' | 'trunk';
      else if ((m = /^allowed-vlan\s+(\S+)$/.exec(t))) p.allowed = m[1]!;
      else if ((m = /^native-vlan\s+(\S+)$/.exec(t))) p.native = m[1]!;
      else if (/^(?:no )?shutdown$/.test(t)) p.shutdown = t === 'shutdown';
      else if (/^(?:no )?poe$/.test(t)) p.poe = { mode: t === 'poe' ? 'auto' : 'never' };
      else if ((m = /^speed\s+(\S+)$/.exec(t))) p.speed = m[1]!;
      else if ((m = /^duplex\s+(\S+)$/.exec(t))) p.duplex = m[1]!;
      else if (/^(?:no )?dot1x$/.test(t)) p.dot1x = t === 'dot1x';
      else if (/^(?:no )?mac-authentication$/.test(t)) p.mab = !t.startsWith('no');
      else if ((m = /^access-rule-name\s+(.+)$/.exec(t))) {
        p.rule = { name: unquote(m[1]!), line: child.line };
        this.ctx.ref(child.line, p.rule.name, 'acl', this.at(child, 'access-rule-name'.length));
      } else if ((m = /^auth-server\s+(.+)$/.exec(t))) {
        const at = this.at(child, 'auth-server'.length);
        this.ctx.ref(child.line, unquote(m[1]!), 'auth-server', at);
      } else if (
        !/^(?:no )?(?:type|captive-portal|uplink-enable|spanning-tree|loop-protect|loop-detection-interval|storm-control-\S+|inactivity-timeout|auth-survivability|l2-auth-failthrough|server-load-balancing|radius-\S+|trusted|tunnel-mode)\b/.test(
          t,
        )
      )
        continue;
      this.ctx.understood(child);
    }
    this.profiles.set(name, p);
  }

  /** The servers of the SSIDs, the ports and the address of the cluster, once all is read. */
  protected override finishInterfaces(): void {
    for (const [ssid, names] of this.ssidServers) {
      if (ssid.vlanId !== undefined && this.scopes.has(ssid.vlanId)) ssid.inside = true;
      if (names.length === 0) continue;
      ssid.radiusServer = names
        .map((n) => (this.servers.has(n) ? `${n} (${this.servers.get(n)})` : n))
        .join(', ');
    }
    const used = new Set<string>();
    for (const [n, { profile, line }] of [...this.ports].sort((a, b) => a[0] - b[0])) {
      const p = this.profiles.get(profile);
      if (!p) continue;
      used.add(profile);
      // Port 0 is the cable to the switch: its profile counts only when it is bridged.
      const uplink = n === 0 && !this.bridging;
      const i: Interface = {
        name: `eth${n}`,
        kind: 'physical',
        description: p.name,
        shutdown: p.shutdown && !uplink,
        ipv4: [],
        ...(p.poe && !uplink ? { poe: p.poe } : {}),
        ...(p.speed ? { speed: p.speed } : {}),
        ...(p.duplex ? { duplex: p.duplex } : {}),
        ...(p.dot1x || p.mab ? { dot1x: { dot1x: p.dot1x, mab: p.mab } } : {}),
        position: { member: 1, slot: 0, port: n, uplink },
        src: [...lineSrc(line), ...lineSrc(p.line)],
      };
      this.portVlans(i, p);
      this.interfaces.set(i.name, i);
      this.ctx.define('interface', i.name, line);
      if (p.rule && !uplink) {
        i.aclIn = p.rule.name;
        this.bindings.push({
          acl: p.rule.name,
          binding: {
            kind: 'interface',
            interface: i.name,
            direction: 'in',
            src: lineSrc(p.rule.line),
          },
        });
      } else if (p.rule) this.bindProfile(p);
    }
    for (const p of this.profiles.values()) if (!used.has(p.name)) this.bindProfile(p);
    this.readController();
    if (this.wireless.accessPoints.length > 0) this.features.add('instant-ap');
    if (this.context.routing.statics.length > 0) this.features.add('static-routes');
    super.finishInterfaces();
  }

  private bindProfile(p: PortProfile) {
    if (!p.rule) return;
    this.bindings.push({
      acl: p.rule.name,
      binding: { kind: 'port-profile', name: p.name, src: lineSrc(p.rule.line) },
    });
  }

  private portVlans(i: Interface, p: PortProfile) {
    // "guest": the clients are behind the NAT of the virtual controller, in no VLAN.
    const native = /^\d+$/.test(p.native ?? '') ? Number(p.native) : undefined;
    if (native !== undefined && native !== 1) this.useVlan(native, p.line);
    if (p.mode === 'access') {
      i.switchport = { mode: 'access', ...(native !== undefined ? { accessVlan: native } : {}) };
      return;
    }
    const ranges = p.allowed === 'all' ? null : parseVlanList(p.allowed);
    const allowed = ranges ? vlanSetFrom(ranges) : vlanSetAll();
    i.switchport = {
      mode: 'trunk',
      ...(native !== undefined ? { nativeVlan: native } : {}),
      allowed,
    };
    if (ranges) for (const id of vlanSetIds(allowed)) this.useVlan(id, p.line);
  }

  /** The address the cluster answers to, with the VLAN and the gateway when they are written. */
  private readController() {
    const vlan = this.controllerVlan;
    if (this.controller) {
      this.interfaces.set(VIRTUAL_CONTROLLER, {
        name: VIRTUAL_CONTROLLER,
        kind: 'management',
        shutdown: false,
        ipv4: [{ ip: this.controller.ip, prefix: vlan?.prefix ?? 32 }],
        ...(vlan ? { vlanId: vlan.id } : {}),
        src: [...lineSrc(this.controller.line), ...(vlan ? lineSrc(vlan.line) : [])],
      });
    }
    if (vlan)
      this.context.routing.statics.push({
        dst: { ip: '0.0.0.0', prefix: 0 },
        gateway: vlan.gateway,
        enabled: true,
        kind: 'default-gateway',
        src: lineSrc(vlan.line),
      });
  }

  // ---- DHCP scopes and routes -----------------------------------------------------

  /** "ip dhcp guests": the scope names its VLAN, and can give the cluster an address in it. */
  private readScope(node: SyntaxNode, name: string) {
    this.ctx.understood(node);
    let vlan: { id: number; line: number } | undefined;
    let address: { ip: string; prefix: number } | undefined;
    for (const child of node.children) {
      const t = child.text;
      let m: RegExpExecArray | null;
      if ((m = /^server-vlan\s+(\d+)$/.exec(t))) vlan = { id: Number(m[1]), line: child.line };
      else if ((m = /^vlan-ip\s+(\S+)\s+mask\s+(\S+)$/.exec(t))) {
        const prefix = maskToPrefix(m[2]!);
        if (!isIpv4(m[1]!) || prefix === null) continue;
        address = { ip: m[1]!, prefix };
      } else if (
        !/^(?:no )?(?:server-type|subnet|subnet-mask|ip-range|exclude-address|default-router|dns-server|domain-name|lease-time|client-count|bid|reserve|option|option82|host|dhcp-relay|dhcp-server|disable-split-tunnel)\b/.test(
          t,
        )
      )
        continue;
      this.ctx.understood(child);
    }
    if (!vlan) return;
    this.scopes.add(vlan.id);
    this.useVlan(vlan.id, vlan.line, name);
    if (!address) return;
    this.interfaces.set(`vlan ${vlan.id}`, {
      name: `vlan ${vlan.id}`,
      kind: 'svi',
      vlanId: vlan.id,
      description: name,
      shutdown: false,
      ipv4: [address],
      src: nodeSrc(node),
    });
    this.features.add('svi');
  }

  /** "route 10.0.0.0 255.0.0.0 192.0.2.1": what goes in the VPN tunnel. */
  private readRoutingProfile(node: SyntaxNode) {
    this.ctx.understood(node);
    for (const child of node.children) {
      const m = /^route\s+(\S+)\s+(\S+)\s+(\S+)(?:\s+(\d+))?$/.exec(child.text);
      const prefix = m ? maskToPrefix(m[2]!) : null;
      if (!m || !isIpv4(m[1]!) || prefix === null) continue;
      this.context.routing.statics.push({
        dst: { ip: m[1]!, prefix },
        ...(isIpv4(m[3]!) ? { gateway: m[3]! } : { device: m[3]! }),
        ...(m[4] ? { distance: Number(m[4]) } : {}),
        enabled: true,
        kind: 'route',
        src: lineSrc(child.line),
      });
      this.ctx.understood(child);
    }
  }

  // ---- what an access point does not have -------------------------------------------

  /** The ports are placed as they are read, and no model is a switch. */
  protected override placePorts(): void {}

  protected override hasPoe(): boolean {
    return false;
  }

  protected override stackMembers(): StackMember[] {
    return [{ member: 1, src: [] }];
  }

  protected override management(): { management?: { ip: string; interface?: string } } {
    return this.controller
      ? { management: { ip: this.controller.ip, interface: VIRTUAL_CONTROLLER } }
      : {};
  }

  /** LLDP always runs on the cable of an access point. */
  protected override discovery(): NonNullable<DeviceModel['discovery']> {
    return { lldp: true, cdp: false, src: [], defaults: ['lldp', 'cdp'] };
  }

  protected override extra(): Partial<DeviceModel> {
    return { wireless: this.wireless };
  }

  /** The column of a character of a command in its line, with the indentation. */
  private at(node: SyntaxNode, column: number): number {
    return this.indent(node) + Math.max(0, column);
  }
}

const unquote = (text: string) => text.trim().replace(/^"(.*)"$/, '$1');

/**
 * "rule 10.0.0.0 255.0.0.0 match tcp 443 443 permit": the source is always the user, then the
 * destination ("any any", "masterip 0.0.0.0", "alias host.example.org"), the protocol with the
 * first and the last port, or an application, and what to do.
 */
export function parseInstantRule(text: string): Omit<AclEntry, 'src'> | null {
  const words = text.trim().split(/\s+/);
  const how = words.findIndex((w) => w === 'match' || w === 'invert');
  if (words[0] !== 'rule' || how < 2) return null;
  const destination = ruleDestination(words.slice(1, how), words[how] === 'invert');
  let rest = words.slice(how + 1);
  let protocol: string;
  let ports: AclEntry['destinationPort'];
  if (/^(?:app|appcategory|webcategory|webreputation)$/.test(rest[0] ?? '')) {
    protocol = `${rest[0]} ${rest[1] ?? ''}`.trim();
    rest = rest.slice(2);
  } else {
    const [name, first, last] = rest;
    if (!name || !first || !last) return null;
    protocol = name === 'any' ? 'ip' : name;
    if (/^\d+$/.test(first) && !(first === '0' && last === '0'))
      ports = first === last ? { op: 'eq', ports: [first] } : { op: 'range', ports: [first, last] };
    rest = rest.slice(3);
  }
  const action = rest.shift();
  if (!action || !/^(?:permit|deny|src-nat|dst-nat)$/.test(action)) return null;
  // The traffic translated is let through.
  const options = action === 'permit' || action === 'deny' ? rest : [action, ...rest];
  return {
    action: action === 'deny' ? 'deny' : 'permit',
    protocol,
    source: { kind: 'any' },
    destination,
    ...(ports ? { destinationPort: ports } : {}),
    options,
    text: text.trim(),
  };
}

function ruleDestination(words: string[], invert: boolean): AddressMatch {
  const [first = '', second = ''] = words;
  const text = first === 'any' ? 'any' : words.join(' ').replace(/ 0\.0\.0\.0$/, '');
  if (invert) return { kind: 'other', text: `! ${text}` };
  if (first === 'any') return { kind: 'any' };
  const prefix = maskToPrefix(second);
  if (!isIpv4(first) || prefix === null) return { kind: 'other', text };
  return prefix === 32 ? { kind: 'host', ip: first } : { kind: 'subnet', ip: first, prefix };
}
