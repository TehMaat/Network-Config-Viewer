// The interfaces of the source as the conversion sees them (#69): what goes on one interface of
// the FortiGate, with every name the source gives it, and the proposal of the ports.

import { ipToInt, prefixBounds } from '../model/ip';
import type { DeviceModel, Interface, LogicalContext } from '../model/types';
import { deviceType } from '../rack/devicetypes';
import type {
  InterfaceMapping,
  MigrationTarget,
  SourceInterface,
  TargetInfo,
  TargetPort,
} from './types';

/** The FortiGate: its ports from the library of models, or as written by hand. */
export function targetInfo(target: MigrationTarget, sourceHostname: string): TargetInfo {
  const type = target.model ? deviceType(target.model) : undefined;
  const ports: TargetPort[] = type
    ? type.ports.map((p) => ({ name: p.name, mgmt: p.mgmt }))
    : (target.ports ?? []).filter((p) => p.trim()).map((p) => ({ name: p.trim(), mgmt: false }));
  return {
    ...(target.model ? { model: target.model } : {}),
    ...(type ? { modelName: type.name } : {}),
    ports,
    version: target.version,
    hostname: (target.hostname ?? '').trim() || sourceHostname,
  };
}

const own = (i: Interface, ctx: LogicalContext, model: DeviceModel) =>
  i.context === undefined || i.context === ctx.name || model.contexts.length === 1;

/** The interfaces of the source, each with the names that mean it. */
export function sourceInterfaces(model: DeviceModel, ctx: LogicalContext): SourceInterface[] {
  const all = model.interfaces.filter((i) => own(i, ctx, model));
  const byName = new Map(all.map((i) => [i.name, i]));
  // A logical unit without a VLAN sits on its port: they are the same interface (Junos
  // "ge-0/0/0.0", the WAN of a UniFi gateway on "Port 5").
  const rootOf = new Map<string, string>();
  const root = (name: string): string => {
    const known = rootOf.get(name);
    if (known) return known;
    const i = byName.get(name);
    const r =
      i?.parent &&
      i.vlanId === undefined &&
      i.kind !== 'tunnel' &&
      byName.has(i.parent) &&
      i.parent !== name
        ? root(i.parent)
        : name;
    rootOf.set(name, r);
    return r;
  };
  const units = new Map<string, Interface[]>();
  for (const i of all) {
    const r = root(i.name);
    units.set(r, [...(units.get(r) ?? []), i]);
  }
  const children = new Set<string>();
  for (const i of all) if (i.vlanId !== undefined && i.parent) children.add(root(i.parent));

  const out: SourceInterface[] = [];
  for (const [name, list] of units) {
    const base = byName.get(name)!;
    const l3 = list.find((i) => i.ipv4.length > 0 || i.dhcpClient) ?? base;
    const aliases = [...new Set(list.flatMap((i) => [i.name, ...(i.nameif ? [i.nameif] : [])]))];
    const vlanId = base.vlanId;
    // An aggregate whose members the configuration does not list (FortiLink on "x1" "x2")
    // goes on a port: preferably one with the name of a member.
    const noMembers = base.kind === 'lag' && !(base.members ?? []).some((m) => byName.has(m));
    const kind: SourceInterface['kind'] =
      base.kind === 'lag' && !noMembers
        ? 'aggregate'
        : base.kind === 'loopback'
          ? 'loopback'
          : base.kind === 'tunnel' || l3.kind === 'tunnel'
            ? 'tunnel'
            : vlanId !== undefined
              ? 'vlan'
              : base.kind === 'vdom-link'
                ? 'other'
                : 'port';
    const hasIp = l3.ipv4.length > 0 || !!l3.dhcpClient;
    let carry: boolean;
    if (kind === 'tunnel' || kind === 'other') carry = false;
    else if (kind === 'loopback') carry = l3.ipv4.some((a) => !a.ip.startsWith('127.'));
    else carry = hasIp || children.has(name) || kind === 'vlan';
    const item: SourceInterface = {
      name,
      kind,
      aliases,
      l3: l3.name,
      carry,
      src: base.src,
    };
    if (vlanId !== undefined) item.vlanId = vlanId;
    if (noMembers && base.members?.length) item.portHint = base.members;
    if (kind === 'vlan' && base.parent && byName.has(base.parent)) item.parent = root(base.parent);
    if (base.members?.length && kind === 'aggregate')
      item.members = base.members.filter((m) => byName.has(m)).map(root);
    if (base.lag && byName.has(base.lag.group)) item.lag = root(base.lag.group);
    const description = l3.description ?? base.description;
    if (description) item.description = description;
    out.push(item);
  }
  // IPsec tunnels (#71): the interface of a route-based tunnel is the tunnel; a tunnel without
  // one (crypto map, policies with selectors) becomes an interface of its own.
  const aliasRoot = new Map<string, SourceInterface>();
  for (const i of out) for (const a of i.aliases) aliasRoot.set(a, i);
  for (const t of ctx.ipsec) {
    const local = t.interface ? aliasRoot.get(t.interface) : undefined;
    const bound = [t.bindInterface, t.name]
      .map((n) => (n ? aliasRoot.get(n) : undefined))
      .find((i) => i?.kind === 'tunnel' && !i.ipsec);
    const clash = aliasRoot.get(t.name);
    const entry: SourceInterface = bound ?? {
      name: clash ? `ipsec:${t.name}` : t.name,
      kind: 'tunnel',
      aliases: [],
      l3: t.name,
      carry: true,
      policyBased: true,
      src: t.src,
    };
    entry.ipsec = t.name;
    entry.carry = true;
    if (!entry.aliases.includes(t.name) && (!clash || clash === entry)) entry.aliases.push(t.name);
    if (!entry.aliases.includes(entry.name)) entry.aliases.unshift(entry.name);
    if (local && local !== entry) entry.local = local.name;
    if (!bound) {
      out.push(entry);
      for (const a of entry.aliases) aliasRoot.set(a, entry);
    }
  }
  // The members of a carried aggregate and the parents of the VLANs go with them.
  const byRoot = new Map(out.map((i) => [i.name, i]));
  for (const i of out) {
    if (i.kind === 'aggregate' && i.carry) {
      for (const m of i.members ?? []) {
        const member = byRoot.get(m);
        if (member) member.carry = true;
      }
    }
    if (i.carry && i.parent) {
      const parent = byRoot.get(i.parent);
      if (parent) parent.carry = true;
    }
  }
  return out;
}

const IFNAME = /^[A-Za-z0-9_-]{1,15}$/;

/** A FortiOS interface name (15 characters) for a VLAN, aggregate or loopback of the source. */
function interfaceName(i: SourceInterface, model: DeviceModel, taken: Set<string>): string {
  const nameif = model.interfaces.find((x) => x.name === i.l3)?.nameif;
  const candidates = [nameif, i.l3, i.name].filter((c): c is string => !!c);
  let base = candidates.find((c) => IFNAME.test(c));
  if (!base) {
    base =
      i.kind === 'vlan' && i.vlanId !== undefined
        ? `vlan${i.vlanId}`
        : (candidates[0] ?? 'if')
            .replace(/[^A-Za-z0-9_-]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 15) || 'if';
  }
  return unique(base, taken, 15);
}

/** A FortiOS name for the interface of an IPsec tunnel: its name in the source, 15 characters. */
function tunnelName(i: SourceInterface, taken: Set<string>): string {
  const base =
    (i.ipsec ?? i.name)
      .replace(/[^A-Za-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 15) || 'vpn';
  return unique(base, taken, 15);
}

/** A name not yet taken, shortened to the limit, with "-2", "-3"... when needed. */
export function unique(base: string, taken: Set<string>, max: number): string {
  const key = (s: string) => s.toLowerCase();
  let name = base.slice(0, max);
  for (let n = 2; taken.has(key(name)); n++) {
    const suffix = `-${n}`;
    name = `${base.slice(0, max - suffix.length)}${suffix}`;
  }
  taken.add(key(name));
  return name;
}

/** The interfaces the default route goes out of. */
function defaultInterfaces(model: DeviceModel, ctx: LogicalContext): Set<string> {
  const out = new Set<string>();
  for (const r of ctx.routing.statics) {
    if (r.dst.prefix !== 0 || !r.enabled || r.blackhole) continue;
    if (r.device) out.add(r.device);
    const gw = r.gateway ? ipToInt(r.gateway) : null;
    if (gw === null) continue;
    for (const i of model.interfaces) {
      if (
        i.ipv4.some((a) => {
          const [lo, hi] = prefixBounds(a);
          return gw >= lo && gw <= hi;
        })
      )
        out.add(i.name);
    }
  }
  for (const i of model.interfaces) if (i.dhcpClient || i.role === 'wan') out.add(i.name);
  return out;
}

const WAN_WORDS = /^(outside|wan|untrust|external|internet)/i;

/**
 * The choices for the interfaces: what the user chose, and a proposal for the others. The
 * proposal gives the WAN to the "wan" ports, management to "mgmt", the rest in order.
 */
export function proposeChoices(
  model: DeviceModel,
  ctx: LogicalContext,
  interfaces: readonly SourceInterface[],
  target: TargetInfo,
  chosen: Readonly<Record<string, InterfaceMapping>> = {},
): Record<string, InterfaceMapping> {
  const out: Record<string, InterfaceMapping> = {};
  const used = new Set<string>();
  for (const [name, c] of Object.entries(chosen)) {
    if (!interfaces.some((i) => i.name === name)) continue;
    out[name] = { ...c };
    if (c.port && !c.skip) {
      const i = interfaces.find((x) => x.name === name)!;
      if (i.kind !== 'vlan') used.add(c.port);
    }
  }
  const wanSource = defaultInterfaces(model, ctx);
  const isWan = (i: SourceInterface) =>
    i.aliases.some((a) => wanSource.has(a) || WAN_WORDS.test(a)) ||
    ctx.zones.some(
      (z) => WAN_WORDS.test(z.name) && z.interfaces.some((n) => i.aliases.includes(n)),
    );
  const isMgmt = (i: SourceInterface) =>
    model.interfaces.some((x) => i.aliases.includes(x.name) && x.kind === 'management');
  // Numbered ports first ("port1", "internal1"), then the others ("dmz", "x1").
  const ranked = [...target.ports].sort(
    (a, b) =>
      Number(!/^(port|internal|lan)\d+$/i.test(a.name)) -
      Number(!/^(port|internal|lan)\d+$/i.test(b.name)),
  );
  let preferred: string[] = [];
  const free = (pred: (p: TargetPort) => boolean) =>
    (
      ranked.find(
        (p) => !used.has(p.name) && pred(p) && preferred.includes(p.name.toLowerCase()),
      ) ?? ranked.find((p) => !used.has(p.name) && pred(p))
    )?.name;
  const plain = (p: TargetPort) => !p.mgmt && !/^(wan|ha)\d*$/i.test(p.name);
  const take = (i: SourceInterface): string | undefined => {
    // A port with the name of the interface ("dmz") goes to it.
    preferred = [...i.aliases, ...(i.portHint ?? [])].map((a) => a.toLowerCase());
    let port: string | undefined;
    if (isMgmt(i)) port = free((p) => p.mgmt) ?? free(plain);
    else if (isWan(i)) port = free((p) => /^wan\d*$/i.test(p.name)) ?? free(plain);
    else port = free(plain);
    port ??= free((p) => !/^ha\d*$/i.test(p.name)) ?? free(() => true);
    if (port) used.add(port);
    return port;
  };
  const needsPort = (i: SourceInterface) => i.kind === 'port';
  // The WAN first, then the others in the order of the source.
  const order = [...interfaces].sort((a, b) => Number(isWan(b)) - Number(isWan(a)));
  for (const i of order) {
    if (out[i.name] || !needsPort(i)) continue;
    if (!i.carry) {
      out[i.name] = { skip: true };
      continue;
    }
    const port = take(i);
    out[i.name] = port ? { port } : {};
  }
  const taken = new Set(target.ports.map((p) => p.name.toLowerCase()));
  for (const c of Object.values(out)) if (c.name) taken.add(c.name.toLowerCase());
  // A VLAN without a parent in the source (UniFi networks) goes on the first LAN port.
  const lan = interfaces.find(
    (i) => i.kind === 'port' && i.carry && !isWan(i) && !isMgmt(i) && out[i.name]?.port,
  );
  for (const i of interfaces) {
    if (needsPort(i)) continue;
    if (out[i.name]) {
      if (out[i.name]!.name) continue;
      if (!out[i.name]!.skip && i.kind === 'tunnel' && i.ipsec)
        out[i.name] = { ...out[i.name], name: tunnelName(i, taken) };
      else if (!out[i.name]!.skip && i.kind !== 'tunnel' && i.kind !== 'other')
        out[i.name] = { ...out[i.name], name: interfaceName(i, model, taken) };
      continue;
    }
    if (!i.carry) {
      out[i.name] = { skip: true };
      continue;
    }
    const c: InterfaceMapping = {
      name: i.kind === 'tunnel' ? tunnelName(i, taken) : interfaceName(i, model, taken),
    };
    if (i.kind === 'vlan' && !i.parent) {
      const port = lan ? out[lan.name]!.port : free(plain);
      if (port) c.port = port;
    }
    out[i.name] = c;
  }
  return out;
}

/**
 * The interface of the FortiGate for each name of the source (interfaces and their aliases),
 * for the interfaces carried.
 */
export function interfaceMap(
  interfaces: readonly SourceInterface[],
  choices: Readonly<Record<string, InterfaceMapping>>,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const i of interfaces) {
    const target = targetName(i, interfaces, choices);
    if (!target) continue;
    for (const a of i.aliases) map.set(a, target);
  }
  return map;
}

/** The name on the FortiGate of an interface of the source, if it is carried. */
export function targetName(
  i: SourceInterface,
  interfaces: readonly SourceInterface[],
  choices: Readonly<Record<string, InterfaceMapping>>,
): string | undefined {
  const c = choices[i.name];
  if (!c || c.skip || i.kind === 'other') return undefined;
  if (i.kind === 'tunnel') {
    // An IPsec tunnel goes where the interface it leaves from goes.
    if (!i.ipsec || !c.name) return undefined;
    const local = i.local ? interfaces.find((x) => x.name === i.local) : undefined;
    return local && targetName(local, interfaces, choices) ? c.name : undefined;
  }
  if (i.kind === 'port') return c.port;
  if (i.kind === 'vlan') {
    const parent = i.parent ? interfaces.find((x) => x.name === i.parent) : undefined;
    const parentTarget = parent ? targetName(parent, interfaces, choices) : c.port;
    return parentTarget && c.name ? c.name : undefined;
  }
  if (i.kind === 'aggregate') {
    const members = (i.members ?? [])
      .map((m) => interfaces.find((x) => x.name === m))
      .filter((m): m is SourceInterface => !!m && !!targetName(m, interfaces, choices));
    return members.length > 0 && c.name ? c.name : undefined;
  }
  return c.name;
}
