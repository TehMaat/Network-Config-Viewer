// A document of the client open (its map, its racks or its conversions), kept the same here and
// in the archive while others may change it too (#106). A change is written a moment later, one
// write at a time, and says which version it starts from. When someone else has written
// meanwhile, the two changes are put together; what both changed is asked.

import { sameValue, type Merged, type MergeConflict, type Side } from '@ncv/core';
import { ArchiveRequestError, type Tagged } from './api';

/**
 * Where the changes are: only in this tab, being read or written, written, or not written; only
 * in this tab because the user may not change the client (#104); or waiting for a choice,
 * because someone else has changed the same things (#106).
 */
export type SaveState = 'tab' | 'loading' | 'saving' | 'saved' | 'error' | 'readonly' | 'conflict';

/** Who else has changed the document: without a name, another tab of this computer. */
export interface OtherChange {
  by?: string;
}

export interface DocumentConflict extends OtherChange {
  items: MergeConflict[];
}

export interface DocumentView<T> {
  /** Undefined until it has been read. */
  doc: T | undefined;
  state: SaveState;
  conflict: DocumentConflict | null;
  /** A change of someone else that has just come in. */
  news: OtherChange | null;
}

export interface DocumentStore<T> {
  read(clientId: string): Promise<Tagged<T>>;
  write(clientId: string, doc: T, tag: string): Promise<Tagged<T>>;
  merge(base: T, mine: T, theirs: T, prefer?: Side): Merged<T>;
}

const DELAY = 400;
const MAX_TRIES = 5;

export class DocumentSync<T extends object> {
  private view: DocumentView<T> = { doc: undefined, state: 'loading', conflict: null, news: null };
  /** The document as the archive has it, with its version. */
  private saved: Tagged<T> | null = null;
  /** The version of someone else to choose about. */
  private theirs: Tagged<T> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private sending: Promise<void> | null = null;
  private closed = false;

  constructor(
    private readonly clientId: string,
    private readonly store: DocumentStore<T>,
    private readonly canEdit: boolean,
    private readonly onChange: (view: DocumentView<T>) => void,
  ) {}

  private show(changes: Partial<DocumentView<T>>) {
    this.view = { ...this.view, ...changes };
    if (!this.closed) this.onChange(this.view);
  }

  private get resting(): SaveState {
    return this.canEdit ? 'saved' : 'readonly';
  }

  async load(): Promise<void> {
    this.show({ state: 'loading' });
    try {
      this.saved = await this.store.read(this.clientId);
      this.show({ doc: this.saved.doc, state: this.resting });
    } catch {
      this.show({ state: 'error' });
    }
  }

  /** A change: shown at once, written a moment later. False before the document is read. */
  update(change: (current: T) => T): boolean {
    if (!this.saved || !this.view.doc) return false;
    const doc = change(this.view.doc);
    if (!this.canEdit || this.view.conflict) {
      this.show({ doc });
      return true;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), DELAY);
    this.show({ doc, state: 'saving' });
    return true;
  }

  /** Writes at once what is still to write. */
  flush(): Promise<void> {
    if (!this.timer) return this.sending ?? Promise.resolve();
    clearTimeout(this.timer);
    this.timer = null;
    return this.send();
  }

  /** The page leaves the client: what is still to write is written, and nothing more is shown. */
  close(): Promise<void> {
    this.closed = true;
    return this.flush();
  }

  /** The archive has this version now: if it is another one, someone else has written it. */
  async refresh(tag: string, by?: string): Promise<void> {
    const busy = () => !this.saved || this.timer || this.sending || this.view.conflict;
    if (busy() || this.saved?.tag === tag) return;
    const before = this.saved;
    const theirs = await this.store.read(this.clientId).catch(() => null);
    // Something has started meanwhile: the next time, or the next write, will tell.
    if (!theirs || busy() || this.saved !== before || this.closed) return;
    const unsent = this.view.state === 'error';
    if (this.take(theirs, by) && unsent) await this.send();
  }

  /** What both have changed stays as this side has it; the rest is of both. */
  async resolve(side: Side): Promise<void> {
    const { theirs } = this;
    if (!theirs || !this.saved || !this.view.doc) return;
    const { doc } = this.store.merge(this.saved.doc, this.view.doc, theirs.doc, side);
    this.saved = theirs;
    this.theirs = null;
    this.show({ doc, conflict: null });
    await this.send();
  }

  dismissNews(): void {
    this.show({ news: null });
  }

  /** Puts together the changes of someone else and those made here; false when it must ask. */
  private take(theirs: Tagged<T>, by?: string): boolean {
    const other: OtherChange = by ? { by } : {};
    const { doc, conflicts } = this.store.merge(
      this.saved!.doc,
      this.view.doc!,
      theirs.doc,
      // Who may only look keeps what they were trying.
      this.canEdit ? 'theirs' : 'mine',
    );
    if (this.canEdit && conflicts.length > 0) {
      this.theirs = theirs;
      this.show({ state: 'conflict', conflict: { ...other, items: conflicts } });
      return false;
    }
    this.saved = theirs;
    this.show({ doc, news: other });
    return true;
  }

  /** One write at a time: a change made meanwhile goes with the next one. */
  private send(): Promise<void> {
    this.sending = (this.sending ?? Promise.resolve())
      .then(() => this.write())
      .finally(() => {
        this.sending = null;
      });
    return this.sending;
  }

  private async write(): Promise<void> {
    if (!this.saved || !this.view.doc || this.view.conflict) return;
    this.show({ state: 'saving' });
    try {
      for (let tries = 0; ;) {
        const sent = this.view.doc;
        try {
          this.saved = await this.store.write(this.clientId, sent, this.saved.tag);
          break;
        } catch (error) {
          const changed = error instanceof ArchiveRequestError && error.code === 'changed';
          if (!changed || ++tries >= MAX_TRIES) throw error;
          const theirs = await this.store.read(this.clientId);
          if (!this.take(theirs, error.by)) return;
          if (sameValue(this.view.doc, theirs.doc)) break;
        }
      }
      this.show({ state: this.timer ? 'saving' : 'saved' });
    } catch {
      this.show({ state: 'error' });
    }
  }
}
