// Juniper Junos driver for SRX firewalls (#57): the configuration as "show configuration |
// display set", one "set" command per line. It gives the whole device: interfaces and their
// logical units, security zones, routing (static, routing instances, BGP, OSPF), address books
// and applications, security policies by pair of zones and global, the three NAT tables
// (static, destination, source) and route-based or policy-based IPsec VPNs. The hierarchy
// with braces is recognised but not read: the model says so and asks for "display set".

import { isIpv4, maskToPrefix } from '../model/ip';
import {
  emptyContext,
  type AddressGroup,
  type AddressObject,
  type Bgp,
  type BgpNeighbor,
  type DeviceModel,
  type FeatureCode,
  type FirewallPolicy,
  type Interface,
  type InterfaceKind,
  type IpsecPhase2,
  type IpsecTunnel,
  type ModelWarning,
  type NatRule,
  type NatSide,
  type Ospf,
  type PrefixList,
  type RouteMap,
  type ServiceObject,
  type ServicePorts,
  type StaticRoute,
  type Vlan,
} from '../model/types';
import { setWords, unquoteWord } from '../syntax/set';
import type { DriverInput } from './cisco';
import { DriverContext, lineSrc, type SymbolKind } from './context';

/** Reads the "display set" configuration of a Juniper SRX into the neutral model. */
export function buildJunosModel(input: DriverInput): DeviceModel {
  return new JunosReader(input).read();
}

/** A word of a line, without quotes, with its columns. */
interface Word {
  word: string;
  from: number;
  to: number;
}

/** Statements of the system that say nothing about the network: read, not shown. */
const IGNORED_TOP = new Set([
  'system',
  'services',
  'event-options',
  'forwarding-options',
  'access',
  'access-profile',
  'class-of-service',
  'multi-chassis',
  'poe',
  'groups',
  'apply-groups',
]);

const IGNORED_SECURITY = new Set([
  'screen',
  'log',
  'flow',
  'alg',
  'idp',
  'utm',
  'application-tracking',
  'forwarding-options',
  'pki',
  'ssh-known-hosts',
  'authentication-key-chains',
  'dynamic-application',
  'user-identification',
  'application-firewall',
]);

/**
 * The predefined applications of Junos most used in the policies (from the list of
 * "show configuration groups junos-defaults applications"): a policy can name them without
 * defining them, and they are never reported as unused.
 */
const BUILTIN_APPLICATIONS: Record<
  string,
  { protocol: 'tcp' | 'udp' | 'icmp' | 'ip'; port?: number; to?: number; number?: number }
> = {
  'junos-http': { protocol: 'tcp', port: 80 },
  'junos-https': { protocol: 'tcp', port: 443 },
  'junos-http-ext': { protocol: 'tcp', port: 7001 },
  'junos-ssh': { protocol: 'tcp', port: 22 },
  'junos-telnet': { protocol: 'tcp', port: 23 },
  'junos-ftp': { protocol: 'tcp', port: 21 },
  'junos-tftp': { protocol: 'udp', port: 69 },
  'junos-smtp': { protocol: 'tcp', port: 25 },
  'junos-pop3': { protocol: 'tcp', port: 110 },
  'junos-imap': { protocol: 'tcp', port: 143 },
  'junos-imaps': { protocol: 'tcp', port: 993 },
  'junos-dns-udp': { protocol: 'udp', port: 53 },
  'junos-dns-tcp': { protocol: 'tcp', port: 53 },
  'junos-ntp': { protocol: 'udp', port: 123 },
  'junos-snmp-agentx': { protocol: 'tcp', port: 705 },
  'junos-syslog': { protocol: 'udp', port: 514 },
  'junos-ldap': { protocol: 'tcp', port: 389 },
  'junos-radius': { protocol: 'udp', port: 1812 },
  'junos-bgp': { protocol: 'tcp', port: 179 },
  'junos-ike': { protocol: 'udp', port: 500 },
  'junos-ike-nat': { protocol: 'udp', port: 4500 },
  'junos-ms-sql': { protocol: 'tcp', port: 1433 },
  'junos-smb': { protocol: 'tcp', port: 445 },
  'junos-rdp': { protocol: 'tcp', port: 3389 },
  'junos-ping': { protocol: 'icmp', port: 8 },
  'junos-icmp-ping': { protocol: 'icmp', port: 8 },
  'junos-icmp-all': { protocol: 'icmp' },
  'junos-gre': { protocol: 'ip', number: 47 },
  'junos-ospf': { protocol: 'ip', number: 89 },
};

/** Named ports of the applications. */
const PORT_NAMES: Record<string, number> = {
  ftp: 21,
  ssh: 22,
  telnet: 23,
  smtp: 25,
  domain: 53,
  http: 80,
  pop3: 110,
  ntp: 123,
  imap: 143,
  snmp: 161,
  bgp: 179,
  ldap: 389,
  https: 443,
  syslog: 514,
};

const ICMP_TYPES: Record<string, number> = {
  'echo-reply': 0,
  unreachable: 3,
  redirect: 5,
  'echo-request': 8,
  'time-exceeded': 11,
};

const PROTOCOL_NUMBERS: Record<string, number> = {
  icmp: 1,
  igmp: 2,
  tcp: 6,
  udp: 17,
  gre: 47,
  esp: 50,
  ah: 51,
  ospf: 89,
  vrrp: 112,
  sctp: 132,
};

/** The proposal sets of Junos, in the names of FortiOS (to be checked on real devices). */
const IKE_SETS: Record<string, { proposals: string[]; dhgrp: number[] }> = {
  standard: { proposals: ['aes128-sha1', '3des-sha1'], dhgrp: [2] },
  compatible: { proposals: ['3des-sha1', '3des-md5', 'des-sha1', 'des-md5'], dhgrp: [2] },
  basic: { proposals: ['des-sha1', 'des-md5'], dhgrp: [1] },
  suiteb: { proposals: ['aes128gcm-prfsha256'], dhgrp: [19] },
};
const IPSEC_SETS: Record<string, { proposals: string[]; dhgrp: number[] }> = {
  standard: { proposals: ['3des-sha1', 'aes128-sha1'], dhgrp: [2] },
  compatible: { proposals: ['3des-sha1', '3des-md5', 'des-sha1', 'des-md5'], dhgrp: [] },
  basic: { proposals: ['des-sha1', 'des-md5'], dhgrp: [] },
};

interface IkeProposal {
  cipher?: string;
  hash?: string;
  dh?: number;
  auth?: string;
  lifetime?: number;
}

interface PendingTunnel {
  name: string;
  lines: number[];
  gateway?: string;
  ipsecPolicy?: string;
  bindInterface?: string;
  establish?: boolean;
  /** Selectors: proxy-identity, or traffic selectors by name. */
  local?: string;
  remote?: string;
  selectors: Map<string, { local?: string; remote?: string }>;
}

interface PendingGateway {
  lines: number[];
  ikePolicy?: string;
  address?: string;
  dynamic?: string;
  externalInterface?: string;
  version?: number;
  localId?: string;
  remoteId?: string;
  dpd?: boolean;
  noNat?: boolean;
}

interface PendingPolicy {
  policy: FirewallPolicy;
  /** The path of the policy, to find a "deactivate" line. */
  path: string[];
}

interface NatRuleSet {
  kind: 'static' | 'destination' | 'source';
  name: string;
  from: { type: string; names: string[] };
  to: { type: string; names: string[] };
  rules: Map<string, PendingNat>;
  lines: number[];
}

interface PendingNat {
  name: string;
  lines: number[];
  source: string[];
  destination: string[];
  port?: { low: number; high: number };
  protocol?: string;
  /** source-nat interface | pool P | off; destination-nat pool P | off; static-nat prefix A. */
  then?: { kind: 'interface' | 'pool' | 'off' | 'prefix'; name?: string };
}

class JunosReader {
  private readonly ctx: DriverContext;
  private readonly context = emptyContext('root');
  private readonly features = new Set<FeatureCode>();
  private readonly warnings: ModelWarning[] = [];
  private readonly interfaces = new Map<string, Interface & { lines: number[] }>();
  private readonly zones = new Map<string, { interfaces: string[]; lines: number[] }>();
  private readonly managementZones = new Set<string>();
  private readonly addresses = new Map<string, AddressObject>();
  private readonly addressSets = new Map<string, AddressGroup>();
  private readonly applications = new Map<string, ServiceObject>();
  private readonly applicationSets = new Map<string, { members: string[]; lines: number[] }>();
  private readonly policies = new Map<string, PendingPolicy>();
  private defaultPolicy?: 'permit-all' | 'deny-all';
  private readonly routes = new Map<string, StaticRoute>();
  private bgp?: Bgp;
  private readonly bgpGroups = new Map<string, BgpNeighbor & { type?: string }>();
  private ospf?: Ospf;
  private readonly prefixLists = new Map<string, PrefixList>();
  private readonly routeMaps = new Map<string, RouteMap>();
  private readonly natSets = new Map<string, NatRuleSet>();
  private readonly natPools = new Map<
    string,
    { kind: string; address?: string; to?: string; port?: number; lines: number[] }
  >();
  private readonly ikeProposals = new Map<string, IkeProposal>();
  private readonly ikePolicies = new Map<
    string,
    { proposals: string[]; set?: string; mode?: string }
  >();
  private readonly gateways = new Map<string, PendingGateway>();
  private readonly ipsecProposals = new Map<string, IkeProposal>();
  private readonly ipsecPolicies = new Map<
    string,
    { proposals: string[]; set?: string; pfs?: number }
  >();
  private readonly vpns = new Map<string, PendingTunnel>();
  private readonly vlans = new Map<string, Vlan & { l3?: string }>();
  private readonly deactivated: string[][] = [];
  /** LACP mode of each aggregate, for its members. */
  private readonly lacp = new Map<string, string>();
  private hostname?: string;
  private version?: string;
  private location?: DeviceModel['location'];
  private routerId?: string;
  private asn?: { asn: string; line: number };
  private lldp?: { on: boolean; line: number };

  constructor(private readonly input: DriverInput) {
    this.ctx = new DriverContext(input.lines);
  }

  read(): DeviceModel {
    const braces = this.input.lines.some((l) => /^(?:system|interfaces|security) \{\s*$/.test(l));
    const hasSet = this.input.lines.some((l) => /^(?:set|deactivate) /.test(l));
    if (braces && !hasSet) {
      this.input.lines.forEach((raw, i) => {
        const t = raw.trim();
        if (t.startsWith('#') || t.startsWith('/*')) this.ctx.ignored(i + 1);
      });
      this.warnings.push({ code: 'junos-braces' });
      return this.model();
    }
    this.input.lines.forEach((raw, index) => this.readLine(raw, index + 1));
    this.finish();
    return this.model();
  }

  private model(): DeviceModel {
    const interfaces = [...this.interfaces.values()].map(({ lines, ...iface }) => ({
      ...iface,
      src: lines.map((l) => [l, l] as const),
    }));
    const hostname = this.hostname ?? this.input.hostname;
    const version = this.version ?? this.input.version;
    const management = this.management(interfaces);
    return {
      vendor: 'juniper',
      os: 'junos',
      ...(version ? { version } : {}),
      ...(this.input.model ? { model: this.input.model } : {}),
      ...(hostname ? { hostname } : {}),
      stack: [],
      interfaces,
      vlans: [...this.vlans.values()].map(({ l3: _l3, ...v }) => v),
      contexts: [this.context],
      ...(management ? { management } : {}),
      ...(this.location ? { location: this.location } : {}),
      ...(this.lldp
        ? { discovery: { lldp: this.lldp.on, cdp: false, src: lineSrc(this.lldp.line) } }
        : {}),
      features: [...this.features].sort(),
      references: this.ctx.references(),
      coverage: this.ctx.coverage((line) => sectionOf(this.input.lines[line - 1] ?? '')),
      warnings: this.warnings,
    };
  }

  // ---- lines ----

  private readLine(raw: string, line: number) {
    const text = raw.trim();
    if (text === '') return;
    // Comments, "## Last commit", and the "{primary:node0}" line of a cluster.
    if (text.startsWith('#') || text.startsWith('/*') || /^\{[\w:-]+\}$/.test(text)) {
      this.ctx.ignored(line);
      return;
    }
    const all = setWords(raw).map((w) => ({ ...w, word: unquoteWord(w.word) }));
    const verb = all[0]?.word;
    if (verb !== 'set' && verb !== 'deactivate') return;
    const words = all.slice(1);
    const p = words.map((w) => w.word);
    if (verb === 'deactivate') {
      this.deactivated.push(p);
      this.ctx.understood(line);
      return;
    }
    const ok = () => this.ctx.understood(line);
    switch (p[0]) {
      case 'version':
        this.version = p[1];
        return ok();
      case 'system':
        if (p[1] === 'host-name' && p[2]) {
          this.hostname = p[2];
          return ok();
        }
        this.ctx.ignored(line);
        return;
      case 'snmp':
        if (p[1] === 'location' && p[2] !== undefined) {
          this.location = { text: p.slice(2).join(' '), src: lineSrc(line) };
          return ok();
        }
        this.ctx.ignored(line);
        return;
      case 'chassis':
        if (p[1] === 'cluster') this.features.add('ha');
        if (p[1] === 'cluster' || p[1] === 'aggregated-devices') return ok();
        this.ctx.ignored(line);
        return;
      case 'interfaces':
        if (this.readInterface(p, words, line)) ok();
        return;
      case 'vlans':
        if (this.readVlan(p, words, line)) ok();
        return;
      case 'security':
        if (this.readSecurity(p, words, line)) ok();
        else if (IGNORED_SECURITY.has(p[1] ?? '')) this.ctx.ignored(line);
        return;
      case 'applications':
        if (this.readApplication(p, words, line)) ok();
        return;
      case 'routing-options':
        if (this.readRoutingOptions(p.slice(1), words.slice(1), line)) ok();
        return;
      case 'routing-instances':
        if (this.readRoutingInstance(p, words, line)) ok();
        return;
      case 'protocols':
        if (this.readProtocols(p.slice(1), words.slice(1), line)) ok();
        return;
      case 'policy-options':
        if (this.readPolicyOptions(p, words, line)) ok();
        return;
      default:
        if (IGNORED_TOP.has(p[0] ?? '')) this.ctx.ignored(line);
    }
  }

  private ref(word: Word | undefined, kind: SymbolKind | SymbolKind[], line: number) {
    if (word) this.ctx.refAt(line, word.from, word.to, kind, word.word);
  }

  private isDeactivated(path: string[]): boolean {
    return this.deactivated.some(
      (d) => d.length <= path.length && d.every((w, i) => w === path[i]),
    );
  }

  // ---- interfaces ----

  private iface(name: string, line: number): Interface & { lines: number[] } {
    let i = this.interfaces.get(name);
    if (!i) {
      const unit = /^(.+)\.(\d+)$/.exec(name);
      i = {
        name,
        kind: kindOf(name, !!unit),
        shutdown: false,
        ipv4: [],
        src: [],
        lines: [],
        ...(unit ? { parent: unit[1]! } : {}),
        ...(unit ? {} : position(name)),
      };
      this.interfaces.set(name, i);
      this.ctx.define('interface', name, line);
    }
    if (!i.lines.includes(line)) i.lines.push(line);
    return i;
  }

  private readInterface(p: string[], words: Word[], line: number): boolean {
    const name = p[1];
    if (!name || name === 'interface-range') return false;
    const port = this.iface(name, line);
    const rest = p.slice(2);
    if (rest[0] === 'unit' && rest[1] !== undefined) {
      return this.readUnit(`${name}.${rest[1]}`, rest.slice(2), words.slice(4), line);
    }
    switch (rest[0]) {
      case 'description':
        port.description = rest.slice(1).join(' ');
        return true;
      case 'disable':
        port.shutdown = true;
        return true;
      case 'mtu':
        port.mtu = Number(rest[1]);
        return true;
      case 'speed':
        if (rest[1]) port.speed = rest[1];
        return true;
      case 'link-mode':
        if (rest[1]) port.duplex = rest[1].replace(/-duplex$/, '');
        return true;
      case 'vlan-tagging':
      case 'flexible-vlan-tagging':
      case 'encapsulation':
      case 'native-vlan-id':
        return true;
      case 'ether-options':
      case 'gigether-options':
        if ((rest[1] === '802.3ad' || rest[1] === 'redundant-parent') && rest[2]) {
          const lag = rest[2] === 'lacp' ? undefined : rest[2];
          if (lag) {
            const parent = this.iface(lag, line);
            parent.kind = 'lag';
            parent.members = [...new Set([...(parent.members ?? []), name])];
            port.lag = { group: lag };
            this.ref(words[4], 'interface', line);
          }
          return true;
        }
        return rest[1] === 'auto-negotiation' || rest[1] === 'no-auto-negotiation';
      case 'aggregated-ether-options':
      case 'redundant-ether-options':
        port.kind = 'lag';
        if (rest[1] === 'lacp' && (rest[2] === 'active' || rest[2] === 'passive'))
          this.lacp.set(name, rest[2]);
        return true;
      default:
        return false;
    }
  }

  private readUnit(name: string, rest: string[], words: Word[], line: number): boolean {
    const unit = this.iface(name, line);
    switch (rest[0]) {
      case 'description':
        unit.description = rest.slice(1).join(' ');
        return true;
      case 'disable':
        unit.shutdown = true;
        return true;
      case 'vlan-id':
        unit.vlanId = Number(rest[1]);
        if (unit.kind === 'subinterface' || unit.kind === 'other') unit.kind = 'subinterface';
        return true;
      case 'family':
        break;
      default:
        return false;
    }
    const family = rest[1];
    const more = rest.slice(2);
    if (family === 'inet') {
      if (more.length === 0) return true;
      if (more[0] === 'address' && more[1]) {
        const [ip, prefix] = more[1].split('/');
        if (!ip || !isIpv4(ip)) return false;
        const secondary = unit.ipv4.length > 0 && !more.includes('primary');
        unit.ipv4.push({ ip, prefix: Number(prefix ?? 32), ...(secondary ? { secondary } : {}) });
        return true;
      }
      if (more[0] === 'dhcp' || more[0] === 'dhcp-client') {
        unit.dhcpClient = true;
        return true;
      }
      if (more[0] === 'mtu') {
        unit.mtu = Number(more[1]);
        return true;
      }
      return more[0] === 'sampling' || more[0] === 'no-redirects';
    }
    if (family === 'inet6') {
      this.ctx.ignored(line);
      return false;
    }
    if (family === 'ethernet-switching') {
      const sp = (unit.switchport ??= { mode: 'access' });
      if (more[0] === 'interface-mode' || more[0] === 'port-mode') {
        sp.mode = more[1] === 'trunk' ? 'trunk' : 'access';
        return true;
      }
      if (more[0] === 'vlan' && more[1] === 'members' && more[2]) {
        const pending = ((unit as Interface & { vlanMembers?: string[] }).vlanMembers ??= []);
        pending.push(more[2]);
        this.ref(words[4], 'vlan', line);
        return true;
      }
      if (more[0] === 'native-vlan-id') {
        sp.nativeVlan = Number(more[1]);
        return true;
      }
      return more.length === 0;
    }
    return false;
  }

  private readVlan(p: string[], words: Word[], line: number): boolean {
    const name = p[1];
    if (!name) return false;
    let v = this.vlans.get(name);
    if (!v) {
      v = { id: 0, name, src: [] };
      this.vlans.set(name, v);
      this.ctx.define('vlan', name, line);
    }
    v.src.push([line, line]);
    if (p[2] === 'vlan-id' && p[3]) {
      v.id = Number(p[3]);
      return true;
    }
    if (p[2] === 'l3-interface' && p[3]) {
      v.l3 = p[3];
      this.ref(words[3], 'interface', line);
      return true;
    }
    return p[2] === 'description';
  }

  // ---- security ----

  private readSecurity(p: string[], words: Word[], line: number): boolean {
    switch (p[1]) {
      case 'zones':
        return this.readZone(p, words, line);
      case 'address-book':
        return this.readAddressBook(p.slice(3), words.slice(3), line, p[3] === 'attach');
      case 'policies':
        return this.readPolicy(p, words, line);
      case 'nat':
        return this.readNat(p, words, line);
      case 'ike':
        return this.readIke(p, words, line);
      case 'ipsec':
        return this.readIpsec(p, words, line);
      default:
        return false;
    }
  }

  private readZone(p: string[], words: Word[], line: number): boolean {
    if (p[2] === 'functional-zone') {
      if (p[4] === 'interfaces' && p[5]) {
        this.iface(p[5], line);
        this.ref(words[5], 'interface', line);
      }
      return true;
    }
    if (p[2] !== 'security-zone' || !p[3]) return false;
    const name = p[3];
    let zone = this.zones.get(name);
    if (!zone) {
      zone = { interfaces: [], lines: [] };
      this.zones.set(name, zone);
      this.ctx.define('zone', name, line);
    }
    zone.lines.push(line);
    const rest = p.slice(4);
    switch (rest[0]) {
      case 'interfaces':
        if (rest[1]) {
          if (!zone.interfaces.includes(rest[1])) zone.interfaces.push(rest[1]);
          this.iface(rest[1], line);
          this.ref(words[5], 'interface', line);
          if (rest[2] === 'host-inbound-traffic' && /^(?:https|ssh|all|http)$/.test(rest[4] ?? ''))
            this.managementZones.add(name);
        }
        return true;
      case 'host-inbound-traffic':
        if (rest[1] === 'system-services' && /^(?:https|ssh|all|http)$/.test(rest[2] ?? ''))
          this.managementZones.add(name);
        return true;
      case 'address-book':
        return this.readAddressBook(rest.slice(1), words.slice(5), line, false);
      case 'screen':
      case 'tcp-rst':
      case 'application-tracking':
      case 'description':
        return true;
      default:
        return false;
    }
  }

  /** "address N 10.0.0.0/24", "address-set S address N"; after the name of the book. */
  private readAddressBook(rest: string[], words: Word[], line: number, attach: boolean): boolean {
    if (attach) return true;
    if (rest[0] === 'address' && rest[1]) {
      const name = rest[1];
      const value = rest[2];
      if (value === 'description') {
        const a = this.addresses.get(name);
        if (a) a.comment = rest.slice(3).join(' ');
        return true;
      }
      if (!value) return false;
      this.ctx.define('address', name, line);
      const base = { name, src: lineSrc(line) };
      const old = this.addresses.get(name);
      let address: AddressObject;
      if (value === 'range-address' && rest[3] && rest[5] && isIpv4(rest[3]) && isIpv4(rest[5]))
        address = { ...base, type: 'iprange', range: { start: rest[3], end: rest[5] } };
      else if (value === 'dns-name' && rest[3]) address = { ...base, type: 'fqdn', fqdn: rest[3] };
      else if (value === 'wildcard-address' && rest[3]) {
        const [ip, mask] = rest[3].split('/');
        address =
          ip && mask && isIpv4(ip) && isIpv4(mask)
            ? { ...base, type: 'wildcard', wildcard: { ip, wildcard: invert(mask) } }
            : { ...base, type: 'other' };
      } else {
        const prefix = parsePrefixText(value);
        address = prefix ? { ...base, type: 'subnet', subnet: prefix } : { ...base, type: 'other' };
      }
      if (old?.comment) address.comment = old.comment;
      this.addresses.set(name, address);
      return true;
    }
    if (rest[0] === 'address-set' && rest[1]) {
      const name = rest[1];
      let set = this.addressSets.get(name);
      if (!set) {
        set = { name, members: [], exclude: [], src: [] };
        this.addressSets.set(name, set);
        this.ctx.define('address', name, line);
      }
      set.src.push([line, line]);
      if ((rest[2] === 'address' || rest[2] === 'address-set') && rest[3]) {
        set.members.push(rest[3]);
        this.ref(words[3], 'address', line);
        return true;
      }
      if (rest[2] === 'description') {
        set.comment = rest.slice(3).join(' ');
        return true;
      }
      return false;
    }
    return rest[0] === 'description';
  }

  private readPolicy(p: string[], words: Word[], line: number): boolean {
    if (p[2] === 'default-policy') {
      if (p[3] === 'permit-all' || p[3] === 'deny-all') this.defaultPolicy = p[3];
      return true;
    }
    if (p[2] === 'policy-rematch' || p[2] === 'pre-id-default-policy') return true;
    let ruleset: string;
    let from: string[] = [];
    let to: string[] = [];
    let at: number;
    if (p[2] === 'from-zone' && p[3] && p[4] === 'to-zone' && p[5] && p[6] === 'policy' && p[7]) {
      ruleset = `from-zone ${p[3]} to-zone ${p[5]}`;
      from = [p[3]];
      to = [p[5]];
      this.ref(words[3], 'zone', line);
      this.ref(words[5], 'zone', line);
      at = 7;
    } else if (p[2] === 'global' && p[3] === 'policy' && p[4]) {
      ruleset = 'global';
      at = 4;
    } else return false;
    const name = p[at]!;
    const key = `${ruleset}|${name}`;
    let pending = this.policies.get(key);
    if (!pending) {
      pending = {
        path: ['security', 'policies', ...p.slice(2, at + 1)],
        policy: {
          id: 0,
          order: 0,
          name,
          enabled: true,
          srcintf: from,
          dstintf: to,
          ruleset,
          srcaddr: [],
          dstaddr: [],
          srcaddrNegate: false,
          dstaddrNegate: false,
          service: [],
          serviceNegate: false,
          action: 'deny',
          nat: false,
          ippool: false,
          poolname: [],
          logtraffic: 'disable',
          profiles: {},
          users: [],
          groups: [],
          internetService: [],
          src: [],
        },
      };
      this.policies.set(key, pending);
    }
    const policy = pending.policy;
    policy.src.push([line, line]);
    const rest = p.slice(at + 1);
    const value = words[at + 3];
    switch (rest[0]) {
      case 'description':
        policy.comments = rest.slice(1).join(' ');
        return true;
      case 'scheduler-name':
        if (rest[1]) policy.schedule = rest[1];
        return true;
      case 'match':
        break;
      case 'then':
        return this.readThen(policy, rest.slice(1), words.slice(at + 2), line);
      default:
        return false;
    }
    const item = rest[2];
    if (!item) return false;
    switch (rest[1]) {
      case 'source-address':
        policy.srcaddr.push(item);
        this.ref(value, 'address', line);
        return true;
      case 'destination-address':
        policy.dstaddr.push(item);
        this.ref(value, 'address', line);
        return true;
      case 'source-address-excluded':
        policy.srcaddrNegate = true;
        return true;
      case 'destination-address-excluded':
        policy.dstaddrNegate = true;
        return true;
      case 'application':
        policy.service.push(item);
        this.ref(value, 'service', line);
        return true;
      case 'source-identity':
        policy.users.push(item);
        return true;
      case 'from-zone':
        if (item !== 'any') policy.srcintf.push(item);
        this.ref(value, 'zone', line);
        return true;
      case 'to-zone':
        if (item !== 'any') policy.dstintf.push(item);
        this.ref(value, 'zone', line);
        return true;
      case 'dynamic-application':
      case 'url-category':
        policy.internetService.push(item);
        return true;
      default:
        return false;
    }
  }

  private readThen(policy: FirewallPolicy, rest: string[], words: Word[], line: number) {
    switch (rest[0]) {
      case 'permit':
        policy.action = 'accept';
        if (rest[1] === 'tunnel' && rest[2] === 'ipsec-vpn' && rest[3]) {
          policy.vpn = [rest[3]];
          this.ref(words[3], 'phase1', line);
        }
        if (rest[1] === 'application-services' && rest[2]) {
          const key =
            rest[2] === 'idp' || rest[2] === 'idp-policy'
              ? 'ips-sensor'
              : rest[2] === 'utm-policy'
                ? 'utm'
                : rest[2] === 'application-firewall'
                  ? 'application-list'
                  : rest[2];
          policy.profiles[key] = rest[3] ?? 'enable';
        }
        return true;
      case 'deny':
      case 'reject':
        policy.action = 'deny';
        return true;
      case 'log':
        if (rest[1] === 'session-init' || rest[1] === 'session-close') policy.logtraffic = 'all';
        return true;
      case 'count':
        return true;
      default:
        return false;
    }
  }

  // ---- NAT ----

  private readNat(p: string[], words: Word[], line: number): boolean {
    const kind = p[2];
    if (kind === 'proxy-arp' || kind === 'proxy-ndp') {
      if (p[4]) this.ref(words[4], 'interface', line);
      return true;
    }
    if (kind !== 'static' && kind !== 'destination' && kind !== 'source') return false;
    if (p[3] === 'pool' && p[4]) {
      const name = p[4];
      let pool = this.natPools.get(name);
      if (!pool) {
        pool = { kind, lines: [] };
        this.natPools.set(name, pool);
        this.ctx.define('ippool', name, line);
      }
      pool.lines.push(line);
      // "address port 8443" on its own line, or after the prefix on the same line.
      if (p[5] === 'address' && p[6] === 'port' && p[7]) {
        pool.port = Number(p[7]);
        return true;
      }
      if (p[5] === 'address' && p[6]) {
        pool.address = p[6];
        if (p[7] === 'to' && p[8]) pool.to = p[8];
        if (p[7] === 'port' && p[8]) pool.port = Number(p[8]);
        return true;
      }
      return p[5] === 'description' || p[5] === 'routing-instance';
    }
    if (p[3] !== 'rule-set' || !p[4]) {
      // Global settings of the NAT ("address-persistent", "pool-utilization-alarm"...).
      return p[3] === 'address-persistent' || p[3] === 'pool-utilization-alarm';
    }
    const key = `${kind}|${p[4]}`;
    let set = this.natSets.get(key);
    if (!set) {
      set = {
        kind,
        name: p[4],
        from: { type: '', names: [] },
        to: { type: '', names: [] },
        rules: new Map(),
        lines: [],
      };
      this.natSets.set(key, set);
    }
    set.lines.push(line);
    const rest = p.slice(5);
    if ((rest[0] === 'from' || rest[0] === 'to') && rest[1] && rest[2]) {
      const side = rest[0] === 'from' ? set.from : set.to;
      side.type = rest[1];
      side.names.push(rest[2]);
      this.ref(words[7], rest[1] === 'zone' ? 'zone' : 'interface', line);
      return true;
    }
    if (rest[0] === 'description') return true;
    if (rest[0] !== 'rule' || !rest[1]) return false;
    let rule = set.rules.get(rest[1]);
    if (!rule) {
      rule = { name: rest[1], lines: [], source: [], destination: [] };
      set.rules.set(rest[1], rule);
    }
    rule.lines.push(line);
    const r = rest.slice(2);
    const value = words[9];
    if (r[0] === 'description') return true;
    if (r[0] === 'match' && r[2]) {
      switch (r[1]) {
        case 'source-address':
        case 'source-address-name':
          rule.source.push(this.natAddress(r[2]));
          if (r[1] === 'source-address-name') this.ref(value, 'address', line);
          return true;
        case 'destination-address':
        case 'destination-address-name':
          rule.destination.push(this.natAddress(r[2]));
          if (r[1] === 'destination-address-name') this.ref(value, 'address', line);
          return true;
        case 'destination-port': {
          const low = portNumber(r[2]);
          const high = r[3] === 'to' && r[4] ? portNumber(r[4]) : low;
          if (low === undefined || high === undefined) return false;
          rule.port = { low, high };
          return true;
        }
        case 'protocol':
          rule.protocol = r[2];
          return true;
        default:
          return false;
      }
    }
    if (r[0] === 'then' && r[1]) {
      const action = r[2];
      if (action === 'interface' || action === 'off') rule.then = { kind: action };
      else if (action === 'pool' && r[3]) {
        rule.then = { kind: 'pool', name: r[3] };
        this.ref(words[10], 'ippool', line);
      } else if ((action === 'prefix' || action === 'prefix-name') && r[3]) {
        rule.then = { kind: 'prefix', name: this.natAddress(r[3]) };
        if (action === 'prefix-name') this.ref(words[10], 'address', line);
      } else return false;
      return true;
    }
    return false;
  }

  /** A prefix written in a NAT rule becomes an address of its own, not in the lists. */
  private natAddress(text: string): string {
    if (this.addresses.has(text) || this.addressSets.has(text)) return text;
    const prefix = parsePrefixText(text);
    if (prefix) this.inline(text, { type: 'subnet', subnet: prefix });
    return text;
  }

  private inline(name: string, value: Omit<AddressObject, 'name' | 'src' | 'inline'>) {
    if (this.addresses.has(name)) return;
    this.addresses.set(name, { name, ...value, inline: true, src: [] });
  }

  // ---- IPsec ----

  private readIke(p: string[], words: Word[], line: number): boolean {
    const name = p[3];
    if (!name) return p[2] === 'respond-bad-spi' || p[2] === 'traceoptions';
    const rest = p.slice(4);
    if (p[2] === 'proposal') {
      const prop = this.ikeProposals.get(name) ?? {};
      this.ikeProposals.set(name, prop);
      return readProposal(prop, rest);
    }
    if (p[2] === 'policy') {
      const pol = this.ikePolicies.get(name) ?? { proposals: [] };
      this.ikePolicies.set(name, pol);
      if (rest[0] === 'proposals') pol.proposals.push(...rest.slice(1));
      else if (rest[0] === 'proposal-set' && rest[1]) pol.set = rest[1];
      else if (rest[0] === 'mode' && rest[1]) pol.mode = rest[1];
      else if (
        rest[0] === 'pre-shared-key' ||
        rest[0] === 'certificate' ||
        rest[0] === 'description'
      ) {
        /* the secret stays in the configuration */
      } else return false;
      return true;
    }
    if (p[2] === 'gateway') {
      let gw = this.gateways.get(name);
      if (!gw) {
        gw = { lines: [] };
        this.gateways.set(name, gw);
        this.ctx.define('phase1', name, line);
      }
      gw.lines.push(line);
      switch (rest[0]) {
        case 'ike-policy':
          gw.ikePolicy = rest[1];
          return true;
        case 'address':
          gw.address ??= rest[1];
          return true;
        case 'dynamic':
          gw.dynamic = rest.slice(1).join(' ');
          return true;
        case 'external-interface':
          gw.externalInterface = rest[1];
          if (rest[1]) this.iface(rest[1], line);
          this.ref(words[5], 'interface', line);
          return true;
        case 'version':
          gw.version = rest[1] === 'v2-only' ? 2 : 1;
          return true;
        case 'local-identity':
          gw.localId = rest.slice(2).join(' ') || rest[1];
          return true;
        case 'remote-identity':
          gw.remoteId = rest.slice(2).join(' ') || rest[1];
          return true;
        case 'dead-peer-detection':
          gw.dpd = true;
          return true;
        case 'no-nat-traversal':
          gw.noNat = true;
          return true;
        case 'local-address':
        case 'nat-keepalive':
        case 'description':
          return true;
        default:
          return false;
      }
    }
    return false;
  }

  private readIpsec(p: string[], words: Word[], line: number): boolean {
    const name = p[3];
    if (!name) return false;
    const rest = p.slice(4);
    if (p[2] === 'proposal') {
      const prop = this.ipsecProposals.get(name) ?? {};
      this.ipsecProposals.set(name, prop);
      if (rest[0] === 'protocol') return true;
      return readProposal(prop, rest);
    }
    if (p[2] === 'policy') {
      const pol = this.ipsecPolicies.get(name) ?? { proposals: [] };
      this.ipsecPolicies.set(name, pol);
      if (rest[0] === 'proposals') pol.proposals.push(...rest.slice(1));
      else if (rest[0] === 'proposal-set' && rest[1]) pol.set = rest[1];
      else if (rest[0] === 'perfect-forward-secrecy' && rest[1] === 'keys' && rest[2])
        pol.pfs = groupNumber(rest[2]);
      else if (rest[0] !== 'description') return false;
      return true;
    }
    if (p[2] !== 'vpn') return false;
    let vpn = this.vpns.get(name);
    if (!vpn) {
      vpn = { name, lines: [], selectors: new Map() };
      this.vpns.set(name, vpn);
      this.ctx.define('phase1', name, line);
    }
    vpn.lines.push(line);
    switch (rest[0]) {
      case 'bind-interface':
        vpn.bindInterface = rest[1];
        if (rest[1]) this.iface(rest[1], line);
        this.ref(words[5], 'interface', line);
        return true;
      case 'ike':
        if (rest[1] === 'gateway') {
          vpn.gateway = rest[2];
          this.ref(words[6], 'phase1', line);
          return true;
        }
        if (rest[1] === 'ipsec-policy') {
          vpn.ipsecPolicy = rest[2];
          return true;
        }
        if (rest[1] === 'proxy-identity') {
          if (rest[2] === 'local') vpn.local = rest[3];
          else if (rest[2] === 'remote') vpn.remote = rest[3];
          else if (rest[2] !== 'service') return false;
          return true;
        }
        return rest[1] === 'no-anti-replay';
      case 'traffic-selector': {
        const ts = rest[1] ?? '';
        const sel = vpn.selectors.get(ts) ?? {};
        vpn.selectors.set(ts, sel);
        if (rest[2] === 'local-ip') sel.local = rest[3];
        else if (rest[2] === 'remote-ip') sel.remote = rest[3];
        else return false;
        return true;
      }
      case 'establish-tunnels':
        vpn.establish = rest[1] === 'immediately';
        return true;
      case 'df-bit':
      case 'vpn-monitor':
      case 'copy-outer-dscp':
      case 'description':
        return true;
      default:
        return false;
    }
  }

  // ---- applications ----

  private readApplication(p: string[], words: Word[], line: number): boolean {
    const name = p[2];
    if (!name) return false;
    if (p[1] === 'application-set') {
      let set = this.applicationSets.get(name);
      if (!set) {
        set = { members: [], lines: [] };
        this.applicationSets.set(name, set);
        this.ctx.define('service', name, line);
      }
      set.lines.push(line);
      if ((p[3] === 'application' || p[3] === 'application-set') && p[4]) {
        set.members.push(p[4]);
        this.ref(words[4], 'service', line);
        return true;
      }
      return p[3] === 'description';
    }
    if (p[1] !== 'application') return false;
    let app = this.applications.get(name);
    if (!app) {
      app = { name, protocol: 'TCP/UDP/SCTP', tcp: [], udp: [], sctp: [], src: [] };
      this.applications.set(name, app);
      this.ctx.define('service', name, line);
    }
    app.src.push([line, line]);
    // "term T protocol tcp", "term T destination-port 80": one term at a time.
    let rest = p.slice(3);
    let term = '';
    if (rest[0] === 'term' && rest[1]) {
      term = rest[1];
      rest = rest.slice(2);
    }
    const terms = ((app as ServiceObject & { terms?: Map<string, AppTerm> }).terms ??= new Map());
    const t = terms.get(term) ?? {};
    terms.set(term, t);
    switch (rest[0]) {
      case 'protocol':
        t.protocol = rest[1];
        break;
      case 'destination-port':
        t.port = portRangeText(rest[1]);
        break;
      case 'source-port':
        t.sourcePort = portRangeText(rest[1]);
        break;
      case 'icmp-type':
        t.icmpType = rest[1] !== undefined ? (ICMP_TYPES[rest[1]] ?? Number(rest[1])) : undefined;
        break;
      case 'description':
        app.comment = rest.slice(1).join(' ');
        return true;
      case 'icmp-code':
      case 'inactivity-timeout':
      case 'application-protocol':
      case 'alg':
        return true;
      default:
        return false;
    }
    return true;
  }

  // ---- routing ----

  private readRoutingOptions(p: string[], words: Word[], line: number, vrf?: string): boolean {
    if (p[0] === 'autonomous-system' && p[1] && !vrf) {
      this.asn = { asn: p[1], line };
      return true;
    }
    if (p[0] === 'router-id' && p[1] && !vrf) {
      this.routerId = p[1];
      return true;
    }
    if (p[0] !== 'static' || p[1] !== 'route' || !p[2]) return false;
    const dst = parsePrefixText(p[2]);
    if (!dst) return false;
    const rest = p.slice(3);
    const key = `${vrf ?? ''}|${p[2]}`;
    const make = (gatewayText?: string): StaticRoute => {
      const route: StaticRoute = {
        dst,
        enabled: true,
        kind: 'route',
        ...(vrf ? { vrf } : {}),
        src: lineSrc(line),
      };
      if (gatewayText) {
        if (isIpv4(gatewayText)) route.gateway = gatewayText;
        else route.device = gatewayText;
      }
      return route;
    };
    const route = (gw?: string) => {
      const k = `${key}|${gw ?? ''}`;
      let r = this.routes.get(k);
      if (!r) {
        r = make(gw);
        this.routes.set(k, r);
      } else r.src.push([line, line]);
      return r;
    };
    switch (rest[0]) {
      case 'next-hop':
      case 'qualified-next-hop': {
        if (!rest[1]) return false;
        const r = route(rest[1]);
        if (!isIpv4(rest[1])) this.ref(words[4], 'interface', line);
        if (rest[2] === 'preference' && rest[3]) r.distance = Number(rest[3]);
        return true;
      }
      case 'discard':
      case 'reject':
        route().blackhole = true;
        return true;
      case 'preference':
        for (const [k, r] of this.routes) if (k.startsWith(`${key}|`)) r.distance = Number(rest[1]);
        (this.pendingPreference ??= new Map()).set(key, Number(rest[1]));
        return true;
      case 'no-readvertise':
      case 'resolve':
      case 'readvertise':
      case 'tag':
      case 'metric':
        return true;
      default:
        return false;
    }
  }

  private pendingPreference?: Map<string, number>;

  private readRoutingInstance(p: string[], words: Word[], line: number): boolean {
    const name = p[1];
    if (!name) return false;
    const rest = p.slice(2);
    switch (rest[0]) {
      case 'instance-type':
      case 'description':
        return true;
      case 'interface':
        if (rest[1]) {
          this.iface(rest[1], line).vrf = name;
          this.ref(words[3], 'interface', line);
        }
        return true;
      case 'routing-options':
        return this.readRoutingOptions(rest.slice(1), words.slice(3), line, name);
      default:
        return false;
    }
  }

  private readProtocols(p: string[], words: Word[], line: number): boolean {
    switch (p[0]) {
      case 'bgp':
        return this.readBgp(p.slice(1), words.slice(1), line);
      case 'ospf':
        return this.readOspf(p.slice(1), words.slice(1), line);
      case 'lldp':
        if (p[1] === 'disable') this.lldp = { on: false, line };
        else this.lldp ??= { on: true, line };
        if (p[1] === 'interface' && p[2] && p[2] !== 'all') this.ref(words[2], 'interface', line);
        return true;
      case 'l2-learning':
      case 'rstp':
      case 'mstp':
        this.ctx.ignored(line);
        return false;
      default:
        return false;
    }
  }

  private readBgp(p: string[], words: Word[], line: number): boolean {
    const bgp = (this.bgp ??= {
      asn: '',
      neighbors: [],
      groups: [],
      ranges: [],
      networks: [],
      redistribute: [],
      src: [],
    });
    bgp.src.push([line, line]);
    if (p[0] !== 'group' || !p[1]) return p[0] === 'log-updown' || p[0] === 'graceful-restart';
    const name = p[1];
    let group = this.bgpGroups.get(name);
    if (!group) {
      group = { address: name, src: [] };
      this.bgpGroups.set(name, group);
      bgp.groups.push(group);
      this.ctx.define('peer-group', name, line);
    }
    group.src.push([line, line]);
    const rest = p.slice(2);
    const policyRef = (w: Word | undefined) => this.ref(w, 'route-map', line);
    switch (rest[0]) {
      case 'type':
        group.type = rest[1];
        return true;
      case 'peer-as':
        group.remoteAs = rest[1];
        for (const n of bgp.neighbors) if (n.group === name && !n.remoteAs) n.remoteAs = rest[1];
        return true;
      case 'local-address':
        group.updateSource = rest[1];
        return true;
      case 'import':
        group.routeMapIn = rest[1];
        policyRef(words[3]);
        return true;
      case 'export':
        group.routeMapOut = rest[1];
        policyRef(words[3]);
        return true;
      case 'description':
        group.description = rest.slice(1).join(' ');
        return true;
      case 'cluster':
        group.routeReflectorClient = true;
        return true;
      case 'multipath':
      case 'hold-time':
      case 'authentication-key':
      case 'bfd-liveness-detection':
      case 'family':
      case 'local-as':
        return true;
      case 'neighbor':
        break;
      default:
        return false;
    }
    const address = rest[1];
    if (!address || !isIpv4(address)) return false;
    let n = bgp.neighbors.find((x) => x.address === address);
    if (!n) {
      n = { address, group: name, src: [] };
      if (group.remoteAs) n.remoteAs = group.remoteAs;
      bgp.neighbors.push(n);
    }
    n.src.push([line, line]);
    const more = rest.slice(2);
    switch (more[0]) {
      case undefined:
        return true;
      case 'peer-as':
        n.remoteAs = more[1];
        return true;
      case 'description':
        n.description = more.slice(1).join(' ');
        return true;
      case 'local-address':
        n.updateSource = more[1];
        return true;
      case 'import':
        n.routeMapIn = more[1];
        policyRef(words[5]);
        return true;
      case 'export':
        n.routeMapOut = more[1];
        policyRef(words[5]);
        return true;
      case 'authentication-key':
      case 'hold-time':
      case 'multihop':
        return true;
      default:
        return false;
    }
  }

  private readOspf(p: string[], words: Word[], line: number): boolean {
    const ospf = (this.ospf ??= {
      networks: [],
      areas: [],
      interfaces: [],
      passiveDefault: false,
      passive: [],
      notPassive: [],
      redistribute: [],
      src: [],
    });
    ospf.src.push([line, line]);
    if (p[0] === 'export' && p[1]) {
      ospf.redistribute.push({ protocol: 'policy', routeMap: p[1], src: lineSrc(line) });
      this.ref(words[1], 'route-map', line);
      return true;
    }
    if (p[0] === 'reference-bandwidth' || p[0] === 'traceoptions') return true;
    if (p[0] !== 'area' || !p[1]) return false;
    const area = p[1];
    if (!ospf.areas.some((a) => a.id === area)) ospf.areas.push({ id: area, src: lineSrc(line) });
    if (p[2] === 'stub' || p[2] === 'nssa') {
      ospf.areas.find((a) => a.id === area)!.type = p[2];
      return true;
    }
    if (p[2] !== 'interface' || !p[3]) return p[2] === undefined;
    const name = p[3];
    this.ref(words[3], 'interface', line);
    let i = ospf.interfaces.find((x) => x.name === name);
    if (!i) {
      i = { name, area, passive: false, src: [] };
      ospf.interfaces.push(i);
    }
    i.src.push([line, line]);
    const iface = this.iface(name, line);
    iface.ospf = { ...iface.ospf, area };
    switch (p[4]) {
      case 'passive':
        i.passive = true;
        ospf.passive.push(name);
        return true;
      case 'metric':
        i.cost = Number(p[5]);
        iface.ospf.cost = i.cost;
        return true;
      case undefined:
      case 'interface-type':
      case 'hello-interval':
      case 'dead-interval':
      case 'authentication':
      case 'bfd-liveness-detection':
        return true;
      default:
        return false;
    }
  }

  private readPolicyOptions(p: string[], words: Word[], line: number): boolean {
    const name = p[2];
    if (!name) return false;
    if (p[1] === 'prefix-list') {
      let list = this.prefixLists.get(name);
      if (!list) {
        list = { name, entries: [], src: [] };
        this.prefixLists.set(name, list);
        this.ctx.define('prefix-list', name, line);
      }
      list.src.push([line, line]);
      if (p[3] && parsePrefixText(p[3])) {
        list.entries.push({ action: 'permit', prefix: p[3], src: lineSrc(line) });
        return true;
      }
      return p[3] === undefined;
    }
    if (p[1] === 'policy-statement') {
      let map = this.routeMaps.get(name);
      if (!map) {
        map = { name, entries: [], src: [] };
        this.routeMaps.set(name, map);
        this.ctx.define('route-map', name, line);
      }
      map.src.push([line, line]);
      let rest = p.slice(3);
      let term = '';
      if (rest[0] === 'term' && rest[1]) {
        term = rest[1];
        rest = rest.slice(2);
      }
      let entry = (map.entries as (RouteMap['entries'][number] & { term?: string })[]).find(
        (e) => e.term === term,
      );
      if (!entry) {
        entry = { action: 'permit', match: [], set: [], src: [], term };
        map.entries.push(entry);
      }
      entry.src.push([line, line]);
      if (rest[0] === 'from') {
        entry.match.push(rest.slice(1).join(' '));
        if (rest[1] === 'prefix-list' && rest[2])
          this.ref(words[words.length - 1], 'prefix-list', line);
        return true;
      }
      if (rest[0] === 'then') {
        if (rest[1] === 'accept') entry.action = 'permit';
        else if (rest[1] === 'reject') entry.action = 'deny';
        else entry.set.push(rest.slice(1).join(' '));
        return true;
      }
      return false;
    }
    return p[1] === 'community' || p[1] === 'as-path';
  }

  // ---- after the last line ----

  private finish() {
    const c = this.context;
    // Interfaces: the VLANs of the switching ports, the routing interface of each VLAN.
    for (const v of this.vlans.values()) {
      const l3 = v.l3 ? this.interfaces.get(v.l3) : undefined;
      if (l3 && v.id) l3.vlanId = v.id;
    }
    for (const i of this.interfaces.values()) {
      const members = (i as Interface & { vlanMembers?: string[] }).vlanMembers;
      delete (i as Interface & { vlanMembers?: string[] }).vlanMembers;
      if (!members || !i.switchport) continue;
      const ids = members
        .map((m) => (/^\d+$/.test(m) ? Number(m) : this.vlans.get(m)?.id))
        .filter((x): x is number => !!x);
      if (i.switchport.mode === 'access') {
        if (ids[0]) i.switchport.accessVlan = ids[0];
      } else {
        i.switchport.allowed = {
          all: members.includes('all'),
          ranges: ids.map((id) => ({ from: id, to: id })),
        };
      }
      // The port of the unit carries the switching.
      const port = i.parent ? this.interfaces.get(i.parent) : undefined;
      if (port && !port.switchport) port.switchport = i.switchport;
    }
    for (const i of this.interfaces.values()) {
      if (this.isDeactivated(['interfaces', ...nameParts(i.name)])) i.shutdown = true;
      const mode = i.lag ? this.lacp.get(i.lag.group) : undefined;
      if (i.lag && mode) i.lag.mode = mode;
    }
    if ([...this.interfaces.values()].some((i) => i.kind === 'lag')) this.features.add('lag');

    // Zones.
    for (const [name, z] of this.zones) {
      c.zones.push({ name, interfaces: z.interfaces, src: z.lines.map((l) => [l, l] as const) });
    }

    // Objects: "any" and the predefined applications the policies name.
    c.addresses.push(
      { name: 'any', type: 'subnet', subnet: { ip: '0.0.0.0', prefix: 0 }, inline: true, src: [] },
      {
        name: 'any-ipv4',
        type: 'subnet',
        subnet: { ip: '0.0.0.0', prefix: 0 },
        inline: true,
        src: [],
      },
      { name: 'any-ipv6', type: 'other', inline: true, src: [] },
    );
    c.addresses.push(...this.addresses.values());
    c.addressGroups.push(...this.addressSets.values());
    c.services.push({
      name: 'any',
      protocol: 'ALL',
      tcp: [],
      udp: [],
      sctp: [],
      inline: true,
      src: [],
    });
    for (const app of this.applications.values()) {
      const terms = (app as ServiceObject & { terms?: Map<string, AppTerm> }).terms;
      delete (app as ServiceObject & { terms?: Map<string, AppTerm> }).terms;
      c.services.push(applicationOf(app, [...(terms?.values() ?? [])]));
    }
    for (const [name, set] of this.applicationSets) {
      c.serviceGroups.push({
        name,
        members: set.members,
        src: set.lines.map((l) => [l, l] as const),
      });
    }
    const named = new Set([...this.applications.keys(), ...this.applicationSets.keys()]);
    const used = new Set([
      ...[...this.policies.values()].flatMap((p) => p.policy.service),
      ...[...this.applicationSets.values()].flatMap((s) => s.members),
    ]);
    for (const name of used) {
      if (named.has(name)) continue;
      const b = BUILTIN_APPLICATIONS[name];
      if (b) c.services.push(builtinApplication(name, b));
    }

    // Policies: those of each pair of zones, in the order of the file, then the global ones.
    const list = [...this.policies.values()];
    const ordered = [
      ...list.filter((p) => p.policy.ruleset !== 'global'),
      ...list.filter((p) => p.policy.ruleset === 'global'),
    ];
    ordered.forEach(({ policy, path }, index) => {
      policy.id = index + 1;
      policy.order = index + 1;
      if (this.isDeactivated(path)) policy.enabled = false;
      if (policy.srcaddr.length === 0) policy.srcaddr = ['any'];
      if (policy.dstaddr.length === 0) policy.dstaddr = ['any'];
      if (policy.service.length === 0) policy.service = ['any'];
      c.policies.push(policy);
      const line = policy.src[0]?.[0];
      if (!policy.enabled)
        this.warnings.push({ code: 'policy-disabled', ...(line ? { line } : {}), context: 'root' });
      else if (policy.action === 'accept' && policy.logtraffic === 'disable')
        this.warnings.push({ code: 'policy-no-log', ...(line ? { line } : {}), context: 'root' });
    });
    if (this.defaultPolicy === 'permit-all') c.implicit = 'accept';
    c.policyIdentity = 'name';

    // NAT.
    this.finishNat();

    // Routing.
    for (const [k, r] of this.routes) {
      const key = k.split('|').slice(0, 2).join('|');
      const pref = this.pendingPreference?.get(key);
      if (pref !== undefined && r.distance === undefined) r.distance = pref;
      if (r.distance === undefined) {
        r.distance = 5;
        r.defaults = ['distance'];
      }
      const path = ['routing-options', 'static', 'route', `${r.dst.ip}/${r.dst.prefix}`];
      if (this.isDeactivated(r.vrf ? ['routing-instances', r.vrf, ...path] : path))
        r.enabled = false;
      c.routing.statics.push(r);
    }
    if (c.routing.statics.length > 0) this.features.add('static-routes');
    if (this.bgp) {
      this.bgp.asn = this.asn?.asn ?? '';
      if (this.asn) this.bgp.src.unshift([this.asn.line, this.asn.line]);
      if (this.routerId) this.bgp.routerId = this.routerId;
      for (const n of this.bgp.neighbors) {
        const g = n.group ? this.bgpGroups.get(n.group) : undefined;
        n.remoteAs ??= g?.remoteAs ?? (g?.type === 'internal' ? this.bgp.asn : undefined);
        if (!n.remoteAs) delete n.remoteAs;
        n.updateSource ??= g?.updateSource;
        if (!n.updateSource) delete n.updateSource;
        if (this.isDeactivated(['protocols', 'bgp', 'group', n.group ?? '', 'neighbor', n.address]))
          n.shutdown = true;
      }
      for (const g of this.bgpGroups.values()) {
        if (g.type === 'internal') g.remoteAs ??= this.bgp.asn;
        delete g.type;
      }
      c.routing.bgp = this.bgp;
      this.features.add('bgp');
    }
    if (this.ospf) {
      if (this.routerId) this.ospf.routerId = this.routerId;
      c.routing.ospf.push(this.ospf);
      this.features.add('ospf');
    }
    c.routing.prefixLists.push(...this.prefixLists.values());
    c.routing.routeMaps.push(
      ...[...this.routeMaps.values()].map((m) => ({
        ...m,
        entries: m.entries.map((e) => {
          const { term: _term, ...rest } = e as typeof e & { term?: string };
          return rest;
        }),
      })),
    );

    // IPsec.
    this.finishVpns();
  }

  private finishNat() {
    const c = this.context;
    for (const [name, pool] of this.natPools) {
      const prefix = pool.address ? parsePrefixText(pool.address) : null;
      const to = pool.to ? parsePrefixText(pool.to) : null;
      if (prefix) {
        const value: Omit<AddressObject, 'name' | 'src' | 'inline'> =
          to && (to.ip !== prefix.ip || prefix.prefix === 32)
            ? { type: 'iprange', range: { start: prefix.ip, end: to.ip } }
            : { type: 'subnet', subnet: prefix };
        this.addresses.set(name, { name, ...value, inline: true, src: [] });
        c.addresses.push(this.addresses.get(name)!);
      }
      c.ippools.push({
        name,
        type: pool.kind,
        ...(prefix ? { startip: prefix.ip, endip: to?.ip ?? prefix.ip } : {}),
        ...(pool.port ? { comment: `port ${pool.port}` } : {}),
        src: pool.lines.map((l) => [l, l] as const),
      });
      if (pool.port) {
        const svc = `port ${pool.port}`;
        if (!c.services.some((s) => s.name === svc))
          c.services.push(portService(svc, { low: pool.port, high: pool.port }, 'tcp-udp'));
      }
    }
    // The rule sets of the most specific context first: interface, zone, routing instance.
    const rank = (s: NatRuleSet) =>
      s.from.type === 'interface' ? 0 : s.from.type === 'zone' ? 1 : 2;
    const kinds: NatRuleSet['kind'][] = ['static', 'destination', 'source'];
    const sets = [...this.natSets.values()].sort(
      (a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind) || rank(a) - rank(b),
    );
    const out: NatRule[] = [];
    for (const set of sets) {
      for (const rule of set.rules.values()) {
        const r = this.natRule(set, rule, out.length + 1);
        if (r) out.push(r);
      }
    }
    if (out.length > 0) {
      c.natRules = out;
      this.features.add('nat');
    }
  }

  private natRule(set: NatRuleSet, rule: PendingNat, order: number): NatRule | null {
    const c = this.context;
    const src = rule.lines.map((l) => [l, l] as const);
    const path = ['security', 'nat', set.kind, 'rule-set', set.name, 'rule', rule.name];
    const enabled = !this.isDeactivated(path) && !this.isDeactivated(path.slice(0, 5));
    let service: string | undefined;
    if (rule.port) {
      const proto = rule.protocol === 'udp' ? 'udp' : rule.protocol === 'tcp' ? 'tcp' : 'tcp-udp';
      service = `${proto === 'tcp-udp' ? 'tcp-udp' : proto}/${rule.port.low}${rule.port.high !== rule.port.low ? `-${rule.port.high}` : ''}`;
      if (!c.services.some((s) => s.name === service))
        c.services.push(portService(service, rule.port, proto));
    }
    const base = {
      order,
      section: 'manual' as const,
      name: `${set.name} ${rule.name}`,
      enabled,
      src,
    };
    const contexts = (side: NatRuleSet['from']) => (side.names.length > 0 ? side.names : undefined);
    const from = contexts(set.from);
    const to = contexts(set.to);
    const textOf = (then: string) =>
      `${set.kind} ${set.name}/${rule.name}: ${rule.source.join(', ') || 'any'} → ${rule.destination.join(', ') || 'any'}${rule.port ? `:${rule.port.low}` : ''} ⇒ ${then}`;
    if (set.kind === 'static') {
      if (rule.then?.kind !== 'prefix' || !rule.then.name || rule.destination.length === 0)
        return null;
      // Both ways: the public address (destination) is the mapped side of the real one.
      return {
        ...base,
        type: 'static',
        ...(set.from.type !== 'routing-instance' && from ? { mappedInterface: from[0]! } : {}),
        originalSource: { names: [rule.then.name] },
        translatedSource: { names: rule.destination },
        text: textOf(rule.then.name),
      };
    }
    const then = rule.then;
    if (!then) return null;
    if (set.kind === 'destination') {
      const pool = then.kind === 'pool' && then.name ? this.natPools.get(then.name) : undefined;
      const translatedDestination: NatSide | undefined =
        then.kind === 'pool' && then.name ? { names: [then.name] } : undefined;
      return {
        ...base,
        type: 'dynamic',
        direction: 'destination',
        oneWay: true,
        ...(from && set.from.type !== 'routing-instance' ? { ingressInterfaces: from } : {}),
        originalSource: { names: rule.source },
        originalDestination: { names: rule.destination },
        ...(translatedDestination ? { translatedDestination } : {}),
        ...(service ? { originalService: service } : {}),
        ...(pool?.port ? { translatedService: `port ${pool.port}` } : {}),
        ...(then.kind === 'off' ? { identity: true } : {}),
        text: textOf(
          then.kind === 'off' ? 'off' : `${then.name}${pool?.port ? `:${pool.port}` : ''}`,
        ),
      };
    }
    const translatedSource: NatSide | undefined =
      then.kind === 'interface'
        ? { names: [], interface: true }
        : then.kind === 'pool' && then.name
          ? { names: [then.name] }
          : undefined;
    return {
      ...base,
      type: 'dynamic',
      direction: 'source',
      oneWay: true,
      ...(from && set.from.type !== 'routing-instance' ? { ingressInterfaces: from } : {}),
      ...(to && set.to.type !== 'routing-instance' ? { egressInterfaces: to } : {}),
      originalSource: { names: rule.source },
      ...(rule.destination.length > 0 ? { originalDestination: { names: rule.destination } } : {}),
      ...(translatedSource ? { translatedSource } : {}),
      ...(service ? { originalService: service } : {}),
      ...(then.kind === 'off' ? { identity: true } : {}),
      text: textOf(
        then.kind === 'off' ? 'off' : then.kind === 'interface' ? 'interface' : (then.name ?? ''),
      ),
    };
  }

  private finishVpns() {
    for (const vpn of this.vpns.values()) {
      const gw = vpn.gateway ? this.gateways.get(vpn.gateway) : undefined;
      const ikePolicy = gw?.ikePolicy ? this.ikePolicies.get(gw.ikePolicy) : undefined;
      const ipsecPolicy = vpn.ipsecPolicy ? this.ipsecPolicies.get(vpn.ipsecPolicy) : undefined;
      const defaults: string[] = [];
      const p1 = phaseOf(ikePolicy, this.ikeProposals, IKE_SETS, true);
      const p2 = phaseOf(ipsecPolicy, this.ipsecProposals, IPSEC_SETS, false);
      const p1Props = ikePolicy?.proposals.map((n) => this.ikeProposals.get(n)) ?? [];
      const auth = p1Props.find((x) => x?.auth)?.auth;
      const keylife = p1Props.find((x) => x?.lifetime)?.lifetime;
      const keylife2 = (ipsecPolicy?.proposals ?? [])
        .map((n) => this.ipsecProposals.get(n)?.lifetime)
        .find((x) => x !== undefined);
      if (!gw?.version) defaults.push('ikeVersion');
      const pairs: { name: string; local?: string; remote?: string }[] =
        vpn.selectors.size > 0
          ? [...vpn.selectors].map(([ts, s]) => ({ name: `${vpn.name} ${ts}`, ...s }))
          : [
              {
                name: vpn.name,
                ...(vpn.local ? { local: vpn.local } : {}),
                ...(vpn.remote ? { remote: vpn.remote } : {}),
              },
            ];
      const phase2: IpsecPhase2[] = pairs.map((s) => ({
        name: s.name,
        proposals: p2.proposals,
        dhgrp: ipsecPolicy?.pfs ? [ipsecPolicy.pfs] : p2.fromSet ? p2.dhgrp : [],
        pfs: !!ipsecPolicy?.pfs || (p2.fromSet && p2.dhgrp.length > 0),
        srcSubnet: s.local ?? '0.0.0.0/0',
        dstSubnet: s.remote ?? '0.0.0.0/0',
        autoNegotiate: vpn.establish === true,
        ...(keylife2 ? { keylifeSeconds: keylife2 } : {}),
        src: vpn.lines.map((l) => [l, l] as const),
      }));
      const address = gw?.address && isIpv4(gw.address) ? gw.address : undefined;
      const tunnel: IpsecTunnel = {
        name: vpn.name,
        ...(gw?.externalInterface ? { interface: gw.externalInterface } : {}),
        ...(vpn.bindInterface ? { bindInterface: vpn.bindInterface } : {}),
        type: address ? 'static' : gw?.dynamic ? 'dynamic' : gw?.address ? 'ddns' : 'dynamic',
        ...(address ? { remoteGw: address } : gw?.address ? { remoteGwDdns: gw.address } : {}),
        ikeVersion: gw?.version ?? 1,
        proposals: p1.proposals,
        dhgrp: p1.dhgrp,
        netDevice: false,
        addRoute: false,
        ...(gw?.dpd ? { dpd: 'on-idle' } : {}),
        ...((gw?.version ?? 1) === 1 ? { mode: ikePolicy?.mode ?? 'main' } : {}),
        ...(auth ? { authMethod: auth } : {}),
        ...(gw?.localId ? { localId: gw.localId } : {}),
        ...(gw?.remoteId ? { peerId: gw.remoteId } : {}),
        natTraversal: gw?.noNat ? 'disable' : 'enable',
        ...(keylife ? { keylife } : {}),
        phase2,
        ...(defaults.length > 0 ? { defaults } : {}),
        src: [...(gw?.lines ?? []), ...vpn.lines].map((l) => [l, l] as const),
      };
      this.context.ipsec.push(tunnel);
      this.features.add('ipsec');
    }
  }

  /** The address the device is managed at: fxp0, or an interface of a zone open to SSH or HTTPS. */
  private management(interfaces: Interface[]) {
    const fxp = interfaces.find((i) => /^(?:fxp0|em0|me0)\.\d+$/.test(i.name) && i.ipv4[0]);
    if (fxp) return { ip: fxp.ipv4[0]!.ip, interface: fxp.name };
    for (const zone of this.managementZones) {
      for (const name of this.zones.get(zone)?.interfaces ?? []) {
        const i = interfaces.find((x) => x.name === name && x.ipv4[0]);
        if (i) return { ip: i.ipv4[0]!.ip, interface: i.name };
      }
    }
    return undefined;
  }
}

interface AppTerm {
  protocol?: string;
  port?: { low: number; high: number };
  sourcePort?: { low: number; high: number };
  icmpType?: number;
}

/** The service of an application, from its terms. */
function applicationOf(app: ServiceObject, terms: AppTerm[]): ServiceObject {
  const out: ServiceObject = { ...app, tcp: [], udp: [], sctp: [] };
  const protocols = new Set(terms.map((t) => t.protocol ?? ''));
  if (terms.length === 1 && (protocols.has('icmp') || protocols.has('1'))) {
    const t = terms[0]!;
    return {
      ...out,
      protocol: 'ICMP',
      ...(t.icmpType !== undefined ? { icmpType: t.icmpType } : {}),
    };
  }
  if (terms.length === 1) {
    const t = terms[0]!;
    const proto = t.protocol ?? '';
    const number = PROTOCOL_NUMBERS[proto] ?? (/^\d+$/.test(proto) ? Number(proto) : undefined);
    if (number !== undefined && number !== 6 && number !== 17 && number !== 132)
      return { ...out, protocol: 'IP', protocolNumber: number };
  }
  for (const t of terms) {
    const ports: ServicePorts = {
      dst: t.port ?? { low: 0, high: 65535 },
      ...(t.sourcePort ? { src: t.sourcePort } : {}),
    };
    if (t.protocol === 'tcp' || t.protocol === '6') out.tcp.push(ports);
    else if (t.protocol === 'udp' || t.protocol === '17') out.udp.push(ports);
    else if (t.protocol === 'sctp') out.sctp.push(ports);
  }
  return out;
}

function builtinApplication(name: string, b: (typeof BUILTIN_APPLICATIONS)[string]): ServiceObject {
  const base: ServiceObject = {
    name,
    protocol: 'TCP/UDP/SCTP',
    tcp: [],
    udp: [],
    sctp: [],
    builtin: true,
    src: [],
  };
  if (b.protocol === 'icmp')
    return { ...base, protocol: 'ICMP', ...(b.port !== undefined ? { icmpType: b.port } : {}) };
  if (b.protocol === 'ip') return { ...base, protocol: 'IP', protocolNumber: b.number! };
  const ports = { dst: { low: b.port!, high: b.to ?? b.port! } };
  return b.protocol === 'tcp' ? { ...base, tcp: [ports] } : { ...base, udp: [ports] };
}

/** A port of a NAT rule or of a pool: a service of its own, not in the lists. */
function portService(
  name: string,
  port: { low: number; high: number },
  protocol: 'tcp' | 'udp' | 'tcp-udp',
): ServiceObject {
  const ports = [{ dst: port }];
  return {
    name,
    protocol: 'TCP/UDP/SCTP',
    tcp: protocol === 'udp' ? [] : ports,
    udp: protocol === 'tcp' ? [] : ports,
    sctp: [],
    inline: true,
    src: [],
  };
}

/** Reads a line of an IKE or IPsec proposal. */
function readProposal(prop: IkeProposal, rest: string[]): boolean {
  switch (rest[0]) {
    case 'authentication-method':
      prop.auth = /pre-shared/.test(rest[1] ?? '') ? 'psk' : 'signature';
      return true;
    case 'dh-group':
      prop.dh = groupNumber(rest[1] ?? '');
      return true;
    case 'authentication-algorithm':
      prop.hash = hashName(rest[1]);
      return true;
    case 'encryption-algorithm':
      prop.cipher = cipherName(rest[1]);
      return true;
    case 'lifetime-seconds':
      prop.lifetime = Number(rest[1]);
      return true;
    case 'lifetime-kilobytes':
    case 'description':
      return true;
    default:
      return false;
  }
}

/** The proposals and DH groups of an IKE or IPsec policy, in the names of FortiOS. */
function phaseOf(
  policy: { proposals: string[]; set?: string } | undefined,
  proposals: Map<string, IkeProposal>,
  sets: Record<string, { proposals: string[]; dhgrp: number[] }>,
  ike: boolean,
): { proposals: string[]; dhgrp: number[]; fromSet: boolean } {
  if (!policy) return { proposals: [], dhgrp: [], fromSet: false };
  if (policy.proposals.length === 0 && policy.set && sets[policy.set])
    return { ...sets[policy.set]!, fromSet: true };
  const names: string[] = [];
  const groups: number[] = [];
  for (const n of policy.proposals) {
    const p = proposals.get(n);
    if (!p?.cipher) continue;
    const gcm = /gcm/.test(p.cipher);
    names.push(
      gcm
        ? ike
          ? `${p.cipher}-prf${p.hash ?? 'sha256'}`
          : p.cipher
        : `${p.cipher}-${p.hash ?? 'sha1'}`,
    );
    if (p.dh !== undefined && !groups.includes(p.dh)) groups.push(p.dh);
  }
  return { proposals: names, dhgrp: groups, fromSet: false };
}

/** "aes-256-cbc" is aes256, "aes-256-gcm" is aes256gcm. */
function cipherName(text: string | undefined): string | undefined {
  const t = (text ?? '').toLowerCase();
  const m = /^aes-(128|192|256)-(cbc|gcm)$/.exec(t);
  if (m) return `aes${m[1]}${m[2] === 'gcm' ? 'gcm' : ''}`;
  if (t === '3des-cbc') return '3des';
  if (t === 'des-cbc') return 'des';
  return t || undefined;
}

/** "sha-256" and "hmac-sha-256-128" are sha256, "hmac-sha1-96" is sha1. */
function hashName(text: string | undefined): string | undefined {
  const t = (text ?? '').toLowerCase().replace(/^hmac-/, '');
  const m = /^sha-?(256|384|512)/.exec(t);
  if (m) return `sha${m[1]}`;
  if (/^sha1/.test(t)) return 'sha1';
  if (/^md5/.test(t)) return 'md5';
  return t || undefined;
}

/** "group14" is 14. */
function groupNumber(text: string): number | undefined {
  const m = /^group(\d+)$/.exec(text);
  return m ? Number(m[1]) : undefined;
}

/** "10.0.0.0/24", or an address alone (a host). */
function parsePrefixText(text: string): { ip: string; prefix: number } | null {
  const [ip, len] = text.split('/');
  if (!ip || !isIpv4(ip)) return null;
  if (len === undefined) return { ip, prefix: 32 };
  const prefix = isIpv4(len) ? maskToPrefix(len) : Number(len);
  if (prefix === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  return { ip, prefix };
}

/** The wildcard of a mask: 255.0.255.255 is 0.255.0.0. */
function invert(mask: string): string {
  return mask
    .split('.')
    .map((o) => String(255 - Number(o)))
    .join('.');
}

function portNumber(text: string): number | undefined {
  if (/^\d+$/.test(text)) return Number(text);
  return PORT_NAMES[text];
}

function portRangeText(text: string | undefined): { low: number; high: number } | undefined {
  if (!text) return undefined;
  const [a, b] = text.split('-');
  const low = portNumber(a ?? '');
  const high = b === undefined ? low : portNumber(b);
  return low === undefined || high === undefined ? undefined : { low, high };
}

/** "ge-0/0/1.10" is the words "ge-0/0/1 unit 10" of the configuration. */
function nameParts(name: string): string[] {
  const m = /^(.+)\.(\d+)$/.exec(name);
  return m ? [m[1]!, 'unit', m[2]!] : [name];
}

function kindOf(name: string, unit: boolean): InterfaceKind {
  const base = name.replace(/\.\d+$/, '');
  if (/^st\d+$/.test(base)) return 'tunnel';
  if (/^lo\d+$/.test(base)) return 'loopback';
  if (/^(?:fxp|em|me)\d+$/.test(base)) return 'management';
  if (/^(?:irb|vlan)$/.test(base)) return unit ? 'svi' : 'virtual';
  if (/^(?:ae|reth)\d+$/.test(base)) return unit ? 'subinterface' : 'lag';
  if (unit) return 'subinterface';
  if (/^(?:ge|xe|et|fe|mge|xle|fte)-\d+\/\d+\/\d+$/.test(base)) return 'physical';
  return 'other';
}

/** "ge-0/0/5": the port 5 of the front of the device (FPC 0, PIC 0). */
function position(name: string): Pick<Interface, 'position'> {
  const m = /^(?:ge|xe|et|fe|mge)-(\d+)\/(\d+)\/(\d+)$/.exec(name);
  if (!m) return {};
  return {
    position: {
      member: Number(m[1]) + 1,
      slot: Number(m[2]),
      port: Number(m[3]),
      uplink: Number(m[2]) > 0,
    },
  };
}

/** Coverage sections: "security policies", "interfaces", "protocols bgp"... */
function sectionOf(raw: string): string {
  const w = setWords(raw.trim()).map((x) => unquoteWord(x.word));
  const path = w[0] === 'set' || w[0] === 'deactivate' ? w.slice(1) : w;
  const top = path[0] ?? 'other';
  if (top === 'interfaces' || top === 'routing-instances' || top === 'version') return top;
  return path.slice(0, 2).join(' ') || 'other';
}
