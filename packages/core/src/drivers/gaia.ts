// Check Point Gaia driver (#49): the "show configuration" of clish, one command per line. It
// gives the gateway: host name, interfaces with addresses, VLANs, bonds, static routes, the
// essentials of BGP and OSPF, SNMP location. The rules, the objects, the NAT and the VPNs are
// on the Management Server: they come from the JSON files of the policy (checkpoint.ts).

import { isIpv4, maskToPrefix } from '../model/ip';
import {
  emptyContext,
  type Bgp,
  type BgpNeighbor,
  type DeviceModel,
  type FeatureCode,
  type Interface,
  type InterfaceKind,
  type Ospf,
  type StaticRoute,
} from '../model/types';
import type { DriverInput } from './cisco';
import { DriverContext, lineSrc } from './context';

/** Reads the "show configuration" of a Gaia gateway into the neutral model. */
export function buildGaiaModel(input: DriverInput): DeviceModel {
  return new GaiaReader(input).read();
}

/** Splits a clish line into words, keeping quoted text as one word without the quotes. */
export function clishWords(line: string): { word: string; from: number; to: number }[] {
  const out: { word: string; from: number; to: number }[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|(\S+)/g;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    out.push({ word: m[1] ?? m[2]!, from: m.index, to: m.index + m[0].length });
  }
  return out;
}

/** Settings of the system that say nothing about the network: read, not shown. */
const IGNORED = [
  /^set (?:installer|timezone|date|time|ntp|dns|domainname|web|ssh|syslog|user|aaa|password-controls|expert-password-hash|message|banner|core-dump|cron|backup|clienv|edition|format|inactivity-timeout|ipv6-state|lom|max-path-splits|net-access|pbr-table|proxy|rba|selfpasswd|snmp (?:agent|agent-version|community|contact|usm|traps|mode)|allowed-client|arp|asset|kernel-routes|host|mail-notification|management interface|command|config-lock|extended-commands|cloning-group|router-options|routedsyslog|routemap|virtual-system|configuration|hostname-by-dhcp|dhcp-client|tracefile)\b/,
  /^add (?:allowed-client|user|rba|command|host|syslog|snmp|dhcp-client|cron|backup|ntp|rba-role)\b/,
  /^set static-route \S+ comment\b/,
];

interface Pending {
  iface: Interface;
  lines: number[];
}

class GaiaReader {
  private readonly ctx: DriverContext;
  private readonly context = emptyContext('root');
  private readonly interfaces = new Map<string, Pending>();
  private readonly features = new Set<FeatureCode>();
  private readonly routes = new Map<string, StaticRoute[]>();
  private bgp?: Bgp;
  private ospf?: Ospf;
  private hostname?: string;
  private location?: DeviceModel['location'];
  private routerId?: { id: string; line: number };

  constructor(private readonly input: DriverInput) {
    this.ctx = new DriverContext(input.lines);
  }

  read(): DeviceModel {
    this.input.lines.forEach((raw, index) => this.readLine(raw, index + 1));
    if (this.bgp && this.routerId) this.bgp.routerId = this.routerId.id;
    if (this.ospf && this.routerId) this.ospf.routerId = this.routerId.id;
    this.context.routing.statics = [...this.routes.values()].flat();
    if (this.context.routing.statics.length > 0) this.features.add('static-routes');
    if (this.bgp) {
      this.context.routing.bgp = this.bgp;
      this.features.add('bgp');
    }
    if (this.ospf) {
      this.context.routing.ospf.push(this.ospf);
      this.features.add('ospf');
    }
    const interfaces = [...this.interfaces.values()].map((p) => ({
      ...p.iface,
      src: p.lines.map((l) => [l, l] as const),
    }));
    if (interfaces.some((i) => i.kind === 'lag')) this.features.add('lag');
    const hostname = this.hostname ?? this.input.hostname;
    const mgmt = interfaces.find((i) => i.kind === 'management' && i.ipv4[0]);
    return {
      vendor: 'checkpoint',
      os: 'gaia',
      ...(this.input.version ? { version: this.input.version } : {}),
      ...(this.input.model ? { model: this.input.model } : {}),
      ...(hostname ? { hostname } : {}),
      stack: [],
      interfaces,
      vlans: [],
      contexts: [this.context],
      ...(mgmt ? { management: { ip: mgmt.ipv4[0]!.ip, interface: mgmt.name } } : {}),
      ...(this.location ? { location: this.location } : {}),
      features: [...this.features].sort(),
      references: this.ctx.references(),
      coverage: this.ctx.coverage((line) => sectionOf(this.input.lines[line - 1] ?? '')),
      warnings: [],
    };
  }

  private iface(name: string, line: number): Interface {
    let p = this.interfaces.get(name);
    if (!p) {
      const vlan = /^(.+)\.(\d+)$/.exec(name);
      p = {
        iface: {
          name,
          kind: kindOf(name),
          shutdown: false,
          ipv4: [],
          src: [],
          ...(vlan ? { parent: vlan[1]!, vlanId: Number(vlan[2]) } : {}),
        },
        lines: [],
      };
      this.interfaces.set(name, p);
      this.ctx.define('interface', name, line);
    }
    if (!p.lines.includes(line)) p.lines.push(line);
    return p.iface;
  }

  private readLine(raw: string, line: number) {
    const text = raw.trim();
    if (text === '') return;
    if (text.startsWith('#')) {
      this.ctx.ignored(line);
      return;
    }
    if (IGNORED.some((re) => re.test(text))) {
      this.ctx.ignored(line);
      return;
    }
    const words = clishWords(raw);
    const w = words.map((x) => x.word);
    const ok = () => this.ctx.understood(line);

    if (w[0] === 'set' && w[1] === 'hostname' && w[2]) {
      this.hostname = w[2];
      return ok();
    }
    if (w[0] === 'set' && w[1] === 'snmp' && w[2] === 'location' && w[3] !== undefined) {
      this.location = { text: w.slice(3).join(' '), src: lineSrc(line) };
      return ok();
    }
    if (w[0] === 'set' && w[1] === 'as' && w[2]) {
      this.bgp ??= emptyBgp(line);
      this.bgp.asn = w[2];
      this.bgp.src.push([line, line]);
      return ok();
    }
    if (w[0] === 'set' && w[1] === 'router-id' && w[2]) {
      this.routerId = { id: w[2], line };
      return ok();
    }
    if (w[1] === 'interface' && w[2] && (w[0] === 'set' || w[0] === 'add')) {
      if (this.readInterface(w, words, line)) return ok();
      return;
    }
    if (w[0] === 'add' && w[1] === 'bonding' && w[2] === 'group' && w[3]) {
      const bond = this.iface(`bond${w[3]}`, line);
      bond.kind = 'lag';
      if (w[4] === 'interface' && w[5]) {
        const member = this.iface(w[5], line);
        member.lag = { group: bond.name };
        bond.members = [...(bond.members ?? []), w[5]];
        this.ctx.refAt(line, words[5]!.from, words[5]!.to, 'interface', w[5]);
      }
      return ok();
    }
    if (w[0] === 'set' && w[1] === 'bonding' && w[2] === 'group' && w[3]) {
      const bond = this.iface(`bond${w[3]}`, line);
      bond.kind = 'lag';
      if (w[4] === 'mode' && w[5]) {
        for (const m of bond.members ?? []) {
          const member = this.interfaces.get(m)?.iface;
          if (member?.lag) member.lag.mode = w[5];
        }
      }
      return ok();
    }
    if (w[0] === 'set' && w[1] === 'static-route' && w[2]) {
      if (this.readRoute(w, line)) return ok();
      return;
    }
    if (w[0] === 'set' && w[1] === 'bgp') {
      if (this.readBgp(w, line)) return ok();
      return;
    }
    if (w[0] === 'set' && w[1] === 'ospf') {
      if (this.readOspf(w, words, line)) return ok();
      return;
    }
  }

  private readInterface(w: string[], words: { from: number; to: number }[], line: number): boolean {
    const name = w[2]!;
    if (w[0] === 'add') {
      // "add interface eth2 vlan 10"
      if (w[3] === 'vlan' && w[4]) {
        this.iface(name, line);
        this.ctx.refAt(line, words[2]!.from, words[2]!.to, 'interface', name);
        this.iface(`${name}.${w[4]}`, line);
        return true;
      }
      // "add interface eth1 alias 192.0.2.67/29": a secondary address
      if (w[3] === 'alias' && w[4]) {
        const [ip, prefix] = w[4].split('/');
        if (ip && isIpv4(ip)) {
          this.iface(name, line).ipv4.push({ ip, prefix: Number(prefix ?? 32), secondary: true });
          return true;
        }
      }
      return false;
    }
    const iface = this.iface(name, line);
    switch (w[3]) {
      case 'ipv4-address':
        if (w[4] && isIpv4(w[4])) {
          const prefix =
            w[5] === 'mask-length'
              ? Number(w[6])
              : w[5] === 'subnet-mask' && w[6]
                ? (maskToPrefix(w[6]) ?? 32)
                : 32;
          iface.ipv4 = [{ ip: w[4], prefix }, ...iface.ipv4.filter((a) => a.secondary)];
          return true;
        }
        return false;
      case 'state':
        iface.shutdown = w[4] === 'off';
        return true;
      case 'comments':
        if (w[4]) iface.description = w.slice(4).join(' ');
        return true;
      case 'mtu':
        iface.mtu = Number(w[4]);
        return true;
      case 'link-speed':
        if (w[4]) {
          const m = /^(\d+[MG])\/(full|half)$/.exec(w[4]);
          iface.speed = m ? m[1]! : w[4];
          if (m) iface.duplex = m[2]!;
        }
        return true;
      case 'auto-negotiation':
      case 'ipv6-autoconfig':
      case 'mac-addr':
      case 'monitor-mode':
      case 'rx-ringsize':
      case 'tx-ringsize':
        return true;
      default:
        return false;
    }
  }

  private readRoute(w: string[], line: number): boolean {
    const dst = w[2] === 'default' ? '0.0.0.0/0' : w[2]!;
    const [ip, prefix] = dst.split('/');
    if (!ip || !isIpv4(ip)) return false;
    const key = dst;
    const list = this.routes.get(key) ?? [];
    this.routes.set(key, list);
    const base = { dst: { ip, prefix: Number(prefix ?? 32) }, kind: 'route' as const };
    // "set static-route 10.0.0.0/8 off": the route is removed
    if (w[3] === 'off') {
      this.routes.delete(key);
      return true;
    }
    if (w[3] !== 'nexthop') return false;
    if (w[4] === 'blackhole' || w[4] === 'reject') {
      list.push({ ...base, blackhole: true, enabled: true, src: lineSrc(line) });
      return true;
    }
    if (w[4] === 'gateway' && w[5] === 'address' && w[6] && isIpv4(w[6])) {
      const existing = list.find((r) => r.gateway === w[6]);
      const route = existing ?? { ...base, gateway: w[6], enabled: true, src: lineSrc(line) };
      if (!existing) list.push(route);
      else route.src = [...route.src, [line, line]];
      const rest = w.slice(7);
      if (rest[0] === 'off') route.enabled = false;
      const priority = rest.indexOf('priority');
      if (priority >= 0) route.distance = Number(rest[priority + 1]);
      return true;
    }
    if (w[4] === 'gateway' && w[5] === 'logical' && w[6]) {
      list.push({ ...base, device: w[6], enabled: w[7] !== 'off', src: lineSrc(line) });
      return true;
    }
    return false;
  }

  private readBgp(w: string[], line: number): boolean {
    // "set as 65020" is written apart; "set bgp external remote-as 65010 peer 192.0.2.65 on"
    if (w[2] === 'external' && w[3] === 'remote-as' && w[4]) {
      this.bgp ??= emptyBgp(line);
      if (w[5] === 'peer' && w[6] && isIpv4(w[6])) {
        const neighbor = this.neighbor(w[6], line);
        neighbor.remoteAs = w[4];
        const rest = w.slice(7);
        if (rest[0] === 'off') neighbor.shutdown = true;
        if (rest[0] === 'description' && rest[1]) neighbor.description = rest.slice(1).join(' ');
      } else {
        this.bgp.src.push([line, line]);
      }
      return true;
    }
    if (w[2] === 'internal' && this.bgp) {
      this.bgp.src.push([line, line]);
      return true;
    }
    return false;
  }

  private neighbor(address: string, line: number): BgpNeighbor {
    const bgp = this.bgp!;
    let n = bgp.neighbors.find((x) => x.address === address);
    if (!n) {
      n = { address, src: [] };
      bgp.neighbors.push(n);
    }
    n.src.push([line, line]);
    return n;
  }

  private readOspf(w: string[], words: { from: number; to: number }[], line: number): boolean {
    // "set ospf area backbone on", "set ospf interface eth2.10 area backbone on"
    this.ospf ??= {
      networks: [],
      areas: [],
      interfaces: [],
      passiveDefault: false,
      passive: [],
      notPassive: [],
      redistribute: [],
      src: [],
    };
    const ospf = this.ospf;
    ospf.src.push([line, line]);
    const area = (id: string) => (id === 'backbone' ? '0.0.0.0' : id);
    if (w[2] === 'area' && w[3]) {
      if (!ospf.areas.some((a) => a.id === area(w[3]!)))
        ospf.areas.push({ id: area(w[3]), src: lineSrc(line) });
      return true;
    }
    if (w[2] === 'interface' && w[3]) {
      this.ctx.refAt(line, words[3]!.from, words[3]!.to, 'interface', w[3]);
      let i = ospf.interfaces.find((x) => x.name === w[3]);
      if (!i) {
        i = { name: w[3], passive: false, src: [] };
        ospf.interfaces.push(i);
      }
      i.src.push([line, line]);
      if (w[4] === 'area' && w[5]) i.area = area(w[5]);
      if (w[4] === 'cost' && w[5]) i.cost = Number(w[5]);
      if (w[4] === 'passive') i.passive = w[5] === 'on';
      return true;
    }
    return w[2] === 'instance' || w[2] === 'default-ase-cost';
  }
}

function emptyBgp(line: number): Bgp {
  return {
    asn: '',
    neighbors: [],
    groups: [],
    ranges: [],
    networks: [],
    redistribute: [],
    src: lineSrc(line),
  };
}

function kindOf(name: string): InterfaceKind {
  if (/^(?:Mgmt|mgmt|Sync|sync)\b/.test(name)) return 'management';
  if (/^lo\d*$/.test(name)) return 'loopback';
  if (/^bond\d+$/.test(name)) return 'lag';
  if (/^vpnt\d+$/.test(name)) return 'tunnel';
  if (/\.\d+$/.test(name)) return 'subinterface';
  if (/^(?:eth|wan|lan|dmz)/.test(name)) return 'physical';
  return 'other';
}

/** Coverage sections: "set interface", "add bonding", "set static-route"... */
function sectionOf(raw: string): string {
  const w = clishWords(raw.trim()).map((x) => x.word);
  return w.slice(0, 2).join(' ') || 'other';
}
