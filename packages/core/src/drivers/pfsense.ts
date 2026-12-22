// pfSense and OPNsense driver (#60): the config.xml of a backup. The two share the legacy
// sections (interfaces, VLANs, LAGGs, gateways, static routes, aliases, filter rules, NAT,
// IPsec phase 1 and 2); OPNsense moves some of them to its own models under <OPNsense>
// (aliases, gateways, automation filter rules, IPsec connections), read here as well.
//
// The rules follow pf: the rules of the interface a flow comes in from, the floating ones and
// those of the interface groups first; what comes in passes out. Port forwards and 1:1 change
// the destination before the rules, which see the translated one; the outbound NAT changes the
// source on the interface the flow goes out of. The names of the elements follow the code of
// pfSense and OPNsense: to be checked against real backups.

import { isIpv4, networkOf, parsePrefix } from '../model/ip';
import {
  emptyContext,
  type AddressGroup,
  type AddressObject,
  type DeviceModel,
  type FeatureCode,
  type FirewallPolicy,
  type Interface,
  type InterfaceKind,
  type IpsecPhase2,
  type IpsecTunnel,
  type LineRange,
  type LogicalContext,
  type ModelWarning,
  type NatRule,
  type NatSide,
  type PolicyRoute,
  type ServiceObject,
  type ServicePorts,
  type Src,
  type StaticRoute,
} from '../model/types';
import type { DriverInput } from './cisco';
import { DriverContext, type SymbolKind } from './context';
import { child, childrenOf, parseXml, textOf, XmlError, type XmlElement } from './xml';

export interface PfsenseInput extends DriverInput {
  /** The id of the file: the elements point to their characters in it. */
  file?: string;
}

/** Reads the config.xml of a pfSense or an OPNsense into the neutral model. */
export function buildPfsenseModel(input: PfsenseInput): DeviceModel {
  return new PfsenseReader(input).read();
}

/** Sections that are settings of the system or of services, not of the network: not shown. */
const IGNORED = new Set([
  'version',
  'lastchange',
  'theme',
  'revision',
  'sysctl',
  'cron',
  'rrd',
  'widgets',
  'diag',
  'notifications',
  'syslog',
  'ntpd',
  'dhcpd',
  'dhcpdv6',
  'dhcpd6',
  'dhcrelay',
  'dhcrelay6',
  'unbound',
  'dnsmasq',
  'dnsupdates',
  'dyndnses',
  'nat_reflection',
  'load_balancer',
  'wol',
  'shaper',
  'dnshaper',
  'captiveportal',
  'ppps',
  'proxyarp',
  'wizardtemp',
  'hasync',
  'cert',
  'ca',
  'crl',
  'installedpackages',
  'gateway_groups',
  'ovpnserver',
  'hostname',
  'trigger_initial_wizard',
  'OPNsense',
  'Firewall',
]);

/** The models of OPNsense that are settings of services, under <OPNsense>. */
const OPNSENSE_IGNORED = new Set([
  'captiveportal',
  'cron',
  'Netflow',
  'IDS',
  'proxy',
  'Syslog',
  'TrafficShaper',
  'unboundplus',
  'Kea',
  'monit',
  'Interfaces',
  'trust',
  'DHCRelay',
  'Hostdiscovery',
  'Gateways',
  'IPsec',
  'Swanctl',
]);

const IP_PROTOCOLS: Record<string, number> = {
  icmp: 1,
  igmp: 2,
  tcp: 6,
  udp: 17,
  ipv6: 41,
  gre: 47,
  esp: 50,
  ah: 51,
  ospf: 89,
  pim: 103,
  carp: 112,
  sctp: 132,
  pfsync: 240,
};

/** ICMP types as pfSense names them in a rule. */
const ICMP_TYPES: Record<string, number> = {
  echorep: 0,
  unreach: 3,
  squench: 4,
  redir: 5,
  echoreq: 8,
  timex: 11,
};

/** The networks pfSense blocks on an interface with "Block private networks". */
const PRIVATE_NETWORKS = ['10.0.0.0/8', '127.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'];

/** A source or a destination of a rule. */
interface Side {
  names: string[];
  negate: boolean;
  port?: string;
}

/** An assigned interface: wan, lan, optN. */
interface Assignment {
  key: string;
  /** The name shown and used by the rules: the description, or the key in capitals. */
  name: string;
  port: string;
  element: XmlElement;
  gateway?: string;
  ipv4: Interface['ipv4'];
}

interface Gateway {
  name: string;
  ip?: string;
  /** The assigned interface it is on (its key). */
  key?: string;
  isDefault: boolean;
  element: XmlElement;
}

class PfsenseReader {
  private readonly ctx: DriverContext;
  private readonly context: LogicalContext = emptyContext('root');
  private readonly text: string;
  private readonly starts: number[] = [0];
  private readonly features = new Set<FeatureCode>();
  private readonly warnings: ModelWarning[] = [];
  private readonly interfaces = new Map<string, Interface>();
  private readonly assignments = new Map<string, Assignment>();
  private readonly groups = new Map<string, string[]>();
  private readonly gateways = new Map<string, Gateway>();
  /** Gateway groups (#71): their gateways by tier, 1 first. */
  private readonly gatewayGroups = new Map<string, { gateway: Gateway; tier: number }[]>();
  /** The ports of the port aliases, flattened at their first use. */
  private readonly portAliases = new Map<string, string[]>();
  private readonly portsCache = new Map<string, { low: number; high: number }[] | null>();
  /** The section of each line, for the coverage. */
  private readonly sectionOfLine = new Map<number, string>();
  private readonly opnsense: boolean;

  constructor(private readonly input: PfsenseInput) {
    this.ctx = new DriverContext(input.lines);
    this.text = input.lines.join('\n');
    for (let k = this.text.indexOf('\n'); k >= 0; k = this.text.indexOf('\n', k + 1))
      this.starts.push(k + 1);
    this.opnsense = input.os === 'opnsense';
  }

  read(): DeviceModel {
    let root: XmlElement | null = null;
    try {
      root = parseXml(this.text);
    } catch (e) {
      if (!(e instanceof XmlError)) throw e;
    }
    const sections = root?.children ?? [];
    if (root) {
      this.ctx.understood(this.lineOf(root.from));
      this.ctx.understood(this.lineOf(root.to - 1));
      for (let l = 1; l < this.lineOf(root.from); l++) this.ctx.ignored(l);
    }
    const mvc = child(root ?? undefined, 'OPNsense');
    for (const e of sections) this.mark(e, e.name);
    for (const e of mvc?.children ?? []) this.mark(e, `OPNsense/${e.name}`);
    const section = (name: string) => child(root ?? undefined, name);
    const model = (name: string) => child(mvc, name);

    // Settings of the system and of the services, and the sections left empty.
    for (const e of sections)
      if (IGNORED.has(e.name) || (e.children.length === 0 && e.text === '')) this.ignored(e);
    for (const e of mvc?.children ?? []) if (OPNSENSE_IGNORED.has(e.name)) this.ignored(e);
    if (mvc) {
      this.ctx.understood(this.lineOf(mvc.from));
      this.ctx.understood(this.lineOf(mvc.to - 1));
    }

    const system = section('system');
    if (system) this.ignored(system);
    const host = child(system, 'hostname');
    const domain = child(system, 'domain');
    for (const e of [host, domain]) if (e) this.understood(e);
    const hostname = host?.text || this.input.hostname;
    let location: DeviceModel['location'];
    const snmp = section('snmpd');
    if (snmp) {
      this.ignored(snmp);
      const where = child(snmp, 'syslocation');
      if (where?.text) {
        location = { text: where.text, src: this.src(where) };
        this.understood(where);
      }
    }

    this.readInterfaces(section);
    this.readGroups(section('ifgroups'));
    this.readGateways(section('gateways'), model('Gateways'));
    this.readRoutes(section('staticroutes'));
    this.readAliases(section('aliases'), child(model('Firewall'), 'Alias'));
    this.readIpsec(section('ipsec'));
    this.readSwanctl(model('Swanctl'));
    this.readRules(section('filter'), child(model('Firewall'), 'Filter'), system);
    this.readNat(section('nat'));

    const c = this.context;
    c.outboundDefault = 'accept';
    c.policyIdentity = 'uuid';
    if (c.routing.statics.length > 0) this.features.add('static-routes');
    if (c.natRules && c.natRules.length > 0) this.features.add('nat');
    if (c.ipsec.length > 0) this.features.add('ipsec');
    if (c.routing.policyRoutes.length > 0) this.features.add('pbr');
    const interfaces = [...this.interfaces.values()];
    if (interfaces.some((i) => i.kind === 'lag')) this.features.add('lag');
    const management = this.management();
    return {
      vendor: this.opnsense ? 'deciso' : 'netgate',
      os: this.opnsense ? 'opnsense' : 'pfsense',
      ...(this.input.version ? { version: this.input.version } : {}),
      ...(this.input.model ? { model: this.input.model } : {}),
      ...(hostname ? { hostname } : {}),
      stack: [],
      interfaces,
      vlans: [],
      contexts: [c],
      ...(management ? { management } : {}),
      ...(location ? { location } : {}),
      features: [...this.features].sort(),
      references: this.ctx.references(),
      coverage: this.ctx.coverage((line) => this.sectionOfLine.get(line) ?? 'other'),
      warnings: this.warnings,
    };
  }

  // ---- positions ----

  private mark(e: XmlElement, name: string) {
    const [first, last] = this.lines(e);
    for (let l = first; l <= last; l++) this.sectionOfLine.set(l, name);
  }

  private lineOf(offset: number): number {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  private lines(e: XmlElement): [number, number] {
    return [this.lineOf(e.from), this.lineOf(Math.max(e.from, e.to - 1))];
  }

  private src(e: XmlElement): Src {
    const [first, last] = this.lines(e);
    const range: LineRange = this.input.file
      ? [first, last, { file: this.input.file, from: e.from, to: e.to }]
      : [first, last];
    return [range];
  }

  private understood(e: XmlElement) {
    const [first, last] = this.lines(e);
    for (let l = first; l <= last; l++) this.ctx.understood(l);
  }

  private ignored(e: XmlElement) {
    const [first, last] = this.lines(e);
    for (let l = first; l <= last; l++) this.ctx.ignored(l);
  }

  private define(kind: SymbolKind, e: XmlElement, name: string) {
    this.ctx.define(kind, name, this.lineOf(e.from));
  }

  /** A name written as the text of an element (or a word of it), that points to its definition. */
  private ref(e: XmlElement | undefined, kind: SymbolKind | SymbolKind[], word?: string) {
    const name = word ?? e?.text;
    if (!e || !name) return;
    const open = this.text.indexOf('>', e.from) + 1;
    const re = new RegExp(`(^|[\\s,>])(${escape(name)})(?=$|[\\s,<])`, 'g');
    re.lastIndex = Math.max(0, open - 1);
    const m = re.exec(this.text);
    if (!m || m.index >= e.to) return;
    const at = m.index + m[1]!.length;
    const line = this.lineOf(at);
    const column = at - this.starts[line - 1]!;
    this.ctx.refAt(line, column, column + name.length, kind, name);
  }

  // ---- interfaces ----

  private port(name: string, kind?: InterfaceKind): Interface {
    let iface = this.interfaces.get(name);
    if (!iface) {
      iface = { name, kind: kind ?? kindOf(name), shutdown: false, ipv4: [], src: [] };
      this.interfaces.set(name, iface);
    }
    return iface;
  }

  /** The name of an assigned interface, an interface group or a special one, as the rules use it. */
  private ifName(key: string): string {
    const a = this.assignments.get(key);
    if (a) return a.name;
    if (key === 'enc0') return 'IPsec';
    if (key === 'openvpn') return 'OpenVPN';
    if (key === 'wireguard' || key === 'wg') return 'WireGuard';
    return key;
  }

  /** The ports of an assigned interface or of a group. */
  private portsOf(key: string): string[] {
    const a = this.assignments.get(key);
    if (a) return [a.port];
    return (this.groups.get(key) ?? []).flatMap((k) => this.portsOf(k));
  }

  private readInterfaces(section: (name: string) => XmlElement | undefined) {
    const assigned = section('interfaces');
    if (assigned) this.understood(assigned);
    // VLANs, LAGGs and bridges first: the assignments use them as ports.
    const vlans = section('vlans');
    if (vlans) this.understood(vlans);
    for (const e of childrenOf(vlans, 'vlan')) {
      const parent = textOf(e, 'if');
      const tag = Number(textOf(e, 'tag'));
      const name = textOf(e, 'vlanif') ?? (parent && tag ? `${parent}.${tag}` : undefined);
      if (!name) continue;
      if (parent) this.port(parent);
      const iface = this.port(name, 'subinterface');
      iface.parent = parent;
      if (Number.isInteger(tag)) iface.vlanId = tag;
      const description = textOf(e, 'descr');
      if (description) iface.description = description;
      iface.src = this.src(e);
      this.define('interface', e, name);
      this.ref(child(e, 'if'), 'interface');
    }
    const laggs = section('laggs');
    if (laggs) this.understood(laggs);
    for (const e of childrenOf(laggs, 'lagg')) {
      const name = textOf(e, 'laggif');
      if (!name) continue;
      const members = (textOf(e, 'members') ?? '').split(/[,\s]+/).filter((m) => m !== '');
      const proto = textOf(e, 'proto');
      const iface = this.port(name, 'lag');
      iface.members = members;
      iface.src = this.src(e);
      const description = textOf(e, 'descr');
      if (description) iface.description = description;
      this.define('interface', e, name);
      for (const m of members) {
        const port = this.port(m);
        port.lag = { group: name, ...(proto ? { mode: proto } : {}) };
        this.ref(child(e, 'members'), 'interface', m);
      }
    }
    const bridges = section('bridges');
    if (bridges) this.understood(bridges);

    for (const e of assigned?.children ?? []) {
      const key = e.name;
      const portName = textOf(e, 'if');
      if (!portName) continue;
      const name = textOf(e, 'descr') ?? key.toUpperCase();
      const iface = this.port(portName);
      iface.nameif = name;
      if (!iface.description) iface.description = name;
      iface.shutdown = !flag(e, 'enable');
      const ip = textOf(e, 'ipaddr');
      const bits = Number(textOf(e, 'subnet'));
      if (ip && isIpv4(ip) && Number.isInteger(bits)) iface.ipv4.push({ ip, prefix: bits });
      else if (ip === 'dhcp') iface.dhcpClient = true;
      else if (ip) iface.addressingMode = ip;
      const mtu = Number(textOf(e, 'mtu'));
      if (Number.isInteger(mtu) && mtu > 0) iface.mtu = mtu;
      iface.src = [...this.src(e), ...iface.src];
      this.ref(child(e, 'if'), 'interface');
      this.define('zone', e, key);
      const gateway = textOf(e, 'gateway');
      this.assignments.set(key, {
        key,
        name,
        port: portName,
        element: e,
        ...(gateway ? { gateway } : {}),
        ipv4: iface.ipv4,
      });
      this.context.zones.push({ name, interfaces: [portName], src: this.src(e) });
    }
    for (const e of childrenOf(bridges, 'bridged')) {
      const name = textOf(e, 'bridgeif');
      if (!name) continue;
      const members = (textOf(e, 'members') ?? '').split(/[,\s]+/).filter((m) => m !== '');
      const iface = this.port(name, 'virtual');
      iface.members = members.map((k) => this.assignments.get(k)?.port ?? k);
      iface.src = [...iface.src, ...this.src(e)];
    }
    // Virtual IPs: an alias or a CARP address is an address of the interface.
    const vips = section('virtualip');
    if (vips) this.understood(vips);
    for (const e of childrenOf(vips, 'vip')) {
      const mode = textOf(e, 'mode');
      const key = textOf(e, 'interface');
      const ip = textOf(e, 'subnet');
      const bits = Number(textOf(e, 'subnet_bits'));
      const a = key ? this.assignments.get(key) : undefined;
      this.ref(child(e, 'interface'), 'zone');
      if (!a || !ip || !isIpv4(ip) || !Number.isInteger(bits)) continue;
      if (mode !== 'ipalias' && mode !== 'carp' && mode !== 'proxyarp' && mode !== 'other')
        continue;
      if (mode === 'carp') this.features.add('ha');
      const iface = this.interfaces.get(a.port)!;
      iface.ipv4.push({ ip, prefix: bits, secondary: true });
      iface.src = [...iface.src, ...this.src(e)];
    }
  }

  private readGroups(section: XmlElement | undefined) {
    if (section) this.understood(section);
    for (const e of childrenOf(section, 'ifgroupentry')) {
      const name = textOf(e, 'ifname');
      if (!name) continue;
      const members = (textOf(e, 'members') ?? '').split(/[\s,]+/).filter((m) => m !== '');
      this.groups.set(name, members);
      this.define('zone', e, name);
      for (const m of members) this.ref(child(e, 'members'), 'zone', m);
      this.context.zones.push({
        name,
        interfaces: members.flatMap((m) => this.portsOf(m)),
        src: this.src(e),
      });
    }
  }

  /** The address the device is managed at: the LAN, or the first interface with an address. */
  private management() {
    const lan = this.assignments.get('lan');
    const a = lan?.ipv4[0] ? lan : [...this.assignments.values()].find((x) => x.ipv4[0]);
    return a ? { ip: a.ipv4[0]!.ip, interface: a.port } : undefined;
  }

  // ---- routing ----

  private readGateways(legacy: XmlElement | undefined, mvc: XmlElement | undefined) {
    if (legacy) this.understood(legacy);
    if (mvc) this.understood(mvc);
    const defaultName = textOf(legacy, 'defaultgw4');
    for (const e of [...childrenOf(legacy, 'gateway_item'), ...childrenOf(mvc, 'gateway_item')]) {
      const name = textOf(e, 'name');
      if (!name || textOf(e, 'ipprotocol') === 'inet6') continue;
      if (flag(e, 'disabled')) continue;
      const ip = textOf(e, 'gateway');
      const key = textOf(e, 'interface');
      this.define('address', e, name);
      this.ref(child(e, 'interface'), 'zone');
      this.gateways.set(name, {
        name,
        ...(ip && isIpv4(ip) ? { ip } : {}),
        ...(key ? { key } : {}),
        isDefault: name === defaultName || flag(e, 'defaultgw'),
        element: e,
      });
    }
    // Gateway groups: "NAME|tier|address" items (#71).
    for (const g of [...childrenOf(legacy, 'gateway_group'), ...childrenOf(mvc, 'gateway_group')]) {
      const name = textOf(g, 'name');
      if (!name) continue;
      this.define('address', g, name);
      const members: { gateway: Gateway; tier: number }[] = [];
      for (const item of childrenOf(g, 'item')) {
        const [gw, tier] = (item.text ?? '').split('|');
        const gateway = gw ? this.gateways.get(gw) : undefined;
        if (gateway?.ip) members.push({ gateway, tier: Number(tier) || 1 });
      }
      members.sort((a, b) => a.tier - b.tier);
      if (members.length) this.gatewayGroups.set(name, members);
    }
    // Without a default chosen, pfSense uses the first gateway of an interface that has one.
    let chosen = [...this.gateways.values()].find((g) => g.isDefault);
    if (!chosen) {
      const wan = [...this.assignments.values()].find((a) => a.gateway);
      chosen = wan?.gateway ? this.gateways.get(wan.gateway) : undefined;
    }
    if (chosen) {
      const port = chosen.key ? this.assignments.get(chosen.key)?.port : undefined;
      this.context.routing.statics.push({
        dst: { ip: '0.0.0.0', prefix: 0 },
        ...(chosen.ip ? { gateway: chosen.ip } : {}),
        ...(port ? { device: port } : {}),
        name: chosen.name,
        enabled: true,
        kind: 'route',
        src: this.src(chosen.element),
      });
    }
  }

  private readRoutes(section: XmlElement | undefined) {
    if (section) this.understood(section);
    for (const e of childrenOf(section, 'route')) {
      const prefix = parsePrefix(textOf(e, 'network') ?? '');
      if (!prefix) continue;
      const name = textOf(e, 'gateway');
      const gateway = name ? this.gateways.get(name) : undefined;
      this.ref(child(e, 'gateway'), 'address');
      const port = gateway?.key ? this.assignments.get(gateway.key)?.port : undefined;
      const description = textOf(e, 'descr');
      const route: StaticRoute = {
        dst: prefix,
        ...(gateway?.ip ? { gateway: gateway.ip } : {}),
        ...(port ? { device: port } : {}),
        ...(name ? { name } : {}),
        ...(name === 'Null4' ? { blackhole: true } : {}),
        enabled: !flag(e, 'disabled'),
        kind: 'route',
        src: this.src(e),
      };
      if (description) route.name = `${name ?? ''} ${description}`.trim();
      this.context.routing.statics.push(route);
    }
  }

  // ---- aliases ----

  private readAliases(legacy: XmlElement | undefined, mvc: XmlElement | undefined) {
    if (legacy) this.understood(legacy);
    if (mvc) this.understood(mvc);
    type Raw = { e: XmlElement; name: string; type: string; entries: string[]; list?: XmlElement };
    const raws: Raw[] = [];
    for (const e of childrenOf(legacy, 'alias')) {
      const name = textOf(e, 'name');
      if (!name) continue;
      const list = child(e, 'address');
      raws.push({
        e,
        name,
        type: textOf(e, 'type') ?? 'host',
        entries: (list?.text ?? '').split(/\s+/).filter((x) => x !== ''),
        ...(list ? { list } : {}),
      });
    }
    for (const e of childrenOf(child(mvc, 'aliases'), 'alias')) {
      const name = textOf(e, 'name');
      if (!name || !flag(e, 'enabled', true)) continue;
      const list = child(e, 'content');
      raws.push({
        e,
        name,
        type: textOf(e, 'type') ?? 'host',
        entries: (list?.text ?? '').split(/[\s,]+/).filter((x) => x !== ''),
        ...(list ? { list } : {}),
      });
    }
    const c = this.context;
    c.addresses.push({
      name: 'any',
      type: 'subnet',
      subnet: { ip: '0.0.0.0', prefix: 0 },
      inline: true,
      src: [],
    });
    for (const r of raws) {
      this.define(r.type === 'port' ? 'service' : 'address', r.e, r.name);
      const comment = textOf(r.e, 'descr') ?? textOf(r.e, 'description');
      const base = { name: r.name, src: this.src(r.e), ...(comment ? { comment } : {}) };
      const names = new Set(raws.map((x) => x.name));
      for (const x of r.entries) if (names.has(x)) this.ref(r.list, ['address', 'service'], x);
      if (r.type === 'port') {
        this.portAliases.set(r.name, r.entries);
        continue;
      }
      if (r.type !== 'host' && r.type !== 'network' && r.type !== 'networkgroup') {
        // URL tables, GeoIP, MAC, ASN, dynamic: what they hold is not in the file.
        c.addresses.push({ ...base, type: 'dynamic' });
        continue;
      }
      const members = r.entries.map((x) => (names.has(x) ? x : this.inlineEntry(x)));
      const only = members.length === 1 ? this.objectOf(r.entries[0]!) : undefined;
      if (only && !names.has(r.entries[0]!)) c.addresses.push({ ...only, ...base });
      else c.addressGroups.push({ ...base, members, exclude: [] } satisfies AddressGroup);
    }
    // The port aliases become services of TCP and UDP: the rule says the protocol.
    for (const r of raws) {
      if (r.type !== 'port') continue;
      const ports = this.ports(r.name) ?? [];
      const comment = textOf(r.e, 'descr') ?? textOf(r.e, 'description');
      const list: ServicePorts[] = ports.map((p) => ({ dst: p }));
      c.services.push({
        name: r.name,
        protocol: 'TCP/UDP/SCTP',
        tcp: list,
        udp: list,
        sctp: [],
        ...(comment ? { comment } : {}),
        src: this.src(r.e),
      });
    }
  }

  /** The object an entry of an alias or a rule is: a host, a network, a range or a name. */
  private objectOf(text: string): Omit<AddressObject, 'name' | 'src'> | undefined {
    const range = /^(\d+\.\d+\.\d+\.\d+)-(\d+\.\d+\.\d+\.\d+)$/.exec(text);
    if (range) return { type: 'iprange', range: { start: range[1]!, end: range[2]! } };
    if (isIpv4(text)) return { type: 'subnet', subnet: { ip: text, prefix: 32 } };
    const prefix = parsePrefix(text);
    if (prefix && text.includes('/')) return { type: 'subnet', subnet: prefix };
    if (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(text)) return { type: 'fqdn', fqdn: text };
    return undefined;
  }

  /** An entry written in an alias or a rule: an object of its own, not in the lists. */
  private inlineEntry(text: string): string {
    if (this.context.addresses.some((a) => a.name === text)) return text;
    const o = this.objectOf(text) ?? { type: 'other' };
    this.context.addresses.push({ ...o, name: text, inline: true, src: [] });
    return text;
  }

  /** The port ranges of a port, a range or a port alias; null when they cannot be known. */
  private ports(text: string, seen = new Set<string>()): { low: number; high: number }[] | null {
    const cached = this.portsCache.get(text);
    if (cached !== undefined) return cached;
    if (text.includes(',')) {
      const parts = text.split(',').map((x) => this.ports(x.trim(), seen));
      return parts.some((x) => x === null) ? null : parts.flatMap((x) => x!);
    }
    const m = /^(\d+)(?:[-:](\d+))?$/.exec(text);
    if (m) return [{ low: Number(m[1]), high: Number(m[2] ?? m[1]) }];
    const entries = this.portAliases.get(text);
    if (!entries || seen.has(text)) return null;
    seen.add(text);
    const out: { low: number; high: number }[] = [];
    for (const x of entries) {
      const p = this.ports(x, seen);
      if (!p) return null;
      out.push(...p);
    }
    this.portsCache.set(text, out);
    return out;
  }

  // ---- addresses of the rules ----

  /** "lan" is the network of an interface, "lanip" its address, "(self)" the firewall. */
  private network(key: string): string {
    const c = this.context;
    const add = (name: string, o: Omit<AddressObject, 'name' | 'src'>) => {
      if (
        !c.addresses.some((a) => a.name === name) &&
        !c.addressGroups.some((g) => g.name === name)
      )
        c.addresses.push({ ...o, name, inline: true, src: [] });
      return name;
    };
    if (key === 'any') return 'any';
    if (key === '(self)') {
      const name = 'This Firewall';
      if (!c.addressGroups.some((g) => g.name === name)) {
        const members = [...this.interfaces.values()].flatMap((i) =>
          i.ipv4.map((a) => this.inlineEntry(a.ip)),
        );
        c.addressGroups.push({ name, members, exclude: [], builtin: true, src: [] });
      }
      return name;
    }
    const net = this.assignments.get(key);
    if (net) {
      const a = net.ipv4.find((x) => !x.secondary);
      return add(
        `${net.name} net`,
        a
          ? { type: 'subnet', subnet: { ip: networkText(a.ip, a.prefix), prefix: a.prefix } }
          : { type: 'other' },
      );
    }
    const ipKey = /^(.+)ip$/.exec(key)?.[1];
    const own = ipKey ? this.assignments.get(ipKey) : undefined;
    if (own) {
      const a = own.ipv4.find((x) => !x.secondary);
      return add(
        `${own.name} address`,
        a ? { type: 'subnet', subnet: { ip: a.ip, prefix: 32 } } : { type: 'other' },
      );
    }
    if (key === 'enc0' || key === 'openvpn' || key === 'wireguard')
      return add(`${this.ifName(key)} net`, { type: 'other' });
    return this.inlineEntry(key);
  }

  /** A source or a destination of a legacy rule: <any/>, <network>, <address>, <not/>, <port>. */
  private side(e: XmlElement | undefined): Side {
    if (!e) return { names: ['any'], negate: false };
    const negate = flag(e, 'not');
    const port = textOf(e, 'port');
    if (port) this.ref(child(e, 'port'), 'service');
    const network = child(e, 'network');
    const address = child(e, 'address');
    let names: string[] = ['any'];
    if (network?.text) names = [this.network(network.text)];
    else if (address?.text) {
      this.ref(address, ['address', 'zone']);
      names = [this.addressName(address.text)];
    }
    return { names, negate, ...(port ? { port } : {}) };
  }

  /** An address written in a rule: an alias, or an address, a network or a range of its own. */
  private addressName(text: string): string {
    const c = this.context;
    if (c.addresses.some((a) => a.name === text) || c.addressGroups.some((g) => g.name === text))
      return text;
    return this.inlineEntry(text);
  }

  /** A rule of the OPNsense automation model: "lan", "lanip", aliases and networks, comma separated. */
  private mvcSide(e: XmlElement, prefix: 'source' | 'destination'): Side {
    const net = child(e, `${prefix}_net`);
    const values = (net?.text ?? 'any')
      .split(',')
      .map((x) => x.trim())
      .filter((x) => x !== '');
    const names = values.map((v) => {
      if (this.assignments.has(v) || /ip$/.test(v) || v === '(self)' || v === 'any')
        return this.network(v);
      this.ref(net, 'address', v);
      return this.addressName(v);
    });
    const port = textOf(e, `${prefix}_port`);
    if (port) this.ref(child(e, `${prefix}_port`), 'service');
    return {
      names: names.length > 0 ? names : ['any'],
      negate: flag(e, `${prefix}_not`),
      ...(port ? { port } : {}),
    };
  }

  /** The service of a rule: its protocol and ports, an object of its own. */
  private service(protocol: string | undefined, dst?: string, srcPort?: string, icmp?: string) {
    const proto = (protocol ?? 'any').toLowerCase();
    const c = this.context;
    if (proto === 'any' || proto === '') return this.inlineService('any', { protocol: 'ALL' });
    if (proto === 'icmp') {
      const type = icmp ? ICMP_TYPES[icmp] : undefined;
      const name = icmp && type !== undefined ? `icmp/${icmp}` : 'icmp';
      return this.inlineService(name, {
        protocol: 'ICMP',
        ...(type !== undefined ? { icmpType: type } : {}),
      });
    }
    const tcp = proto === 'tcp' || proto === 'tcp/udp';
    const udp = proto === 'udp' || proto === 'tcp/udp';
    if (!tcp && !udp) {
      const number = IP_PROTOCOLS[proto];
      return this.inlineService(proto, {
        protocol: 'IP',
        ...(number !== undefined ? { protocolNumber: number } : {}),
      });
    }
    const name = `${proto}${dst ? `/${dst}` : ''}${srcPort ? ` from ${srcPort}` : ''}`;
    if (c.services.some((s) => s.name === name)) return name;
    const dstPorts = dst ? this.ports(dst) : [{ low: 1, high: 65535 }];
    const srcPorts = srcPort ? this.ports(srcPort) : null;
    // A port alias that is not in the file: the rule cannot be judged on it.
    if (!dstPorts || (srcPort && !srcPorts)) return name;
    const list: ServicePorts[] = [];
    for (const d of dstPorts)
      for (const s of srcPorts ?? [undefined]) list.push({ dst: d, ...(s ? { src: s } : {}) });
    return this.inlineService(name, {
      protocol: 'TCP/UDP/SCTP',
      tcp: tcp ? list : [],
      udp: udp ? list : [],
    });
  }

  private inlineService(name: string, values: Partial<ServiceObject>): string {
    if (!this.context.services.some((s) => s.name === name))
      this.context.services.push({
        name,
        protocol: 'ALL',
        tcp: [],
        udp: [],
        sctp: [],
        ...values,
        inline: true,
        src: [],
      });
    return name;
  }

  // ---- IPsec ----

  private readIpsec(section: XmlElement | undefined) {
    if (!section) return;
    this.understood(section);
    const phase2 = childrenOf(section, 'phase2');
    for (const p1 of childrenOf(section, 'phase1')) {
      if (flag(p1, 'disabled')) continue;
      const ikeid = textOf(p1, 'ikeid') ?? '';
      const name = textOf(p1, 'descr') ?? `con${ikeid}`;
      const key = textOf(p1, 'interface');
      this.ref(child(p1, 'interface'), 'zone');
      const port = key ? (this.assignments.get(key)?.port ?? key) : undefined;
      const remote = textOf(p1, 'remote-gateway');
      const children = phase2.filter((p) => textOf(p, 'ikeid') === ikeid && !flag(p, 'disabled'));
      const vti = children.some((p) => textOf(p, 'mode') === 'vti');
      const p1Proposals = legacyPhase1(p1);
      const keylife = Number(textOf(p1, 'lifetime') ?? textOf(p1, 'rekey_time'));
      const auth = textOf(p1, 'authentication_method') ?? '';
      const phases: IpsecPhase2[] = children
        .filter((p) => textOf(p, 'mode') !== 'transport')
        .map((p, i) => {
          const pfs = textOf(p, 'pfsgroup');
          const life = Number(textOf(p, 'lifetime'));
          const local = this.phase2Id(child(p, 'localid'));
          const remoteId = this.phase2Id(child(p, 'remoteid'));
          return {
            name: textOf(p, 'descr') ?? `${name}${i > 0 ? ` #${i + 1}` : ''}`,
            proposals: legacyPhase2(p),
            dhgrp: pfs && pfs !== '0' && pfs !== 'off' ? [Number(pfs)] : [],
            pfs: !!pfs && pfs !== '0' && pfs !== 'off',
            ...(local ? { srcSubnet: local } : {}),
            ...(remoteId ? { dstSubnet: remoteId } : {}),
            autoNegotiate: textOf(p1, 'startaction') !== 'none',
            ...(Number.isInteger(life) && life > 0 ? { keylifeSeconds: life } : {}),
            src: this.src(p),
          };
        });
      const tunnel: IpsecTunnel = {
        name,
        ...(ikeid && name !== `con${ikeid}` ? { stateName: `con${ikeid}` } : {}),
        ...(port ? { interface: port } : {}),
        type: remote && isIpv4(remote) ? 'static' : 'dynamic',
        ...(remote && isIpv4(remote)
          ? { remoteGw: remote }
          : remote && remote !== '0.0.0.0'
            ? { remoteGwDdns: remote }
            : {}),
        ikeVersion: textOf(p1, 'iketype') === 'ikev2' ? 2 : 1,
        proposals: p1Proposals.proposals,
        dhgrp: p1Proposals.dhgrp,
        netDevice: false,
        addRoute: false,
        ...(/pre_shared_key|psk/i.test(auth)
          ? { authMethod: 'psk' }
          : auth
            ? { authMethod: 'signature' }
            : {}),
        ...(textOf(p1, 'mode') ? { mode: textOf(p1, 'mode')! } : {}),
        ...(Number.isInteger(keylife) && keylife > 0 ? { keylife } : {}),
        phase2: phases,
        src: [...this.src(p1), ...children.flatMap((p) => this.src(p))],
      };
      this.addTunnel(tunnel, vti ? this.vtiPort(ikeid) : undefined);
    }
  }

  /** The VTI of a phase 1: "ipsec1000" for the first child of phase 1 number 1. */
  private vtiPort(ikeid: string): string {
    const re = new RegExp(`^ipsec${ikeid}\\d{3}$`);
    return [...this.interfaces.keys()].find((n) => re.test(n)) ?? `ipsec${ikeid}000`;
  }

  /** A selector of phase 2: a network, an address, or the network of an interface. */
  private phase2Id(e: XmlElement | undefined): string | undefined {
    if (!e) return undefined;
    const type = textOf(e, 'type');
    const address = textOf(e, 'address');
    const bits = textOf(e, 'netbits');
    if (type === 'network' && address && bits) return `${address}/${bits}`;
    if (type === 'address' && address) return `${address}/32`;
    const a = type ? this.assignments.get(type) : undefined;
    const ip = a?.ipv4.find((x) => !x.secondary);
    if (a && ip) return `${networkText(ip.ip, ip.prefix)}/${ip.prefix}`;
    return undefined;
  }

  /**
   * A tunnel: a VTI is an interface of its own, the others carry their traffic in the IPsec
   * interface (enc0), where their rules are.
   */
  private addTunnel(tunnel: IpsecTunnel, vti: string | undefined) {
    if (vti) {
      tunnel.bindInterface = vti;
      this.port(vti, 'tunnel');
    } else {
      tunnel.zone = 'IPsec';
      let zone = this.context.zones.find((z) => z.name === 'IPsec');
      if (!zone) {
        zone = { name: 'IPsec', interfaces: [], src: [] };
        this.context.zones.push(zone);
      }
      zone.interfaces.push(tunnel.name);
    }
    this.context.ipsec.push(tunnel);
  }

  /** The IPsec connections of OPNsense (swanctl): connection, local and remote, children. */
  private readSwanctl(section: XmlElement | undefined) {
    if (!section) return;
    this.understood(section);
    const connections = childrenOf(child(section, 'Connections'), 'Connection');
    const locals = childrenOf(child(section, 'locals'), 'local');
    const children = childrenOf(child(section, 'children'), 'child');
    const vtis = childrenOf(child(section, 'VTIs'), 'VTI');
    for (const conn of connections) {
      if (!flag(conn, 'enabled', true)) continue;
      const uuid = conn.attributes['uuid'] ?? '';
      const name = textOf(conn, 'description') ?? `con-${uuid.slice(0, 8)}`;
      const remote = (textOf(conn, 'remote_addrs') ?? '').split(',')[0]?.trim();
      const localAddr = (textOf(conn, 'local_addrs') ?? '').split(',')[0]?.trim();
      const port =
        [...this.interfaces.values()].find((i) => i.ipv4.some((a) => a.ip === localAddr))?.name ??
        this.context.routing.statics.find((r) => r.dst.prefix === 0)?.device;
      const p1 = strongswanProposals(textOf(conn, 'proposals'));
      const local = locals.find((l) => textOf(l, 'connection') === uuid);
      const auth = textOf(local, 'auth') ?? '';
      const mine = children.filter(
        (x) => textOf(x, 'connection') === uuid && flag(x, 'enabled', true),
      );
      let vti: string | undefined;
      const phases: IpsecPhase2[] = [];
      for (const [i, x] of mine.entries()) {
        const p2 = strongswanProposals(textOf(x, 'esp_proposals'));
        const reqid = textOf(x, 'reqid');
        if (reqid && vtis.some((v) => textOf(v, 'reqid') === reqid)) vti = `ipsec${reqid}`;
        const localTs = (textOf(x, 'local_ts') ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const remoteTs = (textOf(x, 'remote_ts') ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const life = Number(textOf(x, 'rekey_time'));
        let n = 0;
        for (const l of localTs.length > 0 ? localTs : [undefined])
          for (const r of remoteTs.length > 0 ? remoteTs : [undefined]) {
            n++;
            phases.push({
              name: `${textOf(x, 'description') ?? name}${i > 0 || n > 1 ? ` #${phases.length + 1}` : ''}`,
              proposals: p2.proposals,
              dhgrp: p2.dhgrp,
              pfs: p2.dhgrp.length > 0,
              ...(l ? { srcSubnet: l } : {}),
              ...(r ? { dstSubnet: r } : {}),
              autoNegotiate: textOf(x, 'start_action') === 'start',
              ...(Number.isInteger(life) && life > 0 ? { keylifeSeconds: life } : {}),
              src: this.src(x),
            });
          }
      }
      const version = textOf(conn, 'version');
      const keylife = Number(textOf(conn, 'rekey_time'));
      const tunnel: IpsecTunnel = {
        name,
        ...(uuid ? { stateName: uuid } : {}),
        ...(port ? { interface: port } : {}),
        type: remote && isIpv4(remote) ? 'static' : 'dynamic',
        ...(remote && isIpv4(remote)
          ? { remoteGw: remote }
          : remote && remote !== '%any'
            ? { remoteGwDdns: remote }
            : {}),
        ikeVersion: version === '1' ? 1 : 2,
        proposals: p1.proposals,
        dhgrp: p1.dhgrp,
        netDevice: false,
        addRoute: false,
        ...(auth === 'psk' ? { authMethod: 'psk' } : auth ? { authMethod: 'signature' } : {}),
        ...(Number.isInteger(keylife) && keylife > 0 ? { keylife } : {}),
        phase2: phases,
        src: [
          ...this.src(conn),
          ...(local ? this.src(local) : []),
          ...mine.flatMap((x) => this.src(x)),
        ],
      };
      this.addTunnel(tunnel, vti);
    }
  }

  // ---- rules ----

  private readRules(
    legacy: XmlElement | undefined,
    mvc: XmlElement | undefined,
    system: XmlElement | undefined,
  ) {
    if (legacy) this.understood(legacy);
    type Raw = {
      e?: XmlElement;
      stage: number;
      ruleset: string;
      interfaces: string[];
      direction: 'in' | 'out' | 'any';
      quick: boolean;
      action: string;
      protocol?: string;
      icmp?: string;
      source: Side;
      destination: Side;
      log: boolean;
      enabled: boolean;
      description?: string;
      uuid?: string;
      gateway?: string;
    };
    const raws: Raw[] = [];
    // Automatic rules first: anti-lockout on the LAN, private and bogon networks on the WAN.
    const lan = this.assignments.get('lan') ?? [...this.assignments.values()][0];
    if (lan && !flag(child(system, 'webgui'), 'noantilockout')) {
      const https = textOf(child(system, 'webgui'), 'port') ?? '443';
      const ssh = textOf(child(system, 'ssh'), 'port') ?? '22';
      raws.push({
        stage: 0,
        ruleset: lan.name,
        interfaces: [lan.name],
        direction: 'in',
        quick: true,
        action: 'pass',
        protocol: 'tcp',
        source: { names: ['any'], negate: false },
        destination: {
          names: [this.network(`${lan.key}ip`)],
          negate: false,
          port: `${https},80,${ssh}`,
        },
        log: false,
        enabled: true,
        description: 'Anti-Lockout Rule',
        uuid: 'anti-lockout',
      });
    }
    for (const a of this.assignments.values()) {
      if (flag(a.element, 'blockpriv')) {
        const name = 'RFC1918 networks';
        if (!this.context.addressGroups.some((g) => g.name === name))
          this.context.addressGroups.push({
            name,
            members: PRIVATE_NETWORKS.map((n) => this.inlineEntry(n)),
            exclude: [],
            builtin: true,
            src: [],
          });
        raws.push({
          stage: 0,
          ruleset: a.name,
          interfaces: [a.name],
          direction: 'in',
          quick: true,
          action: 'block',
          source: { names: [name], negate: false },
          destination: { names: ['any'], negate: false },
          log: true,
          enabled: true,
          description: 'Block private networks',
          uuid: `blockpriv-${a.key}`,
        });
      }
      if (flag(a.element, 'blockbogons')) {
        const name = 'bogons';
        if (!this.context.addresses.some((x) => x.name === name))
          this.context.addresses.push({ name, type: 'dynamic', builtin: true, src: [] });
        raws.push({
          stage: 0,
          ruleset: a.name,
          interfaces: [a.name],
          direction: 'in',
          quick: true,
          action: 'block',
          source: { names: [name], negate: false },
          destination: { names: ['any'], negate: false },
          log: true,
          enabled: true,
          description: 'Block bogon networks',
          uuid: `blockbogons-${a.key}`,
        });
      }
    }
    // The automation rules of OPNsense, in their sequence.
    const mvcRules = childrenOf(child(mvc, 'rules'), 'rule');
    if (mvc) this.understood(mvc);
    const sequence = (e: XmlElement) => Number(textOf(e, 'sequence') ?? 0);
    for (const e of [...mvcRules].sort((a, b) => sequence(a) - sequence(b))) {
      const keys = (textOf(e, 'interface') ?? '').split(',').filter((k) => k !== '');
      for (const k of keys) this.ref(child(e, 'interface'), 'zone', k);
      if (textOf(e, 'ipprotocol') === 'inet6') {
        this.understood(e);
        continue;
      }
      const description = textOf(e, 'description');
      raws.push({
        e,
        stage: 1,
        ruleset: 'Automation',
        interfaces: keys.map((k) => this.ifName(k)),
        direction: (textOf(e, 'direction') as 'in' | 'out' | 'any' | undefined) ?? 'in',
        quick: flag(e, 'quick', true),
        action: textOf(e, 'action') ?? 'pass',
        ...(textOf(e, 'protocol') ? { protocol: textOf(e, 'protocol')! } : {}),
        source: this.mvcSide(e, 'source'),
        destination: this.mvcSide(e, 'destination'),
        log: flag(e, 'log'),
        enabled: flag(e, 'enabled', true),
        ...(description ? { description } : {}),
        ...(e.attributes['uuid'] ? { uuid: e.attributes['uuid'] } : {}),
        ...(textOf(e, 'gateway') ? { gateway: textOf(e, 'gateway')! } : {}),
      });
    }
    // The legacy rules: floating, of the groups, of the interfaces, each in the order written.
    for (const e of childrenOf(legacy, 'rule')) {
      const floating = textOf(e, 'floating') === 'yes';
      const keys = (textOf(e, 'interface') ?? '').split(',').filter((k) => k !== '');
      for (const k of keys) this.ref(child(e, 'interface'), 'zone', k);
      if (textOf(e, 'ipprotocol') === 'inet6') {
        this.understood(e);
        continue;
      }
      const group = !floating && keys.length === 1 && this.groups.has(keys[0]!);
      const description = textOf(e, 'descr');
      const tracker = textOf(e, 'tracker') ?? e.attributes['uuid'];
      raws.push({
        e,
        stage: floating ? 2 : group ? 3 : 4,
        ruleset: floating ? 'Floating' : this.ifName(keys[0] ?? ''),
        interfaces: keys.map((k) => this.ifName(k)),
        direction: floating
          ? ((textOf(e, 'direction') as 'in' | 'out' | 'any' | undefined) ?? 'any')
          : 'in',
        quick: floating ? flag(e, 'quick') : true,
        action: textOf(e, 'type') ?? 'pass',
        ...(textOf(e, 'protocol') ? { protocol: textOf(e, 'protocol')! } : {}),
        ...(textOf(e, 'icmptype') ? { icmp: textOf(e, 'icmptype')! } : {}),
        source: this.side(child(e, 'source')),
        destination: this.side(child(e, 'destination')),
        log: flag(e, 'log'),
        enabled: !flag(e, 'disabled'),
        ...(description ? { description } : {}),
        ...(tracker ? { uuid: tracker } : {}),
        ...(textOf(e, 'gateway') ? { gateway: textOf(e, 'gateway')! } : {}),
      });
    }
    for (const e of childrenOf(legacy, 'separator')) this.ignored(e);
    // pf order: the quick rules first (floating, groups, interfaces), then the floating rules
    // without "quick", where the last one that matches decides.
    const quick = raws.filter((r) => r.quick || r.stage === 0);
    const late = raws.filter((r) => !r.quick && r.stage !== 0).reverse();
    const ordered = [
      ...quick.filter((r) => r.stage <= 2).sort((a, b) => a.stage - b.stage),
      ...quick.filter((r) => r.stage === 3),
      ...quick.filter((r) => r.stage === 4),
      ...late,
    ];
    ordered.forEach((r, index) => {
      if (r.e) this.understood(r.e);
      const service = this.service(r.protocol, r.destination.port, r.source.port, r.icmp);
      const out = r.direction === 'out';
      const action = r.action === 'pass' ? 'accept' : 'deny';
      const policy: FirewallPolicy = {
        id: index + 1,
        order: index + 1,
        ...(r.description ? { name: r.description } : {}),
        ...(r.uuid ? { uuid: r.uuid } : {}),
        enabled: r.enabled,
        srcintf: out ? [] : r.interfaces,
        dstintf: out ? r.interfaces : [],
        ...(out ? { stage: 'out' as const } : {}),
        ruleset: r.ruleset,
        ...(r.stage === 0 ? { section: 'automatic' } : {}),
        text: ruleText(r, service),
        srcaddr: r.source.names,
        dstaddr: r.destination.names,
        srcaddrNegate: r.source.negate,
        dstaddrNegate: r.destination.negate,
        service: [service],
        serviceNegate: false,
        action,
        nat: false,
        ippool: false,
        poolname: [],
        logtraffic: r.log ? 'all' : 'disable',
        profiles: {},
        users: [],
        groups: [],
        internetService: [],
        src: r.e ? this.src(r.e) : [],
      };
      this.context.policies.push(policy);
      if (!policy.enabled && r.e)
        this.warnings.push({
          code: 'policy-disabled',
          line: this.lineOf(r.e.from),
          context: 'root',
        });
      // A rule with a gateway sends what it passes to that gateway (policy routing).
      if (r.gateway && action === 'accept' && r.enabled && !out) this.policyRoute(r, index);
    });
  }

  private policyRoute(
    r: {
      interfaces: string[];
      source: Side;
      destination: Side;
      protocol?: string;
      gateway?: string;
      e?: XmlElement;
    },
    index: number,
  ) {
    const group = r.gateway ? this.gatewayGroups.get(r.gateway) : undefined;
    const gateway = r.gateway ? (this.gateways.get(r.gateway) ?? group?.[0]?.gateway) : undefined;
    if (!gateway?.ip) return;
    const port = gateway.key ? this.assignments.get(gateway.key)?.port : undefined;
    const inputs = [...this.assignments.values()]
      .filter((a) => r.interfaces.includes(a.name))
      .map((a) => a.port);
    const proto = r.protocol ? IP_PROTOCOLS[r.protocol.toLowerCase()] : undefined;
    const route: PolicyRoute = {
      id: String(index + 1),
      inputDevices: inputs,
      srcaddr: r.source.negate || r.source.names.includes('any') ? [] : r.source.names,
      dstaddr:
        r.destination.negate || r.destination.names.includes('any') ? [] : r.destination.names,
      ...(proto ? { protocol: proto } : {}),
      gateway: gateway.ip,
      ...(port ? { outputDevice: port } : {}),
      ...(group
        ? {
            group: {
              name: r.gateway!,
              members: group.map((m) => {
                const device = m.gateway.key
                  ? this.assignments.get(m.gateway.key)?.port
                  : undefined;
                return { gateway: m.gateway.ip!, ...(device ? { device } : {}), tier: m.tier };
              }),
            },
          }
        : {}),
      enabled: true,
      src: r.e ? this.src(r.e) : [],
    };
    this.context.routing.policyRoutes.push(route);
  }

  // ---- NAT ----

  private readNat(section: XmlElement | undefined) {
    if (!section) return;
    this.understood(section);
    const out: NatRule[] = [];
    const push = (rule: Omit<NatRule, 'order'>) => out.push({ ...rule, order: out.length + 1 });
    // 1:1 first: pf writes the binat rules before the redirects and the outbound NAT.
    for (const e of childrenOf(section, 'onetoone')) {
      const key = textOf(e, 'interface');
      this.ref(child(e, 'interface'), 'zone');
      const external = textOf(e, 'external');
      const inside = this.side(child(e, 'source'));
      const dst = this.side(child(e, 'destination'));
      if (!external) continue;
      const mapped = this.inlineEntry(external.includes('/') ? external : external);
      const description = textOf(e, 'descr');
      const name = key ? this.ifName(key) : undefined;
      push({
        section: 'manual',
        type: 'static',
        ...(name ? { mappedInterface: name } : {}),
        originalSource: { names: inside.names.filter((n) => n !== 'any') },
        translatedSource: { names: [mapped] },
        ...(dst.names[0] !== 'any'
          ? { originalDestination: { names: dst.names, ...(dst.negate ? { negate: true } : {}) } }
          : {}),
        enabled: !flag(e, 'disabled'),
        ...(description ? { description } : {}),
        text: `binat on ${name ?? 'any'} from ${inside.names.join(', ')} to ${dst.negate ? '!' : ''}${dst.names.join(', ')} -> ${external}`,
        src: this.src(e),
      });
    }
    // Port forwards: the destination, and the port, change before the rules.
    for (const e of childrenOf(section, 'rule')) {
      const keys = (textOf(e, 'interface') ?? '').split(',').filter((k) => k !== '');
      for (const k of keys) this.ref(child(e, 'interface'), 'zone', k);
      const names = keys.map((k) => this.ifName(k));
      const protocol = textOf(e, 'protocol');
      const source = this.side(child(e, 'source'));
      const destination = this.side(child(e, 'destination'));
      const target = textOf(e, 'target');
      if (target) this.ref(child(e, 'target'), 'address');
      const localPort = textOf(e, 'local-port');
      if (localPort) this.ref(child(e, 'local-port'), 'service');
      const original = destination.port
        ? this.service(protocol, destination.port, source.port)
        : undefined;
      const translated =
        localPort && localPort !== destination.port ? this.service(protocol, localPort) : undefined;
      const description = textOf(e, 'descr');
      const nordr = flag(e, 'nordr');
      push({
        section: 'manual',
        type: 'dynamic',
        direction: 'destination',
        oneWay: true,
        ...(names.length > 0 ? { ingressInterfaces: names } : {}),
        originalSource: {
          names: source.names.filter((n) => n !== 'any'),
          ...(source.negate ? { negate: true } : {}),
        },
        originalDestination: {
          names: destination.names.filter((n) => n !== 'any'),
          ...(destination.negate ? { negate: true } : {}),
        },
        ...(target && !nordr
          ? { translatedDestination: { names: [this.addressName(target)] } }
          : {}),
        ...(original ? { originalService: original } : {}),
        ...(translated ? { translatedService: translated } : {}),
        ...(nordr ? { identity: true } : {}),
        enabled: !flag(e, 'disabled'),
        ...(description ? { description } : {}),
        text: `${nordr ? 'no rdr' : 'rdr'} on ${names.join(', ') || 'any'} proto ${protocol ?? 'any'} from ${source.negate ? '!' : ''}${source.names.join(', ')} to ${destination.negate ? '!' : ''}${destination.names.join(', ')}${destination.port ? ` port ${destination.port}` : ''}${nordr ? '' : ` -> ${target ?? ''}${localPort ? ` port ${localPort}` : ''}`}`,
        src: this.src(e),
      });
    }
    // Outbound NAT: the manual rules (hybrid and manual modes), then the automatic ones.
    const outbound = child(section, 'outbound');
    const mode = textOf(outbound, 'mode') ?? 'automatic';
    if (mode === 'hybrid' || mode === 'advanced' || mode === 'manual') {
      for (const e of childrenOf(outbound, 'rule')) {
        const key = textOf(e, 'interface');
        this.ref(child(e, 'interface'), 'zone');
        const name = key ? this.ifName(key) : undefined;
        const source = this.side(child(e, 'source'));
        const destination = this.side(child(e, 'destination'));
        const nonat = flag(e, 'nonat');
        const target = textOf(e, 'target');
        const targetIp = textOf(e, 'targetip');
        const to = target === 'other-subnet' ? targetIp : target;
        if (to) this.ref(child(e, 'target'), 'address');
        const translatedSource: NatSide | undefined = nonat
          ? undefined
          : to
            ? { names: [this.addressName(to)] }
            : { names: [], interface: true };
        const description = textOf(e, 'descr');
        push({
          section: 'manual',
          type: 'dynamic',
          direction: 'source',
          oneWay: true,
          ...(name ? { egressInterfaces: [name] } : {}),
          originalSource: {
            names: source.names.filter((n) => n !== 'any'),
            ...(source.negate ? { negate: true } : {}),
          },
          ...(destination.names[0] !== 'any' || destination.negate
            ? {
                originalDestination: {
                  names: destination.names.filter((n) => n !== 'any'),
                  ...(destination.negate ? { negate: true } : {}),
                },
              }
            : {}),
          ...(translatedSource ? { translatedSource } : {}),
          ...(nonat ? { identity: true } : {}),
          enabled: !flag(e, 'disabled'),
          ...(description ? { description } : {}),
          text: `${nonat ? 'no nat' : 'nat'} on ${name ?? 'any'} from ${source.negate ? '!' : ''}${source.names.join(', ')} to ${destination.negate ? '!' : ''}${destination.names.join(', ')}${nonat ? '' : ` -> ${to ?? `${name ?? ''} address`}`}`,
          src: this.src(e),
        });
      }
    } else {
      for (const e of childrenOf(outbound, 'rule')) this.ignored(e);
    }
    if (mode === 'automatic' || mode === 'hybrid') {
      // pfSense: every network of an interface without a gateway, out of an interface with one,
      // takes the address of that interface.
      const wans = [...this.assignments.values()].filter((a) => a.gateway);
      const lans = [...this.assignments.values()].filter(
        (a) => !a.gateway && kindOf(a.port) !== 'loopback' && a.ipv4.some((x) => !x.secondary),
      );
      for (const w of wans)
        for (const l of lans) {
          const net = this.network(l.key);
          push({
            section: 'auto',
            type: 'dynamic',
            direction: 'source',
            oneWay: true,
            egressInterfaces: [w.name],
            originalSource: { names: [net] },
            translatedSource: { names: [], interface: true },
            enabled: true,
            description: `Auto created rule - ${l.name} to ${w.name}`,
            text: `nat on ${w.name} from ${net} to any -> ${w.name} address`,
            src: outbound ? this.src(child(outbound, 'mode') ?? outbound) : [],
          });
        }
    }
    this.context.natRules = out;
  }
}

/** The kind of a port from its name: igb0, lagg0, ovpns1, ipsec1000, wg0, bridge0. */
function kindOf(name: string): InterfaceKind {
  if (/^lagg\d+$/.test(name)) return 'lag';
  if (/^(?:ipsec|ovpn[cs]|wg|gif|gre|tun|tap)\d+$/.test(name)) return 'tunnel';
  if (/^lo\d+$/.test(name)) return 'loopback';
  if (/^bridge\d+$/.test(name)) return 'virtual';
  if (/\.\d+$/.test(name) || /^vlan\d+/.test(name)) return 'subinterface';
  return 'physical';
}

/**
 * A flag of pfSense or OPNsense: present and empty, or "1", "yes", "on". Without the element,
 * the default.
 */
function flag(e: XmlElement | undefined, name: string, absent = false): boolean {
  const c = child(e, name);
  if (!c) return absent;
  return !/^(?:0|no|off|false|disabled)$/i.test(c.text);
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function networkText(ip: string, prefix: number): string {
  return networkOf({ ip, prefix }).ip;
}

/** "pass in quick on LAN proto tcp from LAN net to SRV port 443": the rule as pf reads it. */
function ruleText(
  r: {
    action: string;
    direction: string;
    quick: boolean;
    interfaces: string[];
    protocol?: string;
    source: Side;
    destination: Side;
  },
  service: string,
): string {
  const side = (s: Side) =>
    `${s.negate ? '!' : ''}${s.names.join(', ')}${s.port ? ` port ${s.port}` : ''}`;
  return [
    r.action,
    r.direction === 'any' ? '' : r.direction,
    r.quick ? 'quick' : '',
    `on ${r.interfaces.join(', ') || 'any'}`,
    r.protocol ? `proto ${r.protocol.toLowerCase()}` : '',
    `from ${side(r.source)}`,
    `to ${side(r.destination)}`,
    service.startsWith('icmp/') ? `icmp-type ${service.slice(5)}` : '',
  ]
    .filter((x) => x !== '')
    .join(' ');
}

// ---- IPsec algorithms, in the names of FortiOS ----

function cipherName(name: string | undefined, keylen: string | undefined): string | undefined {
  const n = (name ?? '').toLowerCase();
  if (!n) return undefined;
  if (n === 'aes') return `aes${keylen && /^\d+$/.test(keylen) ? keylen : '128'}`;
  const gcm = /^aes(128|192|256)gcm/.exec(n);
  if (gcm) return `aes${gcm[1]}gcm`;
  if (n.startsWith('chacha20')) return 'chacha20poly1305';
  if (n === '3des' || n === 'des') return n;
  return n;
}

function hashName(text: string | undefined): string | undefined {
  const t = (text ?? '').toLowerCase().replace(/^hmac_/, '');
  if (!t) return undefined;
  if (t === 'sha1' || t === 'sha') return 'sha1';
  const m = /^sha(256|384|512)/.exec(t);
  if (m) return `sha${m[1]}`;
  if (t === 'md5') return 'md5';
  if (t.startsWith('aesxcbc')) return 'aesxcbc';
  return t;
}

const combine = (cipher: string, hash: string | undefined) =>
  /gcm|chacha/.test(cipher) ? `${cipher}-prf${hash ?? 'sha256'}` : `${cipher}-${hash ?? 'sha1'}`;

/** Phase 1 of pfSense 2.4.4 and later (<encryption><item>), or the single algorithm before. */
function legacyPhase1(p1: XmlElement): { proposals: string[]; dhgrp: number[] } {
  const proposals: string[] = [];
  const dhgrp: number[] = [];
  const items = childrenOf(child(p1, 'encryption'), 'item');
  const add = (enc: XmlElement | undefined, hash: string | undefined, dh: string | undefined) => {
    const cipher = cipherName(textOf(enc, 'name'), textOf(enc, 'keylen'));
    if (cipher) {
      const p = combine(cipher, hashName(hash));
      if (!proposals.includes(p)) proposals.push(p);
    }
    for (const g of (dh ?? '').split(',')) {
      const n = Number(g);
      if (g.trim() !== '' && Number.isInteger(n) && !dhgrp.includes(n)) dhgrp.push(n);
    }
  };
  if (items.length > 0)
    for (const i of items)
      add(child(i, 'encryption-algorithm'), textOf(i, 'hash-algorithm'), textOf(i, 'dhgroup'));
  else add(child(p1, 'encryption-algorithm'), textOf(p1, 'hash-algorithm'), textOf(p1, 'dhgroup'));
  return { proposals, dhgrp };
}

/** Phase 2: every cipher with every hash. */
function legacyPhase2(p2: XmlElement): string[] {
  const out: string[] = [];
  const ciphers = childrenOf(p2, 'encryption-algorithm-option')
    .map((e) => cipherName(textOf(e, 'name'), textOf(e, 'keylen')))
    .filter((x): x is string => x !== undefined);
  const hashes = childrenOf(p2, 'hash-algorithm-option')
    .map((e) => hashName(e.text))
    .filter((x): x is string => x !== undefined);
  for (const c of ciphers)
    for (const h of hashes.length > 0 && !/gcm|chacha/.test(c) ? hashes : [undefined]) {
      const p = combine(c, h);
      if (!out.includes(p)) out.push(p);
    }
  return out;
}

const MODP: Record<string, number> = {
  modp768: 1,
  modp1024: 2,
  modp1536: 5,
  modp2048: 14,
  modp3072: 15,
  modp4096: 16,
  modp6144: 17,
  modp8192: 18,
  ecp256: 19,
  ecp384: 20,
  ecp521: 21,
  ecp192: 25,
  ecp224: 26,
  curve25519: 31,
  x25519: 31,
  curve448: 32,
  x448: 32,
};

/** strongSwan proposals ("aes256-sha256-modp2048,aes128gcm16-ecp256"), as OPNsense writes them. */
function strongswanProposals(text: string | undefined): { proposals: string[]; dhgrp: number[] } {
  const proposals: string[] = [];
  const dhgrp: number[] = [];
  for (const p of (text ?? '').split(',').map((x) => x.trim().toLowerCase())) {
    if (!p || p === 'default') continue;
    const parts = p.split('-');
    let cipher: string | undefined;
    let hash: string | undefined;
    for (const part of parts) {
      const dh = MODP[part];
      if (dh !== undefined) {
        if (!dhgrp.includes(dh)) dhgrp.push(dh);
        continue;
      }
      const gcm = /^aes(128|192|256)gcm\d*$/.exec(part);
      if (gcm) cipher = `aes${gcm[1]}gcm`;
      else if (/^aes(128|192|256)$/.test(part)) cipher = part;
      else if (part === 'aes') cipher = 'aes128';
      else if (part.startsWith('chacha20')) cipher = 'chacha20poly1305';
      else if (part === '3des') cipher = '3des';
      else if (part.startsWith('prf')) hash ??= hashName(part.slice(3));
      else if (/^(sha|md5|aesxcbc)/.test(part)) hash = hashName(part);
    }
    if (cipher) {
      const c = combine(cipher, hash);
      if (!proposals.includes(c)) proposals.push(c);
    }
  }
  return { proposals, dhgrp };
}
