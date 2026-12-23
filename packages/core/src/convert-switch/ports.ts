// Where the ports of the old switches go (#96): the same number on the same member when there is
// room, the uplinks on the uplinks, and what is used before what is not. With more switches on
// a stack each one takes the next free piece of it.

import type { DeviceModel, Interface } from '../model/types';
import { deviceType, typedPorts } from '../rack/devicetypes';
import {
  portId,
  type PortChoice,
  type SourcePort,
  type SwitchPlan,
  type SwitchSource,
  type TargetSwitchPort,
} from './types';

/** An access port in VLAN 1, with nothing else said about it. */
function untouched(i: Interface): boolean {
  const sp = i.switchport;
  return (
    !i.description &&
    !i.lag &&
    !i.dot1x?.dot1x &&
    !i.dot1x?.mab &&
    !i.portSecurity?.enabled &&
    !i.aclIn &&
    !i.aclOut &&
    i.ipv4.length === 0 &&
    !i.dhcpClient &&
    (!sp ||
      sp.mode === 'routed' ||
      ((sp.mode === 'access' || sp.mode.startsWith('dynamic')) &&
        (sp.accessVlan ?? 1) === 1 &&
        sp.voiceVlan === undefined))
  );
}

/** The physical ports of a switch, in their order. */
export function sourcePorts(
  source: SwitchSource,
  internal: ReadonlySet<string>,
  /** The ports with a socket (see portId): a cable is there, whatever the configuration says. */
  cabled: ReadonlySet<string> = new Set(),
): SourcePort[] {
  const { key, model } = source;
  const media = portMedia(model);
  const count = new Map<string, number>();
  return model.interfaces
    .filter((i) => i.kind === 'physical')
    .map((i) => ({ i, member: i.position?.member ?? 1, uplink: i.position?.uplink ?? false }))
    .sort(
      (a, b) =>
        a.member - b.member ||
        Number(a.uplink) - Number(b.uplink) ||
        (a.i.position?.slot ?? 0) - (b.i.position?.slot ?? 0) ||
        (a.i.position?.port ?? 0) - (b.i.position?.port ?? 0),
    )
    .map(({ i, member, uplink }) => {
      const half = `${member}|${uplink}`;
      const n = (count.get(half) ?? 0) + 1;
      count.set(half, n);
      const plain = untouched(i) && !cabled.has(portId(key, i.name));
      const hardware = media.get(i.name);
      return {
        device: key,
        port: i.name,
        member,
        // The number on the port when it has one: a configuration may not list them all.
        index: !uplink && i.position?.port ? i.position.port : n,
        uplink,
        use: plain ? 'unused' : i.shutdown ? 'reserved' : 'used',
        internal: internal.has(portId(key, i.name)),
        poe: (hardware?.poe ?? true) && !!i.poe && i.poe.mode !== 'never',
        ...(hardware ? { medium: hardware.medium } : {}),
        ...(i.lag ? { lag: i.lag.group } : {}),
        ...(i.description ? { description: i.description } : {}),
      } satisfies SourcePort;
    });
}

function portMedia(model: DeviceModel) {
  const out = new Map<string, { medium: 'copper' | 'sfp' | 'qsfp'; poe: boolean }>();
  for (const s of model.stack) {
    if (s.kind) continue;
    const type = deviceType(s.model ?? (s.member === 1 ? model.model : undefined));
    if (!type) continue;
    for (const p of typedPorts(type, model, s.member).ports)
      if (p.interface) out.set(p.interface.name, { medium: p.type.medium, poe: p.type.poe });
  }
  return out;
}

/** The place of every port: what the user chose, and a proposal for the others. By portId. */
export function proposePorts(
  ports: readonly SourcePort[],
  targets: readonly TargetSwitchPort[],
  chosen: SwitchPlan['ports'],
  /** The ports proposed for the sockets (#98): they come before the numbers. */
  cabling: ReadonlyMap<string, string> = new Map(),
): Record<string, PortChoice> {
  const out: Record<string, PortChoice> = {};
  const free = new Set(targets.filter((t) => !t.mgmt).map((t) => t.name));
  const waiting: SourcePort[] = [];
  for (const p of ports) {
    const choice = chosen[p.device]?.[p.port];
    if (choice?.skip) out[portId(p.device, p.port)] = { skip: true };
    else if (choice?.port) {
      out[portId(p.device, p.port)] = { port: choice.port };
      free.delete(choice.port);
    } else if (p.internal) out[portId(p.device, p.port)] = { skip: true };
    else waiting.push(p);
  }
  const cabled = waiting.filter((p) => {
    const port = cabling.get(portId(p.device, p.port));
    if (!port || !free.delete(port)) return false;
    out[portId(p.device, p.port)] = { port };
    return true;
  });

  // Every member of the old switches takes a piece of the new front, from an offset; its uplinks
  // come after those of the switches already there.
  const members = [...new Set(targets.map((t) => t.member))];
  const room = new Map(
    members.map((m) => [m, targets.filter((t) => t.member === m && !t.uplink && !t.mgmt).length]),
  );
  const filled = new Map(members.map((m) => [m, { front: 0, uplink: 0 }]));
  const blocks = new Map<string, SourcePort[]>();
  for (const p of ports) {
    const key = `${p.device}|${p.member}`;
    blocks.set(key, [...(blocks.get(key) ?? []), p]);
  }
  const place = new Map<string, { member: number; front: number; uplink: number }>();
  const last = (list: SourcePort[]) => Math.max(0, ...list.map((p) => p.index));
  for (const [key, block] of blocks) {
    const front = block.filter((p) => !p.uplink);
    const needed = last(front.filter((p) => p.use !== 'unused'));
    const fits = (m: number) => filled.get(m)!.front + needed <= room.get(m)!;
    const empty = (m: number) => !filled.get(m)!.front && !filled.get(m)!.uplink;
    const member =
      members.find((m) => empty(m) && fits(m)) ??
      (blocks.size <= members.length ? members.find(empty) : undefined) ??
      members.find(fits);
    if (member === undefined) continue;
    const used = filled.get(member)!;
    place.set(key, { member, ...used });
    used.front += last(front);
    used.uplink += last(
      block.filter((p) => p.uplink && p.use !== 'unused' && !out[portId(p.device, p.port)]?.skip),
    );
  }

  const at = new Map(
    targets.filter((t) => !t.mgmt).map((t) => [`${t.member}|${t.uplink}|${t.index}`, t.name]),
  );
  const give = (p: SourcePort, name: string | undefined): boolean => {
    if (!name || !free.has(name)) return false;
    free.delete(name);
    out[portId(p.device, p.port)] = { port: name };
    return true;
  };
  const rank = { used: 0, reserved: 1, unused: 2 };
  const order = waiting
    .filter((p) => !cabled.includes(p))
    .sort((a, b) => rank[a.use] - rank[b.use]);
  const left = order.filter((p) => {
    // The unused ones wait: the others that did not find their number may need the place.
    if (p.use === 'unused') return true;
    const spot = place.get(`${p.device}|${p.member}`);
    const index = spot && p.index + (p.uplink ? spot.uplink : spot.front);
    return !give(p, spot && at.get(`${spot.member}|${p.uplink}|${index}`));
  });
  for (const p of left) {
    const spot = place.get(`${p.device}|${p.member}`);
    if (p.use === 'unused') {
      const index = spot && p.index + (p.uplink ? spot.uplink : spot.front);
      // A port nobody uses is not worth another place.
      if (!give(p, spot && at.get(`${spot.member}|${p.uplink}|${index}`)))
        out[portId(p.device, p.port)] = { skip: true };
      continue;
    }
    const best = targets
      .filter((t) => free.has(t.name))
      .sort(
        (a, b) =>
          Number(a.uplink !== p.uplink) - Number(b.uplink !== p.uplink) ||
          Number(p.poe && !a.poe) - Number(p.poe && !b.poe) ||
          Number(!!p.medium && a.medium !== p.medium) -
            Number(!!p.medium && b.medium !== p.medium) ||
          Number(a.member !== spot?.member) - Number(b.member !== spot?.member),
      )[0];
    // Without a place the port stays in the list, with the reason.
    if (!give(p, best?.name)) out[portId(p.device, p.port)] = {};
  }
  return out;
}
