// The readings in progress (#108), in memory: the page starts one, then asks how it is going. A
// device is read once at a time, whoever asks.

import { randomUUID } from 'node:crypto';
import { ArchiveError, type FileRecord } from '../archive.js';
import type { Device } from './devices.js';
import { read, type LiveFile } from './read.js';
import {
  LiveError,
  type Credentials,
  type HostKey,
  type LiveErrorCode,
  type LiveOptions,
} from './ssh.js';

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
  error?: LiveErrorCode | string;
  /** The key the host has shown, when it is not the confirmed one. */
  hostKey?: HostKey;
  /** The consoles or the sites there are, when the one to read is not among them (#114). */
  choices?: readonly string[];
  /** The files saved in the client, also of a reading that then failed. */
  files?: FileRecord[];
  refused?: string[];
}

interface Reading {
  client: string;
  place: string;
  view: ReadingState;
  abort: AbortController;
  finished: Promise<void>;
}

export class Readings {
  private readonly all = new Map<string, Reading>();

  constructor(
    private readonly options: Pick<LiveOptions, 'times' | 'allowLoopback' | 'cloud'> = {},
  ) {}

  start(
    client: string,
    device: Device,
    credentials: Credentials,
    keep: (file: LiveFile) => Promise<FileRecord>,
    finished: () => Promise<void>,
  ): ReadingState {
    // Two ADOMs of a FortiManager are two readings, and so are two consoles of UniFi.
    const { host, port, adom = '', console = '', site = '' } = device;
    const place = JSON.stringify([host, port, adom, console, site]);
    const running = [...this.all.values()].filter((r) => r.view.state === 'running');
    if (running.some((r) => r.place === place)) throw new ArchiveError(409, 'device-busy');
    if (running.length >= MAX_RUNNING) throw new ArchiveError(429, 'too-many-readings');
    const view: ReadingState = {
      id: randomUUID(),
      device: device.id,
      state: 'running',
      done: 0,
      total: 0,
    };
    const abort = new AbortController();
    const ended = this.run(view, device, credentials, keep, finished, abort.signal);
    this.all.set(view.id, { client, place, view, abort, finished: ended });
    return { ...view };
  }

  private async run(
    view: ReadingState,
    device: Device,
    credentials: Credentials,
    keep: (file: LiveFile) => Promise<FileRecord>,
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
        async (file) => {
          view.files = [...(view.files ?? []), await keep(file)];
        },
      );
      await finished();
      if (refused.length > 0) view.refused = refused;
      view.done = view.total;
      view.state = 'done';
    } catch (error) {
      // Only the code: the messages of the library may have what was typed.
      const stopped = signal.aborted ? 'stopped' : 'internal';
      view.error =
        error instanceof LiveError || error instanceof ArchiveError ? error.code : stopped;
      if (error instanceof LiveError) {
        if (error.hostKey) view.hostKey = error.hostKey;
        if (error.choices) view.choices = error.choices;
      }
      view.state = 'failed';
    }
    setTimeout(() => this.all.delete(view.id), KEPT).unref();
  }

  get(client: string, id: string): ReadingState {
    return { ...this.find(client, id).view };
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
