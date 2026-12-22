// The route a device uses for an address (#20, part 1): from the routing table of the shows
// when they have it, otherwise from the configuration (connected networks and static routes).
// It gives the interface a flow goes out of and, looking up the source, the interface it
// should come in from (the reverse path check that FortiOS does).

import {
  formatPrefix,
  ipToInt,
  networkOf,
  parsePrefix,
  prefixBounds,
  prefixContains,
} from '../model/ip';
import type { DeviceModel, LogicalContext, Prefix, Src } from '../model/types';
import type { DeviceState } from '../show/types';
import { configRoutes } from '../query/routes';
import type { Tri } from './flow';

export interface RouteHop {
  prefix: Prefix;
  /** Where the route sends the traffic; empty for a blackhole. */
  interfaces: string[];
  gateway?: string;
  origin: 'config' | 'show';
  /** "connected", "static", "default-gateway" from the config; C, S, B, O... from the shows. */
  type: string;
  blackhole?: boolean;
  /** FortiOS: the route goes to the members of these SD-WAN zones. */
  sdwanZones?: string[];
  /** Lines of the config, or of the file of shows. */
  src: Src;
  /** File of shows the route was read from. */
  file?: string;
}

export interface RouteResult {
  /** The routes used for the address: the longest prefix, the lowest distance. */
  routes: RouteHop[];
  /** The interfaces the routes lead to, gateways resolved through the connected networks. */
  interfaces: string[];
  origin: 'config' | 'show';
  /**
   * The routes come from the config and the device also learns routes dynamically (BGP,
   * OSPF): the real table may have a better one.
   */
  dynamic: boolean;
}

/** The routes of the shows for a context; empty when the shows have no routing table. */
function showRoutes(model: DeviceModel, contextName: string, state: DeviceState | null) {
  if (!state) return [];
  const multi = model.contexts.length > 1;
  const names = new Set(model.interfaces.map((i) => i.name));
  // ASA: the shows name the interfaces by their logical name ("outside").
  const nameifs = new Map(
    model.interfaces.filter((i) => i.nameif).map((i) => [i.nameif!, i.name] as const),
  );
  // UniFi: the state names the interfaces as the gateway does ("br30"), the backup by the
  // network ("Server"): a connected network of the show is the interface with that network.
  const aliases = new Map<string, string>();
  for (const r of state.routes) {
    if (r.code !== 'C' || !r.interface || names.has(r.interface) || nameifs.has(r.interface))
      continue;
    const prefix = parsePrefix(r.prefix);
    const owner = prefix
      ? model.interfaces.find((i) =>
          i.ipv4.some(
            (a) =>
              a.prefix === prefix.prefix &&
              formatPrefix(networkOf({ ip: a.ip, prefix: a.prefix })) === formatPrefix(prefix),
          ),
        )
      : undefined;
    if (owner) aliases.set(r.interface, owner.name);
  }
  // And a route of the show to an unknown interface is the route of the config to the same
  // network: the tunnel of a VPN ("vti64" is "VPN-SEDE").
  const config = configRoutes(model, multi ? contextName : undefined);
  for (const r of state.routes) {
    if (!r.interface || names.has(r.interface) || nameifs.has(r.interface)) continue;
    if (aliases.has(r.interface)) continue;
    const same = config.find((c) => c.interface && formatPrefix(c.prefix) === r.prefix);
    if (same) aliases.set(r.interface, same.interface!);
  }
  // ADVPN shortcuts and dial-up peers are instances of a tunnel: "ADVPN-WAN1_0".
  const base = (name: string) => {
    if (names.has(name)) return name;
    if (nameifs.has(name)) return nameifs.get(name)!;
    if (aliases.has(name)) return aliases.get(name)!;
    const m = /^(.+)_\d+$/.exec(name);
    return m && names.has(m[1]!) ? m[1]! : name;
  };
  const out: RouteHop[] = [];
  for (const r of state.routes) {
    if (!r.selected) continue;
    if (multi && r.context && r.context !== contextName) continue;
    const prefix = parsePrefix(r.prefix);
    if (!prefix) continue;
    out.push({
      prefix,
      interfaces: r.interface ? [base(r.interface)] : [],
      ...(r.gateway ? { gateway: r.gateway } : {}),
      origin: 'show',
      type: r.code,
      // Cisco Null0, Junos "Discard" and "Reject", UniFi "blackhole".
      ...(r.interface && /^(?:null0|discard|reject|blackhole)$/i.test(r.interface)
        ? { blackhole: true }
        : {}),
      src: r.src,
      ...(r.file ? { file: r.file } : {}),
    });
  }
  return out;
}

function sdwanInterfaces(ctx: LogicalContext | undefined, zones: readonly string[]): string[] {
  return (ctx?.sdwan?.members ?? [])
    .filter((m) => m.enabled && zones.includes(m.zone ?? 'virtual-wan-link'))
    .map((m) => m.interface);
}

/** A route of the table, with its administrative distance when the config gives it. */
type Candidate = RouteHop & { distance?: number };

function fromConfig(model: DeviceModel, ctx: LogicalContext | undefined): Candidate[] {
  return configRoutes(model, model.contexts.length > 1 ? ctx?.name : undefined)
    .filter((r) => !r.inactive && !r.vrf)
    .map((r) => ({
      prefix: r.prefix,
      interfaces: r.blackhole
        ? []
        : r.sdwanZones
          ? sdwanInterfaces(ctx, r.sdwanZones)
          : r.interface
            ? [r.interface]
            : [],
      ...(r.gateway ? { gateway: r.gateway } : {}),
      origin: 'config' as const,
      type: r.type,
      ...(r.blackhole ? { blackhole: true } : {}),
      ...(r.sdwanZones ? { sdwanZones: r.sdwanZones } : {}),
      src: r.src,
      distance: r.distance,
    }));
}

/** The longest prefix containing the IP, then the lowest distance. */
function longest(routes: readonly Candidate[], ip: number): Candidate[] {
  let best: Candidate[] = [];
  let length = -1;
  for (const r of routes) {
    if (!prefixContains(r.prefix, ip)) continue;
    if (r.prefix.prefix > length) {
      best = [r];
      length = r.prefix.prefix;
    } else if (r.prefix.prefix === length) best.push(r);
  }
  const min = Math.min(...best.map((r) => r.distance ?? 0));
  return best.filter((r) => (r.distance ?? 0) === min);
}

/** Whether the context learns routes the config does not write. */
function learnsRoutes(ctx: LogicalContext | undefined): boolean {
  return !!ctx && (!!ctx.routing.bgp || ctx.routing.ospf.length > 0);
}

/** The route of a device for an IP address, in a context (VDOM). */
export function routeLookup(
  model: DeviceModel,
  contextName: string,
  ip: string,
  state: DeviceState | null | undefined,
): RouteResult {
  const { ctx, table, origin } = routeTable(model, contextName, state);
  const value = ipToInt(ip.trim());
  if (value === null) return { routes: [], interfaces: [], origin, dynamic: false };
  const routes = longest(table, value);
  return {
    routes: routes.map(({ distance: _distance, ...hop }) => hop),
    interfaces: [...routeInterfaces(routes, table)],
    origin,
    // A network of the device is not replaced by a route it learns.
    dynamic:
      origin === 'config' &&
      learnsRoutes(ctx) &&
      !(routes.length > 0 && routes.every((r) => r.type === 'connected')),
  };
}

function routeTable(
  model: DeviceModel,
  contextName: string,
  state: DeviceState | null | undefined,
): { ctx: LogicalContext | undefined; table: Candidate[]; origin: 'config' | 'show' } {
  const ctx = model.contexts.find((c) => c.name === contextName) ?? model.contexts[0];
  const shown = showRoutes(model, ctx?.name ?? contextName, state ?? null);
  return shown.length > 0
    ? { ctx, table: shown, origin: 'show' }
    : { ctx, table: fromConfig(model, ctx), origin: 'config' };
}

/** The interfaces some routes lead to, gateways resolved through the connected networks. */
function routeInterfaces(routes: readonly Candidate[], table: readonly Candidate[]): Set<string> {
  const interfaces = new Set<string>();
  for (const r of routes) {
    if (r.blackhole) continue;
    if (r.interfaces.length > 0) {
      for (const i of r.interfaces) interfaces.add(i);
      continue;
    }
    // A gateway without an interface (Cisco "ip route ... 10.10.254.1"): the interface of the
    // connected network that holds the gateway.
    const gateway = r.gateway ? ipToInt(r.gateway) : null;
    if (gateway === null) continue;
    for (const c of table) {
      if (c.type !== 'connected' && c.type !== 'C') continue;
      const [first, last] = prefixBounds(c.prefix);
      if (gateway >= first && gateway <= last) for (const i of c.interfaces) interfaces.add(i);
    }
  }
  return interfaces;
}

/**
 * The reverse path check of FortiOS, as it is by default (loose): a flow that comes in from an
 * interface passes only if at least one route to its source, of any length, goes back through
 * that interface (#30). With the routes of the config of a device that learns routes, a missing
 * route is not certain.
 */
export function reversePathCheck(
  model: DeviceModel,
  contextName: string,
  source: string,
  ingress: string,
  state: DeviceState | null | undefined,
): Tri {
  const { ctx, table, origin } = routeTable(model, contextName, state);
  const value = ipToInt(source.trim());
  if (value === null) return 'maybe';
  const routes = table.filter((r) => !r.blackhole && prefixContains(r.prefix, value));
  if (routeInterfaces(routes, table).has(ingress)) return 'yes';
  return origin === 'config' && learnsRoutes(ctx) ? 'maybe' : 'no';
}

/** The addresses of the device in a context: a flow to one of them is for the device itself. */
export function ownAddress(model: DeviceModel, contextName: string, ip: string): string | null {
  const value = ipToInt(ip.trim());
  if (value === null) return null;
  const multi = model.contexts.length > 1;
  for (const iface of model.interfaces) {
    if (multi && iface.context && iface.context !== contextName) continue;
    if (iface.ipv4.some((a) => ipToInt(a.ip) === value)) return iface.name;
  }
  return null;
}
