// The devices whose ports are followed while someone surveys the sockets (#127), in memory: the page
// starts to watch one, then asks what is new. Who does not ask any more, because the page is closed or
// the phone is locked, leaves the device after a moment.

import { randomUUID } from 'node:crypto';
import { ArchiveError } from '../archive.js';
import type { Device } from './devices.js';
import { watch } from './read.js';
import { Places, reasonOf, type LiveSettings } from './readings.js';
import type { Credentials, HostKey, Watched } from './ssh.js';

const MAX_WATCHED = 20;
/** Without a question for this long, nobody is looking. */
const LEASE = 30_000;

export interface WatchState {
  id: string;
  device: string;
  state: 'starting' | 'watching' | 'failed';
  error?: string;
  /** The key the host has shown, when it is not the confirmed one. */
  hostKey?: HostKey;
  /** The consoles or the sites there are, when the one asked for is not among them. */
  choices?: readonly string[];
  /** How many times the ports were seen different from before. */
  seq: number;
  /** The ports as they are now, for who has not seen them yet. */
  ports?: Watched;
}

interface Watch {
  client: string;
  /** Who started it: the same person, from a page opened again, takes its place. */
  owner: string;
  view: WatchState;
  last: string;
  ports?: Watched;
  abort: AbortController;
  finished: Promise<void>;
  lease: ReturnType<typeof setTimeout>;
}

export class Watches {
  private readonly all = new Map<string, Watch>();

  constructor(
    private readonly options: LiveSettings = {},
    private readonly places = new Places(),
    private readonly lease = LEASE,
  ) {}

  async start(
    client: string,
    device: Device,
    credentials: Credentials,
    owner: string,
    /** The device has let in, and has said its ports. */
    entered: () => Promise<void>,
  ): Promise<WatchState> {
    for (const w of this.all.values()) {
      if (w.client !== client || w.view.device !== device.id || w.owner !== owner) continue;
      // The other page is told, or it would come back and take the place again.
      w.view.error ??= 'replaced';
      w.abort.abort();
      await w.finished;
    }
    const running = [...this.all.values()].filter((w) => w.view.state !== 'failed');
    if (running.length >= MAX_WATCHED) throw new ArchiveError(429, 'too-many-readings');
    const leave = this.places.take(device);
    const id = randomUUID();
    const abort = new AbortController();
    const w: Watch = {
      client,
      owner,
      view: { id, device: device.id, state: 'starting', seq: 0 },
      last: '',
      abort,
      finished: Promise.resolve(),
      lease: setTimeout(() => this.drop(id), this.lease),
    };
    this.all.set(id, w);
    w.finished = watch(device, credentials, { ...this.options, signal: abort.signal }, (ports) => {
      if (w.view.state === 'starting') {
        w.view.state = 'watching';
        entered().catch(() => undefined);
      }
      const now = JSON.stringify(ports);
      if (now === w.last) return;
      w.last = now;
      w.ports = ports;
      w.view.seq++;
    })
      .catch((error: unknown) => {
        w.view = { ...reasonOf(error, abort.signal.aborted), ...w.view, state: 'failed' };
      })
      .finally(leave);
    return { ...w.view };
  }

  /** How it is going, with the ports when they are not those of "after". */
  get(client: string, id: string, after: number): WatchState {
    const w = this.find(client, id);
    clearTimeout(w.lease);
    w.lease = setTimeout(() => this.drop(id), this.lease);
    return { ...w.view, ...(w.ports && w.view.seq !== after ? { ports: w.ports } : {}) };
  }

  async stop(client: string, id: string): Promise<void> {
    const w = this.find(client, id);
    this.drop(id);
    await w.finished;
  }

  private drop(id: string): void {
    const w = this.all.get(id);
    if (!w) return;
    clearTimeout(w.lease);
    w.abort.abort();
    this.all.delete(id);
  }

  private find(client: string, id: string): Watch {
    const w = this.all.get(id);
    if (w?.client !== client) throw new ArchiveError(404, 'not-found');
    return w;
  }

  /** The server stops: no device is left with a session open. */
  async close(): Promise<void> {
    const all = [...this.all.values()];
    for (const { view } of all) this.drop(view.id);
    await Promise.all(all.map((w) => w.finished));
  }
}
