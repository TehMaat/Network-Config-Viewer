// Neutral model of a device (chapter 4 of docs/STUDIO.md), first version for phase 1.
// Drivers translate each vendor's syntax into these structures; views, analyses and
// exports only work on them. Every element keeps the lines of the file it comes from.

import type { OsId, Vendor } from '../detect/types';

/**
 * Where an element is in a file that is not the one of the device, or inside a long line: the
 * file (as the caller of the reader names it) and the offsets of the first and last character
 * in its text (#49: a Check Point policy is a JSON file on one line, apart from the gateway).
 */
export interface SrcAt {
  file: string;
  from: number;
  /** Offset just after the last character. */
  to: number;
}

/**
 * First and last line (1-based, inclusive) of a piece of configuration; with "at", in another
 * file and with the exact characters.
 */
export type LineRange = readonly [first: number, last: number, at?: SrcAt];

/** Lines of the configuration an element comes from. */
export type Src = LineRange[];

export interface Element {
  src: Src;
  /** Fields whose value is not written in the file but comes from the vendor default. */
  defaults?: string[];
  /** Fields whose default value still has to be confirmed on real devices. */
  unverified?: string[];
}

// ---- VLANs ---------------------------------------------------------------------------

export interface VlanRange {
  from: number;
  to: number;
}

/** A set of VLANs: either all of them (1-4094) or a list of ranges. */
export interface VlanSet {
  all: boolean;
  ranges: VlanRange[];
}

export interface Vlan extends Element {
  id: number;
  name?: string;
  /** Not defined in the file: VLAN 1, or a VLAN used by ports (VTP server or client). */
  implicit?: boolean;
  /** Used as voice VLAN by a port or by the voice VLAN of a Small Business switch. */
  voice?: boolean;
}

// ---- Interfaces ----------------------------------------------------------------------

export type InterfaceKind =
  | 'physical'
  | 'lag'
  | 'svi'
  | 'loopback'
  | 'tunnel'
  | 'subinterface'
  | 'hard-switch'
  | 'vdom-link'
  | 'management'
  | 'virtual'
  | 'other';

export type SwitchportMode =
  'access' | 'trunk' | 'dynamic-auto' | 'dynamic-desirable' | 'general' | 'routed';

export interface Switchport {
  mode: SwitchportMode;
  accessVlan?: number;
  voiceVlan?: number;
  nativeVlan?: number;
  /** VLANs carried tagged (trunk, general). */
  allowed?: VlanSet;
  /** VLANs carried untagged (general mode of Cisco Small Business), besides the native one of a FortiSwitch. */
  untagged?: VlanSet;
  /** The VLAN where a FortiGate isolates a device on this port of its FortiSwitch (#143): unused until then. */
  quarantine?: number;
  nonegotiate?: boolean;
}

export interface Ipv4Address {
  ip: string;
  prefix: number;
  secondary?: boolean;
}

/**
 * A virtual address of a first-hop redundancy group, held by one of the devices of the group; or
 * the active gateway of an Aruba CX (#79), which both switches of a VSX pair answer for.
 */
export interface VirtualIp extends Element {
  protocol: 'hsrp' | 'vrrp' | 'active-gateway';
  /** Absent for an active gateway, which has no group. */
  group?: number;
  /** The virtual MAC address of an active gateway. */
  mac?: string;
  ip: string;
  secondary?: boolean;
  priority?: number;
  preempt?: boolean;
}

/**
 * Two switches that work as one for the LAGs of the devices below: the vPC domain of a Cisco
 * Nexus (#77) or the VSX pair of an Aruba CX (#79). The other switch has its own configuration,
 * with the same domain.
 */
export interface SwitchPair extends Element {
  kind: 'vpc' | 'vsx';
  /** The number of the vPC domain; the system MAC of a VSX pair, empty when it is not written. */
  domain: string;
  /** VSX: "primary" or "secondary", as configured. */
  role?: string;
  /** The link between the two switches (vPC peer-link, VSX inter-switch link). */
  peerLink?: string;
  /** Where the switch checks that the other one is alive, out of the peer-link. */
  keepalive?: { destination: string; source?: string; vrf?: string; src: Src };
  rolePriority?: number;
  peerGateway?: boolean;
  peerSwitch?: boolean;
}

/** Where a port sits on the device: stack member, slot (0 = front ports) and port number. */
export interface PortPosition {
  member: number;
  slot: number;
  port: number;
  uplink: boolean;
}

export interface PortSecurityMac {
  mac: string;
  vlan?: number;
  sticky: boolean;
}

export interface Interface extends Element {
  name: string;
  kind: InterfaceKind;
  description?: string;
  /** Administratively down. */
  shutdown: boolean;
  /** Logical context (FortiOS VDOM). */
  context?: string;
  switchport?: Switchport;
  ipv4: Ipv4Address[];
  dhcpClient?: boolean;
  vrf?: string;
  /** Member of a link aggregation: name of the aggregate interface. */
  lag?: { group: string; mode?: string };
  /** Members of an aggregate or hardware switch. */
  members?: string[];
  /** Sub-interface or VLAN interface: parent interface and VLAN ID. */
  parent?: string;
  vlanId?: number;
  poe?: { mode: string };
  dot1x?: {
    dot1x: boolean;
    mab: boolean;
    /** Aruba CX (#79): the role a client gets when nothing else gives it one, and its VLAN. */
    roles?: { event: string; role: string; vlan?: string }[];
  };
  stp?: { portfast?: boolean; bpduguard?: boolean };
  portSecurity?: { enabled: boolean; maximum?: number; sticky: boolean; macs: PortSecurityMac[] };
  speed?: string;
  duplex?: string;
  mtu?: number;
  position?: PortPosition;
  aclIn?: string;
  aclOut?: string;
  ospf?: { process?: string; area?: string; cost?: number };
  helperAddresses?: string[];
  policyRouteMap?: string;
  /** LLDP and CDP on the port, only when written on it (#15). */
  discovery?: { cdp?: boolean; lldpTransmit?: boolean; lldpReceive?: boolean };
  /**
   * A trunk of a FortiSwitch managed by a FortiGate (#15, part 4): the inter-chassis link of an
   * MCLAG pair, a trunk spread on the two switches of the pair, or the FortiLink to the FortiGate.
   */
  trunkRole?: 'icl' | 'mclag' | 'fortilink';
  /**
   * The number the two switches of a pair give to the same aggregate ("vpc 10" on a Nexus, #77;
   * "interface lag 10 multi-chassis" on an Aruba CX, #79): the LAG is one for the device below,
   * with a side on each switch.
   */
  mclag?: { id: string };
  /** Virtual addresses of the gateway shared with another device: HSRP and VRRP (#77). */
  virtualIps?: VirtualIp[];
  /** A Nexus port with a fabric extender behind it: the number of the FEX. */
  fex?: number;
  // FortiOS
  alias?: string;
  role?: string;
  allowAccess?: string[];
  addressingMode?: string;
  remoteIp?: Ipv4Address;
  /** The interface the FortiSwitches are managed from (#137). */
  fortilink?: true;
  /**
   * Logical name of the interface on firewalls that name them apart from the port (Cisco ASA
   * "nameif"): rules, routes and NAT use it. The interface is also a zone of that name.
   */
  nameif?: string;
  /** Cisco ASA: 0-100; without access lists, traffic passes from a higher to a lower level. */
  securityLevel?: number;
}

// ---- Access lists and object groups (switches) ---------------------------------------

export type AddressMatch =
  | { kind: 'any' }
  | { kind: 'host'; ip: string }
  | { kind: 'wildcard'; ip: string; wildcard: string }
  | { kind: 'subnet'; ip: string; prefix: number }
  | { kind: 'object-group'; name: string }
  | { kind: 'other'; text: string };

export interface PortMatch {
  op: 'eq' | 'neq' | 'lt' | 'gt' | 'range';
  ports: string[];
}

export interface AclEntry extends Element {
  seq?: number;
  action: 'permit' | 'deny' | 'remark';
  protocol?: string;
  source?: AddressMatch;
  sourcePort?: PortMatch;
  destination?: AddressMatch;
  destinationPort?: PortMatch;
  /** Services of a management ACL (Cisco Small Business). */
  services?: string[];
  options: string[];
  remark?: string;
  text: string;
}

export type AclBinding =
  | { kind: 'interface'; interface: string; direction: 'in' | 'out'; src: Src }
  | { kind: 'line'; line: string; direction: 'in' | 'out'; src: Src }
  | { kind: 'snmp'; src: Src }
  | { kind: 'route-map'; name: string; src: Src }
  | { kind: 'management'; src: Src }
  /** The role of the users of an SSID, or of a port profile that no port uses (#85). */
  | { kind: 'ssid'; name: string; src: Src }
  | { kind: 'port-profile'; name: string; src: Src };

export interface Acl extends Element {
  name: string;
  type: 'standard' | 'extended' | 'mac' | 'ipv6' | 'management';
  entries: AclEntry[];
  bindings: AclBinding[];
  /** What passes when no entry matches is allowed: the packet filter of Comware (#83). */
  implicit?: 'permit';
}

export type ObjectGroupEntry =
  | { kind: 'host'; ip: string }
  | { kind: 'subnet'; ip: string; prefix: number }
  | { kind: 'range'; from: string; to: string }
  | { kind: 'group'; name: string }
  | { kind: 'service'; protocol: string; port?: PortMatch }
  | { kind: 'other'; text: string };

export interface ObjectGroup extends Element {
  name: string;
  type: 'network' | 'service';
  entries: (ObjectGroupEntry & { src: Src })[];
}

// ---- Routing -------------------------------------------------------------------------

export interface Prefix {
  ip: string;
  prefix: number;
}

export interface StaticRoute extends Element {
  dst: Prefix;
  gateway?: string;
  device?: string;
  distance?: number;
  vrf?: string;
  name?: string;
  blackhole?: boolean;
  sdwanZones?: string[];
  enabled: boolean;
  /** "default-gateway" for "ip default-gateway" on layer 2 switches. */
  kind: 'route' | 'default-gateway';
}

export interface PolicyRoute extends Element {
  id?: string;
  inputDevices: string[];
  srcaddr: string[];
  dstaddr: string[];
  protocol?: number;
  gateway?: string;
  outputDevice?: string;
  action?: string;
  /** Cisco PBR: route-map applied on an interface. */
  routeMap?: string;
  /**
   * pfSense and OPNsense: the rule sends to a gateway group, in the order of its tiers (#71);
   * gateway and outputDevice are those of the first tier.
   */
  group?: { name: string; members: { gateway: string; device?: string; tier: number }[] };
  interface?: string;
  enabled?: boolean;
  /** Meraki (#118): only for what the default route takes; what is inside goes as the others. */
  defaultOnly?: true;
  comment?: string;
}

export interface PrefixListEntry extends Element {
  seq?: number;
  action: 'permit' | 'deny';
  prefix: string;
  ge?: number;
  le?: number;
}

export interface PrefixList extends Element {
  name: string;
  entries: PrefixListEntry[];
}

export interface RouteMapEntry extends Element {
  seq?: number;
  action: 'permit' | 'deny';
  match: string[];
  set: string[];
}

export interface RouteMap extends Element {
  name: string;
  entries: RouteMapEntry[];
}

export interface BgpNeighbor extends Element {
  /** IP address of the neighbour, or name of the group for a neighbour group. */
  address: string;
  remoteAs?: string;
  group?: string;
  description?: string;
  updateSource?: string;
  interface?: string;
  routeMapIn?: string;
  routeMapOut?: string;
  prefixListIn?: string;
  prefixListOut?: string;
  routeReflectorClient?: boolean;
  nextHopSelf?: boolean;
  shutdown?: boolean;
  vrf?: string;
}

export interface Bgp extends Element {
  asn: string;
  routerId?: string;
  neighbors: BgpNeighbor[];
  groups: BgpNeighbor[];
  ranges: (Element & { prefix: string; group: string })[];
  networks: (Element & { prefix: string; routeMap?: string })[];
  redistribute: (Element & { protocol: string; routeMap?: string })[];
}

export interface Ospf extends Element {
  process?: string;
  routerId?: string;
  /** "10.0.0.0/24", or the text as written when the wildcard is not contiguous. */
  networks: (Element & { prefix: string; area: string })[];
  areas: (Element & { id: string; type?: string })[];
  /** Interfaces in the process: from network statements or from the interface itself. */
  interfaces: (Element & { name: string; area?: string; cost?: number; passive: boolean })[];
  /** "passive-interface default": every interface is passive except the "no passive-interface" ones. */
  passiveDefault: boolean;
  passive: string[];
  notPassive: string[];
  redistribute: (Element & { protocol: string; routeMap?: string })[];
  /** Announces a default route ("default-information originate"). */
  defaultOriginate?: boolean;
}

export interface Routing {
  statics: StaticRoute[];
  policyRoutes: PolicyRoute[];
  bgp?: Bgp;
  ospf: Ospf[];
  prefixLists: PrefixList[];
  routeMaps: RouteMap[];
}

// ---- Firewall (FortiOS) --------------------------------------------------------------

export interface AddressObject extends Element {
  name: string;
  /** subnet, iprange, fqdn, geography, wildcard, interface-subnet, dynamic, mac... */
  type: string;
  subnet?: Prefix;
  range?: { start: string; end: string };
  fqdn?: string;
  country?: string;
  wildcard?: { ip: string; wildcard: string };
  interface?: string;
  comment?: string;
  /** Predefined object, not written in the file. */
  builtin?: boolean;
  /**
   * Written inside a rule or a group, not defined on its own ("host 192.0.2.1" in an ASA
   * access list): never unused, never a duplicate, not in the lists of objects.
   */
  inline?: boolean;
}

export interface AddressGroup extends Element {
  name: string;
  members: string[];
  exclude: string[];
  comment?: string;
  builtin?: boolean;
}

export interface PortRange {
  low: number;
  high: number;
}

export interface ServicePorts {
  dst: PortRange;
  src?: PortRange;
}

export interface ServiceObject extends Element {
  name: string;
  /** TCP/UDP/SCTP, ICMP, ICMP6, IP, ALL. */
  protocol: string;
  tcp: ServicePorts[];
  udp: ServicePorts[];
  sctp: ServicePorts[];
  icmpType?: number;
  icmpCode?: number;
  protocolNumber?: number;
  category?: string;
  comment?: string;
  builtin?: boolean;
  /** Written inside a rule or a group ("tcp eq 443"): see AddressObject.inline. */
  inline?: boolean;
}

export interface ServiceGroup extends Element {
  name: string;
  members: string[];
  comment?: string;
  /** Written inside a rule ("tcp-udp eq 53"): see AddressObject.inline. */
  inline?: boolean;
}

export interface Zone extends Element {
  name: string;
  interfaces: string[];
  intrazone?: string;
}

export type ConnectionState = 'new' | 'established' | 'related' | 'invalid';

export interface FirewallPolicy extends Element {
  id: number;
  /** Position in the evaluation order (1 = first evaluated), not the ID. */
  order: number;
  name?: string;
  uuid?: string;
  enabled: boolean;
  /** Interfaces or zones the flow comes in from; empty: any. */
  srcintf: string[];
  /** Interfaces or zones the flow goes out of; empty: any. */
  dstintf: string[];
  /**
   * When the rule is evaluated: "in" (the default) when the flow comes in, as the FortiOS
   * policies and the inbound access lists of an ASA; "out" when it goes out (outbound access
   * lists), only for the flows the "in" rules let through; "local" for the traffic to the
   * device itself (EdgeOS "firewall local"), outside the lookup of the flows passing through.
   */
  stage?: 'in' | 'out' | 'local';
  /**
   * The states of the connection the rule matches (EdgeOS "state established enable"): a new
   * flow is "new", an answer is "established"; absent: every state.
   */
  state?: ConnectionState[];
  /**
   * The rule matches only the flows whose destination the NAT rule of this name translated
   * (the automatic rules of an EdgeOS port forward, #63).
   */
  natRule?: string;
  /**
   * Where the rule is, when it is not everywhere: ports of the switches, a VLAN, an SSID (Omada,
   * #116). Whether a flow passes there is not known.
   */
  appliedTo?: string[];
  /** The rulebase the rule belongs to: the name of the ASA access list. */
  ruleset?: string;
  /** Where the rulebase is applied, as written: "in interface outside", "global". */
  binding?: string;
  /** The rule as written, for the rules that are one line: it tells it apart between versions. */
  text?: string;
  /** The number the vendor shows when it is not the ID: Check Point "3.1" in an inline layer. */
  label?: string;
  /** The section of the rulebase the rule is in (Check Point access sections). */
  section?: string;
  /**
   * The layer the rule opens when it matches (Check Point "Apply Layer", action "layer"): the
   * rules of that layer decide, or its cleanup action.
   */
  inlineLayer?: string;
  srcaddr: string[];
  dstaddr: string[];
  srcaddrNegate: boolean;
  dstaddrNegate: boolean;
  service: string[];
  serviceNegate: boolean;
  action: string;
  schedule?: string;
  nat: boolean;
  ippool: boolean;
  poolname: string[];
  logtraffic: string;
  profiles: Record<string, string>;
  users: string[];
  groups: string[];
  internetService: string[];
  /**
   * The VPN communities the rule is limited to (Check Point "VPN" column): it matches only
   * the traffic encrypted in them, which cannot be known offline.
   */
  vpn?: string[];
  /** A deny policy that also matches the flows a VIP has translated ("match-vip"). */
  matchVip?: boolean;
  comments?: string;
}

export interface Vip extends Element {
  name: string;
  type?: string;
  extip?: string;
  extintf?: string;
  mappedip: string[];
  portforward: boolean;
  protocol?: string;
  extport?: string;
  mappedport?: string;
  comment?: string;
}

/** A side of a NAT rule: names of addresses or services, or the interface address. */
export interface NatSide {
  /** Names of addresses (or of services for the service side); empty: any. */
  names: string[];
  /** The address of the interface the flow goes out of (PAT on the interface). */
  interface?: boolean;
  /** Everything but the names (pf "!" in an outbound NAT rule). */
  negate?: boolean;
}

/**
 * A NAT rule of a firewall with NAT in its own ordered table (#45): ASA object and twice NAT,
 * and later the NAT rulebases of the other vendors. FortiOS keeps its VIPs and IP pools.
 */
export interface NatRule extends Element {
  /** Position in the evaluation order (1 = first evaluated). */
  order: number;
  /**
   * ASA: "manual" (twice NAT, section 1), "auto" (object NAT, section 2), "after-auto"
   * (section 3). The other vendors use "manual".
   */
  section: 'manual' | 'auto' | 'after-auto';
  /** static (both ways, one to one), dynamic (outbound only, many to one or to a pool). */
  type: 'static' | 'dynamic';
  /** The object the rule is defined in (ASA object NAT). */
  object?: string;
  /** Interface (or zone) of the real addresses, and of the translated ones; absent: any. */
  realInterface?: string;
  mappedInterface?: string;
  /** Sophos: the name of the rule. */
  name?: string;
  /**
   * Sophos: the rule applies only to flows that come in from one of these interfaces, and go
   * out of one of those; absent: any.
   */
  ingressInterfaces?: string[];
  egressInterfaces?: string[];
  /** Sophos "linked NAT": the rule applies only to the flows that firewall rule accepts. */
  linkedPolicy?: string;
  /**
   * The only side the rule translates, for firewalls with a table for each (Junos source and
   * destination NAT); absent: as the rule is written (ASA twice NAT, Sophos).
   */
  direction?: 'source' | 'destination';
  originalSource: NatSide;
  /** Absent: the source is not translated. */
  translatedSource?: NatSide;
  originalDestination?: NatSide;
  translatedDestination?: NatSide;
  originalService?: string;
  translatedService?: string;
  /** Translated to itself: the rule only keeps other rules away ("identity NAT"). */
  identity?: boolean;
  /**
   * A static rule translated only in the direction written (Check Point manual rules); the
   * others are also the way back, as ASA static NAT.
   */
  oneWay?: boolean;
  enabled: boolean;
  description?: string;
  text: string;
}

export interface IpPool extends Element {
  name: string;
  type: string;
  startip?: string;
  endip?: string;
  comment?: string;
}

// ---- IPsec and SD-WAN (FortiOS) ------------------------------------------------------

export interface IpsecPhase2 extends Element {
  name: string;
  proposals: string[];
  dhgrp: number[];
  pfs: boolean;
  srcSubnet?: string;
  dstSubnet?: string;
  autoNegotiate: boolean;
  keylifeSeconds?: number;
}

export interface IpsecTunnel extends Element {
  name: string;
  interface?: string;
  /** static, dynamic (dial-up) or ddns. */
  type: string;
  remoteGw?: string;
  remoteGwDdns?: string;
  ikeVersion: number;
  proposals: string[];
  dhgrp: number[];
  peertype?: string;
  netDevice: boolean;
  addRoute: boolean;
  advpn?: 'sender' | 'receiver';
  dpd?: string;
  /** IKEv1: main or aggressive. */
  mode?: string;
  /** psk or signature. */
  authMethod?: string;
  localId?: string;
  peerId?: string;
  /** ADVPN and dial-up overlays: tells apart the tunnels on the same interface. */
  networkId?: number;
  natTraversal?: string;
  /** Phase 1 key life, in seconds. */
  keylife?: number;
  /**
   * The tunnel interface a route-based tunnel is bound to, when it is not named as the tunnel
   * (Junos "bind-interface st0.0"): routes, zones and addresses use it.
   */
  bindInterface?: string;
  /** The Check Point VPN community the tunnel comes from: rules limited to it use it. */
  community?: string;
  /**
   * A policy-based tunnel whose traffic is in a zone of its own (Sophos "VPN"): the flows its
   * selectors carry come in from and go out of the tunnel, named as the tunnel, in that zone.
   */
  zone?: string;
  /**
   * The name the device gives the tunnel in its shows, when it is not the name above
   * (strongSwan on pfSense: "con1"; on OPNsense: the uuid of the connection).
   */
  stateName?: string;
  /**
   * The pre-shared key is the placeholder of a configuration made by the app ("CHANGE-ME",
   * #71): the tunnel cannot come up until the real key is written (#72).
   */
  pskPlaceholder?: true;
  /**
   * The AutoVPN of Meraki (#118), type "autovpn": the two networks it is between, by their IDs. The
   * Dashboard makes it by itself: there are no gateways, proposals or keys to see.
   */
  autoVpn?: { network: string; peer: string; peerName: string };
  phase2: IpsecPhase2[];
}

export interface SdwanMember extends Element {
  seq: number;
  interface: string;
  zone?: string;
  gateway?: string;
  cost?: number;
  priority?: number;
  weight?: number;
  enabled: boolean;
}

export interface SdwanSla extends Element {
  id: number;
  latency?: number;
  jitter?: number;
  packetloss?: number;
}

export interface SdwanHealthCheck extends Element {
  name: string;
  servers: string[];
  protocol: string;
  members: number[];
  sla: SdwanSla[];
}

export interface SdwanRule extends Element {
  id: number;
  name?: string;
  /** manual, priority (best quality), sla (lowest cost), load-balance (maximize bandwidth). */
  mode: string;
  dstaddr: string[];
  srcaddr: string[];
  internetService: string[];
  application: string[];
  healthCheck?: string;
  sla: { healthCheck: string; id?: number }[];
  priorityMembers: number[];
  priorityZones: string[];
  enabled: boolean;
}

export interface Sdwan extends Element {
  enabled: boolean;
  zones: (Element & { name: string })[];
  members: SdwanMember[];
  healthChecks: SdwanHealthCheck[];
  rules: SdwanRule[];
}

// ---- Layers of rules (Check Point) ---------------------------------------------------

/**
 * A rulebase with its own cleanup action: the ordered layers of a Check Point policy (a flow
 * must be accepted by each of them, in order) and the inline layers that a rule opens.
 */
export interface PolicyLayer extends Element {
  /** The name the rules use in their "ruleset". */
  name: string;
  /** What happens when no rule of the layer matches (the implicit cleanup rule). */
  cleanup: 'accept' | 'deny';
  /** Reached only from a rule of another layer ("Apply Layer"), not in the order. */
  inline: boolean;
}

// ---- Device --------------------------------------------------------------------------

/** A logical context: a FortiOS VDOM, or the whole device for the others. */
export interface LogicalContext {
  name: string;
  zones: Zone[];
  addresses: AddressObject[];
  addressGroups: AddressGroup[];
  services: ServiceObject[];
  serviceGroups: ServiceGroup[];
  policies: FirewallPolicy[];
  vips: Vip[];
  ippools: IpPool[];
  routing: Routing;
  ipsec: IpsecTunnel[];
  sdwan?: Sdwan;
  acls: Acl[];
  objectGroups: ObjectGroup[];
  /** FortiOS central NAT: NAT is in its own tables, not in the policies (#20). */
  centralNat?: boolean;
  /** NAT rules in their own ordered table (ASA). */
  natRules?: NatRule[];
  /**
   * What decides when no rule applies to the interface the flow comes in from: "deny" (the
   * default), "security-level" (ASA: from a higher to a lower level the flow passes) or
   * "accept" (Junos "default-policy permit-all").
   */
  implicit?: 'deny' | 'security-level' | 'accept';
  /** ASA "same-security-traffic permit": between interfaces of the same level, and within one. */
  sameSecurity?: { interInterface: boolean; intraInterface: boolean };
  /**
   * The layers of the rules, ordered ones first in their order (Check Point): each rule says
   * its layer in "ruleset". Absent: one list of rules, as FortiOS and ASA.
   */
  layers?: PolicyLayer[];
  /**
   * What the rules see of a destination the NAT has translated: the translated address (the
   * default), or the original one (Sophos: the address before the NAT, with the zone after it).
   */
  ruleDestination?: 'original';
  /** One NAT rule per connection (Sophos): the rule that translates the destination also translates the source. */
  natOneRule?: boolean;
  /**
   * The rules are known by their name in their rulebase (Junos, where the ID is only their
   * place): two versions match them by name. With "uuid" the ID is only their place too, and
   * their uuid tells them apart (pfSense and OPNsense).
   */
  policyIdentity?: 'name' | 'uuid';
  /**
   * What decides when no rule of the way out matches a flow the way in let through: "deny"
   * (the default, ASA outbound access lists) or "accept" (pf passes out what came in, #60).
   */
  outboundDefault?: 'accept';
  /**
   * The answers of a connection do not pass with its session alone: they go through the rules
   * of the interfaces again, where the rules with the state "established" let them through
   * (EdgeOS, #63).
   */
  replyRules?: boolean;
}

export interface StackMember extends Element {
  member: number;
  model?: string;
  /** Not a member of a stack: a module of a chassis, or a fabric extender of a Nexus (#77). */
  kind?: 'module' | 'fex';
}

/** A name in the configuration that points to its definition. */
export interface Reference {
  line: number;
  /** Columns (0-based) of the name in the line. */
  from: number;
  to: number;
  targetLine: number;
}

export type LineStatus = 'understood' | 'ignored' | 'unknown';

export interface CoverageSection {
  /** "config firewall shaping-policy", "snmp-server", "aaa"... */
  section: string;
  lines: number;
  firstLine: number;
}

export interface Coverage {
  /** Non-empty lines. */
  total: number;
  understood: number;
  ignored: number;
  unknown: number;
  /** Sections with lines not interpreted, largest first. */
  sections: CoverageSection[];
  /** 1-based numbers of the lines not interpreted, highlighted in the config view. */
  unknownLines: number[];
}

export type FeatureCode =
  | 'stack'
  | 'vdom'
  | 'lag'
  | 'poe'
  | 'dot1x'
  | 'port-security'
  | 'voice-vlan'
  | 'svi'
  | 'ip-routing'
  | 'static-routes'
  | 'ospf'
  | 'bgp'
  | 'pbr'
  | 'acl'
  | 'vtp'
  | 'sdwan'
  | 'ipsec'
  | 'advpn'
  | 'ha'
  | 'nat'
  | 'vip'
  | 'fortiswitch'
  | 'mclag'
  /** Nexus: a vPC pair, a gateway shared with HSRP or VRRP, fabric extenders (#77). */
  | 'vpc'
  | 'fhrp'
  | 'fex'
  /** Aruba CX: a VSX pair (#79). */
  | 'vsx'
  | 'fortiap'
  /** Switches and access points adopted by a UniFi Network application (#61). */
  | 'unifi-switch'
  | 'unifi-ap'
  /** Those adopted by an Omada controller (#116). */
  | 'omada-switch'
  | 'omada-ap'
  /** Those of a Meraki network, and the AutoVPN between the networks (#118). */
  | 'meraki-switch'
  | 'meraki-ap'
  | 'autovpn'
  /** The access points of an Aruba Instant cluster (#85). */
  | 'instant-ap'
  | 'central-ap';

export type ModelWarningCode =
  | 'vtp-vlans-not-in-config'
  | 'unverified-defaults'
  | 'policy-disabled'
  | 'policy-no-log'
  | 'policy-any-any'
  | 'policy-all-management'
  /** A Junos configuration with braces: only "display set" is read (#57). */
  | 'junos-braces'
  /** A line with variables of a CLI template of FortiManager, "$(name)" (#71). */
  | 'fmg-template-variable'
  /** An object of a FortiManager with another value on some devices (#112). */
  | 'fmg-device-value';

export interface ModelWarning {
  code: ModelWarningCode;
  line?: number;
  /** Logical context (VDOM) the warning is about. */
  context?: string;
  /** The policy, where many of them can be on one line: the JSON of a FortiManager (#112). */
  policy?: number;
}

// ---- Devices managed by a FortiGate (#15, part 4) ------------------------------------

/**
 * The port of another device a managed device is connected to, as its controller saw it last
 * (UniFi "last_uplink", #61; Omada, #116; Meraki, #118): the MAC of that device, its port and the port of this device.
 */
export interface Uplink extends Element {
  mac: string;
  /** Its name, when the device above can be one that nothing else ties to this controller (#120). */
  device?: string;
  port?: string;
  localPort?: string;
}

/**
 * A FortiSwitch managed by a FortiGate through FortiLink, from the configuration of the FortiGate;
 * or a switch adopted by a UniFi Network application (#61) or by an Omada controller (#116),
 * or of a Meraki network (#118).
 */
export interface ManagedSwitch extends Element {
  /** Serial number: the name of its entry in the configuration of the FortiGate. */
  serial: string;
  name: string;
  /** "FortiSwitch 248E-POE", from the serial number. */
  model?: string;
  /** The FortiLink interface of the FortiGate it is managed from. */
  fortilink?: string;
  /** Ports and trunks, with the VLANs as numbers. */
  ports: Interface[];
  /** A UniFi (#61), an Omada (#116) or a Meraki (#118) switch; absent: a FortiSwitch. */
  platform?: AdoptingPlatform;
  mac?: string;
  version?: string;
  /** Management address. */
  ip?: string;
  /** The logical context (site of the controller) of the switch, when the device has more than one. */
  context?: string;
  uplink?: Uplink;
  /** The switches of a stack, when it is one (#116). */
  members?: { serial: string; model?: string; src: Src }[];
  /** What a switch that routes has beside its ports (#116). */
  layer3?: { interfaces: Interface[]; statics: StaticRoute[]; ospf?: Ospf };
}

/** An SSID of the FortiAPs: a virtual access point of the wireless controller. */
export interface WifiSsid extends Element {
  /** Name of the virtual access point in the configuration. */
  name: string;
  ssid: string;
  security?: string;
  /** RADIUS server of an enterprise SSID. */
  radiusServer?: string;
  vlanId?: number;
  /** Traffic bridged on the LAN of the access point, not tunnelled to the FortiGate. */
  localBridging: boolean;
  // Aruba Instant (#85).
  /** "disable" in the profile: absent when the SSID is on the air. */
  disabled?: boolean;
  /** Who the network is for: "employee", "voice", "guest". */
  usage?: string;
  /** The bands of the SSID, when they are not all: "2.4GHz", "5GHz". */
  band?: string;
  hidden?: boolean;
  /** "internal" or "external": the users pass by a web page. */
  captivePortal?: string;
  /** Only the access points of these zones send the SSID; absent: all of them. */
  zones?: string[];
  /**
   * Its clients stay inside the cluster: the virtual controller gives the addresses, with NAT or
   * from a DHCP scope of its own. The switches do not carry its VLAN.
   */
  inside?: boolean;
  /** Other VLANs its clients can get: from a list, from the rules on the RADIUS answer. */
  otherVlans?: number[];
}

export interface ApRadio {
  radio: number;
  band?: string;
  /** "ap", "monitor"... */
  mode?: string;
  /** Names of the SSIDs on the radio. */
  ssids: string[];
}

export interface ApProfile extends Element {
  name: string;
  /** Platform of the FortiAP: "231F". */
  platform?: string;
  radios: ApRadio[];
}

/**
 * A FortiAP managed by the FortiGate, an access point of a UniFi application (#61) or of an Omada
 * controller (#116), or an access point of an Aruba Instant cluster (#85), known by its MAC address only.
 */
export interface AccessPoint extends Element {
  serial: string;
  name: string;
  /** "FortiAP 231F", from the serial number. */
  model?: string;
  profile?: string;
  enabled: boolean;
  mac?: string;
  ip?: string;
  version?: string;
  uplink?: Uplink;
  /** Aruba Instant (#85): the zone that chooses its SSIDs. */
  zone?: string;
  /** The names of the SSIDs it sends, when each one says its own (#120). */
  ssids?: string[];
}

export interface WirelessController {
  /**
   * UniFi (#61), Omada (#116), Meraki (#118), Aruba Instant (#85) or a site of Aruba Central (#120);
   * absent: FortiAPs.
   */
  platform?: AdoptingPlatform | 'instant' | 'aruba-central';
  ssids: WifiSsid[];
  profiles: ApProfile[];
  accessPoints: AccessPoint[];
}

// ---- FortiManager (#112) --------------------------------------------------------------

/** A device, or one of its VDOMs; a group of devices has only its name. */
export interface ManagerScope {
  device: string;
  vdom?: string;
}

/** A device managed by the FortiManager, as its database has it. */
export interface ManagedDevice extends Element {
  name: string;
  hostname?: string;
  serial?: string;
  /** "FortiGate-60F". */
  platform?: string;
  ip?: string;
  version?: string;
  connected?: boolean;
  /** "insync", "outofsync": the device against the configuration of the FortiManager. */
  configStatus?: string;
}

/** A policy package: its rules are in the logical context with the same name. */
export interface PolicyPackage extends Element {
  /** With its folders: "Filiali/Standard". */
  name: string;
  installedOn: ManagerScope[];
  centralNat: boolean;
  /** NGFW in policy mode: its rules are not those of "firewall policy". */
  policyBased: boolean;
}

export interface ManagerTemplate extends Element {
  /** A CLI template, a group of them, a system template or an SD-WAN one. */
  kind: 'cli' | 'cli-group' | 'system' | 'sdwan';
  name: string;
  description?: string;
  /** The commands of a CLI template. */
  text?: string;
  jinja?: true;
  /** The templates of a group, in their order. */
  members?: string[];
  installedOn: ManagerScope[];
}

/** An interface of the policies, with its name on every device. */
export interface NormalizedInterface extends Element {
  name: string;
  /** On the devices without a mapping of their own. */
  default?: string;
  mappings: (ManagerScope & { interfaces: string[] })[];
}

/** The value of an object on one device, in place of the common one. */
export interface DeviceValue extends Element, ManagerScope {
  kind: 'address' | 'vip' | 'ippool';
  name: string;
  value: string;
}

/** An ADOM of a FortiManager: what is not in the policies and in the objects. */
export interface Manager {
  adom: string;
  devices: ManagedDevice[];
  packages: PolicyPackage[];
  templates: ManagerTemplate[];
  interfaces: NormalizedInterface[];
  values: DeviceValue[];
}

export interface DeviceModel {
  vendor: Vendor;
  os: OsId;
  version?: string;
  model?: string;
  hostname?: string;
  stack: StackMember[];
  interfaces: Interface[];
  vlans: Vlan[];
  contexts: LogicalContext[];
  management?: { ip: string; interface?: string };
  /** The MAC address of the device itself, when its configuration says it (UniFi, #61). */
  mac?: string;
  /** SNMP location ("Sede - CED piano terra"): the first hint of the site of the device. */
  location?: Element & { text: string };
  /** FortiOS dynamic DNS names: IPsec peers may point to them instead of an address. */
  ddns?: (Element & { domain: string; interface?: string })[];
  /**
   * LLDP and CDP on the whole device, written or from the default: a cable can be verified
   * by the shows only where they run (#15).
   */
  discovery?: Element & { lldp: boolean; cdp: boolean };
  vtpMode?: string;
  /** The pair the switch is half of (#77): a vPC domain. */
  pair?: SwitchPair;
  /** FortiSwitches and FortiAPs managed by a FortiGate (#15, part 4). */
  managedSwitches?: ManagedSwitch[];
  wireless?: WirelessController;
  features: FeatureCode[];
  references: Reference[];
  coverage: Coverage;
  warnings: ModelWarning[];
  /** A CLI template of FortiManager (#71): the names of its variables "$(name)". */
  template?: { variables: string[] };
  /** An ADOM of a FortiManager (#112): its packages are the logical contexts. */
  manager?: Manager;
}

/** The systems of firewalls: their rules are policies, and the map draws them as firewalls. */
export const FIREWALL_OS: readonly OsId[] = [
  'fortios',
  'asa',
  'gaia',
  'sfos',
  'junos',
  'pfsense',
  'opnsense',
  'edgeos',
  'unifi',
  'omada',
  'meraki',
];

/**
 * A controller that adopts its switches and access points and knows the device above each of them:
 * a UniFi application (#61), an Omada controller (#116) or the Dashboard of Meraki (#118).
 */
export const ADOPTING = ['unifi', 'omada', 'meraki'] as const;
export type AdoptingPlatform = (typeof ADOPTING)[number];
export const isAdopting = (platform: string | undefined): platform is AdoptingPlatform =>
  (ADOPTING as readonly (string | undefined)[]).includes(platform);

/** A firewall, not a switch: a FortiSwitch is a Fortinet switch (#41). */
export function isFirewall(model: Pick<DeviceModel, 'vendor' | 'os'>): boolean {
  return FIREWALL_OS.includes(model.os);
}

/**
 * Access points together, not a switch: an Aruba Instant virtual controller (#85), or those of a site
 * of Aruba Central (#120).
 */
export function isWirelessCluster(model: Pick<DeviceModel, 'os'>): boolean {
  return model.os === 'aruba-instant' || model.os === 'aruba-central';
}

export function emptyRouting(): Routing {
  return { statics: [], policyRoutes: [], ospf: [], prefixLists: [], routeMaps: [] };
}

export function emptyContext(name: string): LogicalContext {
  return {
    name,
    zones: [],
    addresses: [],
    addressGroups: [],
    services: [],
    serviceGroups: [],
    policies: [],
    vips: [],
    ippools: [],
    routing: emptyRouting(),
    ipsec: [],
    acls: [],
    objectGroups: [],
  };
}
