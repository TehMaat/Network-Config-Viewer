// A call that cannot go on until someone does something on the page: enter again (#104), open
// the archive (#139). The page, with what is on it, stays as it is, and the call is made again.

export function createPause() {
  let ask: (() => Promise<void>) | null = null;
  let asking: Promise<void> | null = null;
  return {
    /** Who asks, on the page; the result takes it away. */
    on(fn: () => Promise<void>): () => void {
      ask = fn;
      return () => {
        ask = null;
      };
    },
    /** Waits until it is done, once for all the calls; false when nobody can ask. */
    async wait(): Promise<boolean> {
      if (!ask) return false;
      asking ??= ask().finally(() => {
        asking = null;
      });
      await asking;
      return true;
    },
  };
}
