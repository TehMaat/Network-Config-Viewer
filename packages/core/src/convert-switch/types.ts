// Conversion of a switch, or of more of them on a new stack, to a Catalyst 9200/9300 (IOS-XE), to
// an Aruba CX (AOS-CX) (#76, part 9: #96), to a Meraki MS (#124) or to a FortiSwitch, on its own
// (#136) or managed by a FortiGate (#137). The choices of the user are a plan: the models of the
// new switch and where each port goes. The result is the new configuration, with the state of every
// element of the old one and why.

import type { FgtAddress, FgtAddressGroup, FgtPolicy, FgtService } from '../generate/fortios';
import type { DeviceModel, Src, VlanSet } from '../model/types';
import type { RackFile } from '../rack';
import type { SwitchCabling } from './cabling';

export const SWITCH_TARGETS = ['ios-xe', 'aos-cx', 'meraki', 'fortiswitchos', 'fortilink'] as const;
export type SwitchTargetOs = (typeof SWITCH_TARGETS)[number];

/**
 * The releases a configuration can be written for: the first line of the file says it. A Meraki
 * takes its release from the Dashboard; for a managed FortiSwitch it is that of the FortiGate.
 */
export const SWITCH_VERSIONS: Record<SwitchTargetOs, readonly string[]> = {
  'ios-xe': ['17.9', '17.12', '17.15'],
  'aos-cx': ['10.10', '10.13', '10.16'],
  meraki: [],
  // The one its reader is written for.
  fortiswitchos: ['7.6'],
  // From 7.4 the switches are known by name, and the serial number is a setting of theirs.
  fortilink: ['7.4', '7.6'],
};
export const DEFAULT_SWITCH_VERSION: Record<SwitchTargetOs, string> = {
  'ios-xe': '17.12',
  'aos-cx': '10.13',
  meraki: '',
  fortiswitchos: '7.6',
  fortilink: '7.6',
};

/** A member of the new stack, or the new switch alone. */
export interface NewMember {
  /** Part number in the device library: "C9300-48P", "JL661A". */
  model: string;
  /**
   * Network module of a Catalyst ("C9300-NM-8X") or of an MS390 ("MA-MOD-8X10G"): the library
   * does not have its ports.
   */
  module?: string;
  /** Where it goes (#98): the id of a rack and the lowest unit; absent: where the old one was. */
  rack?: string;
  unit?: number;
}

/**
 * How the ports are proposed (#98): the same number (#96), every socket on the port of its column,
 * or one VLAN after the other.
 */
export const CABLING_STRATEGIES = ['number', 'column', 'vlan'] as const;
export type CablingStrategy = (typeof CABLING_STRATEGIES)[number];

export interface SwitchTarget {
  os: SwitchTargetOs;
  version?: string;
  members: NewMember[];
  /** Absent: the hostname of the first source. */
  hostname?: string;
  // A FortiSwitch managed by a FortiGate (#137).
  /** The key of the FortiGate, among the devices of the client. */
  fortigate?: string;
  /** Absent: a placeholder in the commands. */
  serial?: string;
  /** The addresses of the VLANs move to the FortiGate, with the relay and the routes. */
  gateways?: boolean;
}

/** Where a port of an old switch goes. */
export interface PortChoice {
  port?: string;
  /** Not carried. */
  skip?: boolean;
}

/** The choices of a conversion, as migration.json keeps them. */
export interface SwitchPlan {
  target: SwitchTarget;
  /** The other switches that go on the same new one, by the key of their hostname. */
  with?: string[];
  /** Absent: the same number. */
  cabling?: CablingStrategy;
  /**
   * When the racks of the client got the new switch (#100): from then on their sockets are on its
   * ports, and nothing is proposed any more.
   */
  done?: string;
  /** By the key of the old switch, then by port: only what the user chose. */
  ports: Record<string, Record<string, PortChoice>>;
}

export interface SwitchSource {
  /** The key of its hostname, as in the plan. */
  key: string;
  model: DeviceModel;
}

export interface SwitchConversionInput {
  /** The switch the plan is of, then the others that go with it. */
  sources: readonly SwitchSource[];
  plan: SwitchPlan;
  /** Switches of the plan whose configuration is not loaded. */
  missing?: readonly string[];
  /** Ports with a cable between two of the sources (see portId): it is not needed any more. */
  internal?: readonly string[];
  /** The other half of the vPC or VSX pair, when it is not among the sources. */
  peer?: SwitchSource;
  /** The racks of the client, with the sockets of its patch panels (#98). */
  racks?: RackFile;
  /** The FortiGate of the plan, when it is among the devices of the client (#137). */
  fortigate?: SwitchSource;
  /** Ports with a cable to that FortiGate (see portId): FortiLink sets them up by itself. */
  uplinks?: readonly string[];
}

/** A port of an old switch across the sources. */
export const portId = (device: string, port: string): string => `${device}|${port}`;

export interface TargetSwitchPort {
  name: string;
  member: number;
  /** Position on its half of the front, from 1. */
  index: number;
  uplink: boolean;
  mgmt: boolean;
  medium: 'copper' | 'sfp' | 'qsfp';
  poe: boolean;
}

export type SwitchIssueCode =
  | 'source-missing'
  | 'stack-mixed'
  | 'stack-size'
  | 'no-stack'
  | 'stack-links'
  | 'vsx-model'
  | 'no-module'
  // Meraki (#124)
  | 'layer3-check'
  | 'layer3-limit'
  | 'no-gateway'
  | 'acl-limit'
  | 'acl-vlan'
  // FortiSwitch (#136)
  | 'software-routing'
  | 'advanced-license'
  // A FortiSwitch managed by a FortiGate (#137)
  | 'no-fortigate'
  | 'fortigate-missing'
  | 'fortigate-old'
  | 'no-fortilink'
  | 'no-serial'
  | 'serial-format'
  | 'serial-model'
  | 'serial-used'
  | 'name-cut'
  | 'name-used'
  | 'vlan-elsewhere'
  | 'gateways-left'
  | 'policies-off'
  | 'open-vlans'
  | 'fortigate-routes';

/** Something to know about the new switch itself, before its configuration. */
export interface SwitchIssue {
  code: SwitchIssueCode;
  names: string[];
}

export interface SwitchTargetInfo {
  os: SwitchTargetOs;
  version: string;
  hostname: string;
  members: { member: number; model: string; name: string; module?: string }[];
  ports: TargetSwitchPort[];
}

/** A physical port of an old switch, as the mapping sees it. */
export interface SourcePort {
  device: string;
  port: string;
  member: number;
  /** Position on its half of the front, from 1. */
  index: number;
  uplink: boolean;
  /**
   * used: configured and on; reserved: configured but shut down; unused: never configured, or shut
   * down without a word.
   */
  use: 'used' | 'reserved' | 'unused';
  /** Its cable goes to another of the sources. */
  internal: boolean;
  medium?: 'copper' | 'sfp' | 'qsfp';
  poe: boolean;
  lag?: string;
  description?: string;
}

export type SwitchItemKind =
  | 'port'
  | 'lag'
  | 'vlan'
  | 'svi'
  | 'loopback'
  | 'management'
  | 'pair'
  | 'vrf'
  | 'route'
  | 'routing'
  | 'acl'
  | 'object-group'
  | 'other';

export type SwitchItemStatus = 'translated' | 'review' | 'unsupported' | 'skipped';
export const SWITCH_ITEM_STATUSES: readonly SwitchItemStatus[] = [
  'translated',
  'review',
  'unsupported',
  'skipped',
];

/** Every reason, with the state it gives to the element. */
export const SWITCH_REASONS = {
  // information
  renamed: 'translated',
  renumbered: 'translated',
  merged: 'translated',
  'vlan-implicit': 'translated',
  'voice-tagged': 'translated',
  'voice-access': 'translated',
  'description-cut': 'translated',
  'acl-extended': 'translated',
  'group-inline': 'translated',
  'acl-permit': 'translated',
  'vlan-list': 'translated',
  'edge-auto': 'translated',
  'mtu-network': 'translated',
  'port-empty': 'translated',
  'mtu-switch': 'translated',
  'lag-off': 'translated',
  'management-access': 'translated',
  'vlan-existing': 'translated',
  'gateway-existing': 'translated',
  'vlan-unlisted': 'translated',
  'acl-stateful': 'translated',
  'acl-local': 'translated',
  // to review
  'dynamic-mode': 'review',
  'multi-untagged': 'review',
  'native-tagged': 'review',
  'vlan-name': 'review',
  'dot1x-radius': 'review',
  'dot1x-roles': 'review',
  speed: 'review',
  slower: 'review',
  'mtu-capped': 'review',
  'poe-lost': 'review',
  medium: 'review',
  pagp: 'review',
  'mclag-lost': 'review',
  'mclag-number': 'review',
  fortilink: 'review',
  'lag-partial': 'review',
  'lag-differs': 'review',
  'gateway-active': 'review',
  'gateway-vrrp': 'review',
  'gateway-hsrp': 'review',
  'gateway-single': 'review',
  'address-merged': 'review',
  'vsx-mac': 'review',
  'vsx-role': 'review',
  'acl-entry': 'review',
  'acl-name': 'review',
  'acl-line': 'review',
  'acl-binding': 'review',
  'ospf-check': 'review',
  redistribute: 'review',
  'cloud-address': 'review',
  'gateway-warm-spare': 'review',
  'secondary-lost': 'review',
  'speed-auto': 'review',
  'dot1x-policy': 'review',
  'security-list': 'review',
  'security-lost': 'review',
  'lag-lacp': 'review',
  'lag-limit': 'review',
  'acl-network': 'review',
  'acl-out': 'review',
  'acl-port': 'review',
  'distance-lost': 'review',
  'ospf-network': 'review',
  'mac-limit': 'review',
  'management-route': 'review',
  'gateway-group': 'review',
  'no-vrrp': 'review',
  'fortilink-cable': 'review',
  'mtu-managed': 'review',
  'dot1x-group': 'review',
  'gateway-moved': 'review',
  'acl-policies': 'review',
  // not in the new configuration
  'vlan-reserved': 'unsupported',
  'no-port': 'unsupported',
  'port-twice': 'unsupported',
  'no-mgmt': 'unsupported',
  'pair-lost': 'unsupported',
  bgp: 'unsupported',
  'route-map': 'unsupported',
  pbr: 'unsupported',
  tunnel: 'unsupported',
  subinterface: 'unsupported',
  'interface-other': 'unsupported',
  'acl-type': 'unsupported',
  'group-type': 'unsupported',
  'route-device': 'unsupported',
  'route-merged': 'unsupported',
  'not-carried': 'unsupported',
  'routed-port': 'unsupported',
  'lag-single': 'unsupported',
  'no-loopback': 'unsupported',
  'no-vrf': 'unsupported',
  'no-ospf': 'unsupported',
  'cloud-management': 'unsupported',
  'svi-dhcp': 'unsupported',
  'acl-cloud': 'unsupported',
  'route-gateway': 'unsupported',
  'route-distance': 'unsupported',
  'route-blackhole': 'unsupported',
  'acl-ports': 'unsupported',
  'acl-gateway': 'unsupported',
  'ospf-license': 'unsupported',
  'gateway-taken': 'unsupported',
  'subnet-fortigate': 'unsupported',
  'fortigate-routing': 'unsupported',
  // left out
  user: 'skipped',
  unused: 'skipped',
  internal: 'skipped',
  'no-members': 'skipped',
  empty: 'skipped',
  'pair-merged': 'skipped',
  'route-peer': 'skipped',
  'svi-off': 'skipped',
  'acl-unbound': 'skipped',
  'gateway-stays': 'skipped',
  'managed-address': 'skipped',
  'route-default': 'skipped',
  'route-fortigate': 'skipped',
} as const satisfies Record<string, SwitchItemStatus>;

export type SwitchReasonCode = keyof typeof SWITCH_REASONS;

export interface SwitchReason {
  code: SwitchReasonCode;
  names?: string[];
}

/** An element of an old switch and what became of it. */
export interface SwitchItem {
  kind: SwitchItemKind;
  device: string;
  /** Its name in the old switch. */
  source: string;
  /** Its name on the new one. */
  target?: string;
  status: SwitchItemStatus;
  reasons: SwitchReason[];
  src: Src;
}

// ---- What is written -----------------------------------------------------------------

export interface NewVlan {
  id: number;
  name?: string;
  voice?: boolean;
  /** Access lists of the VLAN itself, without an address on it (AOS-CX). */
  aclIn?: string;
  aclOut?: string;
}

export interface NewLayer2 {
  /** One VLAN, and at most the voice VLAN with it. */
  access: boolean;
  untagged?: number;
  /** The native VLAN is written but not allowed: its traffic does not pass. */
  blocked?: boolean;
  tagged: VlanSet;
  voice?: number;
  nonegotiate?: boolean;
}

export interface NewGateway {
  protocol: 'hsrp' | 'vrrp' | 'active-gateway';
  group?: number;
  ip: string;
  secondary?: boolean;
  priority?: number;
  preempt?: boolean;
  mac?: string;
}

export interface NewLayer3 {
  vrf?: string;
  addresses: { ip: string; prefix: number; secondary?: boolean }[];
  dhcp?: boolean;
  gateways: NewGateway[];
  helpers: string[];
  ospf?: { process: string; area: string; cost?: number; passive: boolean };
}

export interface NewInterface {
  name: string;
  description?: string;
  shutdown: boolean;
  l2?: NewLayer2;
  l3?: NewLayer3;
  mtu?: number;
  aclIn?: string;
  aclOut?: string;
  edge?: boolean;
  bpduguard?: boolean;
  /** Who manages the switch comes in from here (FortiSwitch). */
  manage?: boolean;
}

export interface NewPort extends NewInterface {
  lag?: { id: number; mode: 'active' | 'passive' | 'on' };
  poeOff?: boolean;
  dot1x?: { dot1x: boolean; mab: boolean };
  security?: {
    maximum?: number;
    sticky: boolean;
    macs: { mac: string; vlan?: number; sticky: boolean }[];
  };
  /** In Mb/s. */
  speed?: number;
  duplex?: string;
  discovery?: { cdp?: boolean; lldpTransmit?: boolean; lldpReceive?: boolean };
}

export interface NewLag extends NewInterface {
  id: number;
  mode: 'active' | 'passive' | 'on';
  multiChassis?: boolean;
  members: string[];
}

export interface NewVlanInterface extends NewInterface {
  vlan: number;
}

export type AclAddress =
  | { kind: 'any' }
  | { kind: 'host'; ip: string }
  | { kind: 'subnet'; ip: string; prefix: number }
  | { kind: 'wildcard'; ip: string; wildcard: string }
  | { kind: 'group'; name: string };

export interface AclPort {
  op: 'eq' | 'neq' | 'lt' | 'gt' | 'range';
  ports: number[];
}

export interface NewAclRule {
  action: 'permit' | 'deny';
  /** IP protocol number, 0 for every one of them. */
  protocol: number;
  source: AclAddress;
  sourcePort?: AclPort;
  destination: AclAddress;
  destinationPort?: AclPort;
  /** ICMP type. */
  icmp?: number;
  established?: boolean;
  log?: boolean;
}

export interface NewAcl {
  name: string;
  /** Written as a standard list, that looks at the source alone (IOS-XE). */
  standard: boolean;
  entries: ({ remark: string } | NewAclRule)[];
}

export interface NewObjectGroup {
  name: string;
  entries: ({ kind: 'host'; ip: string } | { kind: 'subnet'; ip: string; prefix: number })[];
}

export interface NewRoute {
  ip: string;
  prefix: number;
  gateway?: string;
  device?: string;
  blackhole?: boolean;
  distance?: number;
  name?: string;
  vrf?: string;
}

export interface NewOspf {
  process: string;
  vrf?: string;
  routerId?: string;
  areas: { id: string; type?: string }[];
  redistribute: string[];
  defaultOriginate?: boolean;
}

export interface NewPair {
  systemMac: string;
  role: 'primary' | 'secondary';
  peerLink: string;
  keepalive?: { destination: string; source?: string; vrf?: string };
}

/** The address a Meraki switch without routing answers at (#124). */
export interface NewCloudAddress {
  vlan: number;
  /** Absent: from a DHCP server. */
  address?: { ip: string; prefix: number };
  gateway?: string;
}

/** A row of the only access list of the switches of a Meraki network (#124). */
export interface NewNetworkRule {
  comment: string;
  policy: 'allow' | 'deny';
  ipVersion: 'ipv4';
  protocol: 'any' | 'tcp' | 'udp';
  srcCidr: string;
  srcPort: string;
  dstCidr: string;
  dstPort: string;
  /** The VLAN the traffic comes in from. */
  vlan: string;
}

/** A call of the Dashboard API (#124): the user runs it, never the app. */
export interface MerakiCall {
  method: 'PUT' | 'POST';
  /** With names in braces for what only the user knows: "/devices/{serial1}/switch/ports/5". */
  path: string;
  body: Record<string, unknown>;
  /** What it does, for who reads the list. */
  note: string;
  /** What the answer gives to the calls after it: the name, and the field it is in. */
  gives?: { name: string; field: string };
  /** Left out when one of its names has no value: the others stop the script. */
  optional?: boolean;
}

/** A VLAN of the managed switches: an interface of the FortiGate (#137). */
export interface NewFortilinkVlan {
  id: number;
  /** At most 15 characters. */
  name: string;
  /** The FortiGate has it already. */
  existing: boolean;
  /** Its whole name, when the interface has a shorter one. */
  alias?: string;
}

/** What goes on the FortiGate that manages the new switch, beside its ports (#137). */
export interface NewFortilink {
  /** The FortiLink interface. */
  name: string;
  vdom: string;
  /** The FortiGate has more than one VDOM. */
  multiVdom?: boolean;
  /** The hostname of the FortiGate, when it is known. */
  hostname?: string;
  serial?: string;
  vlans: NewFortilinkVlan[];
  addresses: FgtAddress[];
  addressGroups: FgtAddressGroup[];
  services: FgtService[];
  policies: FgtPolicy[];
}

/** The new switch, before it is written in the words of its system. */
export interface NewSwitchConfig {
  target: SwitchTargetInfo;
  location?: string;
  lldp: boolean;
  cdp: boolean;
  routing: boolean;
  vrfs: string[];
  vlans: NewVlan[];
  ports: NewPort[];
  lags: NewLag[];
  svis: NewVlanInterface[];
  loopbacks: NewInterface[];
  management?: NewInterface;
  pair?: NewPair;
  objectGroups: NewObjectGroup[];
  acls: NewAcl[];
  /** The access list of the terminal lines (IOS-XE). */
  lineAcl?: string;
  routes: NewRoute[];
  ospf: NewOspf[];
  /** Meraki (#124). */
  cloud?: NewCloudAddress;
  rules?: NewNetworkRule[];
  /** The entries of the access lists that could not be said, as written, by VLAN. */
  lostRules?: { vlan: number; text: string }[];
  fortilink?: NewFortilink;
}

export interface SwitchConversion {
  sources: { key: string; hostname: string; os: string; model?: string }[];
  target: SwitchTargetInfo;
  issues: SwitchIssue[];
  /** The ports of the old switches, and where each one goes: chosen or proposed. */
  ports: SourcePort[];
  /** By portId. */
  choices: Record<string, PortChoice>;
  /** The new switch in its rack and the cables of the sockets, when the racks are known (#98). */
  cabling?: SwitchCabling;
  config: string;
  /** Meraki (#124): the calls "config" shows. */
  calls?: MerakiCall[];
  items: SwitchItem[];
  next: NewSwitchConfig;
}
