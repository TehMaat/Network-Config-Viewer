// The devices of a client that the server reads over SSH (#108, #110): where they are, never how to
// get in. The server checks the same shape in packages/server/src/live/devices.ts.

import type { OsId } from './detect';
import type { DeviceModel } from './model/types';

export const LIVE_KINDS = [
  'cisco-ios',
  'cisco-nxos',
  'cisco-sb',
  'cisco-asa',
  'fortios',
  'fortiswitchos',
  'aos-cx',
  'arubaos-switch',
  'aruba-instant',
  'comware',
  'junos',
  'gaia',
  'pfsense',
  'opnsense',
  'edgeos',
  'edgeswitch',
  'unifi',
  'jetstream',
] as const;
export type LiveKind = (typeof LIVE_KINDS)[number];

export interface LiveDevice {
  id: string;
  name: string;
  /** A name or an address, without the port. */
  host: string;
  port: number;
  kind: LiveKind;
  /** The key of the host the user has confirmed: "SHA256:…", as "ssh" writes it. */
  hostKey?: string;
  /** Old devices speak only algorithms that are no longer safe: only where the user says so. */
  oldAlgorithms?: true;
}

export interface DeviceFile {
  format: 'ncv-devices';
  version: 1;
  updatedAt?: string;
  devices?: LiveDevice[];
}

export const EMPTY_DEVICES: DeviceFile = { format: 'ncv-devices', version: 1 };

export const deviceFile = (devices: readonly LiveDevice[]): DeviceFile =>
  devices.length > 0 ? { ...EMPTY_DEVICES, devices: [...devices] } : EMPTY_DEVICES;

/** How a device with this system is read, when the server knows how. */
export function liveKindOf(os: OsId | undefined): LiveKind | null {
  switch (os) {
    case 'ios':
    case 'ios-xe':
      return 'cisco-ios';
    case 'nx-os':
      return 'cisco-nxos';
    case 'cisco-sb':
      return 'cisco-sb';
    case 'asa':
      return 'cisco-asa';
    // A Sophos Firewall does not write its configuration in a terminal; a UniFi switch is read
    // with its gateway.
    case undefined:
    case 'sfos':
    case 'unifi-switch':
      return null;
    default:
      return os;
  }
}

const MANAGEMENT = /m(?:ana)?ge?mt|management/i;

/**
 * The address a device is probably managed at: its management port, a VLAN or a loopback that
 * says so, or the only address it has. Otherwise the first one, for the user to check.
 */
export function managementAddress(model: DeviceModel): string | null {
  const own = model.interfaces.filter((i) => !i.shutdown && i.ipv4.length > 0);
  const best =
    own.find((i) => MANAGEMENT.test(i.name)) ??
    own.find((i) => MANAGEMENT.test(`${i.description ?? ''} ${i.vrf ?? ''}`)) ??
    own.find((i) => /^loopback/i.test(i.name)) ??
    own[0];
  return best?.ipv4[0]?.ip ?? null;
}
