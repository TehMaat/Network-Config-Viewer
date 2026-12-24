// The real state from the shows, put beside the model of the config, port by port.
// MAC addresses follow the rules decided in #6.

import { normalizeInterfaceName } from '../model/names';
import type { DeviceModel, Interface, IpsecTunnel } from '../model/types';
import type {
  ArpEntry,
  DeviceState,
  MacEntry,
  MacType,
  Neighbor,
  PoeState,
  PortState,
} from '../show/types';

/** A port with a configuration of its own: description, explicit mode, address or LAG. */
export function isConfiguredPort(iface: Interface): boolean {
  if (iface.description || iface.ipv4.length > 0 || iface.lag) return true;
  return !!iface.switchport && !(iface.defaults ?? []).includes('switchport.mode');
}

/**
 * Ports whose devices the MAC table shows (#6): configured physical ports and port-channels,
 * not shut down. SVIs, loopbacks and routed ports learn no MACs; members of a port-channel
 * have theirs on the port-channel.
 */
export function expectsMacs(iface: Interface): boolean {
  return (
    (iface.kind === 'physical' || iface.kind === 'lag') &&
    iface.switchport?.mode !== 'routed' &&
    !iface.lag &&
    !iface.shutdown &&
    isConfiguredPort(iface)
  );
}

/** A MAC learned on a port, with its addresses in the ARP table of the same device. */
export interface PortMac extends MacEntry {
  arp: ArpEntry[];
}

export interface PortLive {
  status?: PortState;
  /** MACs learned on the port, with the sticky ones of the config marked as such. */
  macs: PortMac[];
  /** Member of a port-channel: the MACs are on the port-channel. */
  macsOn?: string;
  neighbors: Neighbor[];
  poe?: PoeState;
  /** Flags of the port-channel, or of the member in its port-channel ("P" bundled, "D" down). */
  channelFlags?: string;
  /** Configured, not shut down, and no MAC learned while the MAC table was taken. */
  noMac: boolean;
}

/**
 * Whether the shows have the MAC table of the device: "show mac address-table", the one of a
 * FortiSwitch read on the switch (#41), or for a FortiSwitch managed by a FortiGate the table of
 * the switches in the shows of the FortiGate. For the FortiGate itself, that table is not its own.
 * For Omada (#116) and Meraki (#118) the clients on the ports of the switches are that table.
 */
export const hasMacTable = (state: DeviceState | null | undefined): boolean =>
  !!state?.commands.some(
    (c) =>
      c.id === 'show mac address-table' ||
      c.id === 'display mac-address' ||
      c.id === 'show mac-addr-table' ||
      c.id === 'diagnose switch mac-address list' ||
      c.id === 'GET stat/device' ||
      (!!state.managed &&
        (c.id === 'diagnose switch-controller switch-info mac-table' ||
          c.id === 'GET clients' ||
          c.id === 'GET networks/clients')),
  );

/** Everything the shows say about one port of a switch or one interface of a firewall. */
export function portLive(iface: Interface, state: DeviceState | null | undefined): PortLive {
  const live: PortLive = { macs: [], neighbors: [], noMac: false };
  if (!state) return live;
  const name = iface.name;
  const same = (n: string) => n === name || normalizeInterfaceName(n) === name;
  const status = state.ports.find((p) => same(p.name));
  if (status) live.status = status;
  const sticky = new Set(
    (iface.portSecurity?.macs ?? []).filter((m) => m.sticky).map((m) => m.mac),
  );
  // The IP of a MAC comes from the ARP table of the same device, when it has one; matching
  // MACs and IPs across devices is out of this phase (#6).
  live.macs = state.macs
    .filter((m) => same(m.port))
    .map((m) => ({
      ...m,
      ...(sticky.has(m.mac) ? { type: 'sticky' as MacType } : {}),
      arp: state.arp.filter((a) => a.mac === m.mac),
    }));
  if (iface.lag) live.macsOn = iface.lag.group;
  live.neighbors = state.neighbors.filter((n) => same(n.local));
  const poe = state.poe.find((p) => same(p.port));
  if (poe) live.poe = poe;
  const channel = state.etherchannels.find((e) => same(e.name));
  if (channel) live.channelFlags = channel.flags;
  else {
    for (const e of state.etherchannels) {
      const member = e.members.find((m) => same(m.name));
      if (member) live.channelFlags = member.flags;
    }
  }
  live.noMac = hasMacTable(state) && expectsMacs(iface) && live.macs.length === 0;
  return live;
}

/** VLAN names that only the shows know: VTP server or client keeps them out of the config. */
export function vlanNameFromState(
  id: number,
  state: DeviceState | null | undefined,
): string | undefined {
  return state?.vlans.find((v) => v.id === id)?.name;
}

/** Ports of a switch that are configured, not shut down, and have no MAC (#6), for the summary. */
export function portsWithoutMac(
  model: DeviceModel,
  state: DeviceState | null | undefined,
): string[] {
  if (!hasMacTable(state)) return [];
  return model.interfaces.filter((i) => portLive(i, state).noMac).map((i) => i.name);
}

/**
 * The real state of a tunnel, by its name or by the name the shows give it: dial-up tunnels of
 * a FortiGate have one instance per peer.
 */
export function tunnelLive(
  tunnel: string | Pick<IpsecTunnel, 'name' | 'stateName'>,
  state: DeviceState | null | undefined,
  context?: string,
) {
  const names =
    typeof tunnel === 'string'
      ? [tunnel]
      : [tunnel.name, ...(tunnel.stateName ? [tunnel.stateName] : [])];
  const instances = (state?.tunnels ?? []).filter(
    (t) => names.includes(t.name) && (!context || !t.context || t.context === context),
  );
  return {
    instances,
    up: instances.filter((t) => t.selectorsUp > 0).length,
    down: instances.filter((t) => t.selectorsTotal > 0 && t.selectorsUp === 0).length,
  };
}

/** The state of a BGP neighbour, by its address, in the given VDOM. */
export function bgpPeerLive(
  address: string,
  state: DeviceState | null | undefined,
  context?: string,
) {
  return (state?.bgp ?? []).find(
    (p) => p.neighbor === address && (!context || !p.context || p.context === context),
  );
}
