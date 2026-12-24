// The client open, as the others are changing it (#106): on a server for a team the page asks
// every few seconds. The changes to the documents come in by themselves; new files are told, and
// read when the user wants.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSession } from '../session/session';
import { archiveApi, type ClientState, type DocumentKind } from './api';
import type { SharedDocument } from './useSavedDocument';

const EVERY = 15_000;

export type SharedDocuments = Record<DocumentKind, SharedDocument>;

export interface Live {
  /** Who else has the client open. */
  others: string[];
  /** Who has changed the files since they were read here. */
  files: string | null;
  /** The files are being read again: what has changed so far is seen. */
  seen(): void;
}

export function useLive(clientId: string | null, documents: SharedDocuments): Live {
  const { team } = useSession();
  const [state, setState] = useState<{ id: string; now: ClientState } | null>(null);
  /** The last change of the others to the files already on the page. */
  const [known, setKnown] = useState<{ id: string; at: string } | null>(null);
  const latest = useRef(documents);
  useEffect(() => {
    latest.current = documents;
  });

  useEffect(() => {
    if (!team || !clientId) return;
    let alive = true;
    let first = true;
    const ask = async () => {
      if (document.hidden) return;
      // Without an answer nothing changes: the session may have ended, or the network be away.
      const now = await archiveApi.state(clientId).catch(() => null);
      if (!alive || !now) return;
      if (first) setKnown({ id: clientId, at: now.files?.at ?? '' });
      first = false;
      setState({ id: clientId, now });
      for (const kind of Object.keys(now.tags) as DocumentKind[]) {
        latest.current[kind].refresh(now.tags[kind], now.by[kind]);
      }
    };
    void ask();
    const timer = setInterval(() => void ask(), EVERY);
    const back = () => void ask();
    document.addEventListener('visibilitychange', back);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', back);
    };
  }, [team, clientId]);

  const now = state && state.id === clientId ? state.now : null;
  const at = now?.files?.at;
  const seen = useCallback(() => {
    if (clientId && at) setKnown({ id: clientId, at });
  }, [clientId, at]);
  const fresh = at !== undefined && known?.id === clientId && at > known.at;
  return { others: now?.others ?? [], files: fresh ? now!.files!.by : null, seen };
}
