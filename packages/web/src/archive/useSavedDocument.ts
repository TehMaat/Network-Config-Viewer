// A file written by hand in the archive of the client open (map.json, rack.json): read when the
// client opens, written back a moment after every change. Without a client the changes stay in
// the tab, and go with the files when these are saved in a client.

import type { Side } from '@ncv/core';
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { onBeforeLogout, useSession } from '../session/session';
import { DocumentSync, type DocumentStore, type DocumentView } from './documentSync';

export type { SaveState } from './documentSync';

export interface SavedDocumentOptions<T> {
  clientId: string | null;
  // The store and the empty document must not change between renders: module constants.
  /** Always the document as it is now: the archive reads it to save the tab with the files. */
  latestRef: MutableRefObject<T>;
  empty: T;
  store: DocumentStore<T>;
}

/** What the page needs to know of the changes of the others (#106), for each document. */
export interface SharedDocument {
  conflict: DocumentView<object>['conflict'];
  news: DocumentView<object>['news'];
  resolve(side: Side): void;
  dismissNews(): void;
  /** The version the archive has now, and who wrote it. */
  refresh(tag: string, by?: string): void;
}

export function useSavedDocument<T extends object>({
  clientId,
  latestRef,
  empty,
  store,
}: SavedDocumentOptions<T>) {
  const { canEdit } = useSession();
  const [doc, setDoc] = useState<T>(empty);
  const [view, setView] = useState<Omit<DocumentView<T>, 'doc'>>({
    state: 'tab',
    conflict: null,
    news: null,
  });
  const sync = useRef<DocumentSync<T> | null>(null);

  useEffect(() => {
    const show = ({ doc: next, ...rest }: DocumentView<T>) => {
      if (next) {
        latestRef.current = next;
        setDoc(next);
      }
      setView(rest);
    };
    if (!clientId) {
      show({ doc: empty, state: 'tab', conflict: null, news: null });
      return;
    }
    const current = new DocumentSync(clientId, store, canEdit, show);
    sync.current = current;
    void current.load();
    // A change still to write when the page goes away, or the user leaves, is written at once.
    const hide = () => void current.flush();
    window.addEventListener('pagehide', hide);
    const forget = onBeforeLogout(() => current.flush());
    return () => {
      window.removeEventListener('pagehide', hide);
      forget();
      sync.current = null;
      void current.close();
    };
  }, [clientId, latestRef, store, empty, canEdit]);

  /** A change: shown at once, written a moment later. */
  const update = useCallback(
    (change: (current: T) => T) => {
      if (sync.current?.update(change)) return;
      const next = change(latestRef.current);
      latestRef.current = next;
      setDoc(next);
    },
    [latestRef],
  );
  /** Writes at once what is still to write. */
  const flush = useCallback(() => sync.current?.flush() ?? Promise.resolve(), []);
  const resolve = useCallback((side: Side) => void sync.current?.resolve(side), []);
  const dismissNews = useCallback(() => sync.current?.dismissNews(), []);
  const refresh = useCallback(
    (tag: string, by?: string) => void sync.current?.refresh(tag, by),
    [],
  );

  return { doc, ...view, update, flush, resolve, dismissNews, refresh };
}
