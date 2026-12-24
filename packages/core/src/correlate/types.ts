// The infrastructure of a client (#15): the devices put together by the correlation, with the
// sites they are in, the links between them and the nodes outside the client (Internet,
// providers, peers, neighbours that were not loaded). Every link remembers where it comes from:
// the lines of the configurations and of the shows of both sides.

import type { DeviceModel, Src } from '../model/types';
import type { DeviceState } from '../show/types';

/** A device of the client, as the app gives it: the current configuration and its shows. */
export interface CorrelationInput {
  hostname: string;
  /** Id of the file of the configuration, to open the views of the device. */
  file: string;
  model: DeviceModel;
  state?: DeviceState | null;
  /**
   * A FortiSwitch managed by a FortiGate (#15, part 4): the hostname of the FortiGate and the
   * serial number of the switch. Its file is the configuration of the FortiGate.
   */
  managedBy?: string;
  serial?: string;
  /**
   * A FortiGate: the shows taken on its FortiSwitches that have no configuration of their own
   * among the files, by serial number (#41).
   */
  switchStates?: Record<string, DeviceState>;
  /**
   * A managed FortiSwitch whose own configuration was loaded too (#41): the file and the model
   * read from it. Set by the correlation, which compares it with the FortiGate.
   */
  own?: { file: string; model: DeviceModel };
}

/** "wireless": the virtual controller of a cluster of access points (#85). */
export type DeviceType = 'firewall' | 'switch' | 'wireless';

export interface InfraDevice {
  /** Hostname in lower case, without the domain: the id of the device in the graph. */
  key: string;
  hostname: string;
  file: string;
  type: DeviceType;
  vendor: DeviceModel['vendor'];
  os: DeviceModel['os'];
  version?: string;
  model?: string;
  /** Id of the site. */
  site: string;
  /** In an HA cluster: one configuration for two or more units. */
  ha: boolean;
  /** Logical contexts when there is more than one (FortiOS VDOMs). */
  contexts: string[];
  managementIp?: string;
  location?: string;
  /** A FortiSwitch managed by a FortiGate (#15, part 4): the key of the FortiGate, and its serial number. */
  managedBy?: string;
  serial?: string;
  /** The file of the own configuration of a managed FortiSwitch, when it was loaded (#41). */
  ownFile?: string;
}

/** How the site of a device was found: SNMP location, hostname, cables, by hand, or not at all. */
export type SiteSource = 'snmp' | 'hostname' | 'cables' | 'manual' | 'none';

export interface Site {
  id: string;
  /** "Sede", "Filiale 1"; empty for the devices without a site. */
  name: string;
  source: SiteSource;
  devices: string[];
  /**
   * With changes made by hand: the names proposed for its nodes before them ("Magazzino" for a
   * site renamed "Sede"). Without changes, the site has the name proposed.
   */
  proposed?: string[];
}

/**
 * Internet, a provider, a peer, a neighbour that was not loaded, a shared segment; a node added
 * by hand (#15, part 3); a device of a link added by hand that is not in the client any more;
 * a whole site drawn as one node (#56), only on a map by sites, never in the correlation.
 */
export type ExternalKind =
  | 'internet'
  | 'provider'
  | 'peer'
  | 'neighbor'
  | 'segment'
  | 'manual'
  | 'missing'
  | 'ap-group'
  /** An access point adopted by a controller, on the port of its switch (#61). */
  | 'access-point'
  | 'site';

/** A node that is not a device of the client. */
export interface ExternalNode {
  id: string;
  kind: ExternalKind;
  /** "Internet", "AS 64496", "198.51.100.200", "FGT-BR3", "10.10.99.0/24". */
  label: string;
  /** Description of a BGP peer, platform of a neighbour. */
  detail?: string;
  site?: string;
}

/**
 * "wan": a private WAN (MPLS, point to point of a provider), only added by hand. "fortilink":
 * a FortiGate and a FortiSwitch it manages; "capwap": a FortiGate and its FortiAPs (#15, part 4).
 */
export type LinkKind =
  | 'cable'
  | 'lag'
  | 'wan'
  | 'subnet'
  | 'internet'
  | 'ipsec'
  | 'bgp'
  | 'ospf'
  | 'shortcut'
  | 'fortilink'
  | 'capwap'
  /** The access points of a UniFi gateway, adopted by its application (#61). */
  | 'unifi-ap'
  /** Those of an Omada controller (#116). */
  | 'omada-ap'
  /** Those of a Meraki network (#118). */
  | 'meraki-ap'
  /** The access points of an Aruba Instant cluster and their virtual controller (#85). */
  | 'instant-ap';

/**
 * Where a link comes from. Shows verify (LLDP, CDP, tunnels and BGP sessions seen up), the
 * configuration lets the link be inferred (descriptions, addresses, remote gateways, peers).
 */
export type SourceKind =
  | 'lldp'
  | 'cdp'
  | 'description'
  | 'subnet'
  | 'wan'
  | 'remote-gw'
  | 'ddns'
  | 'bgp-neighbor'
  | 'ospf'
  | 'tunnel-state'
  | 'bgp-state'
  | 'manual'
  | 'fortilink'
  | 'fortilink-state'
  | 'mclag'
  /** The peer-link of a vPC pair of Nexus (#77). */
  | 'vpc'
  /** The inter-switch link of a VSX pair of Aruba CX (#79). */
  | 'vsx'
  | 'capwap'
  /** The uplink of a device as its controller saw it (#61). */
  | 'controller'
  | 'unifi-ap'
  | 'omada-ap'
  | 'meraki-ap'
  /** The AutoVPN of two Meraki networks (#118). */
  | 'autovpn'
  | 'instant-ap';

export const VERIFYING_SOURCES: readonly SourceKind[] = [
  'lldp',
  'cdp',
  'tunnel-state',
  'bgp-state',
  'fortilink-state',
  'controller',
];

/** Lines of the configuration of a device, or of one of its files of shows. */
export interface LinkEvidence {
  device: string;
  /** Id of the file of shows; missing for the configuration of the device. */
  file?: string;
  /** The file is a configuration, not shows: the own one of a managed FortiSwitch (#41). */
  config?: boolean;
  src: Src;
}

export interface LinkSource {
  kind: SourceKind;
  /** The device whose files say it. */
  device: string;
  /** The description of the port, the name and port seen by the neighbour. */
  text?: string;
  evidence: LinkEvidence[];
}

/** One side of a link. */
export interface LinkEnd {
  /** Key of a device, or id of an external node. */
  node: string;
  /** Logical context (VDOM) of the side. */
  context?: string;
  /** Interface of the side: port, port-channel, VLAN interface, WAN, tunnel interface. */
  interface?: string;
  /** The interface named by a description or a neighbour is not in the configuration. */
  unknownInterface?: boolean;
  ip?: string;
  /** IPsec: name of the phase 1 (or of the dial-up instance, for a shortcut). */
  tunnel?: string;
  /** BGP: the neighbour of this side, as written: an address, or a neighbour range. */
  neighbor?: string;
  /** BGP: the neighbour range of this side that accepts the other side, and its group. */
  range?: { prefix: string; group: string };
  /** BGP: the autonomous system of this side. */
  asn?: string;
  /** OSPF: area of the interface of this side. */
  area?: string;
}

export type EndStatus = 'up' | 'down' | 'partial';

/** What the shows of one side say about the link. */
export interface EndState {
  status: EndStatus;
  /** "connected", "Established", "1/1 selettori"... as the device shows it. */
  text?: string;
  /** BGP: prefixes received. */
  prefixes?: number;
  evidence: LinkEvidence[];
}

/** An IPsec tunnel that is a member of an SD-WAN zone, with its health checks. */
export interface OverlayUse {
  zone?: string;
  seq: number;
  sla: { healthCheck: string; alive: boolean; met?: boolean; evidence: LinkEvidence[] }[];
}

export interface Link {
  /** Stable id: kind and the two sides, so that the same link keeps its id across loads. */
  id: string;
  kind: LinkKind;
  a: LinkEnd;
  b: LinkEnd;
  sources: LinkSource[];
  /** At least one show confirms the link. */
  verified: boolean;
  /** LAG: the cables between the member ports (the other member is unknown without a source). */
  cables?: { a: string; b?: string; verified: boolean }[];
  /** Shared subnet, OSPF: the network. */
  subnet?: string;
  /** IPsec: the side b accepts dial-up peers. */
  dialup?: boolean;
  /** IPsec: SD-WAN overlay on each side. */
  overlay?: { a?: OverlayUse; b?: OverlayUse };
  /** BGP: iBGP (same AS) or eBGP. */
  ibgp?: boolean;
  /** BGP: the IPsec link that carries the session. */
  via?: string;
  /** Internet: the next hop of the side a. */
  gateway?: string;
  state?: { a?: EndState; b?: EndState };
  /** IPsec: how many parameters were compared, and how many do not agree. */
  comparison?: { compared: number; issues: number };
  /** Added by hand (#15, part 3). */
  manual?: boolean;
  /** Inferred, and confirmed by hand. */
  confirmed?: boolean;
  /** The note written with a link added by hand. */
  note?: string;
}

/** Two switches that work as one for the LAGs of the others: a vPC domain (#77), a VSX pair (#79). */
export interface DevicePair {
  kind: 'vpc' | 'vsx';
  domain: string;
  /** The keys of the two devices, in alphabetical order. */
  a: string;
  b: string;
}

export interface Infrastructure {
  devices: InfraDevice[];
  /** The pairs of switches (#77). */
  pairs: DevicePair[];
  sites: Site[];
  externals: ExternalNode[];
  links: Link[];
  /** What the two sides of the links do not agree on (#15, part 2). */
  problems: Problem[];
  /** ADVPN of the client: hubs, checks and pairs of branches. */
  advpn: Advpn;
  /** Inferred links discarded by hand (#15, part 3): not on the map, but not forgotten. */
  discarded: Link[];
}

// ---- Consistency checks (chapter 6 of the study) --------------------------------------

/** Error: the link cannot work as it is. Warning: it works, but something is wrong or risky. */
export type Severity = 'error' | 'warning' | 'info';

/** Every consistency check, by the code of the problem it finds. */
export const PROBLEM_CODES = [
  'ipsec-no-tunnel',
  'ipsec-ike',
  'ipsec-mode',
  'ipsec-auth',
  'ipsec-proposals',
  'ipsec-dhgrp',
  'ipsec-selectors',
  'ipsec-p2-proposals',
  'ipsec-pfs',
  'ipsec-p2-dhgrp',
  'ipsec-advpn',
  'bgp-no-neighbor',
  'bgp-as',
  'bgp-down',
  'trunk-mode',
  'trunk-native',
  'trunk-allowed',
  'lag-one-side',
  'lag-mode',
  'lag-cables',
  'mtu',
  'ospf-area',
  'ospf-passive',
  'ip-duplicate',
  'subnet-overlap',
  'route-missing',
  'description-mismatch',
  'fortiswitch-vlans',
  'fortiswitch-status',
  'unifi-not-applied',
  'unifi-not-in-backup',
  'wifi-vlans',
  'discovery-off',
  'advpn-hub-policy',
  'advpn-spoke-policy',
  'advpn-next-hop',
  'advpn-no-rr',
  'pair-peer-missing',
  'pair-domain',
  'pair-role',
  'pair-keepalive',
  'pair-peer-link',
  'pair-peer-link-vlans',
  'pair-lag-one-side',
  'pair-lag-mode',
  'pair-lag-vlans',
  'pair-virtual-ip',
  'pair-state',
  'manual-orphan',
  'manual-interface',
] as const;

export type ProblemCode = (typeof PROBLEM_CODES)[number];

export interface Problem {
  /** Stable: code and what it is about. */
  id: string;
  code: ProblemCode;
  severity: Severity;
  /** A value comes from a default not confirmed yet: never an error, "to be checked". */
  unverified?: boolean;
  /** The link it is about. */
  link?: string;
  /** Devices it is about: the first is the one to look at first. */
  devices: string[];
  /** The values for the message: names, interfaces, the two values that differ. */
  values: Record<string, string>;
  evidence: LinkEvidence[];
}

export type AdvpnPairStatus = 'active' | 'possible' | 'impossible';

export interface Advpn {
  /** Hubs: devices with dial-up tunnels that send ADVPN shortcuts. */
  hubs: { device: string; context: string; tunnels: string[] }[];
  /** Branches that receive shortcuts, with the hub they talk to. */
  spokes: { device: string; hub: string; tunnels: string[] }[];
  /** Every pair of branches of the same hub: shortcut seen, possible or not, and why. */
  pairs: { a: string; b: string; hub: string; status: AdvpnPairStatus; reasons: string[] }[];
}

/** Id of the only Internet node. */
export const INTERNET = 'internet';
