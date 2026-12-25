// The devices of a client that the server reads over SSH (#108, #110) or with their API (#112, #114,
// #116, #118, #120): where they are, never how to get in. The server checks the same shape in
// packages/server/src/live/devices.ts.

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
  'omada-api',
  'omada-cloud',
  'meraki',
  'aruba-central',
  // Not a device: what is in the racks (#129).
  'netbox',
] as const;
export type LiveKind = (typeof LIVE_KINDS)[number];
/** NetBox is read from the racks, and is not among the devices. */
export const isDeviceKind = (kind: LiveKind): boolean => kind !== 'netbox';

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
  /**
   * The cloud of UniFi (#114): the console to read, by its name or its ID; the one of Omada (#116):
   * the ID of the controller; Meraki (#118): the organization, by its name or its ID; NetBox
   * (#129): the tenant, by its name.
   */
  console?: string;
  /**
   * UniFi, Omada, Aruba Central and NetBox: the site to read; Meraki: the network. All of them
   * when it is not written.
   */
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

const API_KINDS = [
  'fortigate-api',
  'fortimanager',
  'unifi-api',
  'unifi-cloud',
  'omada-api',
  'omada-cloud',
  'meraki',
  'aruba-central',
  'netbox',
] as const;
/** Read with their API over HTTPS (#112), with a token. */
export const isApiKind = (kind: LiveKind): kind is (typeof API_KINDS)[number] =>
  (API_KINDS as readonly LiveKind[]).includes(kind);
/** Only a token or a key gets in, never a user with a password. */
export const isTokenOnly = (kind: LiveKind): boolean =>
  kind === 'fortigate-api' || kind === 'unifi-cloud' || kind === 'meraki' || kind === 'netbox';
/** Omada (#116): an application of the controller, with an ID and a secret of its own. */
export const isOmadaKind = (kind: LiveKind): boolean =>
  kind === 'omada-api' || kind === 'omada-cloud';
/** An application with an ID and a secret: of Omada, or of HPE GreenLake for Aruba Central (#120). */
export const isApplicationKind = (kind: LiveKind): boolean =>
  isOmadaKind(kind) || kind === 'aruba-central';
/** What gets in is of that device alone, never the user and the password typed for all. */
export const hasOwnLogin = (kind: LiveKind): boolean =>
  isTokenOnly(kind) || isApplicationKind(kind);
/** The ID of an Omada controller: the same rule of the server, which checks it again. */
export const OMADA_ID = /^[\w-]{8,64}$/;
/** Where the consoles of UniFi are reached from everywhere (#114): always the same place. */
export const UNIFI_CLOUD_HOST = 'api.ui.com';
/** The cloud of Omada (#116): the controller is in one of its regions. */
export const OMADA_CLOUD_HOSTS = [
  'euw1-omada-northbound.tplinkcloud.com',
  'use1-omada-northbound.tplinkcloud.com',
  'aps1-omada-northbound.tplinkcloud.com',
] as const;
/** The Dashboard API of Meraki (#118): one address for each of its clouds. */
export const MERAKI_HOSTS = [
  'api.meraki.com',
  'api.meraki.ca',
  'api.meraki.in',
  'api.meraki.cn',
  'api.gov-meraki.com',
] as const;
/** Aruba Central (#120): one address for each of its regions. */
export const CENTRAL_HOSTS = [
  'de1.api.central.arubanetworks.com',
  'de2.api.central.arubanetworks.com',
  'de3.api.central.arubanetworks.com',
  'gb1.api.central.arubanetworks.com',
  'us1.api.central.arubanetworks.com',
  'us2.api.central.arubanetworks.com',
  'us4.api.central.arubanetworks.com',
  'us5.api.central.arubanetworks.com',
  'us6.api.central.arubanetworks.com',
  'ca1.api.central.arubanetworks.com',
  'in1.api.central.arubanetworks.com',
  'jp1.api.central.arubanetworks.com',
  'au1.api.central.arubanetworks.com',
  'ae1.api.central.arubanetworks.com',
  'cn1.api.central.arubanetworks.com.cn',
] as const;
/** Read through the cloud of its maker. */
export const isCloudKind = (kind: LiveKind): boolean =>
  kind === 'unifi-cloud' || kind === 'omada-cloud' || kind === 'meraki' || kind === 'aruba-central';
/** The host has nothing to confirm: its certificate is checked as a browser does. */
export const isKnownHost = (device: Pick<LiveDevice, 'kind' | 'hostKey'>): boolean =>
  isCloudKind(device.kind) || device.hostKey !== undefined;
/** The port a device of this kind answers on, when nobody changed it. */
export const livePort = (kind: LiveKind): number =>
  kind === 'omada-api' ? 8043 : isApiKind(kind) ? 443 : 22;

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
    // A Sophos Firewall does not write its configuration in a terminal; a UniFi, an Omada or a Meraki
    // switch is read with its gateway.
    case undefined:
    case 'sfos':
    case 'unifi-switch':
    case 'omada-switch':
    case 'meraki-switch':
      return null;
    // The API has the configuration and the state, SSH only the state of the gateway (#114).
    case 'unifi':
      return 'unifi-api';
    case 'omada':
      return 'omada-api';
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
