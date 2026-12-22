// The proposed versions in the lookup across the sites (#72): for a device with a configuration
// made by the app (#69), the lookup may follow the flow through the proposal in place of the
// current one, to see before the swap whether the flows still pass. The map, the checks and the
// other views keep the current versions.

import type { Infrastructure, PathDeviceOf } from '@ncv/core';
import { createContext } from 'react';

export interface PathProposal {
  /** Key of the device in the map. */
  key: string;
  hostname: string;
  /** The proposed configurations of the device: the id and the name of their files. */
  options: { id: string; name: string }[];
}

export interface PathVersions {
  proposals: PathProposal[];
  /** The client with the chosen proposals (device key → file id) in place of the current ones. */
  build(choice: Readonly<Record<string, string>>): {
    infra: Infrastructure;
    deviceOf: PathDeviceOf;
  };
}

export const PathVersionsContext = createContext<PathVersions | null>(null);
