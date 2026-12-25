// Whether the secrets of the configurations are in sight (#134). One choice for the whole page, never
// saved: a new page always starts with them covered.

import { useSyncExternalStore } from 'react';

/** What is drawn in place of one: always as long, not to tell how long it is. */
export const COVER = '••••••••';

let shown = false;
const listeners = new Set<() => void>();

export function showSecrets(value: boolean): void {
  shown = value;
  for (const listener of listeners) listener();
}

export const useSecretsShown = (): boolean =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => shown,
  );
