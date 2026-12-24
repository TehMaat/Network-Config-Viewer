// Reads a device, over SSH or with its API, and gives the files to keep in the client one at a
// time: a FortiManager has the configurations of all its FortiGates.

import { readCentral } from './central.js';
import { isApi } from './commands.js';
import type { Device } from './devices.js';
import { readFortigate, readFortimanager } from './fortinet.js';
import { readMeraki } from './meraki.js';
import { readOmada } from './omada.js';
import { readUnifi } from './unifi.js';
import { readDevice, type Credentials, type LiveOptions } from './ssh.js';

export interface LiveFile {
  /** The name of the device, for the name of the file. */
  name: string;
  extension: 'txt' | 'conf';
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
    }[kind];
    return how(device, credentials, options, keep);
  }
  const { name, log, refused } = await readDevice({ ...device, kind }, credentials, options);
  await keep({ name, extension: 'txt', data: log });
  return refused;
}
