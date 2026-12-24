// The devices of a client that can be read over SSH (#108), in devices.json next to client.json:
// where they are, not how to get in. The passwords are never here: see credentials.ts.
//
// The same shape is described for the app by DeviceFile in packages/core/src/live.ts.

import { checker } from '../validate.js';
import { DEVICE_KINDS, type DeviceKind } from './commands.js';

export const DEVICES_FORMAT = 'ncv-devices';
export const MAX_DEVICES_BYTES = 512 * 1024;

export interface Device {
  id: string;
  name: string;
  /** A name or an address, without the port. */
  host: string;
  port: number;
  kind: DeviceKind;
  /** The key of the host the user has confirmed: "SHA256:…", as "ssh" writes it. */
  hostKey?: string;
  /** Old devices speak only algorithms that are no longer safe: only where the user says so. */
  oldAlgorithms?: true;
}

export interface DeviceFile {
  format: typeof DEVICES_FORMAT;
  version: 1;
  updatedAt?: string;
  devices?: Device[];
}

const HOST = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9.:-]*[A-Za-z0-9])?$/;
const HOST_KEY = /^SHA256:[A-Za-z0-9+/]{43}$/;

const { fail, object, text, optional, id, integer, list, unique } = checker('invalid-devices');

export function cleanHost(value: unknown): string {
  const host = text(value, 253).toLowerCase();
  if (!HOST.test(host)) fail();
  return host;
}

function device(value: unknown): Device {
  const d = object(value, ['id', 'name', 'host', 'port', 'kind', 'hostKey', 'oldAlgorithms']);
  if (!(DEVICE_KINDS as readonly unknown[]).includes(d.kind)) fail();
  const hostKey = optional(d.hostKey, (v) => text(v, 60));
  if (hostKey !== undefined && !HOST_KEY.test(hostKey)) fail();
  if (d.oldAlgorithms !== undefined && d.oldAlgorithms !== true) fail();
  return {
    id: id(d.id),
    name: text(d.name, 100),
    host: cleanHost(d.host),
    port: integer(d.port, 1, 65535),
    kind: d.kind as DeviceKind,
    ...(hostKey ? { hostKey } : {}),
    ...(d.oldAlgorithms ? { oldAlgorithms: true as const } : {}),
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
