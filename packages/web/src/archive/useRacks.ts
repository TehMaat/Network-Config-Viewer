// The racks of the client open (#31): read from its archive when it opens, written back a moment
// after every change. Without a client they stay in the tab, and go with the files when these
// are saved in a client.

import { EMPTY_RACKS, rackFile, type RackFile } from '@ncv/core';
import type { MutableRefObject } from 'react';
import { archiveApi } from './api';
import { useSavedDocument } from './useSavedDocument';

const read = (id: string) => archiveApi.getRacks(id);
const write = (id: string, racks: RackFile) => archiveApi.putRacks(id, rackFile(racks));

export function useRacks(clientId: string | null, latestRef: MutableRefObject<RackFile>) {
  const { doc, state, update } = useSavedDocument({
    clientId,
    latestRef,
    empty: EMPTY_RACKS,
    read,
    write,
  });
  return { racks: doc, state, update };
}
