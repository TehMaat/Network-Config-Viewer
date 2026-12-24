// The devices already loaded that could be read over SSH (#108, #110), with the address written in
// their configuration.

import { hostKey, liveKindOf, managementAddress, type LiveDevice } from '@ncv/core';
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
    // The old USG has no state to read: it answers as an EdgeRouter (#110).
    if (kind === 'unifi' && /Security Gateway/.test(model?.model ?? '')) return [];
    if (!kind || !host || names.has(hostKey(hostname)) || hosts.has(host)) return [];
    return [{ id: crypto.randomUUID(), name: hostname, host, port: 22, kind }];
  });
}
