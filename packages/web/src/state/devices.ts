import {
  accessPointNames,
  assignShows,
  hostKey,
  mergeStates,
  parseManagedSwitchId,
  withManagedCandidates,
  type AssignReason,
  type DeviceState,
} from '@ncv/core';
import { contentStore } from './content';
import { effectiveDetection } from './effective';
import type { FileEntry, TextEntry } from './files';

export interface LinkedShow {
  entry: TextEntry;
  reason: AssignReason;
}

/** The device of a file of shows: a configuration, or a FortiSwitch managed by it (#41). */
export interface ShowDevice {
  device: TextEntry;
  reason: AssignReason;
  /** A FortiSwitch managed by the FortiGate of `device`, without a configuration of its own. */
  switch?: { serial: string; name: string };
}

export interface ShowLinks {
  /**
   * Files of shows of every device, by the id of its config file; for a managed FortiSwitch
   * without a configuration of its own, by "<file of the FortiGate>#<serial>" (#41).
   */
  showsOf: Map<string, LinkedShow[]>;
  /** The device of every file of shows. */
  deviceOf: Map<string, ShowDevice>;
}

/**
 * Which files of shows belong to which configuration: by hostname, serial number or file
 * name, or by the hostname corrected by hand on the file of shows. With several versions of
 * a device, only the current one (in `current`) gets the shows.
 */
export function linkShows(files: readonly FileEntry[], current?: ReadonlySet<string>): ShowLinks {
  const texts = files.filter((f): f is TextEntry => f.type === 'text');
  const devices = texts.flatMap((entry) => {
    if (current && !current.has(entry.id) && isVersioned(entry, texts, current)) return [];
    const content = contentStore.get(entry.id);
    const model = content?.model;
    if (!model) return [];
    const hostname =
      effectiveDetection(entry.detection, entry.overrides).hostname.value ?? model.hostname;
    return hostname
      ? [
          {
            id: entry.id,
            hostname,
            ...(model.managedSwitches ? { managedSwitches: model.managedSwitches } : {}),
            aliases: accessPointNames(model),
          },
        ]
      : [];
  });
  // Of the readings of a device (#108), only the last one says how it is now.
  const lastRead = new Map<string, TextEntry>();
  for (const entry of texts) {
    const { device, addedAt } = entry.archived ?? {};
    if (!device || !addedAt) continue;
    const last = lastRead.get(device);
    if (!last || last.archived!.addedAt <= addedAt) lastRead.set(device, entry);
  }
  const isLast = (entry: TextEntry) => lastRead.get(entry.archived!.device!) === entry;
  // Those read first: what is in two files is taken from the first one.
  const candidates = [
    ...texts.filter((entry) => entry.archived?.device && isLast(entry)),
    ...texts.filter((entry) => !entry.archived?.device),
  ];
  const shows = candidates.flatMap((entry) => {
    const show = contentStore.get(entry.id)?.show;
    if (!show) return [];
    const hostname = show.hostname ?? entry.detection.hostname?.value;
    return [
      {
        id: entry.id,
        ...(entry.overrides.hostname?.trim() ? { manualHostname: entry.overrides.hostname } : {}),
        ...(hostname ? { hostname } : {}),
        serials: show.state.serials,
        fileName: entry.name,
      },
    ];
  });
  // The shows taken on a FortiSwitch managed by a FortiGate go with the switch (#41).
  const assigned = assignShows(withManagedCandidates(devices), shows);
  const byId = new Map(texts.map((t) => [t.id, t]));
  const links: ShowLinks = { showsOf: new Map(), deviceOf: new Map() };
  for (const [showId, a] of assigned) {
    const show = byId.get(showId);
    const managed = byId.has(a.device) ? null : parseManagedSwitchId(a.device);
    const device = byId.get(managed?.file ?? a.device);
    if (!show || !device) continue;
    const sw = managed
      ? contentStore
          .get(device.id)
          ?.model?.managedSwitches?.find((x) => x.serial === managed.serial)
      : undefined;
    links.deviceOf.set(showId, {
      device,
      reason: a.reason,
      ...(sw ? { switch: { serial: sw.serial, name: sw.name } } : {}),
    });
    links.showsOf.set(a.device, [
      ...(links.showsOf.get(a.device) ?? []),
      { entry: show, reason: a.reason },
    ]);
  }
  return links;
}

/** The real state of a device: its files of shows put together. */
export function deviceState(shows: readonly LinkedShow[] | undefined): DeviceState | null {
  if (!shows || shows.length === 0) return null;
  const parts = shows.flatMap(({ entry }) => {
    const state = contentStore.get(entry.id)?.show?.state;
    return state ? [{ file: entry.id, state }] : [];
  });
  return parts.length > 0 ? mergeStates(parts) : null;
}

/** A configuration with the same hostname as a current one: a previous version. */
function isVersioned(
  entry: TextEntry,
  texts: readonly TextEntry[],
  current: ReadonlySet<string>,
): boolean {
  const name = effectiveDetection(entry.detection, entry.overrides).hostname.value;
  if (!name) return false;
  const key = hostKey(name);
  return texts.some((t) => {
    if (!current.has(t.id)) return false;
    const other = effectiveDetection(t.detection, t.overrides).hostname.value;
    return other !== undefined && hostKey(other) === key;
  });
}
