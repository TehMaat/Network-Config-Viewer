// Policy lookup across the sites (#30): a flow followed from one device to the next along the
// links of the map. On every device the lookup of part 1 (#21) says whether the flow passes
// and where it goes out; the interface it goes out of, its next hop and the links of the
// correlation give the device on the other side, with the interface the flow comes in from.
// The way back is followed too: a flow that passes but does not come back is a classic problem
// of the VPNs. Where the next step depends on what cannot be known offline (which SD-WAN
// member, which equal route), every possible way is followed, up to a limit, and the ways are
// grouped by outcome. The lookup stops, saying why, when the flow leaves the client, when the
// next device cannot be known, on a loop and after a maximum number of steps.

import type { Infrastructure, Link, LinkEnd, LinkKind } from '../correlate/types';
import { intToIp, ipToInt, parsePrefix, prefixBounds, prefixContains } from '../model/ip';
import { isFirewall, type DeviceModel, type Interface, type LogicalContext } from '../model/types';
import type { DeviceState } from '../show/types';
import { lookupSwitch, type SwitchLookup } from './acl';
import { isCertain, lookupFirewall, type FirewallLookup } from './firewall';
import type { Flow, Tri } from './flow';
import { reversePathCheck, routeLookup, type RouteResult } from './route';

/** The configuration and the shows of a device of the client, by its key in the map. */
export type PathDeviceOf = (
  key: string,
) => { model: DeviceModel; state?: DeviceState | null } | null;

export interface PathOptions {
  /** The device (and VDOM) the flow starts from; otherwise the gateway of the source. */
  start?: { device: string; context?: string };
  /** Steps on one way before stopping: a loop that the visited devices do not catch. */
  maxHops?: number;
  /** Ways followed, going and coming back together: beyond them the answer says so. */
  maxPaths?: number;
}

export const PATH_MAX_HOPS = 16;
export const PATH_MAX_PATHS = 24;

/** How the flow went from a device to the next. */
export interface PathLinkRef {
  /** Links of the map: one, or two through Internet; none for a next hop without a link. */
  ids: string[];
  kind: LinkKind | 'next-hop' | 'vdom-link';
  /** A show confirms every link; otherwise the way is inferred from the configurations. */
  verified: boolean;
  manual?: boolean;
  /** The interface left from, on the previous device. */
  from: string;
  /** The interface come in from, on this device. */
  to: string;
  /** The next hop of the route that chose the way. */
  gateway?: string;
}

export type PathNoteCode =
  /** The reverse path check of FortiOS fails: no route to the source through the ingress. */
  | 'rpf-fails'
  | 'rpf-maybe'
  /** The policy translates the source: the next devices see this address. */
  | 'snat'
  /** The flow is the device's own: no policy, only the route. */
  | 'local-out'
  /** Way back on a firewall: the session of the way there lets the answer pass. */
  | 'session'
  /** Way back on a firewall that the way there did not cross: no session, the answer is dropped. */
  | 'no-session'
  /** Way back on a firewall from another interface than the one the way there left from. */
  | 'asymmetric'
  /** Way back: the translations of the way there undone. */
  | 'nat-undone'
  /**
   * Way back on a firewall whose rules see the answers too (EdgeOS, #63): a rule of the
   * interface the answer comes in from drops it.
   */
  | 'reply-blocked'
  /** The start of the flow: more than one device has the source in a network of its own. */
  | 'start-several'
  /**
   * The tunnel the flow came through has the placeholder of the pre-shared key of a
   * conversion (#71): it cannot come up until the real key is written (#72).
   */
  | 'psk-placeholder';

export interface PathNote {
  code: PathNoteCode;
  names?: string[];
}

/** One device on a way, with the answer of its lookup. */
export interface PathHop {
  device: string;
  hostname: string;
  /** Id of the file of the configuration, to open the views of the device. */
  file: string;
  context: string;
  /** How the flow got here; missing on the first device. */
  link?: PathLinkRef;
  /** The flow as this device sees it, with the interface it comes in from when known. */
  flow: Flow;
  firewall?: FirewallLookup;
  switch?: SwitchLookup;
  /** The interface the flow leaves by on this way. */
  egress?: string;
  /** Whether the flow passes this device. */
  result: Tri;
  notes: PathNote[];
}

/** Where a way ends. */
export type PathEnd =
  /** The destination is in a network of the device: reached. */
  | { kind: 'delivered'; interface: string }
  /** The destination is an address of the device itself. */
  | { kind: 'device'; interface: string }
  /** The last device does not let the flow pass. */
  | { kind: 'blocked' }
  /** The flow leaves the client to Internet. */
  | { kind: 'internet'; interface: string }
  /** The next hop is not a device of the client. */
  | { kind: 'outside'; interface: string; gateway?: string }
  /** The next device depends on what cannot be known offline. */
  | { kind: 'unknown-next'; interface: string; candidates: string[] }
  /**
   * Only the default route of the config leads on, and the device learns routes with BGP or
   * OSPF: without the routing table of the shows the way is a guess.
   */
  | { kind: 'dynamic-route'; interfaces: string[] }
  /** No device has the source in its networks: the start must be chosen. */
  | { kind: 'no-start' }
  | { kind: 'loop' }
  | { kind: 'max-hops' };

export interface FlowPath {
  hops: PathHop[];
  end: PathEnd;
  /** The worst answer of the devices: "no" if one blocks, "maybe" if one may. */
  result: Tri;
}

/**
 * both-ways: the flow arrives and every answer comes back; one-way: it arrives, but an answer
 * is blocked or goes elsewhere; blocked: it does not arrive; leaves: it leaves the client;
 * stopped: the way, there or back, cannot be followed to the end.
 */
export type PathOutcome = 'both-ways' | 'one-way' | 'blocked' | 'leaves' | 'stopped';

export const PATH_OUTCOMES: readonly PathOutcome[] = [
  'both-ways',
  'one-way',
  'blocked',
  'leaves',
  'stopped',
];

export interface PathRoute {
  forward: FlowPath;
  /** The ways back of the answers, when the flow arrives. */
  back: FlowPath[];
  outcome: PathOutcome;
  /** Nothing that cannot be known offline could change the answer. */
  certain: boolean;
}

export interface PathGroup {
  outcome: PathOutcome;
  certain: boolean;
  /** Indexes in the routes. */
  routes: number[];
}

export interface PathLookup {
  flow: Flow;
  /** The devices the flow starts from. */
  starts: { device: string; context: string; how: 'given' | 'source' | 'destination' }[];
  routes: PathRoute[];
  /** The routes grouped by outcome: the ones that work first. */
  groups: PathGroup[];
  /** More ways than the limit: some were not followed. */
  truncated: boolean;
}

// ---- The devices of the client -------------------------------------------------------

interface Owner {
  device: string;
  context: string;
  interface: string;
}

interface Device {
  key: string;
  hostname: string;
  file: string;
  model: DeviceModel;
  state: DeviceState | null;
  firewall: boolean;
  routing: boolean;
}

const FIRST_CONTEXT = (model: DeviceModel) => model.contexts[0]?.name ?? 'root';

function contextOf(device: Device, iface: Interface | undefined): string {
  return (device.model.contexts.length > 1 && iface?.context) || FIRST_CONTEXT(device.model);
}

function contextModel(device: Device, name: string): LogicalContext | undefined {
  return device.model.contexts.find((c) => c.name === name) ?? device.model.contexts[0];
}

/** The interfaces of a device in a context. */
function interfacesIn(device: Device, context: string): Interface[] {
  const multi = device.model.contexts.length > 1;
  return device.model.interfaces.filter((i) => !multi || !i.context || i.context === context);
}

/** Whether a network of an interface holds an address. */
function inNetwork(iface: Interface, ip: number): boolean {
  return iface.ipv4.some((a) => {
    const [first, last] = prefixBounds({ ip: a.ip, prefix: a.prefix });
    return ip >= first && ip <= last;
  });
}

/** The devices of the map with their models, and who owns each address. */
class Client {
  readonly devices = new Map<string, Device>();
  private readonly owners = new Map<number, Owner[]>();
  /** Public addresses of VIPs: a flow from Internet comes in to them. */
  private readonly vips = new Map<number, Owner[]>();
  /** Interfaces with a link to Internet, by device. */
  private readonly internet = new Map<string, Link[]>();

  constructor(
    readonly infra: Infrastructure,
    deviceOf: PathDeviceOf,
  ) {
    /** The virtual addresses of HSRP and VRRP (#77): the switch with the highest priority first. */
    const virtual: { ip: number; priority: number; owner: Owner }[] = [];
    for (const d of infra.devices) {
      // The FortiSwitches managed by a FortiGate do not route: the flow does not stop there.
      if (d.managedBy) continue;
      const input = deviceOf(d.key);
      if (!input) continue;
      const model = input.model;
      const firewall = isFirewall(model);
      const device: Device = {
        key: d.key,
        hostname: d.hostname,
        file: d.file,
        model,
        state: input.state ?? null,
        firewall,
        routing: firewall || model.features.includes('ip-routing'),
      };
      this.devices.set(d.key, device);
      for (const iface of model.interfaces) {
        if (iface.shutdown) continue;
        for (const a of iface.ipv4) {
          const ip = ipToInt(a.ip);
          if (ip === null) continue;
          const list = this.owners.get(ip) ?? [];
          list.push({ device: d.key, context: contextOf(device, iface), interface: iface.name });
          this.owners.set(ip, list);
        }
        for (const v of iface.virtualIps ?? []) {
          const ip = ipToInt(v.ip);
          if (ip === null) continue;
          const owner = {
            device: d.key,
            context: contextOf(device, iface),
            interface: iface.name,
          };
          virtual.push({ ip, priority: v.priority ?? 100, owner });
        }
      }
      for (const ctx of model.contexts) {
        for (const vip of ctx.vips) {
          const ext = vip.extip ? ipToInt(vip.extip.split('-')[0]!.trim()) : null;
          if (ext === null) continue;
          const list = this.vips.get(ext) ?? [];
          list.push({ device: d.key, context: ctx.name, interface: vip.extintf ?? '' });
          this.vips.set(ext, list);
        }
        // The mapped addresses of static NAT rules (ASA, Junos) and the public addresses of
        // Junos destination NAT are reached from outside like VIPs.
        const interfaceOf = (name: string | undefined) =>
          name
            ? (model.interfaces.find((i) => i.nameif === name)?.name ??
              ctx.zones.find((z) => z.name === name)?.interfaces[0] ??
              '')
            : '';
        for (const rule of ctx.natRules ?? []) {
          if (rule.identity || !rule.enabled) continue;
          const reached =
            rule.type === 'static'
              ? { names: rule.translatedSource?.names ?? [], on: rule.mappedInterface }
              : rule.direction === 'destination'
                ? { names: rule.originalDestination?.names ?? [], on: rule.ingressInterfaces?.[0] }
                : null;
          if (!reached) continue;
          for (const name of reached.names) {
            const a = ctx.addresses.find((x) => x.name === name);
            const ext = a?.subnet?.prefix === 32 ? ipToInt(a.subnet.ip) : null;
            if (ext === null || ext === undefined) continue;
            const list = this.vips.get(ext) ?? [];
            if (list.some((o) => o.device === d.key && o.context === ctx.name)) continue;
            list.push({ device: d.key, context: ctx.name, interface: interfaceOf(reached.on) });
            this.vips.set(ext, list);
          }
        }
      }
    }
    for (const v of virtual.sort((x, y) => y.priority - x.priority))
      this.owners.set(v.ip, [...(this.owners.get(v.ip) ?? []), v.owner]);
    for (const link of infra.links) {
      if (link.kind !== 'internet') continue;
      const list = this.internet.get(link.a.node) ?? [];
      list.push(link);
      this.internet.set(link.a.node, list);
    }
  }

  ownersOf(ip: number): Owner[] {
    return this.owners.get(ip) ?? [];
  }

  vipOwners(ip: number): Owner[] {
    return this.vips.get(ip) ?? [];
  }

  internetLink(device: string, iface: string): Link | undefined {
    return this.internet.get(device)?.find((l) => l.a.interface === iface);
  }

  internetLinks(device: string): Link[] {
    return this.internet.get(device) ?? [];
  }

  /** The links between two devices. */
  linksBetween(a: string, b: string): Link[] {
    return this.infra.links.filter(
      (l) => (l.a.node === a && l.b.node === b) || (l.a.node === b && l.b.node === a),
    );
  }
}

// ---- From one device to the next -----------------------------------------------------

/** What is past the interface a flow leaves by. */
type Next =
  | { kind: 'device'; device: string; context: string; ingress: string; link: PathLinkRef }
  | { kind: 'delivered' }
  | { kind: 'internet' }
  | { kind: 'outside'; gateway?: string }
  | { kind: 'unknown'; candidates: string[] };

const endName = (end: LinkEnd) => end.tunnel ?? end.interface;

/** A tunnel name of a link end, without the number of a dial-up instance. */
function sameTunnel(end: LinkEnd, name: string): boolean {
  const t = end.tunnel;
  return !!t && (t === name || t.replace(/_\d+$/, '') === name);
}

/** The link of the map that carries a step, and how sure it is. */
function linkRef(
  client: Client,
  from: { device: string; interface: string },
  to: Owner,
  gateway: string | undefined,
): PathLinkRef {
  const candidates = client.linksBetween(from.device, to.device).filter((l) => {
    const here = l.a.node === from.device ? l.a : l.b;
    const there = l.a.node === from.device ? l.b : l.a;
    const hereOk = endName(here) === from.interface || sameTunnel(here, from.interface);
    const thereOk = endName(there) === to.interface || sameTunnel(there, to.interface);
    // A shortcut names the tunnel only on the side that opened it.
    const tunnel =
      (l.kind === 'shortcut' || l.kind === 'ipsec') &&
      (here.tunnel ? hereOk : thereOk) &&
      (!here.tunnel || !there.tunnel);
    return (hereOk && thereOk) || tunnel;
  });
  // The link that carries packets first: the tunnel, the shortcut, the network, the cable.
  const order: LinkKind[] = ['shortcut', 'ipsec', 'subnet', 'ospf', 'lag', 'cable', 'wan'];
  candidates.sort((x, y) => order.indexOf(x.kind) - order.indexOf(y.kind));
  const link = candidates.find((l) => order.includes(l.kind));
  const base = { from: from.interface, to: to.interface, ...(gateway ? { gateway } : {}) };
  // Two VDOMs of the same device: a VDOM link, inside the device and not on the map.
  if (!link && from.device === to.device)
    return { ids: [], kind: 'vdom-link', verified: false, ...base };
  if (!link) return { ids: [], kind: 'next-hop', verified: false, ...base };
  return {
    ids: [link.id],
    kind: link.kind,
    verified: link.verified,
    ...(link.manual || link.confirmed ? { manual: true } : {}),
    ...base,
  };
}

/** The owners of an address among the devices linked to a device, or all of them. */
function pickOwners(client: Client, device: string, owners: readonly Owner[]): Owner[] {
  const linked = owners.filter(
    (o) => o.device === device || client.linksBetween(device, o.device).length > 0,
  );
  return linked.length > 0 ? linked : [...owners];
}

/** The tunnel of a device on the interface of a link end without a tunnel (a shortcut). */
function tunnelOn(device: Device, context: string, end: LinkEnd): string | undefined {
  const ctx = contextModel(device, context);
  return ctx?.ipsec.find((t) => t.interface === end.interface)?.name;
}

/** The device past the interface a flow leaves by, from the next hop and the links. */
function nextOf(
  client: Client,
  device: Device,
  context: string,
  egressName: string,
  gateway: string | undefined,
  destination: number,
): Next[] {
  let egress = egressName;
  const iface = device.model.interfaces.find((i) => i.name === egress);
  // The destination is in a network of the interface: reached, unless it is an address of
  // another device of the client in that network.
  if (iface && inNetwork(iface, destination)) {
    const owner = client
      .ownersOf(destination)
      .find((o) => o.device !== device.key || o.context !== context);
    if (!owner) return [{ kind: 'delivered' }];
    return [
      {
        kind: 'device',
        device: owner.device,
        context: owner.context,
        ingress: owner.interface,
        link: linkRef(client, { device: device.key, interface: egress }, owner, undefined),
      },
    ];
  }
  const internet = client.internetLink(device.key, egress);
  const gatewayIp = gateway ? ipToInt(gateway) : null;
  if (gatewayIp !== null) {
    const owners = pickOwners(
      client,
      device.key,
      client.ownersOf(gatewayIp).filter((o) => o.device !== device.key || o.context !== context),
    );
    if (owners.length > 0) {
      return owners.map((o) => ({
        kind: 'device',
        device: o.device,
        context: o.context,
        ingress: o.interface,
        link: linkRef(client, { device: device.key, interface: egress }, o, gateway),
      }));
    }
  }
  // An IPsec tunnel: the device on the other side of its links. A policy-based tunnel (ASA
  // crypto map) is not an interface: the flow leaves by the interface of the tunnel, and the
  // tunnel whose selectors hold the destination takes it.
  const ctx = contextModel(device, context);
  const selects = (t: LogicalContext['ipsec'][number]) =>
    t.phase2.some((p) => {
      const prefix = p.dstSubnet ? parsePrefix(p.dstSubnet) : null;
      return prefix !== null && prefixContains(prefix, destination);
    });
  // A Junos tunnel interface (st0.0) carries the VPNs bound to it: by their selectors when
  // there are more than one.
  const bound = ctx?.ipsec.filter((t) => t.bindInterface === egress) ?? [];
  const tunnel =
    ctx?.ipsec.find((t) => t.name === egress)?.name ??
    (bound.length > 1 ? (bound.find(selects) ?? bound[0]) : bound[0])?.name ??
    ctx?.ipsec.find(
      (t) =>
        t.interface === egress &&
        !t.bindInterface &&
        !device.model.interfaces.some((i) => i.name === t.name) &&
        selects(t),
    )?.name;
  if (tunnel) {
    egress = tunnel;
    const ends: { owner: Owner; link: Link }[] = [];
    for (const l of client.infra.links) {
      if (l.kind !== 'ipsec' && l.kind !== 'shortcut') continue;
      for (const [here, there] of [
        [l.a, l.b],
        [l.b, l.a],
      ] as const) {
        if (here.node !== device.key || !sameTunnel(here, egress)) continue;
        const peer = client.devices.get(there.node);
        if (!peer) continue;
        const peerContext = there.context ?? FIRST_CONTEXT(peer.model);
        let name = there.tunnel?.replace(/_\d+$/, '') ?? tunnelOn(peer, peerContext, there);
        if (!name) continue;
        // A policy-based tunnel of the peer: the flow comes in from its interface, unless the
        // tunnel is in a zone of its own (Sophos), where the rules see it by its name. A Junos
        // VPN: from the tunnel interface it is bound to.
        if (!peer.model.interfaces.some((i) => i.name === name)) {
          const t = contextModel(peer, peerContext)?.ipsec.find((x) => x.name === name);
          if (t?.bindInterface) name = t.bindInterface;
          else if (t?.interface && !t.zone) name = t.interface;
        }
        if (ends.some((e) => e.owner.device === there.node && e.owner.interface === name)) continue;
        ends.push({
          owner: { device: there.node, context: peerContext, interface: name },
          link: l,
        });
      }
    }
    let chosen = ends;
    if (ends.length > 1) {
      // A hub with many dial-up peers, a spoke with shortcuts: the peer that has the
      // destination in its networks, otherwise the static tunnel to the hub.
      chosen = ends.filter((e) => {
        const d = client.devices.get(e.owner.device)!;
        return (
          interfacesIn(d, e.owner.context).some((i) => inNetwork(i, destination)) ||
          routeLookup(d.model, e.owner.context, intToIp(destination), d.state).routes.some(
            (r) => r.type === 'connected' || r.type === 'C',
          )
        );
      });
      if (chosen.length === 0) {
        const hubs = ends.filter((e) => e.link.kind === 'ipsec');
        if (hubs.length === 1) chosen = hubs;
      }
      if (chosen.length === 0)
        return [{ kind: 'unknown', candidates: ends.map((e) => e.owner.device) }];
    }
    if (chosen.length > 0) {
      return chosen.map(({ owner, link }) => ({
        kind: 'device',
        device: owner.device,
        context: owner.context,
        ingress: owner.interface,
        link: {
          ids: [link.id],
          kind: link.kind,
          verified: link.verified,
          ...(link.manual || link.confirmed ? { manual: true } : {}),
          from: egress,
          to: owner.interface,
          ...(gateway ? { gateway } : {}),
        },
      }));
    }
  }
  // Through Internet: to a public address of another device of the client, or out.
  if (internet) {
    const owners = [...client.ownersOf(destination), ...client.vipOwners(destination)].filter(
      (o) => o.device !== device.key,
    );
    if (owners.length > 0) {
      return owners.map((o) => {
        const entry =
          client.internetLinks(o.device).find((l) => l.a.interface === o.interface) ??
          client.internetLinks(o.device).find((l) => l.a.context === o.context) ??
          client.internetLinks(o.device)[0];
        const ingress = o.interface || entry?.a.interface || '';
        return {
          kind: 'device',
          device: o.device,
          context: entry?.a.context && !o.interface ? entry.a.context : o.context,
          ingress,
          link: {
            ids: [internet.id, ...(entry ? [entry.id] : [])],
            kind: 'internet',
            verified: false,
            from: egress,
            to: ingress,
            ...(gateway ? { gateway } : {}),
          },
        };
      });
    }
    return [{ kind: 'internet' }];
  }
  return [{ kind: 'outside', ...(gateway ? { gateway } : {}) }];
}

// ---- The lookup on one device --------------------------------------------------------

/** The next hop of a route that leaves by an interface. */
function gatewayOf(
  routes: readonly { interfaces: string[]; gateway?: string }[] | undefined,
  egress: string,
): string | undefined {
  return (
    routes?.find((r) => r.interfaces.includes(egress) && r.gateway)?.gateway ??
    // A route with only a next hop ("ip route 0.0.0.0 0.0.0.0 10.2.254.1"): the interface
    // came from the connected network that holds it.
    routes?.find((r) => r.interfaces.length === 0 && r.gateway)?.gateway
  );
}

/** The way out comes only from the default route of the config of a device that learns routes. */
function guessed(how: string, route: RouteResult | undefined): boolean {
  return (
    how === 'route' &&
    !!route?.dynamic &&
    route.routes.length > 0 &&
    route.routes.every((r) => r.prefix.prefix === 0)
  );
}

interface DeviceStep {
  hop: PathHop;
  /** The interfaces the flow may leave by, each with its next hop. */
  exits: { interface: string; gateway?: string }[];
  /** The flow seen by the next devices: after a VIP, after a source NAT. */
  after: Flow;
  end?: PathEnd;
}

function firewallStep(
  device: Device,
  context: string,
  flow: Flow,
  link: PathLinkRef | undefined,
): DeviceStep {
  const notes: PathNote[] = [];
  const lookup = lookupFirewall(device.model, context, flow, device.state);
  const ctx = contextModel(device, context);
  const hop: PathHop = {
    device: device.key,
    hostname: device.hostname,
    file: device.file,
    context,
    ...(link ? { link } : {}),
    flow,
    firewall: lookup,
    result: 'yes',
    notes,
  };
  const d = lookup.decision;
  if (d.kind === 'local-in') {
    return { hop, exits: [], after: flow, end: { kind: 'device', interface: d.interface } };
  }
  let after: Flow = { ...flow };
  delete after.ingress;
  if (lookup.vip) {
    after.destination = lookup.vip.destination;
    if (lookup.vip.port !== undefined) after.port = lookup.vip.port;
  }
  if (lookup.nat?.destination) {
    after.destination = lookup.nat.destination.destination;
    if (lookup.nat.destination.port !== undefined) after.port = lookup.nat.destination.port;
  }
  let exits: { interface: string; gateway?: string }[];
  if (d.kind === 'local-out') {
    // The device's own flow: no policy, the route chooses the way.
    notes.push({ code: 'local-out' });
    const route = routeLookup(device.model, context, flow.destination, device.state);
    exits = route.interfaces.map((i) => {
      const gateway = gatewayOf(route.routes, i);
      return { interface: i, ...(gateway ? { gateway } : {}) };
    });
    return { hop, exits, after };
  }
  hop.result =
    lookup.verdict === 'accept'
      ? isCertain(lookup)
        ? 'yes'
        : 'maybe'
      : lookup.verdict === 'deny'
        ? isCertain(lookup)
          ? 'no'
          : 'maybe'
        : 'maybe';
  // The reverse path check, where the flow comes in from a link: FortiOS does it by default; on
  // an ASA it is off unless "ip verify reverse-path" asks for it.
  if (flow.ingress && link && device.model.os === 'fortios') {
    const rpf = reversePathCheck(device.model, context, flow.source, flow.ingress, device.state);
    if (rpf === 'no') {
      notes.push({ code: 'rpf-fails', names: [flow.ingress] });
      hop.result = 'no';
    } else if (rpf === 'maybe') {
      notes.push({ code: 'rpf-maybe', names: [flow.ingress] });
      if (hop.result === 'yes') hop.result = 'maybe';
    }
  }
  // Denied, even if a policy that cannot be judged offline might let it pass: it stops here.
  if (hop.result === 'no' || lookup.verdict === 'deny')
    return { hop, exits: [], after, end: { kind: 'blocked' } };
  if (guessed(lookup.egress.how, lookup.egress.route)) {
    const interfaces = lookup.egress.interfaces;
    return { hop, exits: [], after, end: { kind: 'dynamic-route', interfaces } };
  }
  // The source NAT of the policy: the next devices see the address of the interface or the pool.
  if (d.kind === 'policy' && d.policy.nat) {
    const pool = d.policy.ippool
      ? ctx?.ippools.find((p) => d.policy.poolname.includes(p.name))?.startip
      : undefined;
    const out = lookup.egress.interfaces.length === 1 ? lookup.egress.interfaces[0] : undefined;
    const address =
      pool ?? device.model.interfaces.find((i) => i.name === out)?.ipv4[0]?.ip ?? undefined;
    if (address) {
      after = { ...after, source: address };
      notes.push({ code: 'snat', names: [address] });
    }
  }
  // The source NAT of a NAT table (ASA).
  const snat = lookup.nat?.source;
  if (snat?.address) {
    after = { ...after, source: snat.address };
    notes.push({ code: 'snat', names: [snat.address] });
  }
  const e = lookup.egress;
  const sdwanGateway = (i: string) =>
    ctx?.sdwan?.members.find((m) => m.interface === i && m.gateway)?.gateway;
  exits = e.interfaces.map((i) => {
    const gateway =
      e.how === 'policy-route'
        ? e.policyRoute?.gateway
        : (gatewayOf(e.route?.routes, i) ?? sdwanGateway(i));
    return { interface: i, ...(gateway ? { gateway } : {}) };
  });
  return { hop, exits, after };
}

function switchStep(
  device: Device,
  context: string,
  flow: Flow,
  link: PathLinkRef | undefined,
): DeviceStep {
  const lookup = lookupSwitch(device.model, flow, device.state);
  const hop: PathHop = {
    device: device.key,
    hostname: device.hostname,
    file: device.file,
    context,
    ...(link ? { link } : {}),
    flow,
    switch: lookup,
    result:
      lookup.verdict === 'deny'
        ? lookup.certain
          ? 'no'
          : 'maybe'
        : lookup.verdict === 'accept' && lookup.certain
          ? 'yes'
          : 'maybe',
    notes: [],
  };
  const after: Flow = { ...flow };
  delete after.ingress;
  const d = lookup.decision;
  if (d.kind === 'local-in')
    return { hop, exits: [], after, end: { kind: 'device', interface: d.interface } };
  if (hop.result === 'no' || lookup.verdict === 'deny')
    return { hop, exits: [], after, end: { kind: 'blocked' } };
  const e = lookup.egress;
  if (guessed(e.how, e.route)) {
    return { hop, exits: [], after, end: { kind: 'dynamic-route', interfaces: e.interfaces } };
  }
  const exits = e.interfaces.map((i) => {
    const gateway = e.how === 'pbr' ? e.pbr?.nextHop : gatewayOf(e.route?.routes, i);
    return { interface: i, ...(gateway ? { gateway } : {}) };
  });
  return { hop, exits, after };
}

// ---- Following the ways --------------------------------------------------------------

interface Walk {
  client: Client;
  maxHops: number;
  maxPaths: number;
  /** Ways found so far, there and back together. */
  count: number;
  truncated: boolean;
}

function pathResult(hops: readonly PathHop[]): Tri {
  if (hops.some((h) => h.result === 'no')) return 'no';
  return hops.some((h) => h.result === 'maybe') ? 'maybe' : 'yes';
}

function finish(walk: Walk, out: FlowPath[], hops: PathHop[], end: PathEnd): void {
  if (walk.count >= walk.maxPaths) {
    walk.truncated = true;
    return;
  }
  walk.count++;
  out.push({ hops, end, result: pathResult(hops) });
}

/** How a way ends past an interface that leads to no device of the client. */
function endOf(next: Exclude<Next, { kind: 'device' }>, exit: { interface: string }): PathEnd {
  switch (next.kind) {
    case 'delivered':
    case 'internet':
      return { kind: next.kind, interface: exit.interface };
    case 'outside':
      return {
        kind: 'outside',
        interface: exit.interface,
        ...(next.gateway ? { gateway: next.gateway } : {}),
      };
    case 'unknown':
      return { kind: 'unknown-next', interface: exit.interface, candidates: next.candidates };
  }
}

const visitKey = (device: string, context: string, ingress: string | undefined) =>
  `${device}|${context}|${ingress ?? ''}`;

/** The way there, from a device, branching on every interface the flow may leave by. */
function forward(
  walk: Walk,
  out: FlowPath[],
  hops: PathHop[],
  visited: Set<string>,
  at: { device: string; context: string; flow: Flow; link?: PathLinkRef },
): void {
  if (walk.count >= walk.maxPaths) {
    walk.truncated = true;
    return;
  }
  const device = walk.client.devices.get(at.device);
  if (!device) return;
  const key = visitKey(at.device, at.context, at.flow.ingress);
  if (visited.has(key)) return finish(walk, out, hops, { kind: 'loop' });
  if (hops.length >= walk.maxHops) return finish(walk, out, hops, { kind: 'max-hops' });
  const step = device.firewall
    ? firewallStep(device, at.context, at.flow, at.link)
    : switchStep(device, at.context, at.flow, at.link);
  if (step.end) return finish(walk, out, [...hops, step.hop], step.end);
  if (step.exits.length === 0) return finish(walk, out, [...hops, step.hop], { kind: 'blocked' });
  const destination = ipToInt(step.after.destination) ?? 0;
  const seen = new Set([...visited, key]);
  for (const exit of step.exits) {
    const hop: PathHop = { ...step.hop, egress: exit.interface, notes: [...step.hop.notes] };
    const path = [...hops, hop];
    for (const next of nextOf(
      walk.client,
      device,
      at.context,
      exit.interface,
      exit.gateway,
      destination,
    )) {
      if (next.kind === 'device') {
        forward(walk, out, path, seen, {
          device: next.device,
          context: next.context,
          flow: { ...step.after, ingress: next.ingress },
          link: next.link,
        });
      } else finish(walk, out, path, endOf(next, exit));
    }
  }
}

/** The answer of a flow as one device sees it: source and destination swapped. */
function answerOf(flow: Flow): Flow {
  return {
    source: flow.destination,
    destination: flow.source,
    protocol: flow.protocol,
    ...(flow.sourcePort !== undefined ? { port: flow.sourcePort } : {}),
    ...(flow.port !== undefined ? { sourcePort: flow.port } : {}),
    reply: true,
  };
}

/**
 * The way back of the answers of a way there that arrives. A firewall lets an answer pass with
 * the session of the way there: only if it comes in from the interface the flow left by, and
 * then it goes back where the flow came from. A switch has no session: its access lists and
 * its routes decide again.
 */
function backward(walk: Walk, way: FlowPath): FlowPath[] {
  const out: FlowPath[] = [];
  const last = way.hops.length - 1;
  const lastHop = way.hops[last]!;
  // The answer leaves the destination: it comes in to the last device from where the flow left.
  const arrival = way.end.kind === 'device' ? undefined : lastHop.egress;
  const natDestination = lastHop.firewall?.nat?.destination;
  const after = natDestination
    ? {
        ...lastHop.flow,
        destination: natDestination.destination,
        ...(natDestination.port !== undefined ? { port: natDestination.port } : {}),
      }
    : lastHop.firewall?.vip
      ? {
          ...lastHop.flow,
          destination: lastHop.firewall.vip.destination,
          ...(lastHop.firewall.vip.port !== undefined ? { port: lastHop.firewall.vip.port } : {}),
        }
      : lastHop.flow;
  const answer = answerOf(after);
  back(walk, way, out, [], new Set(), {
    device: lastHop.device,
    context: lastHop.context,
    flow: arrival ? { ...answer, ingress: arrival } : answer,
  });
  return out;
}

function back(
  walk: Walk,
  way: FlowPath,
  out: FlowPath[],
  hops: PathHop[],
  visited: Set<string>,
  at: { device: string; context: string; flow: Flow; link?: PathLinkRef },
): void {
  if (walk.count >= walk.maxPaths) {
    walk.truncated = true;
    return;
  }
  const device = walk.client.devices.get(at.device);
  if (!device) return;
  const key = visitKey(at.device, at.context, at.flow.ingress);
  if (visited.has(key)) return finish(walk, out, hops, { kind: 'loop' });
  if (hops.length >= walk.maxHops) return finish(walk, out, hops, { kind: 'max-hops' });
  const seen = new Set([...visited, key]);

  if (device.firewall) {
    // The session of the way there, on the same device and VDOM.
    let j = -1;
    for (let i = way.hops.length - 1; i >= 0; i--) {
      const h = way.hops[i]!;
      if (h.device === at.device && h.context === at.context) {
        j = i;
        break;
      }
    }
    const hop: PathHop = {
      device: device.key,
      hostname: device.hostname,
      file: device.file,
      context: at.context,
      ...(at.link ? { link: at.link } : {}),
      flow: at.flow,
      result: 'yes',
      notes: [],
    };
    if (j < 0) {
      hop.result = 'no';
      hop.notes.push({ code: 'no-session' });
      return finish(walk, out, [...hops, hop], { kind: 'blocked' });
    }
    const there = way.hops[j]!;
    const arrival = at.flow.ingress;
    if (arrival !== undefined && arrival !== there.egress) {
      hop.result = 'no';
      hop.notes.push({ code: 'asymmetric', names: [arrival, there.egress ?? ''] });
      return finish(walk, out, [...hops, hop], { kind: 'blocked' });
    }
    hop.notes.push({ code: 'session' });
    const leave = there.flow.ingress ?? there.firewall?.ingress.interfaces[0];
    const ctx = device.model.contexts.find((c) => c.name === at.context);
    if (ctx?.replyRules && arrival !== undefined) {
      // The rules see the answer too, with the destination of the way there already given
      // back (the source NAT is undone before the rules, the destination NAT after them).
      const answer: Flow = {
        ...at.flow,
        destination: there.flow.source,
        reply: true,
        ingress: arrival,
        ...(leave ? { egress: leave } : {}),
      };
      const lookup = lookupFirewall(device.model, at.context, answer, device.state);
      hop.firewall = lookup;
      if (lookup.verdict !== 'accept') {
        hop.result = lookup.verdict === 'deny' ? 'no' : 'maybe';
        const decided = lookup.decision.kind === 'policy' ? lookup.decision.policy : undefined;
        hop.notes.push({
          code: 'reply-blocked',
          names: decided ? [decided.ruleset ?? '', decided.name ?? String(decided.id)] : [],
        });
        if (lookup.verdict === 'deny')
          return finish(walk, out, [...hops, hop], { kind: 'blocked' });
      }
    }
    // The translations of the way there undone: the answer goes back to the original addresses.
    let flow: Flow = { ...at.flow };
    delete flow.ingress;
    if (
      there.firewall?.vip ||
      (there.firewall?.nat?.destination && !there.firewall.nat.destination.identity) ||
      there.notes.some((n) => n.code === 'snat')
    ) {
      flow = { ...flow, source: there.flow.destination, destination: there.flow.source };
      if (there.flow.port !== undefined) flow.sourcePort = there.flow.port;
      hop.notes.push({ code: 'nat-undone' });
    }
    if (leave) hop.egress = leave;
    const path = [...hops, hop];
    if (j === 0) {
      // Back on the first device: the answer leaves where the source is.
      return finish(walk, out, path, { kind: 'delivered', interface: leave ?? '' });
    }
    const previous = way.hops[j - 1]!;
    const link = there.link;
    return back(walk, way, out, path, seen, {
      device: previous.device,
      context: previous.context,
      flow: { ...flow, ...(previous.egress ? { ingress: previous.egress } : {}) },
      ...(link ? { link: { ...link, from: link.to, to: link.from } } : {}),
    });
  }

  // A switch: its access lists and its routes decide again. An answer of the switch itself
  // only follows its routes: its access lists filter what passes through it.
  let step: DeviceStep;
  if (at.flow.ingress === undefined) {
    const route = routeLookup(device.model, at.context, at.flow.destination, device.state);
    step = {
      hop: {
        device: device.key,
        hostname: device.hostname,
        file: device.file,
        context: at.context,
        ...(at.link ? { link: at.link } : {}),
        flow: at.flow,
        result: 'yes',
        notes: [{ code: 'local-out' }],
      },
      exits: route.interfaces.map((i) => {
        const gateway = gatewayOf(route.routes, i);
        return { interface: i, ...(gateway ? { gateway } : {}) };
      }),
      after: at.flow,
    };
  } else {
    step = switchStep(device, at.context, at.flow, at.link);
    if (step.end) return finish(walk, out, [...hops, step.hop], step.end);
  }
  const exits = step.exits;
  if (exits.length === 0) return finish(walk, out, [...hops, step.hop], { kind: 'blocked' });
  const destination = ipToInt(at.flow.destination) ?? 0;
  for (const exit of exits) {
    const hop: PathHop = { ...step.hop, egress: exit.interface, notes: [...step.hop.notes] };
    const path = [...hops, hop];
    for (const next of nextOf(
      walk.client,
      device,
      at.context,
      exit.interface,
      exit.gateway,
      destination,
    )) {
      if (next.kind === 'device') {
        back(walk, way, out, path, seen, {
          device: next.device,
          context: next.context,
          flow: { ...step.after, ingress: next.ingress },
          link: next.link,
        });
      } else finish(walk, out, path, endOf(next, exit));
    }
  }
}

// ---- Where the flow starts -----------------------------------------------------------

function findStarts(client: Client, flow: Flow, options: PathOptions): PathLookup['starts'] {
  if (options.start) {
    const device = client.devices.get(options.start.device);
    if (!device) return [];
    return [
      {
        device: device.key,
        context: options.start.context ?? FIRST_CONTEXT(device.model),
        how: 'given',
      },
    ];
  }
  const source = ipToInt(flow.source.trim());
  if (source === null) return [];
  // The gateways of the source: devices that route, with the source in a network of theirs,
  // the most specific network first.
  let best = -1;
  let starts: PathLookup['starts'] = [];
  for (const device of client.devices.values()) {
    if (!device.routing) continue;
    for (const iface of device.model.interfaces) {
      if (iface.shutdown) continue;
      for (const a of iface.ipv4) {
        const [first, last] = prefixBounds({ ip: a.ip, prefix: a.prefix });
        if (source < first || source > last || a.prefix < 1) continue;
        const start = {
          device: device.key,
          context: contextOf(device, iface),
          how: 'source' as const,
        };
        if (a.prefix > best) {
          best = a.prefix;
          starts = [start];
        } else if (
          a.prefix === best &&
          !starts.some((s) => s.device === start.device && s.context === start.context)
        ) {
          starts.push(start);
        }
      }
    }
  }
  if (starts.length > 0) return starts;
  // A source outside the client: the flow comes in where the destination is public.
  const destination = ipToInt(flow.destination.trim());
  if (destination === null) return [];
  const owners = [...client.ownersOf(destination), ...client.vipOwners(destination)];
  const out: PathLookup['starts'] = [];
  for (const o of owners) {
    if (!client.internetLinks(o.device).length) continue;
    if (out.some((s) => s.device === o.device && s.context === o.context)) continue;
    out.push({ device: o.device, context: o.context, how: 'destination' });
  }
  return out;
}

// ---- The lookup ----------------------------------------------------------------------

/** The IPsec tunnel of a device named as a link end: its phase 1 or the interface it is bound to. */
function tunnelNamed(device: Device | undefined, name: string) {
  const base = name.replace(/_\d+$/, '');
  for (const ctx of device?.model.contexts ?? []) {
    const t = ctx.ipsec.find((x) => x.name === base || x.bindInterface === base);
    if (t) return t;
  }
  return undefined;
}

/**
 * The hops come through a tunnel whose key is still the placeholder of a conversion (#72): the
 * tunnel cannot come up, so the flow may not pass there until the key is written.
 */
function markPlaceholders(client: Client, path: FlowPath): void {
  path.hops.forEach((hop, n) => {
    const link = hop.link;
    if (!link || (link.kind !== 'ipsec' && link.kind !== 'shortcut')) return;
    const prev = n > 0 ? client.devices.get(path.hops[n - 1]!.device) : undefined;
    const here = client.devices.get(hop.device);
    const names = [
      ...(tunnelNamed(prev, link.from)?.pskPlaceholder ? [prev!.hostname] : []),
      ...(tunnelNamed(here, link.to)?.pskPlaceholder ? [here!.hostname] : []),
    ];
    if (names.length === 0) return;
    hop.notes.push({ code: 'psk-placeholder', names });
    if (hop.result === 'yes') hop.result = 'maybe';
  });
  path.result = pathResult(path.hops);
}

function outcomeOf(route: Omit<PathRoute, 'outcome' | 'certain'>): PathOutcome {
  const f = route.forward;
  if (f.result === 'no' || f.end.kind === 'blocked') return 'blocked';
  if (f.end.kind === 'internet' || f.end.kind === 'outside') return 'leaves';
  if (f.end.kind !== 'delivered' && f.end.kind !== 'device') return 'stopped';
  if (route.back.length === 0) return 'stopped';
  if (
    route.back.some(
      (b) =>
        b.result === 'no' ||
        b.end.kind === 'blocked' ||
        b.end.kind === 'internet' ||
        b.end.kind === 'outside',
    )
  )
    return 'one-way';
  if (route.back.some((b) => b.end.kind !== 'delivered' && b.end.kind !== 'device'))
    return 'stopped';
  return 'both-ways';
}

/**
 * A flow followed across the devices of the client, there and back, from the gateway of its
 * source (or the device given) to the device that has its destination.
 */
export function lookupPath(
  infra: Infrastructure,
  deviceOf: PathDeviceOf,
  flow: Flow,
  options: PathOptions = {},
): PathLookup {
  const client = new Client(infra, deviceOf);
  const walk: Walk = {
    client,
    maxHops: options.maxHops ?? PATH_MAX_HOPS,
    maxPaths: options.maxPaths ?? PATH_MAX_PATHS,
    count: 0,
    truncated: false,
  };
  const base: Flow = { ...flow };
  delete base.ingress;
  delete base.egress;
  delete base.reply;
  const starts = findStarts(client, base, options);
  const ways: FlowPath[] = [];
  if (starts.length === 0) {
    ways.push({ hops: [], end: { kind: 'no-start' }, result: 'maybe' });
  }
  for (const s of starts) {
    // From Internet the flow comes in from the interface of the destination, or of the VIP.
    let ingress: string | undefined;
    if (s.how === 'destination') {
      const destination = ipToInt(base.destination) ?? 0;
      const owner = [...client.ownersOf(destination), ...client.vipOwners(destination)].find(
        (o) => o.device === s.device && o.context === s.context,
      );
      ingress =
        (owner?.interface && client.internetLink(s.device, owner.interface)
          ? owner.interface
          : undefined) ??
        client.internetLinks(s.device).find((l) => (l.a.context ?? s.context) === s.context)?.a
          .interface;
    }
    const before = ways.length;
    forward(walk, ways, [], new Set(), {
      device: s.device,
      context: s.context,
      flow: ingress ? { ...base, ingress } : base,
    });
    if (starts.length > 1) {
      for (const w of ways.slice(before)) {
        w.hops[0]?.notes.push({
          code: 'start-several',
          names: starts.map((x) => client.devices.get(x.device)?.hostname ?? x.device),
        });
      }
    }
  }
  for (const w of ways) markPlaceholders(client, w);
  const routes: PathRoute[] = ways.map((w) => {
    const arrived = w.result !== 'no' && (w.end.kind === 'delivered' || w.end.kind === 'device');
    const back = arrived ? backward(walk, w) : [];
    for (const b of back) markPlaceholders(client, b);
    const partial = { forward: w, back };
    const outcome = outcomeOf(partial);
    // Blocked: certain when the device that stops it is. Otherwise nothing may be uncertain.
    const maybe = [w, ...back].some((p) => p.hops.some((h) => h.result === 'maybe'));
    const certain =
      outcome === 'blocked' ? w.hops.at(-1)?.result === 'no' : outcome !== 'stopped' && !maybe;
    return { ...partial, outcome, certain };
  });
  const groups: PathGroup[] = [];
  for (const outcome of PATH_OUTCOMES) {
    for (const certain of [true, false]) {
      const indexes = routes
        .map((r, i) => (r.outcome === outcome && r.certain === certain ? i : -1))
        .filter((i) => i >= 0);
      if (indexes.length > 0) groups.push({ outcome, certain, routes: indexes });
    }
  }
  return {
    flow: base,
    starts,
    routes,
    groups,
    truncated: walk.truncated,
  };
}
