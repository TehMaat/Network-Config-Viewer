// The VLANs of a FortiSwitch port as a switchport, the same from the configuration of the
// FortiGate that manages the switch (#15) and from the one of the switch itself (#41).

import type { Switchport, VlanRange, VlanSet } from '../model/types';
import { vlanSetCount, vlanSetFrom, vlanSetHas, vlanSetRemove } from '../model/vlans';

export interface FortiswitchPortVlans {
  native?: number;
  allowed: VlanRange[];
  untagged: VlanRange[];
  /** Every VLAN of the switch is allowed. */
  all: boolean;
  /** The frames without a tag are discarded: the native VLAN does not pass. */
  noUntagged: boolean;
}

/** The number a FortiGate gives to its quarantine VLAN. */
export const QUARANTINE_VLAN = 4093;

/** "quarantine", "quarantine.39" with more FortiLink interfaces, "qtn.fortilink" in older versions. */
export const isQuarantineName = (name: string): boolean =>
  /^(?:quarantine(?:\..+)?|qtn\..+)$/.test(name);

const without = (set: VlanSet, vlan: number | undefined): VlanSet =>
  vlan === undefined ? set : vlanSetRemove(set, [{ from: vlan, to: vlan }]);

/**
 * The quarantine VLAN of a port (#143): a FortiGate lists it on every port of its switches,
 * allowed and without a tag, for the day it isolates a device there. A port with nothing else is
 * an access port. Allowed with a tag next to other VLANs, as towards another switch, it is a VLAN
 * like the others; and so is the one a port was put in by hand.
 */
function quarantineOf(p: FortiswitchPortVlans, known: ReadonlySet<number>): number | undefined {
  const [allowed, untagged] = [vlanSetFrom(p.allowed), vlanSetFrom(p.untagged)];
  return [...known].find((q) => {
    if (q === p.native) return false;
    if (vlanSetHas(untagged, q)) return true;
    if (p.noUntagged || !vlanSetHas(allowed, q)) return false;
    return [without(allowed, q), untagged].every(
      (set) => vlanSetCount(without(set, p.native)) === 0,
    );
  });
}

/**
 * An access port carries its native VLAN alone; a port that carries other VLANs is a trunk. The
 * VLANs that leave without a tag are not among those with it.
 */
export function fortiswitchPort(
  p: FortiswitchPortVlans,
  quarantines: ReadonlySet<number>,
): Switchport {
  const { native, all, noUntagged } = p;
  const quarantine = quarantineOf(p, quarantines);
  const untagged = without(without(vlanSetFrom(p.untagged), quarantine), native);
  const allowed = vlanSetRemove(without(vlanSetFrom(p.allowed), quarantine), untagged.ranges);
  const detail = quarantine !== undefined ? { quarantine } : {};
  const others = vlanSetCount(untagged) > 0 || vlanSetCount(without(allowed, native)) > 0;
  if (!all && !noUntagged && !others)
    return { mode: 'access', ...(native !== undefined ? { accessVlan: native } : {}), ...detail };
  return {
    mode: 'trunk',
    ...(native !== undefined && !noUntagged ? { nativeVlan: native } : {}),
    allowed: all ? { all: true, ranges: [] } : allowed,
    ...(vlanSetCount(untagged) > 0 ? { untagged } : {}),
    ...detail,
  };
}
