// The devices managed by a FortiGate in the infrastructure (#15, part 4): every FortiSwitch is a
// device of the client, linked to its FortiGate through FortiLink; the two switches of an MCLAG
// pair are linked by their inter-chassis trunk; the FortiAPs are a group under the FortiGate.
// The switches and the access points of a UniFi application (#61) or an Omada controller (#116) are linked by the uplink the
// application saw last: a cable from the port of the device above, even without LLDP. The access
// points of an Aruba Instant cluster (#85) are a group under their virtual controller, and the
// switches that see them are cabled to the group.

import { managedSwitchModel, managedSwitchState, withOwnConfig } from '../model/managed';
import { mergeStates } from '../show';
import { accessPointsOf } from '../query/wireless';
import { hostKey } from '../show/assign';
import { isAdopting, type Uplink } from '../model/types';
import type { DeviceState } from '../show/types';
import type { DeviceInfo } from './devices';
import { configEvidence, type NewLink } from './links';
import type { CorrelationInput, ExternalNode, LinkEvidence } from './types';

/**
 * The devices given, and the FortiSwitches managed by the FortiGates among them. The own
 * configuration of a managed FortiSwitch, when it was loaded too (#41), joins the switch of the
 * FortiGate: found by serial number in its shows, or else by hostname. The FortiGate stays the
 * main source; the switch adds what only it says and its shows.
 */
export function withManagedSwitches(inputs: readonly CorrelationInput[]): CorrelationInput[] {
  const owns = inputs.filter((i) => i.model.os === 'fortiswitchos' && !i.managedBy);
  const joined = new Set<CorrelationInput>();
  const ownOf = (serial: string, name: string) => {
    const free = owns.filter((o) => !joined.has(o));
    const own =
      free.find((o) => o.state?.serials.includes(serial)) ??
      free.find((o) => hostKey(o.hostname) === hostKey(name));
    if (own) joined.add(own);
    return own;
  };
  const managed: CorrelationInput[] = [];
  for (const input of inputs) {
    for (const sw of input.model.managedSwitches ?? []) {
      const own = ownOf(sw.serial, sw.name);
      const model = managedSwitchModel(input.model, sw);
      managed.push({
        hostname: sw.name,
        file: input.file,
        model: own ? withOwnConfig(model, own.model) : model,
        state: managedSwitchState(
          input.state,
          sw,
          switchShows(own?.state, input.switchStates?.[sw.serial]),
        ),
        managedBy: input.hostname,
        serial: sw.serial,
        ...(own ? { own: { file: own.file, model: own.model } } : {}),
      });
    }
  }
  return [...inputs.filter((i) => !joined.has(i)), ...managed];
}

/** The shows taken on a managed switch: with its own configuration, or given by serial number. */
function switchShows(...states: (DeviceState | null | undefined)[]): DeviceState | undefined {
  const parts = states.flatMap((state) => (state ? [{ file: '', state }] : []));
  return parts.length > 1 ? mergeStates(parts) : parts[0]?.state;
}

/** Id of the group of the FortiAPs of a FortiGate, or of the access points of a cluster. */
export const apGroupId = (device: string) => `aps:${device}`;

/** The access points on the cables of their switches: of a cluster (#85), or of a site (#120). */
export const hasPointsOnCables = ({ model }: Pick<DeviceInfo, 'model'>): boolean =>
  model.wireless?.platform === 'instant' || model.wireless?.platform === 'aruba-central';

/** The node those cables end on: the group of the cluster, or the site, which is the group. */
export const pointsNode = (d: Pick<DeviceInfo, 'key' | 'model'>): string =>
  d.model.wireless?.platform === 'aruba-central' ? d.key : apGroupId(d.key);

export interface ManagedResult {
  links: NewLink[];
  externals: ExternalNode[];
  /** Nodes linked as by a cable: a switch is in the site of its FortiGate. */
  pairs: [string, string][];
}

export function findManaged(
  devices: readonly DeviceInfo[],
  byKey: ReadonlyMap<string, DeviceInfo>,
): ManagedResult {
  const links: NewLink[] = [];
  const externals: ExternalNode[] = [];
  const pairs: [string, string][] = [];
  const showEvidence = (fgt: DeviceInfo, item: { file?: string; src: LinkEvidence['src'] }) =>
    item.file ? [{ device: fgt.key, file: item.file, src: item.src }] : [];

  // FortiLink: every managed switch to its FortiGate, verified when the FortiGate sees it up.
  const managed = devices.filter((d) => d.input.managedBy);
  for (const d of managed) {
    const fgt = byKey.get(hostKey(d.input.managedBy!));
    const sw = fgt?.model.managedSwitches?.find((s) => s.serial === d.input.serial);
    if (!fgt || !sw) continue;
    // The uplinks of the adopted switches are cables, with the others (cables.ts).
    if (isAdopting(sw.platform)) continue;
    const uplink = sw.ports.find((p) => p.trunkRole === 'fortilink');
    const status = fgt.state?.managedSwitches.find((s) => s.serial === sw.serial);
    links.push({
      kind: 'fortilink',
      a: {
        node: fgt.key,
        ...(sw.fortilink
          ? { interface: sw.fortilink, context: fgt.contextOf(fgt.iface(sw.fortilink)) }
          : {}),
      },
      b: { node: d.key, ...(uplink ? { interface: uplink.name } : {}) },
      sources: [
        {
          kind: 'fortilink',
          device: fgt.key,
          text: sw.serial,
          evidence: configEvidence(fgt.key, sw.src),
        },
        ...(status?.status === 'up'
          ? [
              {
                kind: 'fortilink-state' as const,
                device: fgt.key,
                text: status.statusText,
                evidence: showEvidence(fgt, status),
              },
            ]
          : []),
      ],
      ...(status
        ? {
            state: {
              b: {
                status: status.status,
                text: status.statusText,
                evidence: showEvidence(fgt, status),
              },
            },
          }
        : {}),
    });
    pairs.push([fgt.key, d.key]);
  }

  // MCLAG: the two switches of a FortiGate with an inter-chassis trunk, one LAG between them.
  const byFortigate = new Map<string, DeviceInfo[]>();
  for (const d of managed) {
    const key = hostKey(d.input.managedBy!);
    byFortigate.set(key, [...(byFortigate.get(key) ?? []), d]);
  }
  for (const [fgtKey, switches] of byFortigate) {
    const pair = switches.filter((d) => d.model.interfaces.some((i) => i.trunkRole === 'icl'));
    if (pair.length !== 2) continue;
    const [x, y] = pair as [DeviceInfo, DeviceInfo];
    const iclX = x.model.interfaces.find((i) => i.trunkRole === 'icl')!;
    const iclY = y.model.interfaces.find((i) => i.trunkRole === 'icl')!;
    const mx = iclX.members ?? [];
    const my = iclY.members ?? [];
    // The same id as a LAG found from the descriptions of its ports: one link, two sources.
    links.push({
      kind: 'lag',
      a: { node: x.key, context: x.contextOf(iclX), interface: iclX.name },
      b: { node: y.key, context: y.contextOf(iclY), interface: iclY.name },
      sources: [
        {
          kind: 'mclag',
          device: fgtKey,
          text: iclX.name,
          evidence: [...configEvidence(fgtKey, iclX.src), ...configEvidence(fgtKey, iclY.src)],
        },
      ],
      // The ports of the trunk in their order: the first with the first.
      cables: mx.map((port, i) => ({ a: port, ...(my[i] ? { b: my[i] } : {}), verified: false })),
    });
  }

  // Adopted access points: each on the port of its switch, or else under its gateway.
  for (const gw of devices) {
    const platform = gw.model.wireless?.platform;
    if (!gw.model.wireless || !isAdopting(platform)) continue;
    const kind = `${platform}-ap` as const;
    for (const ap of gw.model.wireless.accessPoints) {
      const id = accessPointId(gw.key, ap.mac ?? ap.serial);
      externals.push({
        id,
        kind: 'access-point',
        label: ap.name,
        ...(ap.model ? { detail: ap.model } : {}),
      });
      const link = adoptedUplink(gw, devices, ap.uplink, { node: id, name: ap.name });
      if (link) links.push(link);
      else
        links.push({
          kind,
          a: { node: gw.key },
          b: { node: id },
          sources: [
            {
              kind,
              device: gw.key,
              text: ap.name,
              evidence: configEvidence(gw.key, ap.src),
            },
          ],
        });
      pairs.push([link?.a.node ?? gw.key, id]);
    }
  }

  // FortiAPs: one group under their FortiGate; the same for the access points of a cluster.
  for (const fgt of devices) {
    if (isAdopting(fgt.model.wireless?.platform)) continue;
    if (pointsNode(fgt) === fgt.key) continue;
    const instant = fgt.model.wireless?.platform === 'instant';
    const aps = accessPointsOf(fgt.model, fgt.state);
    if (aps.length === 0) continue;
    const id = apGroupId(fgt.key);
    const kind = instant ? 'instant-ap' : 'capwap';
    externals.push({
      id,
      kind: 'ap-group',
      label: `${instant ? 'Aruba AP' : 'FortiAP'} (${aps.length})`,
      detail: aps.map((ap) => ap.name).join(', '),
    });
    links.push({
      kind,
      a: { node: fgt.key },
      b: { node: id },
      sources: [
        {
          kind,
          device: fgt.key,
          text: String(aps.length),
          evidence: aps.flatMap((ap) => [
            ...(ap.src.length > 0 ? configEvidence(fgt.key, ap.src) : []),
            ...(ap.live ? showEvidence(fgt, ap.live) : []),
          ]),
        },
      ],
    });
    pairs.push([fgt.key, id]);
  }
  return { links, externals, pairs };
}

/** Id of the node of an adopted access point. */
export const accessPointId = (gateway: string, mac: string) => `ap:${gateway}:${mac}`;

/** The device of a controller with a MAC address: its gateway or one of its switches. */
export function adoptedDevice(
  gw: DeviceInfo,
  devices: readonly DeviceInfo[],
  mac: string,
): DeviceInfo | undefined {
  const wanted = mac.toLowerCase();
  if (gw.model.mac === wanted) return gw;
  const sw = gw.model.managedSwitches?.find((s) => s.mac === wanted);
  return sw
    ? devices.find(
        (d) => d.input.serial === sw.serial && hostKey(d.input.managedBy ?? '') === gw.key,
      )
    : undefined;
}

/**
 * The cable of an adopted access point to the device above it, from the uplink its controller
 * saw last: the gateway or a switch of the same controller, found by MAC address.
 */
function adoptedUplink(
  gw: DeviceInfo,
  devices: readonly DeviceInfo[],
  uplink: Uplink | undefined,
  below: { node: string; name: string },
): NewLink | null {
  if (!uplink) return null;
  const above = adoptedDevice(gw, devices, uplink.mac);
  if (!above) return null;
  return {
    kind: 'cable',
    a: {
      node: above.key,
      ...(uplink.port
        ? { interface: uplink.port, context: above.contextOf(above.iface(uplink.port)) }
        : {}),
    },
    b: { node: below.node, ...(uplink.localPort ? { interface: uplink.localPort } : {}) },
    sources: [
      {
        kind: 'controller',
        device: gw.key,
        text: below.name,
        evidence: configEvidence(gw.key, uplink.src),
      },
    ],
  };
}
