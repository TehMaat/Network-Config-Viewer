// The choices of the conversions to FortiGate of the client open (#69): read from its archive
// when it opens, written back a moment after every change. Without a client they stay in the
// tab, and go with the files when these are saved in a client.

import {
  EMPTY_MIGRATIONS,
  mergeMigrationFiles,
  migrationFile,
  type MigrationFile,
} from '@ncv/core';
import type { MutableRefObject } from 'react';
import { archiveApi } from './api';
import type { DocumentStore } from './documentSync';
import { useSavedDocument } from './useSavedDocument';

const store: DocumentStore<MigrationFile> = {
  read: (id) => archiveApi.getMigrations(id),
  write: (id, file, tag) => archiveApi.putMigrations(id, migrationFile(file), tag),
  merge: mergeMigrationFiles,
};

export function useMigrations(clientId: string | null, latestRef: MutableRefObject<MigrationFile>) {
  const { doc, ...rest } = useSavedDocument({
    clientId,
    latestRef,
    empty: EMPTY_MIGRATIONS,
    store,
  });
  return { migrations: doc, ...rest };
}
