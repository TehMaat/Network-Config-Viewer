// The access points of a wireless controller: those of its configuration with what the shows say
// of them. Aruba Instant writes only their MAC addresses, the shows only their names (#85).

import type { AccessPoint, DeviceModel, WifiSsid } from '../model/types';
import { hostKey } from '../show/assign';
import type { AccessPointState, DeviceState } from '../show/types';

/** An access point, with its state when the shows see it. */
export interface AccessPointLive extends AccessPoint {
  live?: AccessPointState;
}

/** The names an access point can have in the prompt of its shows or in LLDP. */
export function accessPointNames(model: Pick<DeviceModel, 'wireless'>): string[] {
  if (model.wireless?.platform !== 'instant') return [];
  return model.wireless.accessPoints.flatMap((ap) => [ap.name, ...(ap.mac ? [ap.mac] : [])]);
}

/**
 * The access points of the configuration joined with those of "show aps", by name, by address or
 * by the MAC address in the ARP table; then those only the shows know, for a cluster that lets
 * new ones in. When one is left on each side, it is the same one. A MAC address that nothing
 * ties to a name is one of the others the shows see, and is not listed twice.
 */
export function accessPointsOf(
  model: Pick<DeviceModel, 'wireless'>,
  state: DeviceState | null | undefined,
): AccessPointLive[] {
  const written = model.wireless?.accessPoints ?? [];
  const seen = state?.accessPoints ?? [];
  if (seen.length === 0) return written;
  const left = new Set(seen);
  const macOf = (ip: string) => state?.arp.find((a) => a.ip === ip)?.mac;
  const join = (ap: AccessPoint, live: AccessPointState): AccessPointLive => {
    left.delete(live);
    const mac = ap.mac;
    return {
      ...ap,
      // Without a name in the configuration, the one of the shows.
      name: ap.name === mac ? live.name : ap.name,
      serial: ap.serial || (live.serial ?? ''),
      ip: live.ip,
      ...((ap.model ?? live.model) ? { model: ap.model ?? live.model } : {}),
      ...((ap.zone ?? live.zone) ? { zone: ap.zone ?? live.zone } : {}),
      live,
    };
  };
  const out: AccessPointLive[] = written.map((ap) => {
    const live =
      seen.find((s) => hostKey(s.name) === hostKey(ap.name) || s.name.toLowerCase() === ap.mac) ??
      seen.find((s) => (ap.ip && s.ip === ap.ip) || (ap.mac && macOf(s.ip) === ap.mac));
    return live && left.has(live) ? join(ap, live) : ap;
  });
  const alone = out.filter((ap) => !ap.live);
  if (alone.length === 1 && left.size === 1) {
    const [live] = left;
    out[out.indexOf(alone[0]!)] = join(alone[0]!, live!);
  }
  const listed =
    left.size > 0 ? out.filter((ap) => ap.live || ap.ip || ap.name !== ap.mac) : [...out];
  for (const live of left)
    listed.push({
      name: live.name,
      serial: live.serial ?? '',
      ip: live.ip,
      enabled: true,
      ...(macOf(live.ip) ? { mac: macOf(live.ip) } : {}),
      ...(live.model ? { model: live.model } : {}),
      ...(live.zone ? { zone: live.zone } : {}),
      src: [],
      live,
    });
  return listed;
}

/**
 * The SSIDs an access point sends: those without a zone, and those of its zone (#85); or the ones it
 * says itself (#120).
 */
export function ssidsOf(
  model: Pick<DeviceModel, 'wireless'>,
  ap: Pick<AccessPoint, 'zone' | 'ssids'>,
): WifiSsid[] {
  if (ap.ssids)
    return (model.wireless?.ssids ?? []).filter((s) => !s.disabled && ap.ssids!.includes(s.name));
  const zones = (ap.zone ?? '')
    .split(',')
    .map((z) => z.trim())
    .filter(Boolean);
  return (model.wireless?.ssids ?? []).filter(
    (s) => !s.disabled && (!s.zones || s.zones.some((z) => zones.includes(z))),
  );
}
