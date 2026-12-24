// Real state of a device, read from the output of show commands (chapter 3 of the study).
// It sits beside the neutral model of the config: the config says how the device should
// work, the shows say how it was working when they were taken.

import type { Vendor } from '../detect/types';
import type { Src } from '../model/types';
import type { FortigateApiCall } from './fortiapi';
import type { CentralApiCall } from './centralapi';
import type { MerakiApiCall } from './merakiapi';
import type { OmadaApiCall } from './omadaapi';
import type { UnifiApiCall } from './unifiapi';

/**
 * A value read from a show: its lines in the show file and, once the shows of a device are
 * put together, the file they come from.
 */
export interface StateItem {
  src: Src;
  file?: string;
}

/** The commands the readers understand, in their canonical form. */
export type ShowCommandId =
  | 'show version'
  | 'show inventory'
  | 'show interfaces status'
  | 'show vlan brief'
  | 'show vlan'
  | 'show etherchannel summary'
  | 'show cdp neighbors detail'
  | 'show lldp neighbors detail'
  | 'show lldp neighbors'
  | 'show mac address-table'
  | 'show ip arp'
  | 'show arp'
  | 'show power inline'
  // Cisco Nexus (#77).
  | 'show port-channel summary'
  | 'show vpc'
  // Aruba AOS-CX (#79); "show version", "show vlan", "show arp" and the MAC table have a format
  // of their own, told by its header.
  | 'show system'
  | 'show interface brief'
  | 'show vsf'
  | 'show lacp interfaces'
  | 'show lldp neighbor-info'
  | 'show vsx brief'
  | 'show vsx status'
  | 'show power-over-ethernet brief'
  // ArubaOS-Switch (#81); the commands others have too are told by their header.
  | 'show trunks'
  | 'show lacp'
  | 'show stacking'
  | 'show lldp info remote-device'
  // Aruba Instant (#85); "show version", "show arp" and "show ip route" are told by their output.
  | 'show aps'
  | 'show clients'
  | 'show port status'
  // TP-Link JetStream (#89); the commands others have too are told by their header.
  | 'show system-info'
  | 'show lldp neighbor-information'
  | 'show power inline information'
  // Ubiquiti EdgeSwitch (#91); the commands EdgeOS has too are told by the prompt.
  | 'show sysinfo'
  | 'show interfaces description'
  | 'show mac-addr-table'
  | 'show lldp remote-device'
  | 'show port-channel'
  | 'show poe status'
  // HPE Comware (#83).
  | 'display version'
  | 'display device manuinfo'
  | 'display interface brief'
  | 'display link-aggregation verbose'
  | 'display vlan brief'
  | 'display vlan all'
  | 'display mac-address'
  | 'display arp'
  | 'display lldp neighbor-information list'
  | 'display lldp neighbor-information verbose'
  | 'display irf'
  | 'display poe interface'
  | 'display ip routing-table'
  | 'display bgp peer'
  // Cisco ASA (#45, part 1); "show ip interface brief" of IOS has the same columns.
  | 'show interface ip brief'
  | 'show route'
  | 'show crypto ipsec sa'
  | 'get system status'
  | 'get system interface physical'
  | 'get vpn ipsec tunnel summary'
  | 'diagnose vpn ike gateway list'
  | 'get router info routing-table all'
  | 'get router info bgp summary'
  | 'diagnose sys sdwan health-check'
  | 'diagnose sys sdwan service'
  | 'execute switch-controller get-conn-status'
  | 'diagnose switch-controller switch-info mac-table'
  // On the FortiGate, for its FortiSwitches (#41).
  | 'diagnose switch-controller switch-info lldp'
  | 'diagnose switch-controller switch-info poe'
  // On a FortiSwitch (#41).
  | 'diagnose switch mac-address list'
  | 'get switch lldp neighbors-summary'
  | 'get switch lldp neighbors-detail'
  | 'get switch poe inline-status'
  | 'diagnose switch physical-ports summary'
  // Hit counters of the rules (#44): FortiOS policies and Cisco IOS access lists.
  | 'diagnose firewall iprope show'
  | 'show ip access-lists'
  // Juniper Junos (#45, part 4); "show version", "show route", "show lldp neighbors" and
  // "show arp" are read in the Junos format when the prompt is a Junos one.
  | 'show chassis hardware'
  | 'show interfaces terse'
  | 'show security ipsec security-associations'
  | 'show bgp summary'
  // pfSense and OPNsense (#60): commands of the FreeBSD shell.
  | 'cat /etc/version'
  | 'opnsense-version'
  | 'netstat -rn'
  | 'ifconfig'
  | 'swanctl --list-sas'
  | 'arp -an'
  // Ubiquiti EdgeOS (#63); "show version" and "show arp" are read in the EdgeOS format when
  // the prompt is an EdgeOS one.
  | 'show interfaces'
  | 'show ip route'
  | 'show vpn ipsec sa'
  // UniFi gateways (#61): the state of ubios-udapi-server, as JSON.
  | 'cat ubios-udapi-server.state'
  // FortiGate, with its REST API (#112).
  | FortigateApiCall
  // The API of a UniFi Network application (#114).
  | UnifiApiCall
  // The API of an Omada controller (#116).
  | OmadaApiCall
  // The Dashboard API of Meraki (#118).
  | MerakiApiCall
  // The API of Aruba Central (#120).
  | CentralApiCall;

/** One command of a file, with the lines of its output. */
export interface ShowOutput {
  /** As typed after the prompt, or as recognised from the output. */
  command: string;
  /** Canonical form when a reader knows the command. */
  id?: ShowCommandId;
  /** The command was typed after a prompt (false: recognised from the shape of the output). */
  typed: boolean;
  hostname?: string;
  /** The vendor of the prompt: the same command has another format on Junos. */
  vendor?: Vendor;
  /** FortiOS: the VDOM in the prompt ("FGT (OFFICE) # ..."). */
  context?: string;
  /** 1-based line of the prompt, or of the first line of the output. */
  line: number;
  /** 1-based first and last line of the output, prompt excluded. */
  from: number;
  to: number;
  /** A reader took data from this output. */
  read: boolean;
}

export type PortStatus =
  | 'connected'
  | 'notconnect'
  | 'disabled'
  | 'err-disabled'
  | 'inactive'
  | 'monitoring'
  | 'suspended'
  | 'up'
  | 'down'
  | 'not-present'
  | 'other';

export interface PortState extends StateItem {
  /** Normalized interface name (GigabitEthernet1/0/1, port1, wan1). */
  name: string;
  status: PortStatus;
  /** As shown by the device ("connected", "Up", "err-disabled"). */
  statusText: string;
  vlan?: string;
  duplex?: string;
  speed?: string;
  type?: string;
  description?: string;
}

export interface ShowVlan extends StateItem {
  id: number;
  name: string;
  status?: string;
  ports: string[];
}

export interface EtherChannel extends StateItem {
  group: number;
  name: string;
  /** Flags of the port-channel, for example "SU": layer 2, in use. */
  flags: string;
  protocol?: string;
  members: { name: string; flags: string }[];
}

/** A LAG of a pair of switches, as one of the two sees it ("show vpc", #77; VSX, #79). */
export interface PairLagState extends StateItem {
  /** The number the two switches give to it. */
  id: string;
  port: string;
  up: boolean;
  /** As shown: "up", "down*" (down here, up on the other switch). */
  statusText: string;
  /** The two switches agree on its configuration; absent when the switch does not say. */
  consistent?: boolean;
  /** "success", "vPC type-1 configuration incompatible"... */
  reason?: string;
}

/** The state of a pair of switches, as one of the two sees it ("show vpc", #77; VSX, #79). */
export interface PairState extends StateItem {
  kind: 'vpc' | 'vsx';
  domain?: string;
  role?: string;
  /** The other switch is seen across the peer-link. */
  peerUp?: boolean;
  peerText?: string;
  keepaliveUp?: boolean;
  keepaliveText?: string;
  consistent?: boolean;
  consistencyText?: string;
  peerLink?: { port: string; up: boolean };
  lags: PairLagState[];
}

export interface Neighbor extends StateItem {
  protocol: 'cdp' | 'lldp';
  /** Normalized local interface. */
  local: string;
  device: string;
  port?: string;
  ip?: string;
  platform?: string;
  description?: string;
  capabilities?: string;
}

export type MacType = 'dynamic' | 'static' | 'sticky' | 'secure' | 'other';

export interface MacEntry extends StateItem {
  /** aa:bb:cc:dd:ee:ff */
  mac: string;
  vlan?: number;
  type: MacType;
  /** Normalized interface, port-channels included. */
  port: string;
}

export interface ArpEntry extends StateItem {
  ip: string;
  mac?: string;
  interface?: string;
  age?: string;
}

export interface PoeState extends StateItem {
  port: string;
  admin?: string;
  oper: string;
  watts?: number;
  device?: string;
  class?: string;
  maxWatts?: number;
}

export interface StackUnit extends StateItem {
  member: number;
  model?: string;
  serial?: string;
  version?: string;
  /** In a VSF stack (#79): "Conductor", "Standby", "Member". */
  role?: string;
}

export interface TunnelState extends StateItem {
  /** Name of the phase 1; dial-up instances ("HUB_0") point to their phase 1 too. */
  name: string;
  instance: string;
  remote?: string;
  selectorsTotal: number;
  selectorsUp: number;
  rxPackets?: number;
  txPackets?: number;
  ikeVersion?: number;
  ikeEstablished?: boolean;
  context?: string;
}

export interface RouteState extends StateItem {
  /** Protocol code as shown: C, S, B, O, O IA, K... */
  code: string;
  prefix: string;
  distance?: number;
  metric?: number;
  gateway?: string;
  interface?: string;
  age?: string;
  /** The route is in use (marked with "*" or "*>" on some systems, always for FortiOS). */
  selected: boolean;
  context?: string;
}

export interface BgpPeerState extends StateItem {
  neighbor: string;
  remoteAs?: string;
  upDown?: string;
  /** "Established" when a number of prefixes is shown, otherwise the state (Active, Idle...). */
  state: string;
  prefixes?: number;
  context?: string;
}

export interface SlaState extends StateItem {
  healthCheck: string;
  /** The number of the member; the REST API gives only its name (#112). */
  seq?: number;
  member: string;
  alive: boolean;
  packetLoss?: number;
  latency?: number;
  jitter?: number;
  /** Bitmap of the SLAs met: bit 0 is SLA 1. */
  slaMap?: number;
  context?: string;
}

export interface SdwanServiceState extends StateItem {
  id: number;
  members: { seq: number; interface: string; alive: boolean; selected: boolean; sla?: number }[];
  context?: string;
}

/**
 * The counters of a FortiOS policy, from "diagnose firewall iprope show 100004 <id>..."
 * (#44). The counters survive a reboot: they run since the policy was created or since they
 * were cleared.
 */
export interface PolicyHits extends StateItem {
  policy: number;
  /** Sessions the policy matched; 0 when the output has no "hit count" line. */
  hits: number;
  /** Packets and bytes, those offloaded to the network processor included. */
  packets: number;
  bytes: number;
  /** "2026-12-18 14:17:37", as the device writes it; absent when unknown. */
  firstHit?: string;
  lastHit?: string;
  /**
   * A date was written before the clock was set (the year 2000 of a device just started):
   * it is not a real date.
   */
  clockUnset?: boolean;
  /** Hits of today and of each of the 7 days before, newest first. */
  daily?: number[];
  context?: string;
}

/** The counter of an entry of a Cisco access list, from "show ip access-lists" (#44). */
export interface AclHits extends StateItem {
  acl: string;
  seq: number;
  /** 0 when the entry has no "(N matches)". */
  matches: number;
}

/** An access point of an Aruba Instant cluster that is up, from "show aps" (#85). */
export interface AccessPointState extends StateItem {
  /** Its name; its MAC address when nobody gave it one. */
  name: string;
  ip: string;
  /** The access point that acts as virtual controller now. */
  leader?: boolean;
  /** "access", "monitor", "spectrum-monitor". */
  mode?: string;
  clients?: number;
  /** "AP-515". */
  model?: string;
  serial?: string;
  zone?: string;
  /** The channel of every radio: "6", "44E". */
  channels: string[];
}

/** A client of the Wi-Fi, from "show clients" (#85). */
export interface WifiClient extends StateItem {
  mac: string;
  ip?: string;
  name?: string;
  system?: string;
  /** The SSID, or the profile of the port for a wired client. */
  network?: string;
  accessPoint?: string;
  channel?: string;
  role?: string;
  signal?: string;
}

/** A FortiSwitch managed by the FortiGate, as the FortiGate sees it (#15, part 4). */
export interface ManagedSwitchState extends StateItem {
  serial: string;
  name?: string;
  version?: string;
  status: 'up' | 'down';
  /** "Authorized/Up", as the FortiGate shows it. */
  statusText: string;
  address?: string;
}

/** A MAC address on a port of a managed FortiSwitch. */
export interface SwitchMacEntry extends MacEntry {
  /** Serial number of the switch. */
  switch: string;
}

/** An LLDP neighbour of a port of a managed FortiSwitch, as the FortiGate shows it (#41). */
export interface SwitchNeighbor extends Neighbor {
  switch: string;
}

/** The state of a port of a managed switch, as its controller shows it (#114). */
export interface SwitchPortState extends PortState {
  switch: string;
}

/** The PoE of a port of a managed FortiSwitch, as the FortiGate shows it (#41). */
export interface SwitchPoe extends PoeState {
  switch: string;
}

/** Everything the shows of one device say, each value with the lines it comes from. */
export interface DeviceState {
  hostname?: string;
  version?: string;
  model?: string;
  serials: string[];
  uptime?: string;
  units: StackUnit[];
  ports: PortState[];
  vlans: ShowVlan[];
  etherchannels: EtherChannel[];
  /** The pair the switch is half of (#77). */
  pair?: PairState;
  neighbors: Neighbor[];
  macs: MacEntry[];
  arp: ArpEntry[];
  poe: PoeState[];
  tunnels: TunnelState[];
  routes: RouteState[];
  bgp: BgpPeerState[];
  sla: SlaState[];
  sdwanServices: SdwanServiceState[];
  /** FortiSwitches managed by the FortiGate, and the MAC addresses on their ports. */
  managedSwitches: ManagedSwitchState[];
  switchMacs: SwitchMacEntry[];
  switchNeighbors: SwitchNeighbor[];
  switchPoe: SwitchPoe[];
  switchPorts: SwitchPortState[];
  /** The access points of an Aruba Instant cluster and their clients (#85). */
  accessPoints: AccessPointState[];
  wifiClients: WifiClient[];
  /** Hit counters of the rules (#44). */
  policyHits: PolicyHits[];
  aclHits: AclHits[];
  /** The clock of the device when the shows were taken: "2026-12-18 14:17:52". */
  time?: string;
  /**
   * The state of a FortiSwitch managed by a FortiGate, taken from the shows of the FortiGate
   * (#15, part 4): the table of the MACs of the switches is the MAC table of the switch.
   */
  managed?: boolean;
  /** Commands read, for the summary: "show mac address-table" and where it is. */
  commands: { id: ShowCommandId; line: number; context?: string; file?: string }[];
}

export function emptyState(): DeviceState {
  return {
    serials: [],
    units: [],
    ports: [],
    vlans: [],
    etherchannels: [],
    neighbors: [],
    macs: [],
    arp: [],
    poe: [],
    tunnels: [],
    routes: [],
    bgp: [],
    sla: [],
    sdwanServices: [],
    managedSwitches: [],
    switchMacs: [],
    switchNeighbors: [],
    switchPoe: [],
    switchPorts: [],
    accessPoints: [],
    wifiClients: [],
    policyHits: [],
    aclHits: [],
    commands: [],
  };
}
