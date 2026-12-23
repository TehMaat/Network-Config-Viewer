// The check after the change (#100): what was behind every port of the old switches, from their
// shows, looked for on the new one, from its own. A neighbour is worth more than a MAC address:
// a computer moves, or is off, while the cable is right.

import { hostKey } from '../show/assign';
import type { DeviceState, Neighbor, PortStatus } from '../show/types';
import { portId, type SwitchConversion } from './types';

export const ARRIVAL_OUTCOMES = [
  'confirmed',
  'elsewhere',
  'link',
  'absent',
  'quiet',
  'unknown',
] as const;
/**
 * confirmed: who was on the old port is on the planned one; elsewhere: on another one; link: the
 * port is up, and nobody known is on it; absent: there was something, and the port is down; quiet:
 * the port was down before too; unknown: the shows do not say.
 */
export type ArrivalOutcome = (typeof ARRIVAL_OUTCOMES)[number];

export interface Arrival {
  /** The old port (see portId). */
  id: string;
  target: string;
  outcome: ArrivalOutcome;
  /** Where it was seen, when it is not the planned port. */
  seenOn?: string;
  /** What says so: a neighbour ("FW-BR7 ge-0/0/2") or a MAC address. */
  proof?: { kind: 'neighbor' | 'mac'; value: string };
}

/** A port of the new switch that is up, and that the plan leaves free. */
export interface ExtraPort {
  port: string;
  /** What is on it. */
  seen?: string;
}

export interface ArrivalReport {
  arrivals: Arrival[];
  extra: ExtraPort[];
  summary: Record<ArrivalOutcome, number>;
  /** The old switches without shows: nothing of theirs can be recognised. */
  blind: string[];
}

const UP: readonly PortStatus[] = ['connected', 'up', 'monitoring'];

const neighborText = (n: Neighbor) => [n.device, n.port].filter(Boolean).join(' ');
const sameNeighbor = (a: Neighbor, b: Neighbor) =>
  hostKey(a.device) === hostKey(b.device) &&
  (!a.port || !b.port || a.port.toLowerCase() === b.port.toLowerCase());

/** Whether a port is up; undefined when the shows do not say. */
function linkOf(state: DeviceState | undefined, port: string): boolean | undefined {
  if (!state) return undefined;
  const own = state.ports.find((p) => p.name === port);
  if (own) return UP.includes(own.status);
  return state.macs.some((m) => m.port === port) || state.neighbors.some((n) => n.local === port)
    ? true
    : undefined;
}

export function checkArrivals(
  result: SwitchConversion,
  before: ReadonlyMap<string, DeviceState>,
  after: DeviceState,
): ArrivalReport {
  const sources = new Set(result.sources.map((s) => hostKey(s.hostname)));
  const lagOf = new Map<string, string>();
  for (const p of result.next.ports) {
    const lag = p.lag && result.next.lags.find((l) => l.id === p.lag!.id);
    if (lag) lagOf.set(p.name, lag.name);
  }
  /** Where every address is now: with its VLAN, or two ports of a firewall look like one. */
  const now = new Map<string, Set<string>>();
  for (const m of after.macs) {
    const key = `${m.mac}|${m.vlan ?? ''}`;
    now.set(key, (now.get(key) ?? new Set()).add(m.port));
  }

  const arrivals: Arrival[] = [];
  const planned = new Set<string>();
  for (const p of result.ports) {
    const id = portId(p.device, p.port);
    const choice = result.choices[id];
    if (!choice?.port || choice.skip || p.internal) continue;
    const target = choice.port;
    const state = before.get(p.device);
    const was = linkOf(state, p.port);
    const cabled = result.cabling?.cables.some((c) => c.id === id);
    if (p.use !== 'used' && !cabled && !was) continue;
    planned.add(target);
    const own = [target, lagOf.get(target)].filter((x) => x !== undefined);
    const up = linkOf(after, target);

    const neighbors = (state?.neighbors ?? []).filter(
      (n) => n.local === p.port && !sources.has(hostKey(n.device)),
    );
    const seen = neighbors.flatMap((n) =>
      after.neighbors.filter((x) => sameNeighbor(n, x)).map((x) => ({ port: x.local, n })),
    );
    const macs = (state?.macs ?? [])
      .filter((m) => m.port === p.port || (p.lag !== undefined && m.port === p.lag))
      .flatMap((m) =>
        [...(now.get(`${m.mac}|${m.vlan ?? ''}`) ?? [])].map((port) => ({ port, mac: m.mac })),
      );
    const found = ((): Omit<Arrival, 'id' | 'target'> | undefined => {
      const near = seen.find((s) => s.port === target);
      if (near)
        return { outcome: 'confirmed', proof: { kind: 'neighbor', value: neighborText(near.n) } };
      if (seen[0])
        return {
          outcome: 'elsewhere',
          seenOn: seen[0].port,
          proof: { kind: 'neighbor', value: neighborText(seen[0].n) },
        };
      const here = macs.find((m) => own.includes(m.port));
      // The addresses of an aggregate are on all its ports: a port that is down has none.
      if (here && up !== false)
        return { outcome: 'confirmed', proof: { kind: 'mac', value: here.mac } };
      if (here) return undefined;
      if (macs[0])
        return {
          outcome: 'elsewhere',
          seenOn: macs[0].port,
          proof: { kind: 'mac', value: macs[0].mac },
        };
      return undefined;
    })();
    arrivals.push({
      id,
      target,
      ...(found ?? {
        outcome:
          up === undefined
            ? 'unknown'
            : up
              ? 'link'
              : was === undefined
                ? 'unknown'
                : was
                  ? 'absent'
                  : 'quiet',
      }),
    });
  }

  // A port with a cable that had to go elsewhere is already told with that cable.
  const found = new Set(arrivals.map((a) => a.seenOn));
  const extra = result.target.ports
    .filter((p) => !p.mgmt && !planned.has(p.name) && !found.has(p.name) && linkOf(after, p.name))
    .map((p): ExtraPort => {
      const n = after.neighbors.find((x) => x.local === p.name);
      const seen = n ? neighborText(n) : after.macs.find((m) => m.port === p.name)?.mac;
      return { port: p.name, ...(seen ? { seen } : {}) };
    });
  const summary = Object.fromEntries(
    ARRIVAL_OUTCOMES.map((o) => [o, arrivals.filter((a) => a.outcome === o).length]),
  ) as Record<ArrivalOutcome, number>;
  return {
    arrivals,
    extra,
    summary,
    blind: result.sources.filter((s) => !before.has(s.key)).map((s) => s.hostname),
  };
}

/** A file of shows of the client. */
export interface AfterShow {
  id: string;
  hostname?: string;
  state: DeviceState;
}

/**
 * The files of shows of the new switch: those with its name. When it has the name of an old one,
 * the names of the ports tell the two apart; when these are the same too, nothing is chosen.
 */
export function showsAfter(result: SwitchConversion, files: readonly AfterShow[]): string[] {
  const host = hostKey(result.target.hostname);
  const own = files.filter((f) => f.hostname && hostKey(f.hostname) === host);
  const old = result.sources.find((s) => hostKey(s.hostname) === host);
  if (!old) return own.map((f) => f.id);
  const news = new Set(result.target.ports.map((p) => p.name));
  const olds = new Set(result.ports.filter((p) => p.device === old.key).map((p) => p.port));
  return own
    .filter(({ state }) => {
      const names = [
        ...state.ports.map((p) => p.name),
        ...state.macs.map((m) => m.port),
        ...state.neighbors.map((n) => n.local),
      ];
      const count = (set: ReadonlySet<string>) => names.filter((n) => set.has(n)).length;
      return count(news) > count(olds);
    })
    .map((f) => f.id);
}
