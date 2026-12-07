// Cisco ASA driver (#45, part 1). The ASA is a firewall: its access lists bound with
// "access-group" become firewall rules of the neutral model, its objects addresses and services,
// its NAT ordered NAT rules. Every logical interface ("nameif") is also a zone of one interface,
// so rules, lookup and cleanup reason as they do with the zones of FortiOS. What is written
// inside a rule ("host 192.0.2.1", "eq 443") becomes an object marked as inline.

import { ipToInt, isIpv4, maskToPrefix } from '../model/ip';
import { ciscoInterfaceKind, normalizeInterfaceName, parsePortNumbers } from '../model/names';
import {
  emptyContext,
  type Acl,
  type AclEntry,
  type AddressObject,
  type Bgp,
  type BgpNeighbor,
  type DeviceModel,
  type FeatureCode,
  type FirewallPolicy,
  type Interface,
  type IpsecPhase2,
  type IpsecTunnel,
  type LogicalContext,
  type NatRule,
  type NatSide,
  type Ospf,
  type ServiceObject,
  type ServicePorts,
  type StaticRoute,
} from '../model/types';
import type { SyntaxNode } from '../syntax/types';
import type { DriverInput } from './cisco';
import { DriverContext, lineSrc, nodeSrc } from './context';

/** Reads a Cisco ASA configuration into the neutral model. */
export function buildAsaModel(input: DriverInput): DeviceModel {
  return new AsaReader(input).read();
}

// ---- Names of ports, protocols and ICMP types ----------------------------------------

/** The port names the ASA writes instead of numbers. */
const PORTS: Record<string, number> = {
  aol: 5190,
  bgp: 179,
  biff: 512,
  bootpc: 68,
  bootps: 67,
  chargen: 19,
  cifs: 3020,
  'citrix-ica': 1494,
  cmd: 514,
  ctiqbe: 2748,
  daytime: 13,
  discard: 9,
  dnsix: 195,
  domain: 53,
  echo: 7,
  exec: 512,
  finger: 79,
  ftp: 21,
  'ftp-data': 20,
  gopher: 70,
  h323: 1720,
  hostname: 101,
  http: 80,
  https: 443,
  ident: 113,
  imap4: 143,
  irc: 194,
  isakmp: 500,
  kerberos: 750,
  klogin: 543,
  kshell: 544,
  ldap: 389,
  ldaps: 636,
  login: 513,
  lotusnotes: 1352,
  lpd: 515,
  'mobile-ip': 434,
  nameserver: 42,
  'netbios-dgm': 138,
  'netbios-ns': 137,
  'netbios-ssn': 139,
  nfs: 2049,
  nntp: 119,
  ntp: 123,
  pcanywhere: 5631,
  'pcanywhere-data': 5631,
  'pcanywhere-status': 5632,
  pim: 496,
  'pim-auto-rp': 496,
  pop2: 109,
  pop3: 110,
  pptp: 1723,
  radius: 1645,
  'radius-acct': 1646,
  rip: 520,
  rsh: 514,
  rtsp: 554,
  secureid: 5510,
  sip: 5060,
  smtp: 25,
  snmp: 161,
  snmptrap: 162,
  sqlnet: 1521,
  ssh: 22,
  sunrpc: 111,
  syslog: 514,
  tacacs: 49,
  talk: 517,
  telnet: 23,
  tftp: 69,
  time: 37,
  uucp: 540,
  vxlan: 4789,
  who: 513,
  whois: 43,
  www: 80,
  xdmcp: 177,
};

const PROTOCOLS: Record<string, number> = {
  ah: 51,
  eigrp: 88,
  esp: 50,
  gre: 47,
  icmp: 1,
  icmp6: 58,
  igmp: 2,
  igrp: 9,
  ipinip: 4,
  ipsec: 50,
  nos: 94,
  ospf: 89,
  pcp: 108,
  pim: 103,
  pptp: 47,
  sctp: 132,
  snp: 109,
  tcp: 6,
  udp: 17,
};

const ICMP_TYPES: Record<string, number> = {
  'echo-reply': 0,
  unreachable: 3,
  'source-quench': 4,
  redirect: 5,
  'alternate-address': 6,
  echo: 8,
  'router-advertisement': 9,
  'router-solicitation': 10,
  'time-exceeded': 11,
  'parameter-problem': 12,
  'timestamp-request': 13,
  'timestamp-reply': 14,
  'information-request': 15,
  'information-reply': 16,
  'mask-request': 17,
  'mask-reply': 18,
  traceroute: 30,
  'conversion-error': 31,
  'mobile-redirect': 32,
};

const portNumber = (text: string): number | null =>
  /^\d+$/.test(text) ? Number(text) : (PORTS[text] ?? null);

/** "eq https", "range 1024 2048", "gt 1023": the port range, and how many tokens it took. */
function portOp(toks: string[], i: number): { low: number; high: number; next: number } | null {
  const op = toks[i];
  const a = toks[i + 1] !== undefined ? portNumber(toks[i + 1]!) : null;
  switch (op) {
    case 'eq':
      return a === null ? null : { low: a, high: a, next: i + 2 };
    case 'gt':
      return a === null ? null : { low: a + 1, high: 65535, next: i + 2 };
    case 'lt':
      return a === null ? null : { low: 1, high: Math.max(1, a - 1), next: i + 2 };
    case 'range': {
      const b = toks[i + 2] !== undefined ? portNumber(toks[i + 2]!) : null;
      return a === null || b === null ? null : { low: a, high: b, next: i + 3 };
    }
    default:
      return null;
  }
}

const ALL_PORTS = { low: 1, high: 65535 };

/** A service of the neutral model for a protocol and its ports. */
function protocolService(
  name: string,
  protocol: string,
  dst?: { low: number; high: number },
  src?: { low: number; high: number },
  icmpType?: number,
): ServiceObject | null {
  const base = { name, tcp: [], udp: [], sctp: [], inline: true, src: [] as never[] };
  const range = (r: { low: number; high: number }) => ({ low: r.low, high: r.high });
  const ports: ServicePorts = {
    dst: range(dst ?? ALL_PORTS),
    ...(src ? { src: range(src) } : {}),
  };
  switch (protocol) {
    case 'ip':
      return { ...base, protocol: 'IP' };
    case 'tcp':
      return { ...base, protocol: 'TCP/UDP/SCTP', tcp: [ports] };
    case 'udp':
      return { ...base, protocol: 'TCP/UDP/SCTP', udp: [ports] };
    case 'tcp-udp':
      return { ...base, protocol: 'TCP/UDP/SCTP', tcp: [ports], udp: [ports] };
    case 'sctp':
      return { ...base, protocol: 'TCP/UDP/SCTP', sctp: [ports] };
    case 'icmp':
      return { ...base, protocol: 'ICMP', ...(icmpType !== undefined ? { icmpType } : {}) };
    case 'icmp6':
      return { ...base, protocol: 'ICMP6', ...(icmpType !== undefined ? { icmpType } : {}) };
    default: {
      const number = /^\d+$/.test(protocol) ? Number(protocol) : PROTOCOLS[protocol];
      return number === undefined ? null : { ...base, protocol: 'IP', protocolNumber: number };
    }
  }
}

// ---- IKE and IPsec names, as FortiOS writes them (for the checks between the ends) ----

function cipherName(text: string): string {
  const t = text.toLowerCase();
  let m: RegExpExecArray | null;
  if ((m = /^aes-gcm(?:-(\d+))?$/.exec(t))) return `aes${m[1] ?? '128'}gcm`;
  if ((m = /^aes(?:-(\d+))?$/.exec(t))) return `aes${m[1] ?? '128'}`;
  if (t === '3des') return '3des';
  if (t === 'des') return 'des';
  return t;
}

const integrityName = (text: string) =>
  text
    .toLowerCase()
    .replace(/^sha-?1$/, 'sha1')
    .replace(/^sha-?(\d+)$/, 'sha$1')
    .replace(/^md5$/, 'md5');

/** The combinations of ciphers and hashes: "aes256-sha256", "aes256gcm-prfsha384". */
function proposals(ciphers: string[], integrity: string[], prf: string[]): string[] {
  const out: string[] = [];
  for (const c of ciphers) {
    if (/gcm/.test(c)) {
      for (const p of prf.length > 0 ? prf : ['sha256']) out.push(`${c}-prf${p}`);
    } else {
      for (const h of integrity.length > 0 ? integrity : ['sha1']) out.push(`${c}-${h}`);
    }
  }
  return [...new Set(out)];
}

// ---- The reader ----------------------------------------------------------------------

const IGNORED_TOP = [
  /^:/,
  /^Cryptochecksum:/,
  /^ASA Version\s/,
  /^names$/,
  /^banner\s/,
  /^crypto ca certificate chain\s/,
  /^crypto ca trustpoint\s/,
  /^crypto ca trustpool\s/,
  /^end$/,
];

/** Commands the ASA writes and that the neutral model does not need: known, kept aside. */
const KNOWN_TOP = [
  /^domain-name\s/,
  /^enable password\s/,
  /^passwd\s/,
  /^username\s/,
  /^service-module\s/,
  /^(no )?mac-address\s/,
  /^ftp mode\s/,
  /^clock\s/,
  /^dns\s/,
  /^pager\s/,
  /^(no )?logging\s/,
  /^mtu\s/,
  /^(no )?monitor-interface\s/,
  /^icmp\s/,
  /^(no )?asdm\s/,
  /^(no )?arp\s/,
  /^timeout\s/,
  /^user-identity\s/,
  /^aaa\s/,
  /^aaa-server\s/,
  /^(no )?http\s/,
  /^(no )?snmp-server\s/,
  /^(no )?telnet\s/,
  /^ssh\s/,
  /^console\s/,
  /^(no )?threat-detection\s/,
  /^ntp\s/,
  /^dynamic-access-policy-record\s/,
  /^class-map\s/,
  /^policy-map\s/,
  /^service-policy\s/,
  /^prompt\s/,
  /^(no )?call-home\b/,
  /^webvpn$/,
  /^license\s/,
  /^firewall transparent$/,
  /^(no )?service\s/,
  /^crypto ipsec security-association\s/,
  /^crypto ikev[12] enable\s/,
  /^crypto isakmp\s/,
  /^sysopt\s/,
  /^boot\s/,
  /^terminal\s/,
  /^(no )?vpn-addr-assign\s/,
  /^management-access\s/,
  /^object-group-search\s/,
  /^jumbo-frame\s/,
];

interface RawAce {
  line: number;
  action: 'permit' | 'deny';
  /** Service names (one per inline protocol/port combination or object). */
  services: string[];
  srcaddr: string[];
  dstaddr: string[];
  log?: string;
  inactive: boolean;
  timeRange?: string;
  remark?: string;
  text: string;
  /** Line number of the entry in the ACL, remarks included, as "show access-list" counts. */
  aclLine: number;
}

interface RawAcl {
  name: string;
  type: 'extended' | 'standard';
  entries: RawAce[];
  remarks: { line: number; text: string }[];
  lines: number[];
}

interface AccessGroup {
  acl: string;
  direction: 'in' | 'out' | 'global';
  nameif?: string;
  line: number;
  text: string;
}

interface CryptoMapEntry {
  map: string;
  seq: number;
  lines: number[];
  acl?: string;
  peers: string[];
  pfs?: number;
  ikev2Proposals: string[];
  ikev1TransformSets: string[];
  ikev1?: boolean;
  lifetime?: number;
}

interface PortGroup {
  protocol: string;
  ports: { low: number; high: number }[];
}

class AsaReader {
  private readonly ctx: DriverContext;
  private readonly context: LogicalContext = emptyContext('default');
  private readonly interfaces = new Map<string, Interface>();
  /** nameif → interface name. */
  private readonly nameifs = new Map<string, string>();
  private readonly features = new Set<FeatureCode>();
  private readonly sections = new Map<number, string>();
  private readonly acls = new Map<string, RawAcl>();
  private readonly accessGroups: AccessGroup[] = [];
  private readonly portGroups = new Map<string, PortGroup>();
  private readonly protocolGroups = new Set<string>();
  private readonly cryptoMaps = new Map<string, CryptoMapEntry>();
  private readonly cryptoMapInterfaces: { map: string; nameif: string; line: number }[] = [];
  private readonly ikev2Policies: {
    proposals: string[];
    dh: number[];
    lifetime?: number;
    src: [number, number];
  }[] = [];
  private readonly ikev1Policies: {
    proposals: string[];
    dh: number[];
    lifetime?: number;
    src: [number, number];
  }[] = [];
  private readonly ipsecProposals = new Map<string, { proposals: string[]; line: number }>();
  private readonly transformSets = new Map<string, { proposals: string[]; line: number }>();
  private readonly tunnelGroups = new Map<
    string,
    { type?: string; lines: number[]; groupPolicy?: string }
  >();
  private readonly vtis: {
    node: SyntaxNode;
    name: string;
    destination?: string;
    source?: string;
    profile?: string;
    ikev?: number;
  }[] = [];
  private readonly ipsecProfiles = new Map<
    string,
    { ikev2: string[]; ikev1: string[]; pfs?: number; line: number }
  >();
  private readonly nats: { rule: Omit<NatRule, 'order'>; position: number }[] = [];
  private readonly ospfNetworks: { ospf: Ospf; ip: string; mask: string; area: string }[] = [];
  private readonly failover: { enabled: boolean; lines: number[] } = { enabled: false, lines: [] };
  private hostname?: string;
  private location?: DeviceModel['location'];

  constructor(private readonly input: DriverInput) {
    this.ctx = new DriverContext(input.lines);
  }

  read(): DeviceModel {
    this.assignSections(this.input.tree.nodes);
    for (const node of this.input.tree.nodes) this.readTop(node);
    this.ignoreComments(this.input.tree.nodes);
    this.finishInterfaces();
    this.finishRules();
    this.finishNat();
    this.finishVpn();
    this.finishOspf();
    if (this.failover.enabled) this.features.add('ha');
    const interfaces = [...this.interfaces.values()];
    return {
      vendor: 'cisco',
      os: 'asa',
      ...(this.input.version ? { version: this.input.version } : {}),
      ...(this.input.model ? { model: this.input.model } : {}),
      ...((this.hostname ?? this.input.hostname)
        ? { hostname: this.hostname ?? this.input.hostname }
        : {}),
      stack: [],
      interfaces,
      vlans: [],
      contexts: [this.context],
      ...this.management(),
      ...(this.location ? { location: this.location } : {}),
      features: [...this.features].sort(),
      references: this.ctx.references(),
      coverage: this.ctx.coverage((line) => this.sections.get(line) ?? 'other'),
      warnings: [],
    };
  }

  private ignoreComments(nodes: SyntaxNode[]) {
    for (const node of nodes) {
      if (node.kind === 'comment') this.ctx.ignoredAll(node);
      else if (node.children.length > 0) this.ignoreComments(node.children);
    }
  }

  private assignSections(nodes: SyntaxNode[], top?: string) {
    for (const node of nodes) {
      const key = top ?? commandKey(node.text);
      for (let l = node.line; l <= node.endLine; l++) {
        if (!this.sections.has(l) || l === node.line) this.sections.set(l, key);
      }
      if (node.children.length > 0) this.assignSections(node.children, key);
    }
  }

  private readTop(node: SyntaxNode) {
    const t = node.text;
    let m: RegExpExecArray | null;
    if (node.kind === 'comment') return this.ctx.ignoredAll(node);
    if (IGNORED_TOP.some((re) => re.test(t))) return this.ctx.ignoredAll(node);
    if ((m = /^hostname\s+(\S+)$/.exec(t))) {
      this.hostname = m[1]!;
      this.ctx.understood(node);
    } else if ((m = /^interface\s+(\S+)$/.exec(t))) {
      this.readInterface(node, m[1]!);
    } else if ((m = /^same-security-traffic permit (inter|intra)-interface$/.exec(t))) {
      const s = (this.context.sameSecurity ??= { interInterface: false, intraInterface: false });
      if (m[1] === 'inter') s.interInterface = true;
      else s.intraInterface = true;
      this.ctx.understood(node);
    } else if ((m = /^object network\s+(\S+)$/.exec(t))) {
      this.readNetworkObject(node, m[1]!);
    } else if ((m = /^object service\s+(\S+)$/.exec(t))) {
      this.readServiceObject(node, m[1]!);
    } else if ((m = /^object-group network\s+(\S+)$/.exec(t))) {
      this.readNetworkGroup(node, m[1]!);
    } else if ((m = /^object-group service\s+(\S+)(?:\s+(tcp|udp|tcp-udp))?$/.exec(t))) {
      this.readServiceGroup(node, m[1]!, m[2]);
    } else if ((m = /^object-group protocol\s+(\S+)$/.exec(t))) {
      this.readProtocolGroup(node, m[1]!);
    } else if ((m = /^object-group icmp-type\s+(\S+)$/.exec(t))) {
      this.readIcmpGroup(node, m[1]!);
    } else if ((m = /^access-list\s+(\S+)\s+(.+)$/.exec(t))) {
      this.readAce(node, m[1]!, m[2]!);
    } else if ((m = /^access-group\s+(\S+)\s+(in|out)\s+interface\s+(\S+)/.exec(t))) {
      this.accessGroups.push({
        acl: m[1]!,
        direction: m[2] as 'in' | 'out',
        nameif: m[3]!,
        line: node.line,
        text: `${m[2]} interface ${m[3]}`,
      });
      this.ctx.understood(node);
      this.ctx.ref(node.line, m[1]!, 'acl', 'access-group'.length);
      this.ctx.ref(node.line, m[3]!, 'interface', t.indexOf(' interface ') + 10);
    } else if ((m = /^access-group\s+(\S+)\s+global$/.exec(t))) {
      this.accessGroups.push({ acl: m[1]!, direction: 'global', line: node.line, text: 'global' });
      this.ctx.understood(node);
      this.ctx.ref(node.line, m[1]!, 'acl', 'access-group'.length);
    } else if (/^nat\s+\(/.test(t)) {
      this.readTwiceNat(node);
    } else if (/^route\s+\S+\s+\S+\s+\S+/.test(t)) {
      this.readRoute(node);
    } else if ((m = /^router ospf\s+(\S+)$/.exec(t))) {
      this.readOspf(node, m[1]!);
    } else if ((m = /^router bgp\s+(\S+)$/.exec(t))) {
      this.readBgp(node, m[1]!);
    } else if ((m = /^route-map\s+(\S+)(?:\s+(permit|deny))?(?:\s+(\d+))?$/.exec(t))) {
      this.readRouteMap(node, m[1]!, (m[2] as 'permit' | 'deny') ?? 'permit', m[3]);
    } else if ((m = /^prefix-list\s+(\S+)\s+(.+)$/.exec(t))) {
      this.readPrefixList(node, m[1]!, m[2]!);
    } else if (/^crypto map\s/.test(t)) {
      this.readCryptoMap(node);
    } else if ((m = /^crypto ikev(1|2) policy\s+\d+$/.exec(t))) {
      this.readIkePolicy(node, m[1] === '2');
    } else if ((m = /^crypto ipsec ikev2 ipsec-proposal\s+(\S+)$/.exec(t))) {
      this.readIpsecProposal(node, m[1]!);
    } else if ((m = /^crypto ipsec ikev1 transform-set\s+(\S+)\s+(.+)$/.exec(t))) {
      this.readTransformSet(node, m[1]!, m[2]!);
    } else if ((m = /^crypto ipsec profile\s+(\S+)$/.exec(t))) {
      this.readIpsecProfile(node, m[1]!);
    } else if ((m = /^tunnel-group\s+(\S+)\s+(.+)$/.exec(t))) {
      this.readTunnelGroup(node, m[1]!, m[2]!);
    } else if (/^group-policy\s/.test(t)) {
      this.ctx.understoodAll(node);
    } else if (/^(no )?failover\b/.test(t)) {
      if (t === 'failover') this.failover.enabled = true;
      this.failover.lines.push(node.line);
      this.ctx.understoodAll(node);
    } else if ((m = /^snmp-server location\s+(.+)$/.exec(t))) {
      this.location = { text: m[1]!.trim(), src: nodeSrc(node) };
      this.ctx.understood(node);
    } else if ((m = /^time-range\s+(\S+)$/.exec(t))) {
      this.ctx.define('schedule', m[1]!, node.line);
      this.ctx.understoodAll(node);
    } else if (KNOWN_TOP.some((re) => re.test(t))) {
      this.ctx.ignoredAll(node);
    }
  }

  // ---- interfaces -------------------------------------------------------------------

  private readInterface(node: SyntaxNode, rawName: string) {
    const name = normalizeInterfaceName(rawName);
    this.ctx.understood(node);
    this.ctx.define('interface', name, node.line);
    const kind = /^Management/i.test(name)
      ? 'management'
      : /^Redundant\d+$/i.test(name)
        ? 'lag'
        : /^BVI\d+$/i.test(name)
          ? 'virtual'
          : ciscoInterfaceKind(name);
    const iface: Interface = { name, kind, shutdown: false, ipv4: [], src: nodeSrc(node) };
    const sub = /^(.+)\.(\d+)$/.exec(name);
    if (sub) iface.parent = sub[1]!;
    const tunnel: (typeof this.vtis)[number] = { node, name };
    for (const child of node.children) {
      const t = child.text;
      let m: RegExpExecArray | null;
      if ((m = /^nameif\s+(\S+)$/.exec(t))) {
        iface.nameif = m[1]!;
        this.nameifs.set(m[1]!, name);
        this.ctx.define('interface', m[1]!, child.line);
      } else if ((m = /^security-level\s+(\d+)$/.exec(t))) iface.securityLevel = Number(m[1]);
      else if ((m = /^description\s+(.+)$/.exec(t))) iface.description = m[1]!.trim();
      else if (t === 'shutdown') iface.shutdown = true;
      else if ((m = /^ip address\s+(\S+)\s+(\S+)(?:\s+standby\s+\S+)?$/.exec(t))) {
        const prefix = maskToPrefix(m[2]!);
        if (!isIpv4(m[1]!) || prefix === null) continue;
        iface.ipv4.push({ ip: m[1]!, prefix });
      } else if (/^ip address dhcp\b/.test(t)) iface.dhcpClient = true;
      else if ((m = /^vlan\s+(\d+)$/.exec(t))) iface.vlanId = Number(m[1]);
      else if ((m = /^channel-group\s+(\d+)\s+mode\s+(\S+)$/.exec(t))) {
        iface.lag = { group: `Port-channel${m[1]}`, mode: m[2]! };
      } else if ((m = /^member-interface\s+(\S+)$/.exec(t))) {
        (iface.members ??= []).push(normalizeInterfaceName(m[1]!));
      } else if (t === 'management-only') {
        if (iface.kind === 'physical') iface.kind = 'management';
      } else if ((m = /^speed\s+(\S+)$/.exec(t))) iface.speed = m[1]!;
      else if ((m = /^duplex\s+(\S+)$/.exec(t))) iface.duplex = m[1]!;
      else if ((m = /^ospf cost\s+(\d+)$/.exec(t))) iface.ospf = { cost: Number(m[1]) };
      else if ((m = /^tunnel destination\s+(\S+)$/.exec(t))) tunnel.destination = m[1]!;
      else if ((m = /^tunnel source interface\s+(\S+)$/.exec(t))) tunnel.source = m[1]!;
      else if ((m = /^tunnel protection ipsec profile\s+(\S+)$/.exec(t))) tunnel.profile = m[1]!;
      else if (/^tunnel mode ipsec (ipv4|ipv6)$/.test(t)) tunnel.ikev = 2;
      else if (/^(no nameif|no security-level|no ip address|no shutdown)$/.test(t)) {
        // the defaults, written by the ASA
      } else if (
        /^(no )?(ipv6|pppoe|delay|lacp|mac-address|flowcontrol|nve-only|authentication|ip verify)\b/.test(
          t,
        )
      ) {
        this.ctx.ignored(child.line);
        continue;
      } else continue;
      this.ctx.understood(child);
    }
    if (iface.kind === 'tunnel') this.vtis.push(tunnel);
    if (iface.kind === 'physical') {
      const pos = parsePortNumbers(name);
      if (pos)
        iface.position = {
          member: 1,
          slot: pos.member === 1 ? 0 : pos.member,
          port: pos.port,
          uplink: false,
        };
    }
    this.interfaces.set(name, iface);
  }

  private finishInterfaces() {
    const all = [...this.interfaces.values()];
    for (const lag of all) {
      if (lag.kind !== 'lag') continue;
      if (/^Port-channel/.test(lag.name)) {
        lag.members = all.filter((i) => i.lag?.group === lag.name).map((i) => i.name);
      }
      if ((lag.members ?? []).length > 0) this.features.add('lag');
    }
    // Every logical interface is a zone of one interface: the rules name it.
    for (const iface of all) {
      if (!iface.nameif) continue;
      if (iface.securityLevel === undefined) {
        // Without "security-level", "inside" is 100 and the others 0.
        iface.securityLevel = iface.nameif === 'inside' ? 100 : 0;
        iface.defaults = [...(iface.defaults ?? []), 'securityLevel'];
      }
      this.context.zones.push({ name: iface.nameif, interfaces: [iface.name], src: iface.src });
    }
    this.context.implicit = 'security-level';
  }

  /** The interface of a nameif ("inside" → "GigabitEthernet1/2.10"). */
  private interfaceOf(nameif: string): string {
    return this.nameifs.get(nameif) ?? nameif;
  }

  private management(): { management?: { ip: string; interface?: string } } {
    const all = [...this.interfaces.values()].filter((i) => i.ipv4.length > 0 && !i.shutdown);
    const pick =
      all.find((i) => i.kind === 'management') ??
      all.find((i) => /mgmt|manag|gest/i.test(`${i.nameif ?? ''} ${i.description ?? ''}`)) ??
      all.find((i) => (i.securityLevel ?? 0) === 100);
    return pick ? { management: { ip: pick.ipv4[0]!.ip, interface: pick.name } } : {};
  }

  // ---- objects ----------------------------------------------------------------------

  private addInline(name: string, fields: Partial<AddressObject>): string {
    if (!this.context.addresses.some((a) => a.name === name)) {
      this.context.addresses.push({ name, type: 'subnet', inline: true, src: [], ...fields });
    }
    return name;
  }

  private addInlineService(service: ServiceObject | null): string | null {
    if (!service) return null;
    if (!this.context.services.some((s) => s.name === service.name))
      this.context.services.push(service);
    return service.name;
  }

  private readNetworkObject(node: SyntaxNode, name: string) {
    this.ctx.understood(node);
    let address = this.context.addresses.find((a) => a.name === name && !a.inline);
    if (!address) {
      address = { name, type: 'subnet', src: [] };
      this.context.addresses.push(address);
      this.ctx.define('address', name, node.line);
    }
    address.src.push([node.line, node.endLine]);
    for (const child of node.children) {
      const t = child.text;
      let m: RegExpExecArray | null;
      if ((m = /^host\s+(\S+)$/.exec(t)) && isIpv4(m[1]!)) {
        address.subnet = { ip: m[1]!, prefix: 32 };
      } else if ((m = /^subnet\s+(\S+)\s+(\S+)$/.exec(t))) {
        const prefix = maskToPrefix(m[2]!);
        if (prefix === null || !isIpv4(m[1]!)) continue;
        address.subnet = { ip: m[1]!, prefix };
      } else if ((m = /^range\s+(\S+)\s+(\S+)$/.exec(t))) {
        address.type = 'iprange';
        address.range = { start: m[1]!, end: m[2]! };
      } else if ((m = /^fqdn\s+(?:v4\s+|v6\s+)?(\S+)$/.exec(t))) {
        address.type = 'fqdn';
        address.fqdn = m[1]!;
      } else if ((m = /^description\s+(.+)$/.exec(t))) {
        address.comment = m[1]!.trim();
      } else if ((m = /^nat\s+(.+)$/.exec(t))) {
        if (!this.readObjectNat(child, name, m[1]!)) continue;
      } else continue;
      this.ctx.understood(child);
    }
  }

  private readServiceObject(node: SyntaxNode, name: string) {
    this.ctx.understood(node);
    this.ctx.define('service', name, node.line);
    let service: ServiceObject = {
      name,
      protocol: 'IP',
      tcp: [],
      udp: [],
      sctp: [],
      src: nodeSrc(node),
    };
    for (const child of node.children) {
      const t = child.text;
      let m: RegExpExecArray | null;
      if ((m = /^service\s+(.+)$/.exec(t))) {
        const parsed = this.serviceSpec(m[1]!.split(/\s+/), name);
        if (!parsed) continue;
        const { inline: _inline, ...rest } = parsed;
        service = { ...rest, src: nodeSrc(node) };
      } else if ((m = /^description\s+(.+)$/.exec(t))) service.comment = m[1]!.trim();
      else continue;
      this.ctx.understood(child);
    }
    this.context.services.push(service);
  }

  /** "tcp source eq 1024 destination eq https", "icmp echo", "esp": a service of the model. */
  private serviceSpec(toks: string[], name: string): ServiceObject | null {
    const protocol = toks[0]!;
    let src: { low: number; high: number } | undefined;
    let dst: { low: number; high: number } | undefined;
    let icmpType: number | undefined;
    let i = 1;
    while (i < toks.length) {
      const side = toks[i];
      if (side === 'source' || side === 'destination') {
        const p = portOp(toks, i + 1);
        if (!p) return null;
        if (side === 'source') src = p;
        else dst = p;
        i = p.next;
      } else if (protocol.startsWith('icmp') && toks[i] !== undefined) {
        icmpType = ICMP_TYPES[toks[i]!] ?? (/^\d+$/.test(toks[i]!) ? Number(toks[i]) : undefined);
        i++;
        if (/^\d+$/.test(toks[i] ?? '')) i++;
      } else {
        const p = portOp(toks, i);
        if (!p) return null;
        dst = p;
        i = p.next;
      }
    }
    return protocolService(name, protocol, dst, src, icmpType);
  }

  private readNetworkGroup(node: SyntaxNode, name: string) {
    this.ctx.understood(node);
    this.ctx.define('address', name, node.line);
    const members: string[] = [];
    for (const child of node.children) {
      const t = child.text;
      const indent = (this.input.lines[child.line - 1] ?? '').search(/\S/);
      let m: RegExpExecArray | null;
      if ((m = /^network-object object\s+(\S+)$/.exec(t))) {
        members.push(m[1]!);
        this.ctx.ref(child.line, m[1]!, 'address', indent + 'network-object object'.length);
      } else if ((m = /^group-object\s+(\S+)$/.exec(t))) {
        members.push(m[1]!);
        this.ctx.ref(child.line, m[1]!, 'address', indent + 'group-object'.length);
      } else if ((m = /^network-object host\s+(\S+)$/.exec(t)) && isIpv4(m[1]!)) {
        members.push(this.addInline(`host ${m[1]}`, { subnet: { ip: m[1]!, prefix: 32 } }));
      } else if ((m = /^network-object\s+(\S+)\s+(\S+)$/.exec(t)) && isIpv4(m[1]!)) {
        const prefix = maskToPrefix(m[2]!);
        if (prefix === null) continue;
        members.push(this.addInline(`${m[1]} ${m[2]}`, { subnet: { ip: m[1]!, prefix } }));
      } else if (/^description\s+(.+)$/.test(t)) {
        // kept with the group
      } else continue;
      this.ctx.understood(child);
    }
    const comment = node.children
      .map((c) => /^description\s+(.+)$/.exec(c.text)?.[1])
      .find(Boolean);
    this.context.addressGroups.push({
      name,
      members,
      exclude: [],
      ...(comment ? { comment: comment.trim() } : {}),
      src: nodeSrc(node),
    });
  }

  private readServiceGroup(node: SyntaxNode, name: string, protocol?: string) {
    this.ctx.understood(node);
    this.ctx.define('service', name, node.line);
    const members: string[] = [];
    const ports: { low: number; high: number }[] = [];
    for (const child of node.children) {
      const t = child.text;
      const indent = (this.input.lines[child.line - 1] ?? '').search(/\S/);
      let m: RegExpExecArray | null;
      if (protocol && (m = /^port-object\s+(.+)$/.exec(t))) {
        const p = portOp(m[1]!.split(/\s+/), 0);
        if (!p) continue;
        ports.push({ low: p.low, high: p.high });
        const id = this.addInlineService(protocolService(`${protocol} ${m[1]}`, protocol, p));
        if (id) members.push(id);
      } else if ((m = /^service-object object\s+(\S+)$/.exec(t))) {
        members.push(m[1]!);
        this.ctx.ref(child.line, m[1]!, 'service', indent + 'service-object object'.length);
      } else if ((m = /^group-object\s+(\S+)$/.exec(t))) {
        members.push(m[1]!);
        this.ctx.ref(child.line, m[1]!, 'service', indent + 'group-object'.length);
      } else if ((m = /^service-object\s+(.+)$/.exec(t))) {
        const id = this.addInlineService(this.serviceSpec(m[1]!.split(/\s+/), m[1]!));
        if (!id) continue;
        members.push(id);
      } else if (/^description\s/.test(t)) {
        // kept with the group
      } else continue;
      this.ctx.understood(child);
    }
    if (protocol) this.portGroups.set(name, { protocol, ports });
    this.context.serviceGroups.push({ name, members, src: nodeSrc(node) });
  }

  private readProtocolGroup(node: SyntaxNode, name: string) {
    this.protocolGroups.add(name);
    this.ctx.understood(node);
    this.ctx.define('service', name, node.line);
    const members: string[] = [];
    for (const child of node.children) {
      const m = /^protocol-object\s+(\S+)$/.exec(child.text);
      if (m) {
        const id = this.addInlineService(protocolService(m[1]!, m[1]!));
        if (id) members.push(id);
      } else if (!/^description\s/.test(child.text)) continue;
      this.ctx.understood(child);
    }
    this.context.serviceGroups.push({ name, members, src: nodeSrc(node) });
  }

  private readIcmpGroup(node: SyntaxNode, name: string) {
    this.ctx.understood(node);
    this.ctx.define('service', name, node.line);
    const members: string[] = [];
    for (const child of node.children) {
      const m = /^icmp-object\s+(\S+)$/.exec(child.text);
      if (m) {
        const type = ICMP_TYPES[m[1]!] ?? (/^\d+$/.test(m[1]!) ? Number(m[1]) : undefined);
        const id = this.addInlineService(
          protocolService(`icmp ${m[1]}`, 'icmp', undefined, undefined, type),
        );
        if (id) members.push(id);
      } else if (!/^description\s/.test(child.text)) continue;
      this.ctx.understood(child);
    }
    this.context.serviceGroups.push({ name, members, src: nodeSrc(node) });
  }

  // ---- access lists -----------------------------------------------------------------

  private aclFor(name: string, type: RawAcl['type'], line: number): RawAcl {
    let acl = this.acls.get(name);
    if (!acl) {
      acl = { name, type, entries: [], remarks: [], lines: [] };
      this.acls.set(name, acl);
      this.ctx.define('acl', name, line);
    }
    acl.lines.push(line);
    return acl;
  }

  private readAce(node: SyntaxNode, name: string, rest: string) {
    const raw = this.input.lines[node.line - 1] ?? '';
    let m: RegExpExecArray | null;
    if ((m = /^remark\s?(.*)$/.exec(rest))) {
      const acl = this.aclFor(name, 'extended', node.line);
      acl.remarks.push({ line: node.line, text: m[1]!.trim() });
      this.ctx.understood(node);
      return;
    }
    if ((m = /^standard\s+(permit|deny)\s+(.+)$/.exec(rest))) {
      const acl = this.aclFor(name, 'standard', node.line);
      const toks = m[2]!.split(/\s+/);
      const dst = this.address(toks, 0, node.line, raw);
      if (!dst) return;
      acl.entries.push({
        line: node.line,
        action: m[1] as 'permit' | 'deny',
        services: [],
        srcaddr: [],
        dstaddr: dst.names,
        inactive: false,
        text: rest,
        aclLine: acl.lines.length,
      });
      this.ctx.understood(node);
      return;
    }
    m = /^extended\s+(permit|deny)\s+(.+)$/.exec(rest);
    if (!m) return;
    const toks = m[2]!.split(/\s+/);
    const at = raw.indexOf(m[2]!);
    // Protocol: a name, a number, or an object.
    let i: number;
    let protocol: string;
    let serviceObject: string | undefined;
    if (toks[0] === 'object' || toks[0] === 'object-group') {
      const objName = toks[1]!;
      this.ctx.ref(node.line, objName, 'service', at);
      // A protocol group takes ports after the addresses; a service object or group holds its own.
      if (toks[0] === 'object-group' && this.protocolGroups.has(objName))
        protocol = `group:${objName}`;
      else {
        protocol = 'object';
        serviceObject = objName;
      }
      i = 2;
    } else {
      protocol = toks[0]!;
      i = 1;
    }
    const src = this.address(toks, i, node.line, raw, at);
    if (!src) return;
    i = src.next;
    let srcPort: { low: number; high: number } | undefined;
    let srcPortGroup: string | undefined;
    const portish = (j: number) => portOp(toks, j);
    if (protocol !== 'object') {
      const p = portish(i);
      if (p) {
        srcPort = p;
        i = p.next;
      } else if (
        toks[i] === 'object-group' &&
        this.portGroups.has(toks[i + 1] ?? '') &&
        this.looksLikeAddressAfter(toks, i + 2)
      ) {
        srcPortGroup = toks[i + 1]!;
        this.ctx.ref(node.line, srcPortGroup, 'service', at);
        i += 2;
      }
    }
    const dst = this.address(toks, i, node.line, raw, at);
    if (!dst) return;
    i = dst.next;
    let dstPort: { low: number; high: number } | undefined;
    let dstPortGroup: string | undefined;
    let icmpType: number | undefined;
    let icmpGroup: string | undefined;
    if (protocol !== 'object') {
      const p = portish(i);
      if (p) {
        dstPort = p;
        i = p.next;
      } else if (toks[i] === 'object-group' && toks[i + 1]) {
        if (protocol === 'icmp') icmpGroup = toks[i + 1]!;
        else dstPortGroup = toks[i + 1]!;
        this.ctx.ref(node.line, toks[i + 1]!, 'service', at);
        i += 2;
      } else if (
        protocol === 'icmp' &&
        toks[i] &&
        (ICMP_TYPES[toks[i]!] !== undefined || /^\d+$/.test(toks[i]!))
      ) {
        icmpType = ICMP_TYPES[toks[i]!] ?? Number(toks[i]);
        i++;
      }
    }
    // Options.
    let log: string | undefined;
    let inactive = false;
    let timeRange: string | undefined;
    while (i < toks.length) {
      const tok = toks[i]!;
      if (tok === 'log') {
        log = toks[i + 1] === 'disable' ? 'disable' : 'all';
        i++;
        while (i < toks.length && !['inactive', 'time-range'].includes(toks[i]!)) i++;
        continue;
      }
      if (tok === 'inactive') inactive = true;
      else if (tok === 'time-range' && toks[i + 1]) {
        timeRange = toks[++i]!;
        this.ctx.ref(node.line, timeRange, 'schedule', at);
      } else return;
      i++;
    }
    // Services of the entry.
    const services: string[] = [];
    if (protocol === 'object') services.push(serviceObject!);
    else if (dstPortGroup) {
      const g = this.portGroups.get(dstPortGroup);
      if (g && g.protocol === protocol && !srcPort) services.push(dstPortGroup);
      else if (g) {
        const id = this.addInlineService({
          ...protocolService(
            `${protocol} object-group ${dstPortGroup}`,
            protocol,
            undefined,
            srcPort,
          )!,
          ...portsFor(protocol, g.ports, srcPort),
        });
        if (id) services.push(id);
      } else services.push(dstPortGroup);
    } else if (icmpGroup) services.push(icmpGroup);
    else if (protocol.startsWith('group:')) {
      const group = protocol.slice(6);
      if (!dstPort && !srcPort) services.push(group);
      else {
        const protos = this.protocolsOf(group);
        const spec =
          `${group} ${dstPort ? `eq ${dstPort.low === dstPort.high ? dstPort.low : `${dstPort.low}-${dstPort.high}`}` : ''}`.trim();
        const tcp = protos.includes('tcp');
        const udp = protos.includes('udp');
        const id = this.addInlineService(
          protocolService(spec, tcp && udp ? 'tcp-udp' : tcp ? 'tcp' : 'udp', dstPort, srcPort),
        );
        if (id) services.push(id);
      }
    } else {
      const parts = [protocol];
      if (srcPort) parts.push(`source ${portText(srcPort)}`);
      if (srcPortGroup) parts.push(`source object-group ${srcPortGroup}`);
      if (dstPort) parts.push(portText(dstPort));
      if (icmpType !== undefined)
        parts.push(String(toks.find((x) => ICMP_TYPES[x] === icmpType) ?? icmpType));
      const id = this.addInlineService(
        protocolService(
          parts.join(' '),
          protocol === 'any' ? 'ip' : protocol,
          dstPort,
          srcPort,
          icmpType,
        ),
      );
      if (!id) return;
      services.push(id);
    }
    const acl = this.aclFor(name, 'extended', node.line);
    acl.entries.push({
      line: node.line,
      action: m[1] as 'permit' | 'deny',
      services,
      srcaddr: src.names,
      dstaddr: dst.names,
      ...(log ? { log } : {}),
      inactive,
      ...(timeRange ? { timeRange } : {}),
      text: rest,
      aclLine: acl.lines.length,
    });
    this.ctx.understood(node);
  }

  private protocolsOf(group: string): string[] {
    const g = this.context.serviceGroups.find((x) => x.name === group);
    return g ? [...g.members] : [];
  }

  /** After a port group of the source, an address follows. */
  private looksLikeAddressAfter(toks: string[], i: number): boolean {
    const t = toks[i];
    return (
      !!t &&
      (['any', 'any4', 'host', 'object', 'object-group', 'interface'].includes(t) || isIpv4(t))
    );
  }

  /** An address of an ACL entry: "any", "host 192.0.2.1", "10.0.0.0 255.0.0.0", "object X"... */
  private address(
    toks: string[],
    i: number,
    line: number,
    raw: string,
    at = 0,
  ): { names: string[]; next: number } | null {
    const t = toks[i];
    if (t === undefined) return null;
    if (t === 'any' || t === 'any4') {
      return {
        names: [this.addInline('any', { subnet: { ip: '0.0.0.0', prefix: 0 } })],
        next: i + 1,
      };
    }
    if (t === 'any6') return { names: [this.addInline('any6', { type: 'ipv6' })], next: i + 1 };
    if (t === 'host' && toks[i + 1] && isIpv4(toks[i + 1]!)) {
      return {
        names: [
          this.addInline(`host ${toks[i + 1]}`, { subnet: { ip: toks[i + 1]!, prefix: 32 } }),
        ],
        next: i + 2,
      };
    }
    if ((t === 'object' || t === 'object-group') && toks[i + 1]) {
      this.ctx.ref(
        line,
        toks[i + 1]!,
        'address',
        raw.indexOf(`${t} ${toks[i + 1]}`, at) + t.length,
      );
      return { names: [toks[i + 1]!], next: i + 2 };
    }
    if (t === 'interface' && toks[i + 1]) {
      const nameif = toks[i + 1]!;
      this.ctx.ref(line, nameif, 'interface', at);
      const iface = this.interfaces.get(this.interfaceOf(nameif));
      const ip = iface?.ipv4[0]?.ip;
      return {
        names: [
          this.addInline(
            `interface ${nameif}`,
            ip
              ? { subnet: { ip, prefix: 32 } }
              : { type: 'dynamic', interface: this.interfaceOf(nameif) },
          ),
        ],
        next: i + 2,
      };
    }
    if (isIpv4(t) && toks[i + 1] && isIpv4(toks[i + 1]!)) {
      const prefix = maskToPrefix(toks[i + 1]!);
      if (prefix === null) return null;
      return {
        names: [this.addInline(`${t} ${toks[i + 1]}`, { subnet: { ip: t, prefix } })],
        next: i + 2,
      };
    }
    if (
      (t === 'object-group-user' ||
        t === 'user' ||
        t === 'user-group' ||
        t === 'object-group-security' ||
        t === 'security-group') &&
      toks[i + 1]
    ) {
      // Identity: kept as a name nobody can resolve offline, the rule stays "maybe".
      return { names: [this.addInline(`${t} ${toks[i + 1]}`, { type: 'dynamic' })], next: i + 2 };
    }
    return null;
  }

  /** Access lists bound with access-group become firewall rules; the others stay ACLs. */
  private finishRules() {
    let order = 0;
    const policies: FirewallPolicy[] = [];
    const bound = new Set<string>();
    const groups = [
      ...this.accessGroups.filter((g) => g.direction === 'in'),
      ...this.accessGroups.filter((g) => g.direction === 'global'),
      ...this.accessGroups.filter((g) => g.direction === 'out'),
    ];
    for (const g of groups) {
      const acl = this.acls.get(g.acl);
      if (!acl) continue;
      bound.add(acl.name);
      this.features.add('acl');
      for (const e of acl.entries) {
        order++;
        const remark = this.remarkBefore(acl, e.line);
        const intf = g.nameif ? [g.nameif] : [];
        policies.push({
          id: order,
          order,
          enabled: !e.inactive,
          srcintf: g.direction === 'in' ? intf : [],
          dstintf: g.direction === 'out' ? intf : [],
          ...(g.direction === 'out' ? { stage: 'out' as const } : {}),
          ruleset: acl.name,
          binding: g.text,
          text: e.text,
          srcaddr: e.srcaddr,
          dstaddr: e.dstaddr,
          srcaddrNegate: false,
          dstaddrNegate: false,
          service: e.services,
          serviceNegate: false,
          action: e.action === 'permit' ? 'accept' : 'deny',
          ...(e.timeRange ? { schedule: e.timeRange } : {}),
          nat: false,
          ippool: false,
          poolname: [],
          logtraffic: e.log ?? 'default',
          profiles: {},
          users: [],
          groups: [],
          internetService: [],
          ...(remark ? { comments: remark } : {}),
          src: [
            [e.line, e.line],
            [g.line, g.line],
          ],
        });
      }
    }
    this.context.policies = policies;
    // The others: crypto maps, route-maps, VPN filters, captures.
    for (const acl of this.acls.values()) {
      if (bound.has(acl.name)) continue;
      const entries: AclEntry[] = acl.entries.map((e) => ({
        action: e.action,
        options: e.inactive ? ['inactive'] : [],
        text: e.text.replace(/^(extended|standard)\s+/, ''),
        src: lineSrc(e.line),
      }));
      const out: Acl = {
        name: acl.name,
        type: acl.type,
        entries,
        bindings: [],
        src: acl.lines.map((l) => [l, l] as const),
      };
      this.context.acls.push(out);
    }
  }

  private remarkBefore(acl: RawAcl, line: number): string | undefined {
    const previous = acl.entries.filter((e) => e.line < line).at(-1)?.line ?? 0;
    const remarks = acl.remarks.filter((r) => r.line > previous && r.line < line);
    return remarks.length > 0 ? remarks.map((r) => r.text).join(' ') : undefined;
  }

  // ---- NAT --------------------------------------------------------------------------

  /** "(inside,outside)": the real and mapped interfaces, "any" for none. */
  private natInterfaces(text: string): { real?: string; mapped?: string } | null {
    const m = /^\(([^,]+),([^)]+)\)$/.exec(text);
    if (!m) return null;
    return {
      ...(m[1] !== 'any' ? { real: m[1]! } : {}),
      ...(m[2] !== 'any' ? { mapped: m[2]! } : {}),
    };
  }

  /** A side of a NAT rule: an object or group name, "any", "interface" or an address. */
  private natSide(token: string, line: number): NatSide {
    if (token === 'any') return { names: [] };
    if (token === 'interface') return { names: [], interface: true };
    if (isIpv4(token))
      return { names: [this.addInline(`host ${token}`, { subnet: { ip: token, prefix: 32 } })] };
    this.ctx.ref(line, token, 'address');
    return { names: [token] };
  }

  private readObjectNat(node: SyntaxNode, object: string, rest: string): boolean {
    const toks = rest.split(/\s+/);
    const ifs = this.natInterfaces(toks[0] ?? '');
    const type = toks[1];
    if (!ifs || (type !== 'static' && type !== 'dynamic')) return false;
    let i = 2;
    let translated: NatSide | undefined;
    if (toks[i] === 'pat-pool' && toks[i + 1]) {
      translated = this.natSide(toks[i + 1]!, node.line);
      i += 2;
    } else if (toks[i]) {
      translated = this.natSide(toks[i]!, node.line);
      i++;
    }
    if (toks[i] === 'interface') {
      translated = { names: translated?.names ?? [], interface: true };
      i++;
    }
    let originalService: string | undefined;
    let translatedService: string | undefined;
    for (; i < toks.length; i++) {
      if (toks[i] === 'service' && toks[i + 3]) {
        originalService = `${toks[i + 1]} ${toks[i + 2]}`;
        translatedService = `${toks[i + 1]} ${toks[i + 3]}`;
        i += 3;
      }
    }
    for (const n of [ifs.real, ifs.mapped]) if (n) this.ctx.ref(node.line, n, 'interface');
    this.nats.push({
      position: node.line,
      rule: {
        section: 'auto',
        type,
        object,
        ...(ifs.real ? { realInterface: ifs.real } : {}),
        ...(ifs.mapped ? { mappedInterface: ifs.mapped } : {}),
        originalSource: { names: [object] },
        ...(translated ? { translatedSource: translated } : {}),
        ...(originalService ? { originalService, translatedService: translatedService! } : {}),
        enabled: true,
        text: `nat ${rest}`,
        src: lineSrc(node.line),
      },
    });
    this.features.add('nat');
    return true;
  }

  private readTwiceNat(node: SyntaxNode) {
    const t = node.text;
    const toks = t.split(/\s+/).slice(1);
    const ifs = this.natInterfaces(toks[0] ?? '');
    if (!ifs) return;
    let i = 1;
    let section: NatRule['section'] = 'manual';
    if (toks[i] === 'after-auto') {
      section = 'after-auto';
      i++;
    }
    if (/^\d+$/.test(toks[i] ?? '')) i++;
    if (toks[i] !== 'source' || (toks[i + 1] !== 'static' && toks[i + 1] !== 'dynamic')) return;
    const type = toks[i + 1] as 'static' | 'dynamic';
    const originalSource = this.natSide(toks[i + 2] ?? 'any', node.line);
    let translatedSource: NatSide | undefined;
    i += 3;
    if (toks[i] === 'pat-pool') i++;
    if (
      toks[i] &&
      ![
        'destination',
        'service',
        'inactive',
        'description',
        'no-proxy-arp',
        'route-lookup',
        'unidirectional',
        'dns',
        'net-to-net',
        'interface',
      ].includes(toks[i]!)
    ) {
      translatedSource = this.natSide(toks[i]!, node.line);
      i++;
    }
    if (toks[i] === 'interface') {
      translatedSource = { names: translatedSource?.names ?? [], interface: true };
      i++;
    }
    let originalDestination: NatSide | undefined;
    let translatedDestination: NatSide | undefined;
    let originalService: string | undefined;
    let translatedService: string | undefined;
    let enabled = true;
    let description: string | undefined;
    while (i < toks.length) {
      const tok = toks[i]!;
      if (tok === 'destination' && toks[i + 1] === 'static' && toks[i + 3]) {
        originalDestination = this.natSide(toks[i + 2]!, node.line);
        translatedDestination = this.natSide(toks[i + 3]!, node.line);
        i += 4;
        continue;
      }
      if (tok === 'service' && toks[i + 2]) {
        originalService = toks[i + 1]!;
        translatedService = toks[i + 2]!;
        this.ctx.ref(node.line, originalService, 'service');
        this.ctx.ref(node.line, translatedService, 'service');
        i += 3;
        continue;
      }
      if (tok === 'inactive') enabled = false;
      else if (tok === 'description') {
        description = toks.slice(i + 1).join(' ');
        break;
      }
      i++;
    }
    for (const n of [ifs.real, ifs.mapped]) if (n) this.ctx.ref(node.line, n, 'interface');
    const same = (a?: NatSide, b?: NatSide) =>
      !!a && !!b && !a.interface && !b.interface && a.names.join() === b.names.join();
    const identity =
      type === 'static' &&
      same(originalSource, translatedSource) &&
      (!originalDestination || same(originalDestination, translatedDestination));
    this.nats.push({
      position: node.line,
      rule: {
        section,
        type,
        ...(ifs.real ? { realInterface: ifs.real } : {}),
        ...(ifs.mapped ? { mappedInterface: ifs.mapped } : {}),
        originalSource,
        ...(translatedSource ? { translatedSource } : {}),
        ...(originalDestination
          ? { originalDestination, translatedDestination: translatedDestination! }
          : {}),
        ...(originalService ? { originalService, translatedService: translatedService! } : {}),
        ...(identity ? { identity: true } : {}),
        enabled,
        ...(description ? { description } : {}),
        text: t,
        src: nodeSrc(node),
      },
    });
    this.features.add('nat');
    this.ctx.understood(node);
  }

  /**
   * The order of the ASA: manual NAT as written, then object NAT (static before dynamic, the
   * smaller networks first), then the manual NAT "after-auto".
   */
  private finishNat() {
    const size = (r: Omit<NatRule, 'order'>) => {
      const a = this.context.addresses.find((x) => x.name === r.object);
      if (a?.subnet) return a.subnet.prefix;
      if (a?.range)
        return (
          32 -
          Math.log2(Math.max(1, (ipToInt(a.range.end) ?? 0) - (ipToInt(a.range.start) ?? 0) + 1))
        );
      return 0;
    };
    const manual = this.nats.filter((n) => n.rule.section === 'manual');
    const auto = this.nats
      .filter((n) => n.rule.section === 'auto')
      .sort(
        (a, b) =>
          (a.rule.type === 'static' ? 0 : 1) - (b.rule.type === 'static' ? 0 : 1) ||
          size(b.rule) - size(a.rule) ||
          (a.rule.object ?? '').localeCompare(b.rule.object ?? ''),
      );
    const after = this.nats.filter((n) => n.rule.section === 'after-auto');
    const rules = [...manual, ...auto, ...after].map(
      (n, i) => ({ ...n.rule, order: i + 1 }) as NatRule,
    );
    if (rules.length > 0) this.context.natRules = rules;
  }

  // ---- routing ----------------------------------------------------------------------

  private readRoute(node: SyntaxNode) {
    const toks = node.text.split(/\s+/);
    const nameif = toks[1]!;
    const prefix = maskToPrefix(toks[3] ?? '');
    if (!isIpv4(toks[2] ?? '') || prefix === null) return;
    const route: StaticRoute = {
      dst: { ip: toks[2]!, prefix },
      device: this.interfaceOf(nameif),
      enabled: true,
      kind: 'route',
      src: nodeSrc(node),
    };
    if (/^null0$/i.test(nameif)) route.blackhole = true;
    let i = 4;
    if (toks[i] && isIpv4(toks[i]!)) route.gateway = toks[i++]!;
    if (toks[i] && /^\d+$/.test(toks[i]!)) route.distance = Number(toks[i]);
    this.ctx.ref(node.line, nameif, 'interface', 'route'.length);
    this.context.routing.statics.push(route);
    this.features.add('static-routes');
    this.ctx.understood(node);
  }

  private readOspf(node: SyntaxNode, process: string) {
    const ospf: Ospf = {
      process,
      networks: [],
      areas: [],
      interfaces: [],
      passiveDefault: false,
      passive: [],
      notPassive: [],
      redistribute: [],
      src: nodeSrc(node),
    };
    this.ctx.understood(node);
    for (const child of node.children) {
      const t = child.text;
      let m: RegExpExecArray | null;
      if ((m = /^router-id\s+(\S+)$/.exec(t))) ospf.routerId = m[1]!;
      else if ((m = /^network\s+(\S+)\s+(\S+)\s+area\s+(\S+)$/.exec(t))) {
        const len = maskToPrefix(m[2]!);
        ospf.networks.push({
          prefix: len === null ? `${m[1]} ${m[2]}` : `${m[1]}/${len}`,
          area: m[3]!,
          src: lineSrc(child.line),
        });
        this.ospfNetworks.push({ ospf, ip: m[1]!, mask: m[2]!, area: m[3]! });
      } else if (t === 'passive-interface default') ospf.passiveDefault = true;
      else if ((m = /^passive-interface\s+(\S+)$/.exec(t)))
        ospf.passive.push(this.interfaceOf(m[1]!));
      else if ((m = /^no passive-interface\s+(\S+)$/.exec(t)))
        ospf.notPassive.push(this.interfaceOf(m[1]!));
      else if ((m = /^redistribute\s+(\S+(?:\s+\d+)?)(?:.*\broute-map\s+(\S+))?/.exec(t))) {
        ospf.redistribute.push({
          protocol: m[1]!,
          ...(m[2] ? { routeMap: m[2] } : {}),
          src: lineSrc(child.line),
        });
        if (m[2]) this.ctx.ref(child.line, m[2], 'route-map');
      } else if ((m = /^area\s+(\S+)\b/.exec(t))) {
        ospf.areas.push({ id: m[1]!, src: lineSrc(child.line) });
      } else if (/^default-information originate\b/.test(t)) ospf.defaultOriginate = true;
      else if (/^(log-adj-changes|timers|auto-cost)\b/.test(t)) {
        // known
      } else continue;
      this.ctx.understood(child);
    }
    this.context.routing.ospf.push(ospf);
    this.features.add('ospf');
  }

  private finishOspf() {
    for (const ospf of this.context.routing.ospf) {
      for (const iface of this.interfaces.values()) {
        const net = this.ospfNetworks.find(
          (n) =>
            n.ospf === ospf &&
            iface.ipv4.some((a) => {
              const ip = ipToInt(a.ip);
              const base = ipToInt(n.ip);
              const mask = ipToInt(n.mask);
              return (
                ip !== null &&
                base !== null &&
                mask !== null &&
                (ip & mask) >>> 0 === (base & mask) >>> 0
              );
            }),
        );
        if (!net) continue;
        const name = iface.name;
        const passive = ospf.passiveDefault
          ? !ospf.notPassive.includes(name)
          : ospf.passive.includes(name);
        ospf.interfaces.push({
          name,
          area: net.area,
          passive,
          ...(iface.ospf?.cost !== undefined ? { cost: iface.ospf.cost } : {}),
          src: iface.src,
        });
      }
    }
  }

  private readBgp(node: SyntaxNode, asn: string) {
    const bgp: Bgp = {
      asn,
      neighbors: [],
      groups: [],
      ranges: [],
      networks: [],
      redistribute: [],
      src: nodeSrc(node),
    };
    this.ctx.understood(node);
    const neighbor = (address: string, line: number): BgpNeighbor => {
      let n = bgp.neighbors.find((x) => x.address === address);
      if (!n) {
        n = { address, src: lineSrc(line) };
        bgp.neighbors.push(n);
      } else n.src = [...n.src, [line, line]];
      return n;
    };
    const readChildren = (children: SyntaxNode[]) => {
      for (const child of children) {
        const t = child.text;
        let m: RegExpExecArray | null;
        if (/^address-family\s+ipv4/.test(t)) {
          this.ctx.understood(child);
          readChildren(child.children);
          continue;
        }
        if (
          /^(exit-address-family|bgp log-neighbor-changes|bgp bestpath\b|no auto-summary|no synchronization)/.test(
            t,
          )
        ) {
          // known
        } else if ((m = /^bgp router-id\s+(\S+)$/.exec(t))) bgp.routerId = m[1]!;
        else if ((m = /^neighbor\s+(\S+)\s+remote-as\s+(\S+)$/.exec(t)))
          neighbor(m[1]!, child.line).remoteAs = m[2]!;
        else if ((m = /^neighbor\s+(\S+)\s+description\s+(.+)$/.exec(t)))
          neighbor(m[1]!, child.line).description = m[2]!;
        else if ((m = /^neighbor\s+(\S+)\s+route-map\s+(\S+)\s+(in|out)$/.exec(t))) {
          const n = neighbor(m[1]!, child.line);
          if (m[3] === 'in') n.routeMapIn = m[2]!;
          else n.routeMapOut = m[2]!;
          this.ctx.ref(child.line, m[2]!, 'route-map');
        } else if ((m = /^neighbor\s+(\S+)\s+prefix-list\s+(\S+)\s+(in|out)$/.exec(t))) {
          const n = neighbor(m[1]!, child.line);
          if (m[3] === 'in') n.prefixListIn = m[2]!;
          else n.prefixListOut = m[2]!;
          this.ctx.ref(child.line, m[2]!, 'prefix-list');
        } else if ((m = /^neighbor\s+(\S+)\s+shutdown$/.exec(t)))
          neighbor(m[1]!, child.line).shutdown = true;
        else if (
          (m =
            /^neighbor\s+(\S+)\s+(activate|password.*|timers.*|ebgp-multihop.*|send-community.*|next-hop-self.*)$/.exec(
              t,
            ))
        ) {
          neighbor(m[1]!, child.line);
        } else if ((m = /^network\s+(\S+)(?:\s+mask\s+(\S+))?(?:\s+route-map\s+(\S+))?$/.exec(t))) {
          const len = m[2] ? maskToPrefix(m[2]) : null;
          bgp.networks.push({
            prefix: m[2] ? (len !== null ? `${m[1]}/${len}` : `${m[1]} ${m[2]}`) : m[1]!,
            ...(m[3] ? { routeMap: m[3] } : {}),
            src: lineSrc(child.line),
          });
        } else if ((m = /^redistribute\s+(\S+(?:\s+\d+)?)(?:.*\broute-map\s+(\S+))?/.exec(t))) {
          bgp.redistribute.push({
            protocol: m[1]!,
            ...(m[2] ? { routeMap: m[2] } : {}),
            src: lineSrc(child.line),
          });
        } else continue;
        this.ctx.understood(child);
      }
    };
    readChildren(node.children);
    this.context.routing.bgp = bgp;
    this.features.add('bgp');
  }

  private readRouteMap(node: SyntaxNode, name: string, action: 'permit' | 'deny', seq?: string) {
    let rm = this.context.routing.routeMaps.find((r) => r.name === name);
    if (!rm) {
      rm = { name, entries: [], src: [] };
      this.context.routing.routeMaps.push(rm);
      this.ctx.define('route-map', name, node.line);
    }
    rm.src.push([node.line, node.endLine]);
    const entry = {
      action,
      match: [] as string[],
      set: [] as string[],
      src: nodeSrc(node),
      ...(seq ? { seq: Number(seq) } : {}),
    };
    this.ctx.understood(node);
    for (const child of node.children) {
      const t = child.text;
      let m: RegExpExecArray | null;
      if ((m = /^match\s+(.+)$/.exec(t))) {
        entry.match.push(m[1]!);
        const acl = /^ip address\s+(?!prefix-list)(\S+)/.exec(m[1]!);
        if (acl) this.ctx.ref(child.line, acl[1]!, 'acl');
        const pl = /prefix-list\s+(\S+)/.exec(t);
        if (pl) this.ctx.ref(child.line, pl[1]!, 'prefix-list');
      } else if ((m = /^set\s+(.+)$/.exec(t))) entry.set.push(m[1]!);
      else if (!/^description\s/.test(t)) continue;
      this.ctx.understood(child);
    }
    rm.entries.push(entry);
  }

  private readPrefixList(node: SyntaxNode, name: string, rest: string) {
    let pl = this.context.routing.prefixLists.find((p) => p.name === name);
    if (!pl) {
      pl = { name, entries: [], src: [] };
      this.context.routing.prefixLists.push(pl);
      this.ctx.define('prefix-list', name, node.line);
    }
    pl.src.push([node.line, node.line]);
    const m = /^(?:seq\s+(\d+)\s+)?(permit|deny)\s+(\S+)(?:\s+ge\s+(\d+))?(?:\s+le\s+(\d+))?$/.exec(
      rest,
    );
    if (m) {
      pl.entries.push({
        action: m[2] as 'permit' | 'deny',
        prefix: m[3]!,
        ...(m[1] ? { seq: Number(m[1]) } : {}),
        ...(m[4] ? { ge: Number(m[4]) } : {}),
        ...(m[5] ? { le: Number(m[5]) } : {}),
        src: nodeSrc(node),
      });
    } else if (!/^description\s/.test(rest)) return;
    this.ctx.understood(node);
  }

  // ---- VPN --------------------------------------------------------------------------

  private readCryptoMap(node: SyntaxNode) {
    const t = node.text;
    let m: RegExpExecArray | null;
    if ((m = /^crypto map\s+(\S+)\s+interface\s+(\S+)$/.exec(t))) {
      this.cryptoMapInterfaces.push({ map: m[1]!, nameif: m[2]!, line: node.line });
      this.ctx.ref(node.line, m[2]!, 'interface', t.indexOf(' interface ') + 10);
      this.ctx.understood(node);
      return;
    }
    m = /^crypto map\s+(\S+)\s+(\d+)\s+(.+)$/.exec(t);
    if (!m) return;
    const key = `${m[1]} ${m[2]}`;
    let entry = this.cryptoMaps.get(key);
    if (!entry) {
      entry = {
        map: m[1]!,
        seq: Number(m[2]),
        lines: [],
        peers: [],
        ikev2Proposals: [],
        ikev1TransformSets: [],
      };
      this.cryptoMaps.set(key, entry);
    }
    entry.lines.push(node.line);
    const rest = m[3]!;
    let r: RegExpExecArray | null;
    if ((r = /^match address\s+(\S+)$/.exec(rest))) {
      entry.acl = r[1]!;
      this.ctx.ref(node.line, r[1]!, 'acl', t.indexOf('match address') + 13);
    } else if ((r = /^set peer\s+(.+)$/.exec(rest))) entry.peers.push(...r[1]!.split(/\s+/));
    else if ((r = /^set pfs(?:\s+group(\d+))?$/.exec(rest))) entry.pfs = r[1] ? Number(r[1]) : 2;
    else if ((r = /^set ikev2 ipsec-proposal\s+(.+)$/.exec(rest))) {
      entry.ikev2Proposals.push(...r[1]!.split(/\s+/));
      for (const n of r[1]!.split(/\s+/))
        this.ctx.ref(node.line, n, 'phase1', t.indexOf('ipsec-proposal'));
    } else if ((r = /^set ikev1 transform-set\s+(.+)$/.exec(rest))) {
      entry.ikev1TransformSets.push(...r[1]!.split(/\s+/));
      for (const n of r[1]!.split(/\s+/))
        this.ctx.ref(node.line, n, 'phase1', t.indexOf('transform-set'));
      entry.ikev1 = true;
    } else if ((r = /^set security-association lifetime seconds\s+(\d+)/.exec(rest)))
      entry.lifetime = Number(r[1]);
    else if (
      !/^set (security-association|nat-t-disable|connection-type|reverse-route|trustpoint|ikev1 phase1-mode)\b/.test(
        rest,
      )
    )
      return;
    this.ctx.understood(node);
  }

  private readIkePolicy(node: SyntaxNode, ikev2: boolean) {
    this.ctx.understood(node);
    const ciphers: string[] = [];
    const integrity: string[] = [];
    const prf: string[] = [];
    const dh: number[] = [];
    let lifetime: number | undefined;
    for (const child of node.children) {
      const t = child.text;
      let m: RegExpExecArray | null;
      if ((m = /^encryption\s+(.+)$/.exec(t))) ciphers.push(...m[1]!.split(/\s+/).map(cipherName));
      else if ((m = /^integrity\s+(.+)$/.exec(t)))
        integrity.push(
          ...m[1]!
            .split(/\s+/)
            .filter((x) => x !== 'null')
            .map(integrityName),
        );
      else if ((m = /^hash\s+(\S+)$/.exec(t))) integrity.push(integrityName(m[1]!));
      else if ((m = /^prf\s+(.+)$/.exec(t))) prf.push(...m[1]!.split(/\s+/).map(integrityName));
      else if ((m = /^group\s+(.+)$/.exec(t))) dh.push(...m[1]!.split(/\s+/).map(Number));
      else if ((m = /^lifetime(?: seconds)?\s+(\d+)$/.exec(t))) lifetime = Number(m[1]);
      else if (!/^authentication\s/.test(t)) continue;
      this.ctx.understood(child);
    }
    const list = ikev2 ? this.ikev2Policies : this.ikev1Policies;
    list.push({
      proposals: proposals(ciphers.length > 0 ? ciphers : ['3des'], integrity, prf),
      dh: dh.length > 0 ? dh : [ikev2 ? 2 : 2],
      ...(lifetime ? { lifetime } : {}),
      src: [node.line, node.endLine],
    });
  }

  private readIpsecProposal(node: SyntaxNode, name: string) {
    this.ctx.understood(node);
    this.ctx.define('phase1', name, node.line);
    const ciphers: string[] = [];
    const integrity: string[] = [];
    for (const child of node.children) {
      let m: RegExpExecArray | null;
      if ((m = /^protocol esp encryption\s+(.+)$/.exec(child.text)))
        ciphers.push(...m[1]!.split(/\s+/).map(cipherName));
      else if ((m = /^protocol esp integrity\s+(.+)$/.exec(child.text))) {
        integrity.push(
          ...m[1]!
            .split(/\s+/)
            .filter((x) => x !== 'null')
            .map(integrityName),
        );
      } else continue;
      this.ctx.understood(child);
    }
    const list = ciphers.flatMap((c) =>
      /gcm/.test(c) ? [c] : (integrity.length > 0 ? integrity : ['sha1']).map((h) => `${c}-${h}`),
    );
    this.ipsecProposals.set(name, { proposals: [...new Set(list)], line: node.line });
  }

  private readTransformSet(node: SyntaxNode, name: string, rest: string) {
    this.ctx.define('phase1', name, node.line);
    const toks = rest.split(/\s+/);
    const cipher = toks
      .find((x) => /^esp-(aes|3des|des)/.test(x))
      ?.replace(/^esp-/, '')
      .replace(/^aes$/, 'aes-128');
    const hash = toks
      .find((x) => /^esp-(sha|md5)/.test(x))
      ?.replace(/^esp-/, '')
      .replace(/-hmac$/, '');
    if (cipher)
      this.transformSets.set(name, {
        proposals: [`${cipherName(cipher)}-${integrityName(hash ?? 'sha1')}`],
        line: node.line,
      });
    this.ctx.understood(node);
  }

  private readIpsecProfile(node: SyntaxNode, name: string) {
    this.ctx.understood(node);
    const profile = { ikev2: [] as string[], ikev1: [] as string[], line: node.line } as {
      ikev2: string[];
      ikev1: string[];
      pfs?: number;
      line: number;
    };
    for (const child of node.children) {
      let m: RegExpExecArray | null;
      if ((m = /^set ikev2 ipsec-proposal\s+(.+)$/.exec(child.text)))
        profile.ikev2.push(...m[1]!.split(/\s+/));
      else if ((m = /^set ikev1 transform-set\s+(.+)$/.exec(child.text)))
        profile.ikev1.push(...m[1]!.split(/\s+/));
      else if ((m = /^set pfs(?:\s+group(\d+))?$/.exec(child.text)))
        profile.pfs = m[1] ? Number(m[1]) : 2;
      else if (!/^set (security-association|ikev2 local-identity)\b/.test(child.text)) continue;
      this.ctx.understood(child);
    }
    this.ipsecProfiles.set(name, profile);
  }

  private readTunnelGroup(node: SyntaxNode, name: string, rest: string) {
    let group = this.tunnelGroups.get(name);
    if (!group) {
      group = { lines: [] };
      this.tunnelGroups.set(name, group);
    }
    group.lines.push(node.line);
    let m: RegExpExecArray | null;
    if ((m = /^type\s+(\S+)$/.exec(rest))) group.type = m[1]!;
    for (const child of node.children) {
      if ((m = /^default-group-policy\s+(\S+)$/.exec(child.text))) group.groupPolicy = m[1]!;
    }
    this.ctx.understoodAll(node);
  }

  /** Crypto maps and VTIs become IPsec tunnels, as FortiOS has them. */
  private finishVpn() {
    const ikev2 = this.ikev2Policies;
    const ikev1 = this.ikev1Policies;
    const phase1 = (v2: boolean) => {
      const list = v2 ? ikev2 : ikev1;
      return {
        proposals: [...new Set(list.flatMap((p) => p.proposals))],
        dhgrp: [...new Set(list.flatMap((p) => p.dh))],
        ...(list[0]?.lifetime ? { keylife: list[0].lifetime } : {}),
        src: list.map((p) => p.src),
      };
    };
    const selectors = (aclName?: string): { src?: string; dst?: string }[] => {
      const acl = aclName ? this.acls.get(aclName) : undefined;
      if (!acl) return [{}];
      return acl.entries
        .filter((e) => !e.inactive && e.action === 'permit')
        .map((e) => ({ src: this.prefixOf(e.srcaddr), dst: this.prefixOf(e.dstaddr) }));
    };
    for (const entry of this.cryptoMaps.values()) {
      const bound = this.cryptoMapInterfaces.find((b) => b.map === entry.map);
      const v2 = !entry.ikev1;
      const p1 = phase1(v2);
      const p2proposals = v2
        ? entry.ikev2Proposals.flatMap((n) => this.ipsecProposals.get(n)?.proposals ?? [])
        : entry.ikev1TransformSets.flatMap((n) => this.transformSets.get(n)?.proposals ?? []);
      const name = `${entry.map} ${entry.seq}`;
      const peer = entry.peers[0];
      const group = peer ? this.tunnelGroups.get(peer) : undefined;
      const phase2: IpsecPhase2[] = selectors(entry.acl).map((s, i) => ({
        name: `${name}${i > 0 ? ` #${i + 1}` : ''}`,
        proposals: p2proposals,
        dhgrp: entry.pfs ? [entry.pfs] : [],
        pfs: entry.pfs !== undefined,
        ...(s.src ? { srcSubnet: s.src } : {}),
        ...(s.dst ? { dstSubnet: s.dst } : {}),
        autoNegotiate: false,
        ...(entry.lifetime ? { keylifeSeconds: entry.lifetime } : {}),
        src: entry.lines.map((l) => [l, l] as const),
      }));
      const tunnel: IpsecTunnel = {
        name,
        ...(bound ? { interface: this.interfaceOf(bound.nameif) } : {}),
        type: peer ? 'static' : 'dynamic',
        ...(peer && isIpv4(peer) ? { remoteGw: peer } : {}),
        ikeVersion: v2 ? 2 : 1,
        proposals: p1.proposals,
        dhgrp: p1.dhgrp,
        netDevice: false,
        addRoute: false,
        authMethod: 'psk',
        ...(p1.keylife ? { keylife: p1.keylife } : {}),
        phase2,
        src: [
          ...entry.lines.map((l) => [l, l] as const),
          ...(bound ? [[bound.line, bound.line] as const] : []),
          ...(group ? group.lines.map((l) => [l, l] as const) : []),
        ],
      };
      this.context.ipsec.push(tunnel);
      this.features.add('ipsec');
    }
    for (const vti of this.vtis) {
      if (!vti.destination) continue;
      const profile = vti.profile ? this.ipsecProfiles.get(vti.profile) : undefined;
      const v2 = (profile?.ikev2.length ?? 0) > 0 || !profile?.ikev1.length;
      const p1 = phase1(v2);
      const p2proposals = v2
        ? (profile?.ikev2 ?? []).flatMap((n) => this.ipsecProposals.get(n)?.proposals ?? [])
        : (profile?.ikev1 ?? []).flatMap((n) => this.transformSets.get(n)?.proposals ?? []);
      const group = this.tunnelGroups.get(vti.destination);
      this.context.ipsec.push({
        name: vti.name,
        interface: vti.source ? this.interfaceOf(vti.source) : vti.name,
        type: 'static',
        ...(isIpv4(vti.destination) ? { remoteGw: vti.destination } : {}),
        ikeVersion: v2 ? 2 : 1,
        proposals: p1.proposals,
        dhgrp: p1.dhgrp,
        netDevice: true,
        addRoute: false,
        authMethod: 'psk',
        phase2: [
          {
            name: vti.name,
            proposals: p2proposals,
            dhgrp: profile?.pfs ? [profile.pfs] : [],
            pfs: profile?.pfs !== undefined,
            srcSubnet: '0.0.0.0/0',
            dstSubnet: '0.0.0.0/0',
            autoNegotiate: true,
            src: nodeSrc(vti.node),
          },
        ],
        src: [...nodeSrc(vti.node), ...(group ? group.lines.map((l) => [l, l] as const) : [])],
      });
      this.features.add('ipsec');
    }
  }

  /** "10.24.10.0/24" for a selector made of one address with a network. */
  private prefixOf(names: string[]): string | undefined {
    if (names.length !== 1) return undefined;
    const a = this.context.addresses.find((x) => x.name === names[0]);
    if (a?.subnet) return `${a.subnet.ip}/${a.subnet.prefix}`;
    const g = this.context.addressGroups.find((x) => x.name === names[0]);
    if (g && g.members.length === 1) return this.prefixOf(g.members);
    return undefined;
  }
}

function portText(p: { low: number; high: number }): string {
  if (p.low === p.high) return `eq ${p.low}`;
  if (p.high === 65535) return `gt ${p.low - 1}`;
  if (p.low === 1) return `lt ${p.high + 1}`;
  return `range ${p.low} ${p.high}`;
}

/** The TCP and UDP ports of a port group, for an entry of another protocol. */
function portsFor(
  protocol: string,
  ports: { low: number; high: number }[],
  src?: { low: number; high: number },
): Pick<ServiceObject, 'tcp' | 'udp'> {
  const list = ports.map((p) => ({
    dst: { low: p.low, high: p.high },
    ...(src ? { src: { low: src.low, high: src.high } } : {}),
  }));
  return {
    tcp: protocol === 'tcp' || protocol === 'tcp-udp' ? list : [],
    udp: protocol === 'udp' || protocol === 'tcp-udp' ? list : [],
  };
}

function commandKey(text: string): string {
  const words = text.trim().split(/\s+/);
  const first = words[0] ?? '';
  if (['no', 'crypto', 'object', 'object-group', 'snmp-server', 'router', 'ip'].includes(first)) {
    return words.slice(0, 2).join(' ');
  }
  return first;
}
