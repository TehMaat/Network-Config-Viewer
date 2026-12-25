// The infrastructure of the files on the page (#15): the current configuration of every device,
// with the real state of its shows, put together by the correlation of the core.

import {
  correlate,
  hostKey,
  managedSwitchId,
  type CorrelationInput,
  type DeviceState,
  type Infrastructure,
  type Link,
  type MapEdits,
  type Problem,
  type Severity,
} from '@ncv/core';
import { contentStore } from './content';
import { deviceState, type ShowLinks } from './devices';
import { effectiveDetection } from './effective';
import type { DeviceGroup } from './groups';

/** Selection of the map in the list of the files. */
export const MAP_ID = '#map';
/** Selection of the VPN of the client in the list of the files (#15, part 2). */
export const VPN_ID = '#vpn';
/** Selection of the racks of the client (#31). */
export const RACK_ID = '#rack';
/** Id of the survey of the sockets, for the phone (#127). */
export const SURVEY_ID = '#survey';

/** The page of a site of the client (#56), by the id of the site. */
export const siteViewId = (site: string) => `#site:${site}`;

export function parseSiteViewId(id: string | null): string | null {
  return id?.startsWith('#site:') ? id.slice('#site:'.length) : null;
}

/**
 * The page of a FortiSwitch managed by a FortiGate (#15, part 4): the file of the FortiGate and
 * the serial number of the switch.
 */
export const managedViewId = (file: string, serial: string) => `#managed:${serial}:${file}`;

export function parseManagedViewId(id: string | null): { file: string; serial: string } | null {
  const m = id ? /^#managed:([^:]+):(.+)$/.exec(id) : null;
  return m ? { serial: m[1]!, file: m[2]! } : null;
}

/** What opens the views of a device of the map: its file, or the page of a managed switch. */
export const deviceViewId = (device: { file: string; managedBy?: string; serial?: string }) =>
  device.managedBy && device.serial ? managedViewId(device.file, device.serial) : device.file;

/** A link or a node chosen on the map. */
export interface MapSelection {
  kind: 'link' | 'node';
  id: string;
}

/** The devices and the links of a way of a flow across the sites (#30), lit on the map. */
export interface MapTrace {
  kind: 'path';
  devices: string[];
  links: string[];
}

/** What the map shows when it opens from elsewhere: a link, a node or the way of a flow. */
export type MapFocus = MapSelection | MapTrace;

export const EMPTY_INFRASTRUCTURE: Infrastructure = {
  devices: [],
  pairs: [],
  sites: [],
  externals: [],
  links: [],
  problems: [],
  advpn: { hubs: [], spokes: [], pairs: [] },
  discarded: [],
};

/** The devices of the page put together, with the changes made by hand to the map (#15). */
export function buildInfrastructure(
  groups: readonly DeviceGroup[],
  links: ShowLinks,
  edits?: MapEdits,
): Infrastructure {
  const inputs = correlationInputs(groups, links);
  return inputs.length > 0 ? correlate(inputs, edits) : EMPTY_INFRASTRUCTURE;
}

/**
 * The current configuration of every device with its shows; a FortiGate also with the shows
 * taken on its FortiSwitches that have no configuration of their own (#41).
 */
export function correlationInputs(
  groups: readonly DeviceGroup[],
  links: ShowLinks,
): CorrelationInput[] {
  const inputs: CorrelationInput[] = [];
  for (const group of groups) {
    const entry = group.current;
    // A system without a reader is on the map with its name only (#64).
    const content = contentStore.get(entry.id);
    const model = content?.model;
    if (!model) continue;
    const hostname =
      effectiveDetection(entry.detection, entry.overrides).hostname.value ??
      model.hostname ??
      group.hostname;
    const switchStates: Record<string, DeviceState> = {};
    for (const sw of model.managedSwitches ?? []) {
      const state = deviceState(links.showsOf.get(managedSwitchId(entry.id, sw.serial)));
      if (state) switchStates[sw.serial] = state;
    }
    inputs.push({
      hostname,
      file: entry.id,
      model,
      state: deviceState(links.showsOf.get(entry.id)),
      ...(Object.keys(switchStates).length > 0 ? { switchStates } : {}),
    });
  }
  return inputs;
}

/** The other side of the links of a device, for its views: ports, tunnels, BGP sessions. */
export interface Peer {
  link: Link;
  /** The side of this device. */
  here: Link['a'];
  /** The other side. */
  there: Link['a'];
  /** Hostname or label of the other side. */
  name: string;
  /** Configuration file of the other device, when it is a device of the client. */
  file?: string;
}

export function peersOf(infra: Infrastructure, hostname: string | undefined): Peer[] {
  if (!hostname) return [];
  const key = hostKey(hostname);
  const out: Peer[] = [];
  for (const link of infra.links) {
    for (const [here, there] of [
      [link.a, link.b],
      [link.b, link.a],
    ] as const) {
      if (here.node !== key) continue;
      const device = infra.devices.find((d) => d.key === there.node);
      const external = infra.externals.find((e) => e.id === there.node);
      out.push({
        link,
        here,
        there,
        name: device?.hostname ?? external?.label ?? there.node,
        ...(device ? { file: device.file } : {}),
      });
    }
  }
  return out;
}

/** The problems a device is part of, from the consistency checks. */
export function problemsOf(infra: Infrastructure, key: string | undefined): Problem[] {
  return key ? infra.problems.filter((p) => p.devices.includes(key)) : [];
}

const RANK: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

/** The most serious severity of some problems, or null when there are none. */
export function worstSeverity(problems: readonly Problem[]): Severity | null {
  let worst: Severity | null = null;
  for (const p of problems) if (!worst || RANK[p.severity] < RANK[worst]) worst = p.severity;
  return worst;
}

/** How many problems of each severity. */
export function severityCounts(problems: readonly Problem[]): Record<Severity, number> {
  const counts = { error: 0, warning: 0, info: 0 };
  for (const p of problems) counts[p.severity]++;
  return counts;
}
