// The sockets of the patch panels (#32): every socket cabled to the port of a switch, or free,
// as the survey on site says. The app proposes the likely ports, from the descriptions of the
// ports and from the order of the panels above a switch, and shows what the shows see on them;
// a proposal stays a proposal until it is confirmed, and every socket can be linked by hand to
// any port. Nothing here touches the configurations.

import { hostKey } from '../show/assign';
import type { DeviceModel } from '../model/types';
import {
  frontPorts,
  itemTop,
  withRack,
  type PanelSocket,
  type Rack,
  type RackFile,
  type RackItem,
} from './index';

/** A port of a device of the client, as the sockets refer to it. */
export const portKey = (device: string, port: string) => `${hostKey(device)}|${port}`;

/** What is known of a socket: cabled to a port, free, or not surveyed yet. */
export type SocketStatus = 'linked' | 'free' | 'unknown';

export function socketStatus(socket: PanelSocket | undefined): SocketStatus {
  if (socket?.device && socket.port) return 'linked';
  if (socket?.free) return 'free';
  return 'unknown';
}

export const socketOf = (item: RackItem, n: number) => item.sockets?.find((s) => s.n === n);

/** A socket with nothing to keep is left out of the file. */
function kept(socket: PanelSocket): PanelSocket | null {
  const out: PanelSocket = { n: socket.n };
  const label = socket.label?.trim();
  const note = socket.note?.trim();
  if (label) out.label = label;
  if (socket.device && socket.port) {
    out.device = socket.device;
    out.port = socket.port;
  } else if (socket.free) {
    out.free = true;
  }
  if (note) out.note = note;
  return Object.keys(out).length > 1 ? out : null;
}

/** A socket of a patch panel changed: the other sockets and items stay as they are. */
export function withSocket(
  file: RackFile,
  rackId: string,
  itemId: string,
  n: number,
  change: (socket: PanelSocket) => PanelSocket,
): RackFile {
  return withSockets(file, rackId, itemId, (sockets) => {
    const current = sockets.find((s) => s.n === n) ?? { n };
    return [...sockets.filter((s) => s.n !== n), { ...change(current), n }];
  });
}

/** Several sockets of a patch panel changed at once. */
export function withSockets(
  file: RackFile,
  rackId: string,
  itemId: string,
  change: (sockets: PanelSocket[]) => PanelSocket[],
): RackFile {
  return withRack(file, rackId, (rack) => ({
    ...rack,
    items: rack.items.map((item) => {
      if (item.id !== itemId || item.kind !== 'patch-panel') return item;
      const ports = item.ports ?? 24;
      const sockets = change(item.sockets ?? [])
        .filter((s) => s.n >= 1 && s.n <= ports)
        .map(kept)
        .filter((s): s is PanelSocket => s !== null)
        .sort((a, b) => a.n - b.n);
      const { sockets: _old, ...rest } = item;
      return sockets.length > 0 ? { ...rest, sockets } : rest;
    }),
  }));
}

/** Labels in sequence for the sockets of a panel: "PDL-" from 101, with three digits. */
export function sequenceLabels(
  ports: number,
  prefix: string,
  first: number,
  digits = 0,
): { n: number; label: string }[] {
  return Array.from({ length: ports }, (_, i) => ({
    n: i + 1,
    label: `${prefix}${String(first + i).padStart(digits, '0')}`,
  }));
}

/** Every port with a socket of the client, and where. */
export function linkedPorts(
  file: RackFile,
): Map<string, { rack: Rack; item: RackItem; socket: PanelSocket }[]> {
  const out = new Map<string, { rack: Rack; item: RackItem; socket: PanelSocket }[]>();
  for (const rack of file.racks ?? []) {
    for (const item of rack.items) {
      for (const socket of item.sockets ?? []) {
        if (!socket.device || !socket.port) continue;
        const key = portKey(socket.device, socket.port);
        out.set(key, [...(out.get(key) ?? []), { rack, item, socket }]);
      }
    }
  }
  return out;
}

// Proposals.

/** Why a port is proposed for a socket, from the strongest reason. */
export type ProposalReason = 'label' | 'panel' | 'number' | 'order';

export interface SocketProposal {
  /** Hostname of the device. */
  device: string;
  port: string;
  reason: ProposalReason;
  /** The description of the port that matches, for label, panel and number. */
  description?: string;
}

/** A device of the site, with its configuration. */
export interface SocketDevice {
  hostname: string;
  model: DeviceModel;
}

const RANK: Record<ProposalReason, number> = { label: 0, panel: 1, number: 2, order: 3 };

const words = (text: string) =>
  ` ${text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `;
const compact = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The number at the end of a label, from three digits: "PDL-110" → "110". */
const tailNumber = (text: string) => /(\d{3,})\D*$/.exec(text)?.[1]?.replace(/^0+/, '');

/** Items that leave the order of the cables as it is: panels, cable managers, blank panels. */
const PASSIVE = new Set(['patch-panel', 'cable-manager', 'blank']);

/**
 * The switch a patch panel is likely cabled to in order: the nearest device below it, past
 * other panels, cable managers and blank panels; without one, the nearest above.
 */
function orderTarget(
  rack: Rack,
  panel: RackItem,
  hasPorts: (item: RackItem) => boolean,
): { item: RackItem; below: boolean } | null {
  const below = rack.items.filter((i) => itemTop(i) < panel.unit).sort((a, b) => b.unit - a.unit);
  const above = rack.items.filter((i) => i.unit > itemTop(panel)).sort((a, b) => a.unit - b.unit);
  for (const [list, isBelow] of [
    [below, true],
    [above, false],
  ] as const) {
    for (const i of list) {
      if (i.kind === 'device' && hasPorts(i)) return { item: i, below: isBelow };
      if (!PASSIVE.has(i.kind)) break;
    }
  }
  return null;
}

/**
 * The ports likely behind the sockets of a patch panel, socket by socket: those whose description
 * has the label of the socket, or the label of the panel and the number of the socket, or the
 * same number at the end; and, for a panel above or below a switch, the port in the same
 * position, the panels counted from the top. Ports already behind another socket are left out.
 * Only proposals: nothing here is certain.
 */
export function socketProposals(
  file: RackFile,
  rack: Rack,
  panel: RackItem,
  devices: readonly SocketDevice[],
): Map<number, SocketProposal[]> {
  const out = new Map<number, SocketProposal[]>();
  if (panel.kind !== 'patch-panel') return out;
  const ports = panel.ports ?? 24;
  const taken = linkedPorts(file);
  const byKey = new Map(devices.map((d) => [hostKey(d.hostname), d]));
  const add = (n: number, p: SocketProposal) => {
    const key = portKey(p.device, p.port);
    const others = (taken.get(key) ?? []).filter(
      (t) => !(t.item.id === panel.id && t.socket.n === n),
    );
    if (others.length > 0) return;
    const list = out.get(n) ?? [];
    if (list.some((x) => portKey(x.device, x.port) === key)) return;
    out.set(n, [...list, p]);
  };

  // From the descriptions of the ports of the devices of the site.
  const panelLabel = panel.label ? compact(panel.label) : '';
  const described = devices.flatMap((d) =>
    d.model.interfaces
      .filter((i) => (i.kind === 'physical' || i.kind === 'management') && i.description)
      .map((i) => ({ device: d.hostname, port: i.name, description: i.description! })),
  );
  for (let n = 1; n <= ports; n++) {
    const label = panel.sockets?.find((s) => s.n === n)?.label;
    const inPanel = panelLabel ? new RegExp(`${escape(panelLabel)}0*${n}(?!\\d)`) : null;
    const number = label ? tailNumber(label) : undefined;
    for (const d of described) {
      const base = { device: d.device, port: d.port, description: d.description };
      if (label && compact(label).length >= 2 && words(d.description).includes(words(label))) {
        add(n, { ...base, reason: 'label' });
      } else if (inPanel?.test(compact(d.description))) {
        add(n, { ...base, reason: 'panel' });
      } else if (number && tailNumber(d.description) === number) {
        add(n, { ...base, reason: 'number' });
      }
    }
  }

  // From the order of the panels above (or below) a switch of the rack.
  const modelOf = (item: RackItem) =>
    item.device ? byKey.get(hostKey(item.device))?.model : undefined;
  const front = (item: RackItem) => {
    const model = modelOf(item);
    return model ? frontPorts(model, item.member ?? 1).filter((p) => !p.uplink && p.interface) : [];
  };
  const target = orderTarget(rack, panel, (i) => front(i).length > 0);
  if (target) {
    // The panels cabled to the same switch, from the top: the first takes the first ports.
    const group = rack.items
      .filter((i) => i.kind === 'patch-panel')
      .filter((i) => {
        const t = orderTarget(rack, i, (x) => front(x).length > 0);
        return t?.item.id === target.item.id && t.below === target.below;
      })
      .sort((a, b) => b.unit - a.unit);
    let offset = 0;
    for (const p of group) {
      if (p.id === panel.id) break;
      offset += p.ports ?? 24;
    }
    const switchPorts = front(target.item);
    for (let n = 1; n <= ports; n++) {
      const port = switchPorts[offset + n - 1];
      if (port) add(n, { device: target.item.device!, port: port.name, reason: 'order' });
    }
  }

  for (const [n, list] of out)
    out.set(
      n,
      list.sort((a, b) => RANK[a.reason] - RANK[b.reason]),
    );
  return out;
}

// Problems.

export interface SocketProblem {
  /** Two sockets on the same port; a port the device does not have; a device not loaded. */
  kind: 'port-twice' | 'unknown-port' | 'missing-device';
  rack: string;
  item: string;
  n: number;
}

/**
 * What does not add up in the sockets of the client. `portsOf` gives the ports of a device by
 * its hostname, or null when the device is not among the configurations. A device in a rack
 * says that by itself: its sockets do not repeat it (#100).
 */
export function socketProblems(
  file: RackFile,
  portsOf: (hostname: string) => readonly string[] | null,
): SocketProblem[] {
  const out: SocketProblem[] = [];
  for (const [, places] of linkedPorts(file)) {
    if (places.length < 2) continue;
    for (const p of places) {
      out.push({ kind: 'port-twice', rack: p.rack.id, item: p.item.id, n: p.socket.n });
    }
  }
  const mounted = new Set(
    (file.racks ?? []).flatMap((r) =>
      r.items.flatMap((i) => (i.kind === 'device' && i.device ? [hostKey(i.device)] : [])),
    ),
  );
  for (const rack of file.racks ?? []) {
    for (const item of rack.items) {
      for (const s of item.sockets ?? []) {
        if (!s.device || !s.port) continue;
        const ports = portsOf(s.device);
        const at = { rack: rack.id, item: item.id, n: s.n };
        if (!ports) {
          if (!mounted.has(hostKey(s.device))) out.push({ kind: 'missing-device', ...at });
        } else if (!ports.includes(s.port)) out.push({ kind: 'unknown-port', ...at });
      }
    }
  }
  return out;
}
