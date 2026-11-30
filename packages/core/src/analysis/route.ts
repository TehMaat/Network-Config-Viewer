// The route a device uses for an address (#20, part 1): from the routing table of the shows
// when they have it, otherwise from the configuration (connected networks and static routes).
// It gives the interface a flow goes out of and, looking up the source, the interface it
// should come in from (the reverse path check that FortiOS does).

import { ipToInt, parsePrefix, prefixBounds, prefixContains } from '../model/ip';
import type { DeviceModel, LogicalContext, Prefix, Src } from '../model/types';
import type { DeviceState } from '../show/types';
import { configRoutes } from '../query/routes';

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
  // ADVPN shortcuts and dial-up peers are instances of a tunnel: "ADVPN-WAN1_0".
  const base = (name: string) => {
    if (names.has(name)) return name;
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
      ...(r.interface && /^null0$/i.test(r.interface) ? { blackhole: true } : {}),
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
  const ctx = model.contexts.find((c) => c.name === contextName) ?? model.contexts[0];
  const value = ipToInt(ip.trim());
  const shown = showRoutes(model, ctx?.name ?? contextName, state ?? null);
  const origin = shown.length > 0 ? 'show' : 'config';
  const table: Candidate[] = shown.length > 0 ? shown : fromConfig(model, ctx);
  if (value === null) return { routes: [], interfaces: [], origin, dynamic: false };
  const routes = longest(table, value);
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
  return {
    routes: routes.map(({ distance: _distance, ...hop }) => hop),
    interfaces: [...interfaces],
    origin,
    dynamic: origin === 'config' && learnsRoutes(ctx),
  };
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
