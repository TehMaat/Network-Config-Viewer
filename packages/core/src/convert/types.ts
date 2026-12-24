// Conversion of a firewall to a FortiGate (#45, part 8: #69). The choices of the user (the
// FortiGate, the ports, what not to carry) are a plan; the result is the FortiOS configuration
// with the state of every element of the source and the verification.

import type { FortigateConfig } from '../generate/fortios';
import type { Src } from '../model/types';

/** FortiOS versions the generated configuration can be written for. */
export const FORTIOS_VERSIONS = ['7.0', '7.2', '7.4', '7.6', '8.0'] as const;
export type FortiosVersion = (typeof FORTIOS_VERSIONS)[number];
export const DEFAULT_FORTIOS_VERSION: FortiosVersion = '7.4';

/** The FortiGate the configuration is written for. */
export interface MigrationTarget {
  /** Part number in the device library ("FG-100F"); absent: ports written by hand. */
  model?: string;
  /** The ports, when no model is chosen. */
  ports?: string[];
  version: FortiosVersion;
  /** Absent: the hostname of the source. */
  hostname?: string;
}

/** Where an interface of the source goes on the FortiGate. */
export interface InterfaceMapping {
  /** The port of the FortiGate: the port itself, or the parent of a VLAN without one. */
  port?: string;
  /** The name of the interface on the FortiGate, for VLANs, aggregates and loopbacks. */
  name?: string;
  /** Not carried. */
  skip?: boolean;
}

/** The choices of a migration, as they are saved in migration.json. */
export interface MigrationPlan {
  /** Logical context of the source (VDOM, routing instance); absent: the first. */
  context?: string;
  target: MigrationTarget;
  /** By name of the interface of the source (see sourceInterfaces). */
  interfaces: Record<string, InterfaceMapping>;
  /** Rules (by policyKey) and objects (by name) not to carry. */
  skip: { policies: string[]; objects: string[] };
  /** Options of the conversion (#71). */
  options?: MigrationOptions;
}

export interface MigrationOptions {
  /**
   * FortiOS central NAT: the source NAT in central-snat-map, in the order of the source, instead
   * of the NAT of the policies. Off by default (decision of 07/12 in #45).
   */
  centralNat?: boolean;
}

export type ItemKind =
  | 'interface'
  | 'zone'
  | 'address'
  | 'address-group'
  | 'service'
  | 'service-group'
  | 'policy'
  | 'nat'
  | 'route'
  | 'vpn'
  | 'routing'
  | 'other';

/**
 * translated: in the configuration as it was; review: in the configuration, with a choice to
 * check; unsupported: not in the configuration; skipped: left out by the user.
 */
export type ItemStatus = 'translated' | 'review' | 'unsupported' | 'skipped';

export type ReasonCode =
  // names and objects
  | 'renamed'
  | 'builtin'
  | 'merged'
  | 'inline-object'
  | 'object-type'
  | 'group-empty'
  | 'member-missing'
  | 'unused-inline'
  // interfaces and zones
  | 'port'
  | 'vlan'
  | 'aggregate'
  | 'loopback'
  | 'same-port'
  | 'no-port'
  | 'dhcp'
  | 'pppoe'
  | 'hardware-switch'
  | 'zone-expanded'
  | 'zone-alias'
  | 'zone-empty'
  | 'interface-skipped'
  // policies
  | 'egress-route'
  | 'ingress-route'
  | 'interface-any'
  | 'reply-only'
  | 'invalid-state'
  | 'state'
  | 'disabled'
  | 'users'
  | 'schedule'
  | 'internet-service'
  | 'applied-to'
  | 'vpn-column'
  | 'outbound-rule'
  | 'outbound-accept'
  | 'local-rule'
  | 'inline-layer'
  | 'inline-layer-overlap'
  | 'ordered-layer'
  | 'implicit-accept'
  | 'security-level'
  | 'intrazone'
  | 'cleanup'
  | 'service-negate'
  | 'object-missing'
  | 'vip-added'
  | 'vip-only'
  // NAT
  | 'nat-enable'
  | 'nat-pool'
  | 'nat-none'
  | 'nat-split'
  | 'nat-partial'
  | 'nat-vip'
  | 'nat-static'
  | 'nat-identity'
  | 'nat-twice'
  | 'nat-disabled'
  | 'nat-unresolved'
  | 'nat-linked'
  // routing
  | 'route-device'
  | 'blackhole'
  | 'vpn'
  | 'dynamic-routing'
  | 'policy-route'
  | 'sdwan'
  // VPN (#71)
  | 'tunnel'
  | 'vpn-psk'
  | 'vpn-certificate'
  | 'vpn-weak'
  | 'vpn-proposal'
  | 'vpn-dialup'
  | 'vpn-selectors'
  | 'vpn-route'
  | 'vpn-other'
  | 'vpn-column-tunnel'
  | 'vpn-local-skipped'
  // dynamic routing (#71)
  | 'bgp-neighbor'
  | 'bgp-group'
  | 'bgp-range'
  | 'ospf-area'
  | 'ospf-interface'
  | 'ospf-passive'
  | 'ospf-process'
  | 'redistribute'
  | 'route-map'
  | 'prefix-list'
  // policy routes and SD-WAN (#71)
  | 'pbr-gateway'
  | 'pbr-route-map'
  | 'sdwan-member'
  | 'sdwan-rule'
  | 'sdwan-health'
  // rules for the device itself (#71)
  | 'allowaccess'
  | 'local-in'
  | 'local-in-deny'
  | 'local-any'
  // central NAT (#71)
  | 'central-snat'
  // FortiGate to FortiGate (#71)
  | 'not-carried'
  | 'vdom';

export interface ItemReason {
  code: ReasonCode;
  /** Names to put in the text, in order. */
  names?: string[];
}

/** An element of the source and what became of it. */
export interface ConversionItem {
  kind: ItemKind;
  /** The name in the source; for a rule, its key (see policyKey). */
  source: string;
  /** What the user sees: the name of the rule, or its ruleset and number. */
  label: string;
  src: Src;
  /** Names in the FortiGate (for policies, their IDs). */
  target: string[];
  status: ItemStatus;
  reasons: ItemReason[];
}

/** An interface of the source as the conversion sees it: what goes on one FortiGate interface. */
export interface SourceInterface {
  /** The name the plan uses: the physical one when a logical unit sits on it (Junos "ge-0/0/0"). */
  name: string;
  kind: 'port' | 'aggregate' | 'vlan' | 'loopback' | 'tunnel' | 'other';
  /** Every name of the source that means this interface ("ge-0/0/0.0", "outside"). */
  aliases: string[];
  /** For a VLAN: the interface it sits on (a name of this list). */
  parent?: string;
  vlanId?: number;
  /** For an aggregate: its members (names of this list). */
  members?: string[];
  /** Member of an aggregate: the aggregate (a name of this list). */
  lag?: string;
  /** The interface of the source with the addresses (the logical unit, or itself). */
  l3: string;
  /** Carried when nothing is chosen. */
  carry: boolean;
  /** For a tunnel: the IPsec tunnel of the source it is (#71). */
  ipsec?: string;
  /** Ports the interface would rather go on: the members of an aggregate not in the source. */
  portHint?: string[];
  /** For an IPsec tunnel: the interface (a name of this list) it leaves from. */
  local?: string;
  /** An IPsec tunnel without an interface of its own in the source (crypto map, policy). */
  policyBased?: boolean;
  description?: string;
  src: Src;
}

export interface TargetPort {
  name: string;
  mgmt: boolean;
}

/** What the conversion knows of the FortiGate. */
export interface TargetInfo {
  model?: string;
  /** "Fortinet FortiGate 100F". */
  modelName?: string;
  ports: TargetPort[];
  version: FortiosVersion;
  hostname: string;
}

export interface ConversionResult {
  source: { hostname: string; os: string; context: string };
  target: TargetInfo;
  /** The interfaces of the source and the choices applied (the proposal where none). */
  interfaces: SourceInterface[];
  choices: Record<string, InterfaceMapping>;
  config: string;
  items: ConversionItem[];
  /** Policy of the FortiGate (ID) → key of the rule of the source it comes from. */
  policyOrigin: Record<number, string>;
  /** Name of an interface of the source → interface of the FortiGate. */
  interfaceMap: Record<string, string>;
  /** The IPsec tunnels carried, for the verification of the flows that use them (#71). */
  tunnels: ConvertedTunnel[];
  /** What was written, for the scripts of FortiManager (#71). */
  fortigate: FortigateConfig;
  /** Options applied. */
  options: MigrationOptions;
}

/** An IPsec tunnel of the source and its interface on the FortiGate. */
export interface ConvertedTunnel {
  /** Name of the tunnel in the source. */
  source: string;
  /** Interface (phase 1) on the FortiGate. */
  target: string;
  /** The interface of the source the tunnel leaves from (its l3 name). */
  local?: string;
  /** No interface of its own in the source: the selectors decide what goes in (crypto map). */
  policyBased: boolean;
  /** The networks behind the peer, from the selectors ("10.10.0.0/16"). */
  remote: string[];
}

export const ITEM_STATUSES: readonly ItemStatus[] = [
  'translated',
  'review',
  'unsupported',
  'skipped',
];
