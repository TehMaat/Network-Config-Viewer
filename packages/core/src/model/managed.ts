// The devices managed by a FortiGate as devices of their own (#15, part 4): a FortiSwitch with
// its ports and VLANs from the configuration of the FortiGate, and its real state from the
// shows of the FortiGate. Its lines are lines of the configuration of the FortiGate.

import { vendorOf } from '../detect/types';
import { mergeStates } from '../show';
import { emptyState, type DeviceState, type ShowCommandId } from '../show/types';
import {
  emptyContext,
  isAdopting,
  type DeviceModel,
  type FeatureCode,
  type ManagedSwitch,
  type Vlan,
} from './types';

const SWITCH_OS = {
  fortinet: 'fortiswitchos',
  unifi: 'unifi-switch',
  omada: 'omada-switch',
  meraki: 'meraki-switch',
} as const;

/**
 * The model of a managed FortiSwitch, with the VLANs of its FortiGate; or of a switch adopted by
 * a UniFi application (#61) or an Omada controller (#116), or of a Meraki network (#118), with the
 * networks of the controller.
 */
export function managedSwitchModel(fortigate: DeviceModel, sw: ManagedSwitch): DeviceModel {
  const adopted = isAdopting(sw.platform);
  // Every VLAN of the FortiGate: the same colours on every switch of the FortiGate.
  const vlans = new Map<number, Vlan>([[1, { id: 1, name: '_default', implicit: true, src: [] }]]);
  for (const i of fortigate.interfaces) {
    if (adopted && sw.context && i.context !== sw.context) continue;
    // UniFi: the network without VLAN is VLAN 1.
    const id = i.vlanId ?? (adopted && i.kind === 'virtual' && i.ipv4.length > 0 ? 1 : undefined);
    if (id === undefined) continue;
    if (!vlans.has(id) || (adopted && id === 1 && vlans.get(1)?.implicit)) {
      vlans.set(id, { id, name: i.name, src: i.src });
    }
  }
  const os = SWITCH_OS[sw.platform ?? 'fortinet'];
  const context = emptyContext('default');
  if (sw.layer3) {
    context.routing.statics = sw.layer3.statics;
    if (sw.layer3.ospf) context.routing.ospf = [sw.layer3.ospf];
    for (const i of sw.layer3.interfaces) {
      // A VLAN only the switch routes.
      if (i.vlanId !== undefined && !vlans.has(i.vlanId))
        vlans.set(i.vlanId, { id: i.vlanId, name: i.description ?? i.name, src: i.src });
    }
  }
  const features = new Set<FeatureCode>();
  if (sw.ports.some((p) => p.poe && p.poe.mode !== 'never')) features.add('poe');
  if (sw.ports.some((p) => p.kind === 'lag')) features.add('lag');
  if (sw.ports.some((p) => p.trunkRole === 'icl')) features.add('mclag');
  if (sw.layer3?.interfaces.length) features.add('svi');
  if (sw.layer3?.statics.length) features.add('static-routes');
  if (sw.layer3?.ospf) features.add('ospf');
  if (sw.layer3?.interfaces.some((i) => i.virtualIps)) features.add('fhrp');
  return {
    vendor: vendorOf(os),
    os,
    ...(sw.model ? { model: sw.model } : {}),
    ...(sw.version ? { version: sw.version } : {}),
    hostname: sw.name,
    ...(sw.ip ? { management: { ip: sw.ip } } : {}),
    stack: (sw.members ?? [sw]).map(({ model, src }, n) => ({
      member: n + 1,
      ...(model ? { model } : {}),
      src,
    })),
    interfaces: [...sw.ports, ...(sw.layer3?.interfaces ?? [])],
    vlans: [...vlans.values()].sort((a, b) => a.id - b.id),
    contexts: [context],
    // LLDP runs on the FortiSwitches by default.
    discovery: { lldp: true, cdp: false, src: [] },
    features: [...features].sort(),
    references: [],
    coverage: { total: 0, understood: 0, ignored: 0, unknown: 0, sections: [], unknownLines: [] },
    warnings: [],
  };
}

/** The commands of a FortiGate that speak of its FortiSwitches. */
const SWITCH_COMMANDS = new Set<ShowCommandId>([
  'diagnose switch-controller switch-info mac-table',
  'diagnose switch-controller switch-info lldp',
  'diagnose switch-controller switch-info poe',
  'execute switch-controller get-conn-status',
  // UniFi (#114).
  'GET stat/device',
  'GET stat/sta',
  // Omada (#116).
  'GET devices',
  'GET switches/ports/overview',
  'GET lldp-neighbors',
  'GET clients',
  // Meraki (#118).
  'GET devices/availabilities',
  'GET devices/switch/ports/statuses',
  'GET networks/clients',
]);

/**
 * The state of a managed FortiSwitch, from the shows of its FortiGate (MACs, LLDP, PoE and
 * status) and from the shows taken on the switch itself (#41), when there are some.
 */
export function managedSwitchState(
  state: DeviceState | null | undefined,
  sw: ManagedSwitch,
  own?: DeviceState | null,
): DeviceState | null {
  const macs = state?.switchMacs.filter((m) => m.switch === sw.serial) ?? [];
  const neighbors = state?.switchNeighbors.filter((n) => n.switch === sw.serial) ?? [];
  const poe = state?.switchPoe.filter((p) => p.switch === sw.serial) ?? [];
  const ports = state?.switchPorts.filter((p) => p.switch === sw.serial) ?? [];
  const status = state?.managedSwitches.find((s) => s.serial === sw.serial);
  let out: DeviceState | null = null;
  const some = [macs, neighbors, poe, ports].some((list) => list.length > 0);
  if (state && (some || status)) {
    out = emptyState();
    out.serials = [sw.serial];
    if (status?.version) out.version = status.version;
    out.macs = macs.map(({ switch: _switch, ...m }) => m);
    out.neighbors = neighbors.map(({ switch: _switch, ...n }) => n);
    out.poe = poe.map(({ switch: _switch, ...p }) => p);
    out.ports = ports.map(({ switch: _switch, ...p }) => p);
    // The addresses of its clients: the application knows them, the switch does not (#114).
    if (isAdopting(sw.platform)) {
      const own = new Set(macs.map((m) => m.mac));
      out.arp = state.arp.filter((a) => a.mac !== undefined && own.has(a.mac));
    }
    if (status) out.managedSwitches = [status];
    out.commands = state.commands.filter((c) => SWITCH_COMMANDS.has(c.id));
  }
  // The shows of the switch first: what the switch says of itself is closer to the truth. The
  // items keep the file they come from.
  if (own) {
    const parts = [{ file: '', state: own }, ...(out ? [{ file: '', state: out }] : [])];
    out = mergeStates(parts);
  }
  if (!out) return null;
  out.managed = true;
  out.hostname = sw.name;
  if (!out.serials.includes(sw.serial)) out.serials.unshift(sw.serial);
  return out;
}

/** A copy without the lines: they are lines of another file than the one of the device. */
function unsourced<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (key, v: unknown) => (key === 'src' ? [] : v))) as T;
}

/**
 * The model of a managed FortiSwitch with what only its own configuration says (#41): version,
 * management address, place, its own interfaces and routes, the VLANs the FortiGate does not
 * name. The ports stay the ones of the FortiGate, which manages the switch; the values taken
 * from the switch have no lines, because the file of the device is the one of the FortiGate.
 */
export function withOwnConfig(managed: DeviceModel, own: DeviceModel): DeviceModel {
  const names = new Set(managed.interfaces.map((i) => i.name));
  const vlans = new Map(managed.vlans.map((v) => [v.id, v]));
  for (const v of own.vlans) if (!vlans.has(v.id)) vlans.set(v.id, unsourced(v));
  const statics = own.contexts[0]?.routing.statics ?? [];
  const context = managed.contexts[0] ?? emptyContext('default');
  return {
    ...managed,
    ...(own.version ? { version: own.version } : {}),
    ...(own.management ? { management: unsourced(own.management) } : {}),
    ...(own.location ? { location: unsourced(own.location) } : {}),
    ...(own.discovery ? { discovery: unsourced(own.discovery) } : {}),
    interfaces: [
      ...managed.interfaces,
      ...unsourced(own.interfaces.filter((i) => !names.has(i.name))),
    ],
    vlans: [...vlans.values()].sort((a, b) => a.id - b.id),
    contexts: [
      {
        ...context,
        routing: {
          ...context.routing,
          statics: [...context.routing.statics, ...unsourced(statics)],
        },
      },
      ...managed.contexts.slice(1),
    ],
  };
}
