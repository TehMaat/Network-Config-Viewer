// Too many wrong passwords or codes (#104): who tries has to wait. The count is taken before the
// check, so that many tries at the same time count too.

export interface Limit {
  key: string;
  max: number;
}

const WINDOW = 15 * 60 * 1000;
const MAX_KEYS = 10_000;

export class Limiter {
  private readonly tries = new Map<string, { count: number; until: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Counts a try: null when it may go on, or the seconds to wait. */
  take(limits: readonly Limit[]): number | null {
    const time = this.now();
    let wait = 0;
    for (const { key, max } of limits) {
      const entry = this.tries.get(key);
      if (entry && entry.until > time && entry.count >= max) {
        wait = Math.max(wait, Math.ceil((entry.until - time) / 1000));
      }
    }
    if (wait > 0) return wait;
    if (this.tries.size > MAX_KEYS) {
      for (const [key, entry] of this.tries) if (entry.until <= time) this.tries.delete(key);
    }
    for (const { key } of limits) {
      const entry = this.tries.get(key);
      if (entry && entry.until > time) {
        entry.count++;
        entry.until = time + WINDOW;
      } else this.tries.set(key, { count: 1, until: time + WINDOW });
    }
    return null;
  }

  /** The try was not a mistake. */
  giveBack(limits: readonly Limit[]): void {
    for (const { key } of limits) {
      const entry = this.tries.get(key);
      if (entry && --entry.count <= 0) this.tries.delete(key);
    }
  }

  forget(key: string): void {
    this.tries.delete(key);
  }
}
