// The devices whose ports are followed while the page of the survey is open (#127): the server
// stays in them, and the page asks what is new about every second. When a device is lost, because the
// phone was locked or the cable unplugged was the one that leads to it, it is tried again; never
// after a password that was refused.

import {
  hasOwnLogin,
  isKnownHost,
  knownLinks,
  NEW_WATCH,
  nextSocket,
  readPortLinks,
  seePorts,
  type LiveDevice,
  type PortWatch,
  type SocketDevice,
} from '@ncv/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  archiveApi,
  ArchiveRequestError,
  type DeviceCredentials,
  type WatchState,
} from '../archive/api';
import { readInOrder } from '../devices/plan';

const EVERY = 900;
/** Before a device that was lost is tried again. */
const AGAIN = 5000;
/** Why a device that let in can be lost, and come back by itself. */
const LOST = new Set([
  'closed',
  'unreachable',
  'timeout',
  'not-found',
  'stopped',
  'no-prompt',
  // Still closing the session of before.
  'device-busy',
]);

export type WatchedDevice =
  | { state: 'waiting' | 'starting' }
  /** "missing": what it calls itself or its switches, when the client has no such device. */
  | { state: 'watching'; missing: string[] }
  | { state: 'lost' }
  | ({ state: 'failed'; error: string } & Pick<WatchState, 'hostKey' | 'choices'>);

const code = (error: unknown) => (error instanceof ArchiveRequestError ? error.code : 'error');
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** With the page hidden nobody is in front of the rack. */
const shown = async () => {
  while (document.visibilityState === 'hidden') await wait(500);
};

export function usePortWatch(client: string, known: readonly SocketDevice[]) {
  const [devices, setDevices] = useState<Record<string, WatchedDevice>>({});
  const [watch, setWatch] = useState<PortWatch>(NEW_WATCH);
  const names = useRef(known);
  useEffect(() => {
    names.current = known;
  }, [known]);
  /** One for every start: those of before stop by themselves when it changes. */
  const round = useRef(0);
  /** What the server is following, to be told to stop. */
  const open = useRef(new Map<string, string>());

  const leave = useCallback(async () => {
    round.current++;
    const ids = [...open.current.values()];
    open.current.clear();
    await Promise.all(ids.map((id) => archiveApi.stopWatching(client, id).catch(() => null)));
  }, [client]);
  useEffect(() => () => void leave(), [leave]);

  const stop = useCallback(() => {
    void leave();
    setDevices({});
    setWatch(NEW_WATCH);
  }, [leave]);

  /** Follows a device; "first" hears if it let in, or why not. */
  const follow = useCallback(
    async (
      device: string,
      credentials: DeviceCredentials | null,
      save: boolean,
      mine: number,
      first: (error: string | null) => void,
    ) => {
      const here = () => round.current === mine;
      const show = (next: WatchedDevice) =>
        here() && setDevices((all) => ({ ...all, [device]: next }));
      let inside = false;
      for (;;) {
        let why: Pick<WatchState, 'error' | 'hostKey' | 'choices'>;
        try {
          let now = await archiveApi.watchPorts(client, device, credentials, save && !inside);
          if (!here()) return void archiveApi.stopWatching(client, now.id).catch(() => null);
          open.current.set(device, now.id);
          let seq = 0;
          while (now.state !== 'failed') {
            if (now.ports !== undefined) {
              seq = now.seq;
              const { links, missing } = knownLinks(readPortLinks(now.ports), names.current);
              setWatch((before) => seePorts(before, links, Date.now()));
              show({ state: 'watching', missing });
              inside = true;
              first(null);
            }
            await wait(EVERY);
            if (!here()) return;
            now = await archiveApi.watchedPorts(client, now.id, seq);
            if (!here()) return;
          }
          why = now;
        } catch (error) {
          why = { error: code(error) };
        }
        if (!here()) return;
        const { error = 'error', hostKey, choices } = why;
        if (!inside || !LOST.has(error)) {
          show({
            state: 'failed',
            error,
            ...(hostKey ? { hostKey } : {}),
            ...(choices ? { choices } : {}),
          });
          open.current.delete(device);
          return first(error);
        }
        show({ state: 'lost' });
        // The server has left it because the page did not ask: it can be entered at once.
        if (error !== 'not-found') await wait(AGAIN);
        await shown();
        if (!here()) return;
      }
    },
    [client],
  );

  const start = useCallback(
    async (
      list: readonly LiveDevice[],
      /** What was typed for a device, or null to use what is saved. */
      credentials: (device: string) => DeviceCredentials | null,
      save: boolean,
    ): Promise<boolean> => {
      // The sessions of before are closed first: a device is entered once at a time.
      const left = leave();
      const mine = round.current;
      setWatch(NEW_WATCH);
      setDevices(Object.fromEntries(list.map((d) => [d.id, { state: 'waiting' }])));
      await left;
      if (round.current !== mine) return false;
      let all = true;
      await readInOrder(
        list.map((d) => ({
          id: d.id,
          known: isKnownHost(d),
          own: hasOwnLogin(d.kind),
        })),
        (id) =>
          new Promise((resolve) => {
            if (round.current !== mine) return resolve(null);
            setDevices((now) => ({ ...now, [id]: { state: 'starting' } }));
            void follow(id, credentials(id), save, mine, (error) => {
              if (error !== null) all = false;
              resolve(error);
            }).finally(() => resolve(null));
          }),
        (id) => {
          all = false;
          setDevices((now) => ({ ...now, [id]: { state: 'failed', error: 'not-tried' } }));
        },
      );
      return all && round.current === mine;
    },
    [follow, leave],
  );

  const next = useCallback(
    (found?: { device: string; port: string }) => setWatch((before) => nextSocket(before, found)),
    [],
  );

  const active = Object.values(devices).some((d) => d.state === 'watching' || d.state === 'lost');
  useAwake(active);
  return { devices, watch, active, start, stop, next };
}
export type PortWatching = ReturnType<typeof usePortWatch>;

/** The screen of the phone stays on while a cable is unplugged, where the browser can do it. */
function useAwake(active: boolean) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let over = false;
    const ask = async () => {
      if (document.visibilityState !== 'visible') return;
      const got = await navigator.wakeLock.request('screen').catch(() => null);
      if (over) void got?.release();
      else lock = got;
    };
    // The browser lets it go with the page hidden.
    const back = () => void ask();
    void ask();
    document.addEventListener('visibilitychange', back);
    return () => {
      over = true;
      document.removeEventListener('visibilitychange', back);
      void lock?.release();
    };
  }, [active]);
}
