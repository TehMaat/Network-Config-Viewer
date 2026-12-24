// A file written by hand in the archive of the client open (map.json, rack.json): read when the
// client opens, written back a moment after every change. Without a client the changes stay in
// the tab, and go with the files when these are saved in a client.

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { onBeforeLogout, useSession } from '../session/session';

/**
 * Where the changes are: only in this tab, being read or written, written, or not written; or
 * only in this tab because the user may not change the client (#104).
 */
export type SaveState = 'tab' | 'loading' | 'saving' | 'saved' | 'error' | 'readonly';

const DELAY = 400;

export interface SavedDocumentOptions<T> {
  clientId: string | null;
  // The functions and the empty document must not change between renders: module constants.
  /** Always the document as it is now: the archive reads it to save the tab with the files. */
  latestRef: MutableRefObject<T>;
  empty: T;
  read(clientId: string): Promise<T>;
  write(clientId: string, doc: T): Promise<unknown>;
}

export function useSavedDocument<T>({
  clientId,
  latestRef,
  empty,
  read,
  write: send,
}: SavedDocumentOptions<T>) {
  const { canEdit } = useSession();
  const [doc, setDoc] = useState<T>(empty);
  const [state, setState] = useState<SaveState>('tab');
  /** The client whose document is loaded: changes are written only to it. */
  const loaded = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const write = useCallback(
    (id: string) => {
      setState('saving');
      return send(id, latestRef.current)
        .then(() => {
          if (loaded.current === id) setState('saved');
        })
        .catch(() => {
          if (loaded.current === id) setState('error');
        });
    },
    [latestRef, send],
  );

  useEffect(() => {
    // A change of the client before still to write is written first.
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
      if (loaded.current) void write(loaded.current);
    }
    loaded.current = null;
    if (!clientId) {
      latestRef.current = empty;
      setDoc(empty);
      setState('tab');
      return;
    }
    let alive = true;
    setState('loading');
    read(clientId)
      .then((value) => {
        if (!alive) return;
        loaded.current = clientId;
        latestRef.current = value;
        setDoc(value);
        setState(canEdit ? 'saved' : 'readonly');
      })
      .catch(() => {
        if (alive) setState('error');
      });
    return () => {
      alive = false;
    };
  }, [clientId, latestRef, write, read, empty, canEdit]);

  /** A change: shown at once, written a moment later. */
  const update = useCallback(
    (change: (current: T) => T) => {
      const next = change(latestRef.current);
      latestRef.current = next;
      setDoc(next);
      const id = loaded.current;
      if (!id || !canEdit) return;
      if (timer.current) clearTimeout(timer.current);
      setState('saving');
      timer.current = setTimeout(() => {
        timer.current = null;
        void write(id);
      }, DELAY);
    },
    [latestRef, write, canEdit],
  );

  // A change still to write when the page goes away, or the user leaves, is written at once.
  useEffect(() => {
    const flush = async () => {
      if (!timer.current || !loaded.current) return;
      clearTimeout(timer.current);
      timer.current = null;
      await write(loaded.current);
    };
    const hide = () => void flush();
    window.addEventListener('pagehide', hide);
    const forget = onBeforeLogout(flush);
    return () => {
      window.removeEventListener('pagehide', hide);
      forget();
    };
  }, [write]);

  return { doc, state, update };
}
