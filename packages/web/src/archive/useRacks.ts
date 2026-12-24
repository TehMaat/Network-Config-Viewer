// The racks of the client open (#31): read from its archive when it opens, written back a moment
// after every change. Without a client they stay in the tab, and go with the files when these
// are saved in a client.

import { EMPTY_RACKS, mergeRackFiles, rackFile, type RackFile } from '@ncv/core';
import type { MutableRefObject } from 'react';
import { archiveApi } from './api';
import type { DocumentStore } from './documentSync';
import { useSavedDocument } from './useSavedDocument';

const store: DocumentStore<RackFile> = {
  read: (id) => archiveApi.getRacks(id),
  write: (id, racks, tag) => archiveApi.putRacks(id, rackFile(racks), tag),
  merge: mergeRackFiles,
};

export function useRacks(clientId: string | null, latestRef: MutableRefObject<RackFile>) {
  const { doc, ...rest } = useSavedDocument({
    clientId,
    latestRef,
    empty: EMPTY_RACKS,
    store,
  });
  return { racks: doc, ...rest };
}
