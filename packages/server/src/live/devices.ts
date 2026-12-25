// The devices of a client that can be read over SSH (#108) or with their API (#112), in
// devices.json next to client.json: where they are, not how to get in. The passwords and the
// tokens are never here: see credentials.ts.
//
// The same shape is described for the app by DeviceFile in packages/core/src/live.ts.

import { checker } from '../validate.js';
import { DEVICE_KINDS, isApi, type DeviceKind } from './commands.js';

export const DEVICES_FORMAT = 'ncv-devices';
export const MAX_DEVICES_BYTES = 512 * 1024;

export interface Device {
  id: string;
  name: string;
  /** A name or an address, without the port. */
  host: string;
  port: number;
  kind: DeviceKind;
  /**
   * The key of the host the user has confirmed: "SHA256:…", as "ssh" writes it, or
   * "SHA256:AB:CD:…", the fingerprint of the certificate of an API.
   */
  hostKey?: string;
  /** Old devices speak only algorithms that are no longer safe: only where the user says so. */
  oldAlgorithms?: true;
  /** FortiManager: the ADOM to read, "root" when it is not written. */
  adom?: string;
  /** FortiManager: not the configurations of the FortiGates it manages. */
  withoutDevices?: true;
  /**
   * The cloud of UniFi (#114): the console to read, by its name or its ID. The cloud of Omada
   * (#116): the ID of the controller. Meraki (#118): the organization, by its name or its ID.
   * NetBox (#129): the tenant, by its name.
   */
  console?: string;
  /**
   * UniFi, Omada, Aruba Central and NetBox: the site to read; Meraki: the network. All of them
   * when it is not written.
   */
  site?: string;
}

export interface DeviceFile {
  format: typeof DEVICES_FORMAT;
  version: 1;
  updatedAt?: string;
  devices?: Device[];
}

const HOST = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9.:-]*[A-Za-z0-9])?$/;
const HOST_KEY = /^SHA256:[A-Za-z0-9+/]{43}$/;
const CERTIFICATE = /^SHA256:(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;
/** What a FortiManager takes in the name of an ADOM. */
const ADOM = /^[\w.-]{1,64}$/;
/** Where the consoles of UniFi are reached from everywhere (#114): the key goes nowhere else. */
export const UNIFI_CLOUD = { host: 'api.ui.com', port: 443 } as const;
/** Where the controllers of the cloud of Omada answer (#116), a place for each region. */
export const OMADA_CLOUD = {
  hosts: [
    'euw1-omada-northbound.tplinkcloud.com',
    'use1-omada-northbound.tplinkcloud.com',
    'aps1-omada-northbound.tplinkcloud.com',
  ],
  port: 443,
} as const;
/** The ID of a controller of Omada: it becomes a piece of the paths. */
const OMADA_ID = /^[\w-]{8,64}$/;

/** Where the Dashboard API of Meraki answers (#118): one address for each of its clouds. */
export const MERAKI_CLOUD = {
  hosts: [
    'api.meraki.com',
    'api.meraki.ca',
    'api.meraki.in',
    'api.meraki.cn',
    'api.gov-meraki.com',
  ] as readonly string[],
  port: 443,
  /** It can send to another of its addresses: only inside this domain. */
  domainOf: (host: string) => host.split('.').slice(-2).join('.'),
} as const;

/** Where Aruba Central answers (#120), an address for each region, and who gives its tokens. */
export const CENTRAL_CLOUD = {
  hosts: [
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
  ] as readonly string[],
  port: 443,
  token: 'sso.common.cloud.hpe.com',
} as const;

/** The kinds that are read from the Internet, and the addresses they can have. */
const CLOUDS: Partial<Record<DeviceKind, { hosts: readonly string[]; port: number }>> = {
  'unifi-cloud': { hosts: [UNIFI_CLOUD.host], port: UNIFI_CLOUD.port },
  'omada-cloud': OMADA_CLOUD,
  meraki: MERAKI_CLOUD,
  'aruba-central': CENTRAL_CLOUD,
};
export const isCloud = (kind: DeviceKind): boolean => kind in CLOUDS;
const WITH_SITES: readonly DeviceKind[] = [
  'unifi-api',
  'unifi-cloud',
  'omada-api',
  'omada-cloud',
  'meraki',
  'aruba-central',
  'netbox',
];

const { fail, object, text, optional, id, integer, list, unique } = checker('invalid-devices');

export function cleanHost(value: unknown): string {
  const host = text(value, 253).toLowerCase();
  if (!HOST.test(host)) fail();
  return host;
}

function device(value: unknown): Device {
  const d = object(value, [
    'id',
    'name',
    'host',
    'port',
    'kind',
    'hostKey',
    'oldAlgorithms',
    'adom',
    'withoutDevices',
    'console',
    'site',
  ]);
  if (!(DEVICE_KINDS as readonly unknown[]).includes(d.kind)) fail();
  const kind = d.kind as DeviceKind;
  const hostKey = optional(d.hostKey, (v) => text(v, 120));
  if (hostKey !== undefined && !(isApi(kind) ? CERTIFICATE : HOST_KEY).test(hostKey)) fail();
  if (d.oldAlgorithms !== undefined && d.oldAlgorithms !== true) fail();
  const adom = optional(d.adom, (v) => text(v, 64));
  if (adom !== undefined && (kind !== 'fortimanager' || !ADOM.test(adom))) fail();
  if (d.withoutDevices !== undefined && d.withoutDevices !== true) fail();
  if (d.withoutDevices && kind !== 'fortimanager') fail();
  const cloud = CLOUDS[kind];
  const console = optional(d.console, (v) => text(v, 200));
  const consoles = kind === 'netbox' || (cloud !== undefined && kind !== 'aruba-central');
  if (console !== undefined && !consoles) fail();
  if (kind === 'omada-cloud' && !OMADA_ID.test(console ?? '')) fail();
  const site = optional(d.site, (v) => text(v, 200));
  if (site !== undefined && !WITH_SITES.includes(kind)) fail();
  const host = cleanHost(d.host);
  const port = integer(d.port, 1, 65535);
  if (cloud && (!cloud.hosts.includes(host) || port !== cloud.port || hostKey)) fail();
  return {
    id: id(d.id),
    name: text(d.name, 100),
    host,
    port,
    kind,
    ...(hostKey ? { hostKey } : {}),
    ...(d.oldAlgorithms ? { oldAlgorithms: true as const } : {}),
    ...(adom ? { adom } : {}),
    ...(d.withoutDevices ? { withoutDevices: true as const } : {}),
    ...(console ? { console } : {}),
    ...(site ? { site } : {}),
  };
}

export function cleanDevices(value: unknown): DeviceFile {
  const file = object(value, ['format', 'version', 'updatedAt', 'devices']);
  if (file.format !== DEVICES_FORMAT || file.version !== 1) fail();
  const devices = optional(file.devices, (v) => unique(list(v, 2000, device)));
  return {
    format: DEVICES_FORMAT,
    version: 1,
    ...(devices && devices.length > 0 ? { devices } : {}),
  };
}
