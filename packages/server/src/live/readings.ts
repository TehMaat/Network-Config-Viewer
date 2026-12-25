// The readings in progress (#108), in memory: the page starts one, then asks how it is going. A
// device is read once at a time, whoever asks.

import { randomUUID } from 'node:crypto';
import { ArchiveError, type FileRecord } from '../archive.js';
import type { Device } from './devices.js';
import { read, type LiveFile } from './read.js';
import { LiveError, type Credentials, type HostKey, type LiveOptions } from './ssh.js';

const MAX_RUNNING = 10;
/** How long the end of a reading can still be asked. */
const KEPT = 10 * 60 * 1000;

export interface ReadingState {
  id: string;
  device: string;
  state: 'running' | 'done' | 'failed';
  /** The command or the call being run, and how many are over. */
  command?: string;
  done: number;
  total: number;
  error?: string;
  /** The key the host has shown, when it is not the confirmed one. */
  hostKey?: HostKey;
  /** The consoles or the sites there are, when the one to read is not among them (#114). */
  choices?: readonly string[];
  /** The files saved in the client, also of a reading that then failed. */
  files?: FileRecord[];
  refused?: string[];
  /** What was read is not in the client: it is asked for apart (#129). */
  data?: true;
}

/** The devices someone is in: one session at a time on each, whoever asks and whatever for. */
export class Places {
  private readonly taken = new Set<string>();

  /** Gives back how to leave it. */
  take({ host, port, adom = '', console = '', site = '' }: Device): () => void {
    // Two ADOMs of a FortiManager are two places, and so are two consoles of UniFi.
    const place = JSON.stringify([host, port, adom, console, site]);
    if (this.taken.has(place)) throw new ArchiveError(409, 'device-busy');
    this.taken.add(place);
    return () => this.taken.delete(place);
  }
}

/** Why it ended: only the code, because the messages of the library may have what was typed. */
export function reasonOf(error: unknown, stopped: boolean) {
  const code =
    error instanceof LiveError || error instanceof ArchiveError
      ? error.code
      : stopped
        ? 'stopped'
        : 'internal';
  const { hostKey, choices } = error instanceof LiveError ? error : {};
  return { error: code, ...(hostKey ? { hostKey } : {}), ...(choices ? { choices } : {}) };
}

export type LiveSettings = Pick<LiveOptions, 'times' | 'allowLoopback' | 'cloud'>;

interface Reading {
  client: string;
  view: ReadingState;
  data?: Buffer;
  abort: AbortController;
  finished: Promise<void>;
}

export class Readings {
  private readonly all = new Map<string, Reading>();

  constructor(
    private readonly options: LiveSettings = {},
    private readonly places = new Places(),
  ) {}

  start(
    client: string,
    device: Device,
    credentials: Credentials,
    keep: (file: LiveFile) => Promise<FileRecord>,
    finished: () => Promise<void>,
  ): ReadingState {
    const running = [...this.all.values()].filter((r) => r.view.state === 'running');
    if (running.length >= MAX_RUNNING) throw new ArchiveError(429, 'too-many-readings');
    const leave = this.places.take(device);
    const view: ReadingState = {
      id: randomUUID(),
      device: device.id,
      state: 'running',
      done: 0,
      total: 0,
    };
    const abort = new AbortController();
    const reading: Reading = { client, view, abort, finished: Promise.resolve() };
    const kept = async (file: LiveFile) => {
      // What is in NetBox is of NetBox: only the page needs it, to show what would change.
      if (device.kind === 'netbox') {
        reading.data = file.data;
        view.data = true;
      } else view.files = [...(view.files ?? []), await keep(file)];
    };
    reading.finished = this.run(view, device, credentials, kept, finished, abort.signal).finally(
      leave,
    );
    this.all.set(view.id, reading);
    return { ...view };
  }

  private async run(
    view: ReadingState,
    device: Device,
    credentials: Credentials,
    keep: (file: LiveFile) => Promise<void>,
    finished: () => Promise<void>,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const refused = await read(
        device,
        credentials,
        {
          ...this.options,
          signal,
          progress: (command, done, total) => Object.assign(view, { command, done, total }),
        },
        keep,
      );
      await finished();
      if (refused.length > 0) view.refused = refused;
      view.done = view.total;
      view.state = 'done';
    } catch (error) {
      Object.assign(view, reasonOf(error, signal.aborted));
      view.state = 'failed';
    }
    setTimeout(() => this.all.delete(view.id), KEPT).unref();
  }

  get(client: string, id: string): ReadingState {
    return { ...this.find(client, id).view };
  }

  /** What was read and is not in the client. */
  data(client: string, id: string): Buffer {
    const { data } = this.find(client, id);
    if (!data) throw new ArchiveError(404, 'not-found');
    return data;
  }

  async stop(client: string, id: string): Promise<void> {
    const reading = this.find(client, id);
    reading.abort.abort();
    await reading.finished;
  }

  private find(client: string, id: string): Reading {
    const reading = this.all.get(id);
    if (reading?.client !== client) throw new ArchiveError(404, 'not-found');
    return reading;
  }

  /** The server stops: no device is left with a session open. */
  async close(): Promise<void> {
    for (const r of this.all.values()) r.abort.abort();
    await Promise.all([...this.all.values()].map((r) => r.finished));
  }
}
