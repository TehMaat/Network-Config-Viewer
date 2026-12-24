// The patch list (#100): one row for every cable that moves with the new switch, rack by rack, for
// the people in front of it. The sockets come from the plan of the cabling (#98); the cables
// without a socket go straight to another device, and those between the old switches go away.

import { shortInterfaceName } from '../model/names';
import type { RackFile } from '../rack';
import type { DeviceState } from '../show/types';
import { portId, type SourcePort, type SwitchConversion } from './types';

export type PatchKind = 'socket' | 'direct' | 'remove';

export interface PatchRow {
  /** The old port (see portId). */
  id: string;
  kind: PatchKind;
  /** Hostname of the old switch, and its port. */
  device: string;
  port: string;
  /** On the new switch; absent for a cable to take away. */
  target?: string;
  member?: number;
  panel?: string;
  n?: number;
  label?: string;
  vlan?: number;
  description?: string;
  /** What the old switch saw at the other end: "FW-BR7 ge-0/0/2". */
  peer?: string;
  /** In metres, estimated; absent when it is not known. */
  length?: number;
}

export interface PatchGroup {
  /** Absent: the cables of switches that are in no rack. */
  rack?: { id: string; name: string; site: string };
  rows: PatchRow[];
}

const KINDS: PatchKind[] = ['socket', 'direct', 'remove'];

/** The states are those of the old switches, by their key: for the other end of a cable. */
export function patchList(
  result: SwitchConversion,
  racks: RackFile,
  states: ReadonlyMap<string, DeviceState> = new Map(),
): PatchGroup[] {
  const hostnames = new Map(result.sources.map((s) => [s.key, s.hostname]));
  const cables = new Map((result.cabling?.cables ?? []).map((c) => [c.id, c]));
  const members = new Map(result.target.ports.map((p) => [p.name, p.member]));
  const places = new Map((result.cabling?.places ?? []).map((p) => [p.member, p.rack]));
  // A switch that goes away has the rack of its cables, or that of the new one.
  const fallback = [...places.values()].find(Boolean);
  const peerOf = (p: SourcePort) => {
    const n = states.get(p.device)?.neighbors.find((x) => x.local === p.port);
    return (
      n && {
        full: `${n.device} ${n.port ?? ''}`,
        name: [n.device, n.port && shortInterfaceName(n.port)].filter(Boolean).join(' '),
      }
    );
  };

  const inside = new Set<string>();
  const rows = new Map<string, (PatchRow & { y: number })[]>();
  for (const p of result.ports) {
    const id = portId(p.device, p.port);
    const cable = cables.get(id);
    if (!cable && !p.internal && p.use !== 'used') continue;
    const choice = result.choices[id];
    const target = choice?.port && !choice.skip && !p.internal ? choice.port : undefined;
    const member = target ? members.get(target) : undefined;
    const peer = peerOf(p);
    // A cable between two of the old switches has two ends: one row is enough.
    if (p.internal && peer) {
      if (inside.has(peer.full.toLowerCase())) continue;
      inside.add(`${hostnames.get(p.device) ?? p.device} ${p.port}`.toLowerCase());
    }
    const rack = cable?.rack ?? (member !== undefined ? places.get(member) : undefined) ?? fallback;
    const list = rows.get(rack ?? '') ?? [];
    rows.set(rack ?? '', list);
    list.push({
      id,
      kind: !target ? 'remove' : cable ? 'socket' : 'direct',
      device: hostnames.get(p.device) ?? p.device,
      port: p.port,
      ...(target ? { target } : {}),
      ...(member !== undefined ? { member } : {}),
      ...(cable
        ? {
            ...(cable.panel ? { panel: cable.panel } : {}),
            n: cable.n,
            ...(cable.label ? { label: cable.label } : {}),
            ...(cable.vlan !== undefined ? { vlan: cable.vlan } : {}),
            ...(cable.after?.length !== undefined ? { length: cable.after.length } : {}),
          }
        : {}),
      ...(p.description ? { description: p.description } : {}),
      ...(peer ? { peer: peer.name } : {}),
      y: cable?.y ?? 0,
    });
  }
  const order = (a: PatchRow & { y: number }, b: PatchRow & { y: number }) =>
    KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || b.y - a.y || (a.n ?? 0) - (b.n ?? 0);
  const group = (key: string): PatchRow[] =>
    // The order of the switches stays between the ports without a socket.
    (rows.get(key) ?? []).sort(order).map(({ y: _y, ...row }) => row);
  return [
    ...(racks.racks ?? [])
      .filter((r) => rows.has(r.id))
      .map((r) => ({ rack: { id: r.id, name: r.name, site: r.site }, rows: group(r.id) })),
    ...(rows.has('') ? [{ rows: group('') }] : []),
  ];
}
