// Dynamic routing, policy routes and SD-WAN of the source on the FortiGate (#71): BGP, OSPF and
// their prefix lists, "router policy" and "system sdwan". What FortiOS has no direct place for
// (route maps, filters of Junos) is in the list to review, never dropped without saying so.

import type {
  FgtBgp,
  FgtBgpNeighbor,
  FgtOspf,
  FgtPolicyRoute,
  FgtPrefixList,
  FgtSdwan,
} from '../generate/fortios';
import { intToIp, parsePrefix } from '../model/ip';
import type { BgpNeighbor, DeviceModel, LogicalContext, Prefix, Sdwan, Src } from '../model/types';
import type { ConversionItem, ItemReason } from './types';

export interface ExtrasHost {
  model: DeviceModel;
  ctx: LogicalContext;
  host: string;
  item(
    kind: ConversionItem['kind'],
    source: string,
    label: string,
    src: Src,
    target: string[],
    status: ConversionItem['status'],
    reasons: ItemReason[],
  ): ConversionItem;
  /** The interface of the FortiGate for a name of an interface of the source. */
  iface(name: string): string | undefined;
  /** The interface of the FortiGate a gateway is reached through. */
  deviceOf(gateway: string): string | undefined;
  /** The addresses of the FortiGate for names of the source; null: one is missing. */
  addresses(names: readonly string[]): string[] | null;
  /** The networks of an interface of the source. */
  networksOf(name: string): Prefix[];
  /** The SD-WAN of the source: of a FortiGate, or from the gateway groups. */
  sdwan: Sdwan | undefined;
}

export interface Extras {
  prefixLists: FgtPrefixList[];
  bgp?: FgtBgp;
  ospf?: FgtOspf;
  policyRoutes: FgtPolicyRoute[];
  sdwan?: FgtSdwan;
}

/** Names of the protocols FortiOS redistributes, by the names the sources give them. */
const REDISTRIBUTE: Record<string, string> = {
  connected: 'connected',
  direct: 'connected',
  local: 'connected',
  static: 'static',
  ospf: 'ospf',
  ospf3: 'ospf',
  bgp: 'bgp',
  rip: 'rip',
  isis: 'isis',
  'is-is': 'isis',
};

/** An OSPF area as FortiOS writes it: "0" becomes "0.0.0.0". */
function areaId(id: string): string {
  if (/^\d+$/.test(id)) return intToIp(Number(id));
  return id;
}

const prefixOf = (text: string | undefined): Prefix | null => {
  const p = text ? parsePrefix(text) : null;
  return p ?? null;
};

class ExtrasBuilder {
  readonly out: Extras = { prefixLists: [], policyRoutes: [] };
  private readonly lists = new Map<string, string | null>();

  constructor(readonly h: ExtrasHost) {}

  run(): Extras {
    this.bgp();
    this.ospf();
    this.policyRoutes();
    this.sdwan();
    return this.out;
  }

  /** A prefix list of the source, written once; null when it cannot be. */
  private prefixList(name: string): string | null {
    if (this.lists.has(name)) return this.lists.get(name)!;
    const pl = this.h.ctx.routing.prefixLists.find((l) => l.name === name);
    let result: string | null = null;
    if (pl) {
      const rules: FgtPrefixList['rules'] = [];
      let ok = true;
      pl.entries.forEach((e, n) => {
        const any = /^any$/i.test(e.prefix) || e.prefix === '0.0.0.0/0';
        const p = any ? null : prefixOf(e.prefix);
        if (!any && !p) ok = false;
        rules.push({
          id: e.seq ?? (n + 1) * 10,
          action: e.action,
          ...(p ? { prefix: p } : {}),
          ...(e.ge !== undefined ? { ge: e.ge } : {}),
          ...(e.le !== undefined ? { le: e.le } : {}),
        });
      });
      const target = name.replace(/["\\\s]+/g, '_').slice(0, 35);
      if (ok) {
        this.out.prefixLists.push({ name: target, rules });
        this.h.item('routing', `prefix-list:${name}`, name, pl.src, [target], 'translated', [
          { code: 'prefix-list', names: [target] },
        ]);
        result = target;
      } else {
        this.h.item('routing', `prefix-list:${name}`, name, pl.src, [], 'unsupported', [
          { code: 'prefix-list', names: [name] },
        ]);
      }
    }
    this.lists.set(name, result);
    return result;
  }

  private redistribute(
    list: readonly { protocol: string; routeMap?: string }[],
    reasons: ItemReason[],
    review: () => void,
  ): string[] {
    const out: string[] = [];
    for (const r of list) {
      const p = REDISTRIBUTE[r.protocol.toLowerCase()];
      if (!p) {
        reasons.push({ code: 'redistribute', names: [r.protocol] });
        review();
        continue;
      }
      if (r.routeMap) {
        reasons.push({ code: 'route-map', names: [r.routeMap] });
        review();
      }
      if (!out.includes(p)) out.push(p);
    }
    return out;
  }

  // ---- BGP --------------------------------------------------------------------------

  private neighbor(
    n: BgpNeighbor,
    reasons: ItemReason[],
    review: () => void,
    groups: readonly BgpNeighbor[],
  ): FgtBgpNeighbor {
    const group = n.group ? groups.find((g) => g.address === n.group) : undefined;
    const out: FgtBgpNeighbor = { name: n.address };
    const remoteAs = n.remoteAs ?? group?.remoteAs;
    if (remoteAs) out.remoteAs = remoteAs;
    if (n.description) out.description = n.description;
    for (const [key, name] of [
      ['updateSource', n.updateSource ?? group?.updateSource],
      ['interface', n.interface ?? group?.interface],
    ] as const) {
      if (!name) continue;
      const t = this.h.iface(name);
      if (t) out[key] = t;
      else if (/^\d+\.\d+\.\d+\.\d+$/.test(name) && key === 'updateSource') {
        const d = this.h.deviceOf(name);
        if (d) out.updateSource = d;
      } else {
        reasons.push({ code: 'interface-skipped', names: [name] });
        review();
      }
    }
    for (const [key, name] of [
      ['prefixListIn', n.prefixListIn ?? group?.prefixListIn],
      ['prefixListOut', n.prefixListOut ?? group?.prefixListOut],
    ] as const) {
      if (!name) continue;
      const t = this.prefixList(name);
      if (t) out[key] = t;
      else {
        reasons.push({ code: 'prefix-list', names: [name] });
        review();
      }
    }
    for (const rm of [n.routeMapIn ?? group?.routeMapIn, n.routeMapOut ?? group?.routeMapOut]) {
      if (!rm) continue;
      reasons.push({ code: 'route-map', names: [rm] });
      review();
    }
    if (n.routeReflectorClient ?? group?.routeReflectorClient) out.routeReflectorClient = true;
    if (n.nextHopSelf ?? group?.nextHopSelf) out.nextHopSelf = true;
    if (n.shutdown) out.shutdown = true;
    return out;
  }

  private bgp() {
    const b = this.h.ctx.routing.bgp;
    if (!b) return;
    const reasons: ItemReason[] = [];
    let status: ConversionItem['status'] = 'translated';
    const review = () => {
      status = 'review';
    };
    const bgp: FgtBgp = {
      as: b.asn,
      ...(b.routerId ? { routerId: b.routerId } : {}),
      neighbors: [],
      groups: [],
      ranges: [],
      networks: [],
      redistribute: [],
    };
    for (const g of b.groups) {
      const gr: ItemReason[] = [];
      let gs: ConversionItem['status'] = 'translated';
      const fg = this.neighbor(g, gr, () => (gs = 'review'), []);
      fg.name = g.address.replace(/["\\\s]+/g, '_').slice(0, 35);
      bgp.groups.push(fg);
      this.h.item('routing', `bgp:group:${g.address}`, `BGP ${g.address}`, g.src, [fg.name], gs, [
        { code: 'bgp-group', names: [fg.name] },
        ...gr,
      ]);
    }
    for (const n of b.neighbors) {
      const nr: ItemReason[] = [];
      let ns: ConversionItem['status'] = 'translated';
      const fn = this.neighbor(n, nr, () => (ns = 'review'), b.groups);
      bgp.neighbors.push(fn);
      this.h.item(
        'routing',
        `bgp:neighbor:${n.address}`,
        `BGP ${n.address}${fn.remoteAs ? ` AS ${fn.remoteAs}` : ''}`,
        n.src,
        [n.address],
        ns,
        [{ code: 'bgp-neighbor', names: [n.address] }, ...nr],
      );
    }
    b.ranges.forEach((r, n) => {
      const p = prefixOf(r.prefix);
      const group = bgp.groups.find(
        (g) => g.name === r.group.replace(/["\\\s]+/g, '_').slice(0, 35),
      );
      if (!p || !group) {
        reasons.push({ code: 'bgp-range', names: [r.prefix] });
        review();
        return;
      }
      bgp.ranges.push({ id: n + 1, prefix: p, group: group.name });
    });
    b.networks.forEach((x, n) => {
      const p = prefixOf(x.prefix);
      if (!p) {
        reasons.push({ code: 'object-type', names: [x.prefix] });
        review();
        return;
      }
      if (x.routeMap) {
        reasons.push({ code: 'route-map', names: [x.routeMap] });
        review();
      }
      bgp.networks.push({ id: n + 1, prefix: p });
    });
    bgp.redistribute = this.redistribute(b.redistribute, reasons, review);
    if (!b.asn) {
      this.h.item('routing', 'bgp', 'BGP', b.src, [], 'unsupported', [{ code: 'dynamic-routing' }]);
      return;
    }
    this.out.bgp = bgp;
    this.h.item('routing', 'bgp', `BGP AS ${b.asn}`, b.src, ['bgp'], status, [
      { code: 'dynamic-routing', names: ['BGP'] },
      ...reasons,
    ]);
  }

  // ---- OSPF -------------------------------------------------------------------------

  private ospf() {
    const list = this.h.ctx.routing.ospf;
    if (list.length === 0) return;
    const [o, ...others] = list as [(typeof list)[number], ...typeof list];
    for (const x of others) {
      this.h.item(
        'routing',
        `ospf:${x.process ?? ''}`,
        `OSPF ${x.process ?? ''}`.trim(),
        x.src,
        [],
        'unsupported',
        [{ code: 'ospf-process', names: [x.process ?? ''] }],
      );
    }
    const reasons: ItemReason[] = [];
    let status: ConversionItem['status'] = 'translated';
    const review = () => {
      status = 'review';
    };
    const ospf: FgtOspf = {
      ...(o.routerId ? { routerId: o.routerId } : {}),
      ...(o.defaultOriginate ? { defaultOriginate: true } : {}),
      passive: [],
      areas: [],
      interfaces: [],
      networks: [],
      redistribute: [],
    };
    const area = (id: string, type?: string) => {
      const a = areaId(id);
      if (ospf.areas.some((x) => x.id === a)) return a;
      const t = type?.toLowerCase();
      ospf.areas.push({
        id: a,
        ...(t?.includes('nssa')
          ? { type: 'nssa' as const }
          : t?.includes('stub')
            ? { type: 'stub' as const }
            : {}),
      });
      return a;
    };
    for (const a of o.areas) area(a.id, a.type);
    const seen = new Set<string>();
    const network = (p: Prefix, a: string) => {
      const key = `${p.ip}/${p.prefix}`;
      if (seen.has(key)) return;
      seen.add(key);
      ospf.networks.push({ id: ospf.networks.length + 1, prefix: p, area: area(a) });
    };
    for (const n of o.networks) {
      const p = prefixOf(n.prefix);
      if (!p) {
        reasons.push({ code: 'object-type', names: [n.prefix] });
        review();
        continue;
      }
      network(p, n.area);
    }
    const passiveSource = new Set<string>();
    for (const i of o.interfaces) {
      const target = this.h.iface(i.name);
      const ir: ItemReason[] = [];
      if (!target) {
        this.h.item('routing', `ospf:if:${i.name}`, `OSPF ${i.name}`, i.src, [], 'unsupported', [
          { code: 'interface-skipped', names: [i.name] },
        ]);
        continue;
      }
      const a = area(i.area ?? '0.0.0.0');
      // Without network statements (Junos), the networks of the interface.
      if (o.networks.length === 0) for (const p of this.h.networksOf(i.name)) network(p, a);
      if (i.cost !== undefined) {
        ospf.interfaces.push({ name: target, interface: target, cost: i.cost });
        ir.push({ code: 'ospf-interface', names: [String(i.cost)] });
      }
      const passive = o.passiveDefault
        ? !o.notPassive.includes(i.name)
        : i.passive || o.passive.includes(i.name);
      if (passive) {
        passiveSource.add(target);
        ir.push({ code: 'ospf-passive' });
      }
      this.h.item('routing', `ospf:if:${i.name}`, `OSPF ${i.name}`, i.src, [target], 'translated', [
        { code: 'ospf-area', names: [a, target] },
        ...ir,
      ]);
    }
    for (const n of o.passive) {
      const t = this.h.iface(n);
      if (t) passiveSource.add(t);
    }
    ospf.passive = [...passiveSource];
    if (ospf.areas.length === 0) area('0.0.0.0');
    ospf.redistribute = this.redistribute(o.redistribute, reasons, review);
    this.out.ospf = ospf;
    this.h.item(
      'routing',
      'ospf',
      `OSPF${o.process ? ` ${o.process}` : ''}`,
      o.src,
      ['ospf'],
      status,
      [{ code: 'dynamic-routing', names: ['OSPF'] }, ...reasons],
    );
  }

  // ---- policy routes ----------------------------------------------------------------

  private policyRoutes() {
    this.h.ctx.routing.policyRoutes.forEach((pr, n) => {
      const key = `pbr#${n + 1}`;
      const label = pr.id ? `#${pr.id}` : `#${n + 1}`;
      // To a gateway group: an SD-WAN rule (see sdwan).
      if (pr.group && this.h.sdwan) return;
      if (pr.routeMap) {
        this.h.item('routing', key, label, pr.src, [], 'unsupported', [
          { code: 'pbr-route-map', names: [pr.routeMap] },
        ]);
        return;
      }
      const reasons: ItemReason[] = [{ code: 'policy-route' }];
      const inputs = pr.inputDevices.map((d) => this.h.iface(d));
      if (inputs.some((x) => !x)) {
        this.h.item('routing', key, label, pr.src, [], 'unsupported', [
          { code: 'interface-skipped', names: pr.inputDevices.filter((d) => !this.h.iface(d)) },
        ]);
        return;
      }
      const split = (names: readonly string[]) => {
        const prefixes: Prefix[] = [];
        const objects: string[] = [];
        for (const name of names) {
          const p = name.includes('/') ? parsePrefix(name) : null;
          if (p) prefixes.push(p);
          else objects.push(name);
        }
        const mapped = objects.length ? this.h.addresses(objects) : [];
        return mapped === null ? null : { prefixes, objects: mapped };
      };
      const src = split(pr.srcaddr);
      const dst = split(pr.dstaddr);
      if (!src || !dst) {
        this.h.item('routing', key, label, pr.src, [], 'unsupported', [
          { code: 'object-missing', names: [...pr.srcaddr, ...pr.dstaddr] },
        ]);
        return;
      }
      const output = pr.outputDevice
        ? this.h.iface(pr.outputDevice)
        : pr.gateway
          ? this.h.deviceOf(pr.gateway)
          : undefined;
      if (pr.action !== 'deny' && !output) {
        this.h.item('routing', key, label, pr.src, [], 'unsupported', [
          { code: 'pbr-gateway', names: [pr.gateway ?? pr.outputDevice ?? ''] },
        ]);
        return;
      }
      const targets: string[] = [];
      // What is inside goes as the other routes say: a route that stops before this one.
      if (pr.defaultOnly && dst.prefixes.length === 0 && dst.objects.every((x) => x === 'all')) {
        const stop = this.out.policyRoutes.length + 1;
        this.out.policyRoutes.push({
          id: stop,
          inputDevices: inputs as string[],
          src: src.prefixes,
          srcaddr: src.objects.filter((x) => x !== 'all'),
          dst: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'].map((p) => parsePrefix(p)!),
          dstaddr: [],
          action: 'deny',
          comments: `${this.h.host}: ${label}`,
        });
        targets.push(String(stop));
      }
      const id = this.out.policyRoutes.length + 1;
      this.out.policyRoutes.push({
        id,
        inputDevices: inputs as string[],
        src: src.prefixes,
        srcaddr: src.objects.filter((x) => x !== 'all'),
        dst: dst.prefixes,
        dstaddr: dst.objects.filter((x) => x !== 'all'),
        ...(pr.protocol !== undefined ? { protocol: pr.protocol } : {}),
        ...(pr.gateway ? { gateway: pr.gateway } : {}),
        ...(output ? { outputDevice: output } : {}),
        action: pr.action === 'deny' ? 'deny' : 'permit',
        ...(pr.enabled === false ? { disabled: true } : {}),
        comments: `${this.h.host}: ${label}${pr.comment ? ` - ${pr.comment}` : ''}`,
      });
      this.h.item('routing', key, label, pr.src, [...targets, String(id)], 'translated', reasons);
    });
  }

  // ---- SD-WAN -----------------------------------------------------------------------

  private sdwan() {
    const s = this.h.sdwan;
    if (!s || !s.enabled) return;
    const fromGroups = s !== this.h.ctx.sdwan;
    const sdwan: FgtSdwan = { zones: [], members: [], healthChecks: [], rules: [] };
    const zone = (name: string) => {
      if (!sdwan.zones.includes(name)) sdwan.zones.push(name);
      return name;
    };
    for (const z of s.zones) zone(z.name);
    const kept = new Set<number>();
    for (const m of s.members) {
      const target = this.h.iface(m.interface);
      if (!target) {
        this.h.item(
          'routing',
          `sdwan:member:${m.seq}`,
          `SD-WAN ${m.interface}`,
          m.src,
          [],
          'unsupported',
          [{ code: 'interface-skipped', names: [m.interface] }],
        );
        continue;
      }
      kept.add(m.seq);
      sdwan.members.push({
        seq: m.seq,
        interface: target,
        zone: zone(m.zone ?? 'virtual-wan-link'),
        ...(m.gateway ? { gateway: m.gateway } : {}),
        ...(m.priority !== undefined ? { priority: m.priority } : {}),
        ...(m.cost !== undefined ? { cost: m.cost } : {}),
        ...(m.weight !== undefined ? { weight: m.weight } : {}),
        ...(!m.enabled ? { disabled: true } : {}),
      });
      this.h.item(
        'routing',
        `sdwan:member:${m.seq}`,
        `SD-WAN ${m.interface}`,
        m.src,
        [target],
        'translated',
        [{ code: 'sdwan-member', names: [target, m.zone ?? 'virtual-wan-link'] }],
      );
    }
    if (sdwan.members.length === 0) return;
    for (const hc of s.healthChecks) {
      const members = hc.members.filter((x) => kept.has(x));
      sdwan.healthChecks.push({
        name: hc.name,
        servers: hc.servers,
        protocol: hc.protocol,
        members: members.length ? members : [...kept],
      });
      this.h.item('routing', `sdwan:health:${hc.name}`, hc.name, hc.src, [hc.name], 'translated', [
        { code: 'sdwan-health', names: hc.servers },
      ]);
    }
    for (const r of s.rules) {
      const key = `sdwan:rule:${r.id}`;
      const label = r.name ?? `#${r.id}`;
      const reasons: ItemReason[] = [
        { code: 'sdwan-rule', ...(fromGroups ? { names: [r.name ?? ''] } : {}) },
      ];
      let status: ConversionItem['status'] = 'translated';
      if (r.internetService.length || r.application.length) {
        this.h.item('routing', key, label, r.src, [], 'unsupported', [
          { code: 'internet-service', names: [...r.internetService, ...r.application] },
        ]);
        continue;
      }
      const src = r.srcaddr.length ? this.h.addresses(r.srcaddr) : ['all'];
      const dst = r.dstaddr.length ? this.h.addresses(r.dstaddr) : ['all'];
      if (!src || !dst) {
        this.h.item('routing', key, label, r.src, [], 'unsupported', [
          { code: 'object-missing', names: [...r.srcaddr, ...r.dstaddr] },
        ]);
        continue;
      }
      const members = r.priorityMembers.filter((x) => kept.has(x));
      for (const z of r.priorityZones)
        for (const m of sdwan.members)
          if (m.zone === z && !members.includes(m.seq)) members.push(m.seq);
      if (members.length === 0) {
        this.h.item('routing', key, label, r.src, [], 'unsupported', [
          { code: 'interface-skipped' },
        ]);
        continue;
      }
      // Lowest cost and best quality need the SLA targets: the order of the members stays.
      const hc = r.healthCheck ?? r.sla[0]?.healthCheck;
      const checked = !!hc && sdwan.healthChecks.some((x) => x.name === hc);
      const mode: 'manual' | 'priority' = r.mode !== 'manual' && checked ? 'priority' : 'manual';
      if (r.mode !== mode) {
        reasons.push({ code: 'object-type', names: [r.mode] });
        status = 'review';
      }
      sdwan.rules.push({
        id: r.id,
        name: (r.name ?? `rule-${r.id}`).slice(0, 35),
        mode,
        src: src.includes('all') ? ['all'] : src,
        dst: dst.includes('all') ? ['all'] : dst,
        ...(mode === 'priority' ? { healthCheck: hc! } : {}),
        priorityMembers: members,
        ...(!r.enabled ? { disabled: true } : {}),
      });
      this.h.item('routing', key, label, r.src, [String(r.id)], status, reasons);
    }
    this.out.sdwan = sdwan;
  }
}

/** Dynamic routing, policy routes and SD-WAN for the FortiGate. */
export function convertExtras(host: ExtrasHost): Extras {
  return new ExtrasBuilder(host).run();
}
