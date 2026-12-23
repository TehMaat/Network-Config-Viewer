// What a port does with the VLANs, in the same words for every vendor (#96): the VLAN without a
// tag, those with it, the phones. The conversion writes the new port from it, and the
// verification compares the old port and the new one with it.

import type { DeviceModel, Interface, VlanSet } from '../model/types';
import {
  vlanSetAll,
  vlanSetAdd,
  vlanSetCount,
  vlanSetHas,
  vlanSetIds,
  vlanSetNone,
  vlanSetRemove,
} from '../model/vlans';

export interface Layer2 {
  untagged?: number;
  /** The native VLAN is not among those allowed: its traffic does not pass. */
  blocked?: boolean;
  /** With a tag, without the untagged one; the voice VLAN is among them. */
  tagged: VlanSet;
  voice?: number;
  /** Other VLANs that leave the port without a tag (general and hybrid ports). */
  others: number[];
  /** The port negotiates with the other side whether to be a trunk. */
  dynamic: boolean;
}

/** The systems where a native VLAN that is not allowed does not pass. */
const NATIVE_IN_LIST = new Set(['ios', 'ios-xe', 'nx-os', 'aos-cx']);

const without = (set: VlanSet, vlan: number): VlanSet => {
  const full = set.all || vlanSetCount(set) >= 4094;
  return full ? vlanSetAll() : vlanSetRemove(set, [{ from: vlan, to: vlan }]);
};

/** The switchport of a port: a member of a LAG has that of the LAG. */
export function switchportOf(model: DeviceModel, i: Interface): Interface | undefined {
  if (i.lag) return model.interfaces.find((x) => x.name === i.lag!.group) ?? i;
  // A Port-channel nobody wrote: what its members say.
  if (i.kind === 'lag' && !i.switchport)
    return model.interfaces.find((x) => x.lag?.group === i.name && x.switchport) ?? i;
  return i;
}

/** The VLANs of a port; undefined for a port that is not a switch port. */
export function layer2(model: DeviceModel, port: Interface): Layer2 | undefined {
  const i = switchportOf(model, port) ?? port;
  // The links a FortiGate makes by itself on its FortiSwitches: every VLAN is there.
  const sp =
    i.switchport ??
    (i.trunkRole === 'fortilink' || i.trunkRole === 'icl'
      ? { mode: 'trunk' as const, nativeVlan: 1, allowed: vlanSetAll() }
      : undefined);
  if (!sp || sp.mode === 'routed') return undefined;
  const dynamic = sp.mode.startsWith('dynamic');
  const voice = sp.voiceVlan;
  // A port that negotiates is an access port, unless someone wrote the VLANs of its trunk.
  const access =
    sp.mode === 'access' || (dynamic && (i.defaults?.includes('switchport.allowed') ?? false));
  if (access) {
    const untagged = sp.accessVlan ?? 1;
    const phones = voice !== undefined && voice !== untagged;
    return {
      untagged,
      tagged: phones ? vlanSetAdd(vlanSetNone(), [{ from: voice, to: voice }]) : vlanSetNone(),
      ...(phones ? { voice } : {}),
      others: [],
      dynamic,
    };
  }
  let tagged = sp.allowed ?? vlanSetAll();
  let untagged = sp.nativeVlan;
  let others: number[] = [];
  let blocked = false;
  if (sp.untagged) {
    // The native VLAN of a general port may be only for what comes in.
    const out = vlanSetIds(sp.untagged);
    if (
      untagged === undefined ||
      (!out.includes(untagged) && out.length > 0 && sp.mode === 'general')
    )
      untagged = out[0];
    others = out.filter((v) => v !== untagged);
    if (
      sp.mode === 'general' &&
      untagged !== undefined &&
      vlanSetHas(tagged, untagged) &&
      !out.includes(untagged)
    )
      untagged = undefined;
  } else if (untagged !== undefined && NATIVE_IN_LIST.has(model.os)) {
    blocked = !vlanSetHas(tagged, untagged);
  }
  if (untagged !== undefined) tagged = without(tagged, untagged);
  if (others.length > 0 && !tagged.all)
    tagged = vlanSetRemove(
      tagged,
      others.map((v) => ({ from: v, to: v })),
    );
  if (voice !== undefined && voice !== untagged && !vlanSetHas(tagged, voice))
    tagged = vlanSetAdd(tagged, [{ from: voice, to: voice }]);
  return {
    ...(untagged !== undefined ? { untagged } : {}),
    ...(blocked ? { blocked } : {}),
    tagged,
    ...(voice !== undefined && voice !== untagged ? { voice } : {}),
    others,
    dynamic,
  };
}

/** One VLAN for the computer, and at most the one of the phone in front of it. */
export function isAccess(model: DeviceModel, port: Interface, l2: Layer2): number | boolean {
  if (l2.untagged === undefined || l2.blocked || l2.others.length > 0 || l2.tagged.all)
    return false;
  const ids = vlanSetIds(l2.tagged, 2);
  if (ids.length === 0) return true;
  if (ids.length > 1 || port.kind === 'lag' || port.lag) return false;
  const vlan = ids[0]!;
  return l2.voice === vlan || !!model.vlans.find((v) => v.id === vlan)?.voice ? vlan : false;
}

/** "1000", "10g", "1000-full", "10000full", "auto 100" → Mb/s; negotiated: undefined. */
export function fixedSpeed(text: string | undefined): number | undefined {
  if (!text || /auto/i.test(text)) return undefined;
  const m = /(\d+(?:\.\d+)?)\s*(g)?/i.exec(text);
  if (!m) return undefined;
  const value = Number(m[1]) * (m[2] ? 1000 : 1);
  return value >= 10 ? value : undefined;
}
