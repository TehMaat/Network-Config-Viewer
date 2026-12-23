// The switches whose ports have two lists of VLANs and a PVID instead of a mode: TP-Link JetStream
// (#89) and Ubiquiti EdgeSwitch (#91). The mode the app shows is worked out from the lists.

import type { Switchport, VlanSet } from '../model/types';
import { vlanSetAdd, vlanSetHas } from '../model/vlans';

export interface PortLists {
  tagged: VlanSet;
  untagged: VlanSet;
  pvid: number;
  /** The VLAN of the phones written on the port. */
  voice?: number;
  /** The VLAN of the phones of the whole switch. */
  phones?: number;
  /** The configuration calls the port a trunk. */
  trunk?: boolean;
}

/** The list has that VLAN and nothing else. */
const only = (set: VlanSet, vlan: number | undefined) =>
  vlan !== undefined &&
  set.ranges.length === 1 &&
  set.ranges[0]!.from === vlan &&
  set.ranges[0]!.to === vlan;

/** The two lists and the PVID, in the words of the app. */
export function switchportOfLists(port: PortLists): Switchport {
  const { tagged, untagged, pvid, voice } = port;
  const phones = voice ?? port.phones;
  if (!port.trunk && only(untagged, pvid) && (tagged.ranges.length === 0 || only(tagged, phones))) {
    // One VLAN without a tag, and at most the one of the phones with it: a computer.
    const v = voice ?? (tagged.ranges.length > 0 ? phones : undefined);
    return { mode: 'access', accessVlan: pvid, ...(v !== undefined ? { voiceVlan: v } : {}) };
  }
  // Without its PVID in the lists, what comes without a tag is thrown away.
  const carried = vlanSetAdd(untagged, tagged.ranges);
  const native = vlanSetHas(carried, pvid) ? { nativeVlan: pvid } : {};
  return {
    ...(port.trunk || untagged.ranges.length === 0 || only(untagged, pvid)
      ? { mode: 'trunk' as const, ...native, allowed: carried }
      : { mode: 'general' as const, ...native, allowed: tagged, untagged }),
    ...(voice !== undefined ? { voiceVlan: voice } : {}),
  };
}
