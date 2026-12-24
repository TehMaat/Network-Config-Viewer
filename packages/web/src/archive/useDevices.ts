// The devices of the client open that the server reads over SSH (#108): where they are, saved
// like the racks. Without a client there is no list, because nobody could read them.

import { deviceFile, EMPTY_DEVICES, mergeDeviceFiles, type DeviceFile } from '@ncv/core';
import type { MutableRefObject } from 'react';
import { archiveApi } from './api';
import type { DocumentStore } from './documentSync';
import { useSavedDocument } from './useSavedDocument';

const store: DocumentStore<DeviceFile> = {
  read: (id) => archiveApi.getDevices(id),
  write: (id, file, tag) => archiveApi.putDevices(id, deviceFile(file.devices ?? []), tag),
  merge: mergeDeviceFiles,
};

export function useDevices(clientId: string | null, latestRef: MutableRefObject<DeviceFile>) {
  return useSavedDocument({ clientId, latestRef, empty: EMPTY_DEVICES, store });
}
export type DevicesDocument = ReturnType<typeof useDevices>;
