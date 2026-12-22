// The choices of the conversions to FortiGate of the client open (#69): read from its archive
// when it opens, written back a moment after every change. Without a client they stay in the
// tab, and go with the files when these are saved in a client.

import { EMPTY_MIGRATIONS, migrationFile, type MigrationFile } from '@ncv/core';
import type { MutableRefObject } from 'react';
import { archiveApi } from './api';
import { useSavedDocument } from './useSavedDocument';

const read = (id: string) => archiveApi.getMigrations(id);
const write = (id: string, file: MigrationFile) =>
  archiveApi.putMigrations(id, migrationFile(file));

export function useMigrations(clientId: string | null, latestRef: MutableRefObject<MigrationFile>) {
  const { doc, state, update } = useSavedDocument({
    clientId,
    latestRef,
    empty: EMPTY_MIGRATIONS,
    read,
    write,
  });
  return { migrations: doc, state, update };
}
