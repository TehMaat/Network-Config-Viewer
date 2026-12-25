// The readings of the devices of the client open (#108): started from here, done by the server,
// asked about every second. They go on with the window closed.

import { hasOwnLogin, isKnownHost, type LiveDevice } from '@ncv/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  archiveApi,
  ArchiveRequestError,
  type DeviceCredentials,
  type FileRecord,
  type ReadingState,
} from '../archive/api';
import { readInOrder } from './plan';

const EVERY = 700;
/** Answers that can be missed before giving up. */
const MISSED = 5;

export type Progress =
  | { state: 'waiting' }
  | { state: 'reading'; id?: string; command?: string; done: number; total: number }
  | { state: 'done'; refused: string[] }
  | ({ state: 'failed'; error: string } & Pick<ReadingState, 'hostKey' | 'choices'>);

const code = (error: unknown) => (error instanceof ArchiveRequestError ? error.code : 'error');
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function useReadings(
  client: string,
  onRead: (client: string, record: FileRecord) => Promise<void>,
  /** Something that was read and is not a file of the client (#129). */
  onData?: (client: string, reading: string) => Promise<void>,
) {
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const [saved, setSaved] = useState<Record<string, string>>({});
  const [canSave, setCanSave] = useState(false);
  /** Stopped by the user before they started. */
  const stopped = useRef(new Set<string>());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const show = useCallback((device: string, next: Progress) => {
    if (alive.current) setProgress((p) => ({ ...p, [device]: next }));
  }, []);

  const refreshSaved = useCallback(async () => {
    const now = await archiveApi.credentials(client).catch(() => null);
    if (!now || !alive.current) return;
    setCanSave(now.available);
    setSaved(now.saved);
  }, [client]);

  const readOne = useCallback(
    async (
      device: string,
      credentials: DeviceCredentials | null,
      save: boolean,
    ): Promise<string | null> => {
      const fail = (error: string, { hostKey, choices }: Partial<ReadingState> = {}) => {
        show(device, {
          state: 'failed',
          error,
          ...(hostKey ? { hostKey } : {}),
          ...(choices ? { choices } : {}),
        });
        return error;
      };
      if (stopped.current.has(device)) return fail('stopped');
      show(device, { state: 'reading', done: 0, total: 0 });
      let now: ReadingState;
      try {
        now = await archiveApi.readDevice(client, device, credentials, save);
      } catch (error) {
        return fail(code(error));
      }
      for (let missed = 0; now.state === 'running';) {
        const { id, command, done, total } = now;
        show(device, { state: 'reading', id, ...(command ? { command } : {}), done, total });
        await wait(EVERY);
        // Another client is open: the server finishes by itself.
        if (!alive.current) return 'stopped';
        try {
          now = await archiveApi.reading(client, id);
          missed = 0;
        } catch (error) {
          if (code(error) !== 'unreachable' || ++missed >= MISSED) return fail(code(error));
        }
      }
      for (const file of now.files ?? []) await onRead(client, file);
      if (now.state === 'failed') return fail(now.error ?? 'error', now);
      try {
        if (now.data) await onData?.(client, now.id);
      } catch (error) {
        return fail(code(error));
      }
      show(device, { state: 'done', refused: now.refused ?? [] });
      return null;
    },
    [client, onRead, onData, show],
  );

  /** Reads some devices: with their own token or application, with what is saved for them, or with what was typed. */
  const read = useCallback(
    async (
      devices: readonly LiveDevice[],
      typed: DeviceCredentials | null,
      logins: Readonly<Record<string, DeviceCredentials>>,
      save: boolean,
    ) => {
      for (const { id } of devices) {
        stopped.current.delete(id);
        show(id, { state: 'waiting' });
      }
      await readInOrder(
        devices.map((d) => ({
          id: d.id,
          known: isKnownHost(d),
          own: d.id in logins || hasOwnLogin(d.kind),
        })),
        // The host shows its key before anything is sent: without a confirmed one, no password.
        (id) => readOne(id, logins[id] ?? (id in saved ? null : typed), save),
        (id) => show(id, { state: 'failed', error: 'not-tried' }),
      );
      await refreshSaved();
    },
    [readOne, refreshSaved, saved, show],
  );

  const stop = useCallback(async () => {
    for (const [device, p] of Object.entries(progress)) {
      if (p.state === 'waiting') stopped.current.add(device);
      if (p.state === 'reading' && p.id)
        await archiveApi.stopReading(client, p.id).catch(() => null);
    }
  }, [client, progress]);

  const forget = useCallback(
    async (device: string) => {
      await archiveApi.forgetCredentials(client, device).catch(() => null);
      await refreshSaved();
    },
    [client, refreshSaved],
  );

  const busy = Object.values(progress).some((p) => p.state === 'waiting' || p.state === 'reading');
  return { progress, busy, saved, canSave, read, stop, forget, refreshSaved };
}
export type Readings = ReturnType<typeof useReadings>;
