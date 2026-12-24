// The devices already loaded that could be read over SSH (#108, #110) or with their API (#114), with
// the address written in their configuration.

import {
  hostKey,
  isCloudKind,
  liveKindOf,
  livePort,
  managementAddress,
  type LiveDevice,
} from '@ncv/core';
import { contentStore } from '../state/content';
import { effectiveDetection } from '../state/effective';
import type { DeviceGroup } from '../state/groups';

export function suggestedDevices(
  groups: readonly DeviceGroup[],
  known: readonly LiveDevice[],
): LiveDevice[] {
  const names = new Set(known.map((d) => hostKey(d.name)));
  const hosts = new Set(known.map((d) => d.host));
  return groups.flatMap(({ hostname, current }) => {
    const os = effectiveDetection(current.detection, current.overrides).os.value;
    const kind = liveKindOf(os || undefined);
    const model = contentStore.get(current.id)?.model;
    const host = model && managementAddress(model);
    // These have the application on another server: their address is not the one to ask (#114).
    if (kind === 'unifi-api' && /Security Gateway|Next-Gen/.test(model?.model ?? '')) return [];
    // The gateway is not its controller, which can be anywhere (#116), nor its cloud (#118).
    if (kind === 'omada-api' || (kind && isCloudKind(kind))) return [];
    if (!kind || !host || names.has(hostKey(hostname)) || hosts.has(host)) return [];
    return [{ id: crypto.randomUUID(), name: hostname, host, port: livePort(kind), kind }];
  });
}
