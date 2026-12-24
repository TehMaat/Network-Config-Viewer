// The devices of a client that the server reads over SSH (#108, #110) or with their API (#112, #114):
// where they are, never how to get in. The server checks the same shape in packages/server/src/live/devices.ts.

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
  'fortigate-api',
  'fortimanager',
  'unifi-api',
  'unifi-cloud',
] as const;
export type LiveKind = (typeof LIVE_KINDS)[number];

export interface LiveDevice {
  id: string;
  name: string;
  /** A name or an address, without the port. */
  host: string;
  port: number;
  kind: LiveKind;
  /**
   * The key of the host the user has confirmed: "SHA256:…", as "ssh" writes it, or the
   * fingerprint of the certificate of an API.
   */
  hostKey?: string;
  /** Old devices speak only algorithms that are no longer safe: only where the user says so. */
  oldAlgorithms?: true;
  /** FortiManager: the ADOM to read, "root" when it is not written. */
  adom?: string;
  /** FortiManager: not the configurations of the FortiGates it manages. */
  withoutDevices?: true;
  /** The cloud of UniFi (#114): the console to read, by its name or its ID. */
  console?: string;
  /** UniFi: the site to read, all of them when it is not written. */
  site?: string;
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

const API_KINDS = ['fortigate-api', 'fortimanager', 'unifi-api', 'unifi-cloud'] as const;
/** Read with their API over HTTPS (#112), with a token. */
export const isApiKind = (kind: LiveKind): kind is (typeof API_KINDS)[number] =>
  (API_KINDS as readonly LiveKind[]).includes(kind);
/** Only a token or a key gets in, never a user with a password. */
export const isTokenOnly = (kind: LiveKind): boolean =>
  kind === 'fortigate-api' || kind === 'unifi-cloud';
/** Where the consoles of UniFi are reached from everywhere (#114): always the same place. */
export const UNIFI_CLOUD_HOST = 'api.ui.com';
/** The host has nothing to confirm: its certificate is checked as a browser does. */
export const isKnownHost = (device: Pick<LiveDevice, 'kind' | 'hostKey'>): boolean =>
  device.kind === 'unifi-cloud' || device.hostKey !== undefined;
/** The port a device of this kind answers on, when nobody changed it. */
export const livePort = (kind: LiveKind): number => (isApiKind(kind) ? 443 : 22);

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
    // The API has the configuration and the state, SSH only the state of the gateway (#114).
    case 'unifi':
      return 'unifi-api';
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
