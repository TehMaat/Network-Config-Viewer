// The readings in progress (#108), in memory: the page starts one, then asks how it is going. A
// device is read once at a time, whoever asks.

import { randomUUID } from 'node:crypto';
import { ArchiveError, type FileRecord } from '../archive.js';
import type { Device } from './devices.js';
import {
  LiveError,
  readDevice,
  type Credentials,
  type HostKey,
  type LiveErrorCode,
  type LiveOptions,
  type LiveResult,
} from './ssh.js';

const MAX_RUNNING = 10;
/** How long the end of a reading can still be asked. */
const KEPT = 10 * 60 * 1000;

export interface ReadingState {
  id: string;
  device: string;
  state: 'running' | 'done' | 'failed';
  /** The command being run, and how many are over. */
  command?: string;
  done: number;
  total: number;
  error?: LiveErrorCode | string;
  /** The key the host has shown, when it is not the confirmed one. */
  hostKey?: HostKey;
  /** The file saved in the client. */
  file?: FileRecord;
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

  constructor(private readonly options: Pick<LiveOptions, 'times' | 'allowLoopback'> = {}) {}

  start(
    client: string,
    device: Device,
    credentials: Credentials,
    save: (result: LiveResult) => Promise<FileRecord>,
  ): ReadingState {
    const place = `${device.host}:${device.port}`;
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
    const finished = this.run(view, device, credentials, save, abort.signal);
    this.all.set(view.id, { client, place, view, abort, finished });
    return { ...view };
  }

  private async run(
    view: ReadingState,
    device: Device,
    credentials: Credentials,
    save: (result: LiveResult) => Promise<FileRecord>,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const result = await readDevice(device, credentials, {
        ...this.options,
        signal,
        progress: (command, done, total) => Object.assign(view, { command, done, total }),
      });
      view.file = await save(result);
      if (result.refused.length > 0) view.refused = result.refused;
      view.state = 'done';
    } catch (error) {
      // Only the code: the messages of the library may have what was typed.
      const stopped = signal.aborted ? 'stopped' : 'internal';
      view.error =
        error instanceof LiveError || error instanceof ArchiveError ? error.code : stopped;
      if (error instanceof LiveError && error.hostKey) view.hostKey = error.hostKey;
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
