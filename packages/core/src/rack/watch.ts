// The ports that change while someone unplugs a cable in front of the rack (#127): the server gives
// the state of the ports of some devices every few seconds, and here it becomes "this port went
// down". The same readers of the shows are used, so the ports have the names of the configuration.

import type { JsonValue } from '../drivers/json';
import { normalizeInterfaceName, omadaInterfaceName } from '../model/names';
import type { LiveKind } from '../live';
import { readShowFile } from '../show';
import { hostKey } from '../show/assign';
import { array, mac, number, object, text, type Obj } from '../show/json';
import type { PortStatus } from '../show/types';
import { portKey, type SocketDevice } from './sockets';

/** The devices whose ports the server can follow; it has the same list, by their commands. */
const NOT_WATCHED = new Set<LiveKind>([
  // Without a state of the ports, or with one inside something much larger.
  'gaia',
  'unifi',
  'aruba-instant',
  'fortimanager',
  // Their clouds say that a port has changed too late to know which cable it was.
  'meraki',
  'aruba-central',
  // It has no ports of its own.
  'netbox',
]);
export const canWatchPorts = (kind: LiveKind): boolean => !NOT_WATCHED.has(kind);

/** A port as a device says it is. */
export interface PortLink {
  /** The name the device gives itself. */
  device: string;
  port: string;
  up: boolean;
}

const UP = new Set<PortStatus>(['connected', 'up', 'monitoring']);

/** What the server gives: a text as those of a session, or the answers of a controller. */
export function readPortLinks(watched: unknown): PortLink[] {
  const root = object(watched as JsonValue);
  if (typeof root?.['log'] === 'string') return fromLog(root['log']);
  if (root?.['unifi']) return fromUnifi(array(root['unifi']));
  const omada = object(root?.['omada']);
  return omada ? fromOmada(omada) : [];
}

function fromLog(log: string): PortLink[] {
  const { state, hostname = '' } = readShowFile(log.split(/\r?\n/));
  // The switches of a FortiGate go by their serial number.
  const names = new Map(state.managedSwitches.map((s) => [s.serial, s.name ?? s.serial]));
  return [
    ...state.ports.map((p) => ({ device: hostname, port: p.name, up: UP.has(p.status) })),
    ...state.switchPorts.map((p) => ({
      device: names.get(p.switch) ?? p.switch,
      port: p.name,
      up: UP.has(p.status),
    })),
  ];
}

const fromUnifi = (devices: Obj[]): PortLink[] =>
  devices.flatMap((d) => {
    const device = text(d, 'name') ?? mac(d, 'mac');
    // Not connected to the application: what it says is old.
    if (!device || number(d, 'state') !== 1) return [];
    return array(d['port_table']).flatMap((p) => {
      const index = number(p, 'port_idx');
      if (index === undefined) return [];
      return [{ device, port: `Port ${index}`, up: p['up'] === true && p['enable'] !== false }];
    });
  });

function fromOmada(answers: Obj): PortLink[] {
  const names = new Map<string, string>();
  for (const d of array(answers['devices'])) {
    const address = mac(d, 'mac');
    if (address) names.set(address, text(d, 'name') ?? address);
  }
  for (const stack of array(answers['stacks'])) {
    const id = text(stack, 'id');
    const members = array(stack['member']).flatMap((m) => mac(m, 'mac') ?? []);
    const name = text(stack, 'name') ?? names.get(mac(stack, 'masterMac') ?? members[0] ?? '');
    if (id && name) names.set(id, name);
  }
  return array(answers['ports']).flatMap((p) => {
    const device =
      names.get(text(p, 'stackId') ?? '') ?? names.get(mac(p, 'switchMac') ?? '') ?? '';
    const now = object(p['portStatus']);
    const at = object(p['standardPort']);
    const written = at
      ? `${number(at, 'unit') ?? 1}/${number(at, 'slot') ?? 0}/${number(at, 'port') ?? 0}`
      : (text(p, 'standardPort') ?? text(p, 'port') ?? text(p, 'portId'));
    if (!device || !now || !written) return [];
    return [{ device, port: omadaInterfaceName(written), up: number(now, 'linkStatus') === 1 }];
  });
}

/** A prompt shows only the beginning of a long name. */
const LONG_NAME = 20;

/** The same ports, with the names they have in the client; and the devices it does not have. */
export function knownLinks(
  links: readonly PortLink[],
  devices: readonly SocketDevice[],
): { links: PortLink[]; missing: string[] } {
  const found = new Map<string, SocketDevice | null>();
  const deviceOf = (name: string): SocketDevice | null => {
    const key = hostKey(name);
    const before = found.get(key);
    if (before !== undefined) return before;
    const begins =
      name.length >= LONG_NAME ? devices.filter((d) => hostKey(d.hostname).startsWith(key)) : [];
    const device =
      devices.find((d) => hostKey(d.hostname) === key) ?? (begins.length === 1 ? begins[0]! : null);
    found.set(key, device);
    return device;
  };
  const missing = new Set<string>();
  const known = links.flatMap(({ device: name, port, up }) => {
    const device = deviceOf(name);
    if (!device) {
      missing.add(name);
      return [];
    }
    const normal = normalizeInterfaceName(port);
    const iface = device.model.interfaces.find(
      (i) =>
        (i.kind === 'physical' || i.kind === 'management') &&
        (i.name === port || i.name === normal),
    );
    return iface ? [{ device: device.hostname, port: iface.name, up }] : [];
  });
  return { links: known, missing: [...missing] };
}

/** A port that has changed since the socket was chosen. */
export interface PortChange {
  device: string;
  port: string;
  /** As it is now. */
  up: boolean;
  /** How many times: the cable of the socket, unplugged again, is the one that changes the most. */
  times: number;
  at: number;
}

export interface PortWatch {
  /** Every port seen, and whether it is up. */
  up: ReadonlyMap<string, boolean>;
  changes: readonly PortChange[];
  /** Ports already found, whose cable is about to be plugged back in: that is no news. */
  returning: ReadonlySet<string>;
}

export const NEW_WATCH: PortWatch = { up: new Map(), changes: [], returning: new Set() };

/** The state of some ports, now: what is different from before is a change. */
export function seePorts(watch: PortWatch, links: readonly PortLink[], at: number): PortWatch {
  const up = new Map(watch.up);
  const returning = new Set(watch.returning);
  const changes = new Map(watch.changes.map((c) => [portKey(c.device, c.port), c]));
  for (const link of links) {
    const key = portKey(link.device, link.port);
    const before = up.get(key);
    up.set(key, link.up);
    if (before === undefined || before === link.up) continue;
    if (returning.delete(key) && link.up) continue;
    changes.set(key, { ...link, times: (changes.get(key)?.times ?? 0) + 1, at });
  }
  return {
    up,
    returning,
    changes: [...changes.values()].sort((a, b) => b.times - a.times || b.at - a.at),
  };
}

/** Another socket: from now on, what changes is its own; "found" is the port of the one before. */
export function nextSocket(watch: PortWatch, found?: { device: string; port: string }): PortWatch {
  const returning = new Set(watch.returning);
  if (found) {
    const key = portKey(found.device, found.port);
    if (watch.up.get(key) === false) returning.add(key);
  }
  return { ...watch, returning, changes: [] };
}

/** The port to propose: the only one that has changed, or the only one that changed the most. */
export function likelyPort(changes: readonly PortChange[]): PortChange | null {
  const [first, second] = changes;
  return first && (!second || first.times > second.times) ? first : null;
}
