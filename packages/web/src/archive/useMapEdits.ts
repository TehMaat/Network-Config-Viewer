// The changes made by hand to the map of the client open (#15, part 3): read from its archive
// when it opens, written back a moment after every change. Without a client they stay in the
// tab, and go with the files when these are saved in a client.

import { mergeMaps, type MapEdits } from '@ncv/core';
import type { MutableRefObject } from 'react';
import { EMPTY_EDITS, mapFile } from '../state/mapEdits';
import { archiveApi } from './api';
import type { DocumentStore } from './documentSync';
import { useSavedDocument, type SaveState } from './useSavedDocument';

/** Where the changes are: only in this tab, being read or written, written, or not written. */
export type MapSaveState = SaveState;

const store: DocumentStore<MapEdits> = {
  read: (id) => archiveApi.getMap(id),
  write: (id, edits, tag) => archiveApi.putMap(id, mapFile(edits), tag),
  merge: mergeMaps,
};

/**
 * `latestRef` always holds the changes as they are now: the archive reads it to save the changes
 * of the tab with the files.
 */
export function useMapEdits(clientId: string | null, latestRef: MutableRefObject<MapEdits>) {
  const { doc, ...rest } = useSavedDocument({
    clientId,
    latestRef,
    empty: EMPTY_EDITS,
    store,
  });
  return { edits: doc, ...rest };
}
