// Reads a device, over SSH or with its API, and gives the files to keep in the client one at a
// time: a FortiManager has the configurations of all its FortiGates.

import { readCentral } from './central.js';
import { canWatch, isApi, type DeviceKind } from './commands.js';
import type { Device } from './devices.js';
import { readFortigate, readFortimanager, watchFortigate } from './fortinet.js';
import { readMeraki } from './meraki.js';
import { readNetbox } from './netbox.js';
import { readOmada, watchOmada } from './omada.js';
import { readUnifi, watchUnifi } from './unifi.js';
import {
  LiveError,
  readDevice,
  TIMES,
  watchDevice,
  type Credentials,
  type LiveOptions,
  type Seen,
} from './ssh.js';

export interface LiveFile {
  /** The name of the device, for the name of the file. */
  name: string;
  extension: 'txt' | 'conf' | 'json';
  data: Buffer;
}

export type Keep = (file: LiveFile) => Promise<void>;

/** Gives back what this device does not have, or does not allow: it is not in the files. */
export async function read(
  device: Device,
  credentials: Credentials,
  options: LiveOptions,
  keep: Keep,
): Promise<string[]> {
  const { kind } = device;
  if (isApi(kind)) {
    const how = {
      'fortigate-api': readFortigate,
      fortimanager: readFortimanager,
      'unifi-api': readUnifi,
      'unifi-cloud': readUnifi,
      'omada-api': readOmada,
      'omada-cloud': readOmada,
      meraki: readMeraki,
      'aruba-central': readCentral,
      netbox: readNetbox,
    }[kind];
    return how(device, credentials, options, keep);
  }
  const { name, log, refused } = await readDevice({ ...device, kind }, credentials, options);
  await keep({ name, extension: 'txt', data: log });
  return refused;
}

/** Follows the state of the ports of a device until it is stopped (#127). */
export async function watch(
  device: Device,
  credentials: Credentials,
  options: LiveOptions,
  seen: Seen,
): Promise<never> {
  const { kind } = device;
  if (!canWatch(kind)) throw new LiveError('no-ports');
  if (!isApi(kind)) return watchDevice({ ...device, kind }, credentials, options, seen);
  // The limit of a reading is for all of its calls: here they go on.
  const times = { ...options.times, total: options.times?.watch ?? TIMES.watch };
  const how = kind === 'fortigate-api' ? watchFortigate : isOmada(kind) ? watchOmada : watchUnifi;
  return how(device, credentials, { ...options, times }, seen);
}
const isOmada = (kind: DeviceKind) => kind === 'omada-api' || kind === 'omada-cloud';
