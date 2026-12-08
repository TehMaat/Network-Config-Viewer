// Sophos Firewall driver (#54): the Entities.xml of the export of the configuration (Backup &
// firmware → Import export). One file gives the whole device: interfaces and zones, routes,
// objects, firewall rules, NAT rules and site-to-site IPsec. The names of the elements follow
// the XML API of Sophos Firewall (SFOS 18 and later): to be checked against real exports.

import { isIpv4, maskToPrefix } from '../model/ip';
import {
  emptyContext,
  type AddressGroup,
  type DeviceModel,
  type FeatureCode,
  type FirewallPolicy,
  type Interface,
  type IpsecTunnel,
  type LineRange,
  type LogicalContext,
  type ModelWarning,
  type NatRule,
  type NatSide,
  type ServiceGroup,
  type ServiceObject,
  type ServicePorts,
  type Src,
  type StaticRoute,
  type Zone,
} from '../model/types';
import type { DriverInput } from './cisco';
import { DriverContext, type SymbolKind } from './context';
import { child, childrenOf, listOf, parseXml, textOf, XmlError, type XmlElement } from './xml';

export interface SophosInput extends DriverInput {
  /** The id of the file: the elements point to their characters in it. */
  file?: string;
}

/** Reads the Entities.xml of a Sophos Firewall into the neutral model. */
export function buildSophosModel(input: SophosInput): DeviceModel {
  return new SophosReader(input).read();
}

/** Entities that are settings of the system, not of the network: read, not shown. */
const IGNORED = new Set([
  'DNS',
  'DNSHostEntry',
  'NTPServer',
  'Time',
  'LocalServiceACL',
  'SyslogServers',
  'Notification',
  'NotificationList',
  'BackupRestore',
  'DataManagement',
  'AdministrationProfile',
  'AdminAuthentication',
  'AuthenticationServer',
  'User',
  'UserGroup',
  'WebFilterPolicy',
  'WebFilterURLGroup',
  'WebFilterCategory',
  'ApplicationFilterPolicy',
  'IPSPolicy',
  'Certificate',
  'CertificateAuthority',
  'Messages',
  'CentralManagement',
  'PatternDownload',
  'ZoneType',
]);

/** Services and hosts that Sophos Firewall creates by itself: never reported as unused. */
const DEFAULT_SERVICES = new Set([
  'AH',
  'AOL',
  'BGP',
  'DHCP',
  'DNS',
  'ESP',
  'FTP',
  'GRE',
  'H323',
  'HTTP',
  'HTTPS',
  'ICMP',
  'IKE',
  'IMAP',
  'IMAPS',
  'IRC',
  'Kerberos',
  'L2TP',
  'LDAP',
  'LDAPS',
  'MySQL',
  'NNTP',
  'NTP',
  'OSPF',
  'PING',
  'POP3',
  'POP3S',
  'PPTP',
  'RDP',
  'RIP',
  'SIP',
  'SMB',
  'SMTP',
  'SMTPS',
  'SNMP',
  'SQUID',
  'SSH',
  'Syslog',
  'TELNET',
  'TFTP',
  'VNC',
]);

const ICMP_TYPES: Record<string, number> = {
  'Echo Reply': 0,
  'Destination Unreachable': 3,
  Redirect: 5,
  'Echo Request': 8,
  'Time Exceeded': 11,
};

const IP_PROTOCOLS: Record<string, number> = {
  ICMP: 1,
  IGMP: 2,
  TCP: 6,
  UDP: 17,
  GRE: 47,
  ESP: 50,
  AH: 51,
  OSPF: 89,
  VRRP: 112,
  SCTP: 132,
};

class SophosReader {
  private readonly ctx: DriverContext;
  private readonly context: LogicalContext = emptyContext('root');
  private readonly text: string;
  private readonly starts: number[] = [0];
  private readonly features = new Set<FeatureCode>();
  private readonly warnings: ModelWarning[] = [];
  private readonly interfaces = new Map<string, Interface>();
  private readonly zoneOf = new Map<string, string>();
  /** The top-level entity of each line, for the coverage. */
  private readonly entityOfLine = new Map<number, string>();

  constructor(private readonly input: SophosInput) {
    this.ctx = new DriverContext(input.lines);
    this.text = input.lines.join('\n');
    for (let k = this.text.indexOf('\n'); k >= 0; k = this.text.indexOf('\n', k + 1))
      this.starts.push(k + 1);
  }

  read(): DeviceModel {
    let root: XmlElement | null = null;
    try {
      root = parseXml(this.text);
    } catch (e) {
      if (!(e instanceof XmlError)) throw e;
    }
    const entities = root?.children ?? [];
    if (root) {
      this.ctx.understood(this.lineOf(root.from));
      this.ctx.understood(this.lineOf(root.to - 1));
      // The XML declaration.
      for (let l = 1; l < this.lineOf(root.from); l++) this.ctx.ignored(l);
    }
    for (const e of entities) {
      const [first, last] = this.lines(e);
      for (let l = first; l <= last; l++)
        if (!this.entityOfLine.has(l)) this.entityOfLine.set(l, e.name);
    }
    const byName = (name: string) => entities.filter((e) => e.name === name);

    let hostname: string | undefined;
    for (const e of byName('AdminSettings')) {
      const h = child(e, 'HostnameSettings');
      hostname ??= textOf(h, 'HostName');
      this.ignored(e);
      if (h) this.understood(h);
    }
    let location: DeviceModel['location'];
    for (const e of byName('SNMPAgentConfiguration')) {
      const where = child(e, 'Location') ?? child(child(e, 'Configuration'), 'Location');
      this.ignored(e);
      if (where?.text) {
        location = { text: where.text, src: this.src(where) };
        this.understood(where);
      }
    }
    for (const e of entities) if (IGNORED.has(e.name)) this.ignored(e);

    this.readInterfaces(byName);
    this.readZones(byName('Zone'));
    this.readRoutes(byName('UnicastRoute'));
    this.readObjects(byName);
    this.readVpn(byName('VPNProfile'), byName('VPNIPSecConnection'));
    this.readRules(byName('FirewallRule'), byName('FirewallRuleGroup'));
    this.readNat(byName('NATRule'));

    const c = this.context;
    c.ruleDestination = 'original';
    c.natOneRule = true;
    if (c.routing.statics.length > 0) this.features.add('static-routes');
    if (c.natRules && c.natRules.length > 0) this.features.add('nat');
    if (c.ipsec.length > 0) this.features.add('ipsec');
    const interfaces = [...this.interfaces.values()];
    if (interfaces.some((i) => i.kind === 'lag')) this.features.add('lag');
    const management = this.management(byName('Zone'), interfaces);
    hostname ??= this.input.hostname;
    return {
      vendor: 'sophos',
      os: 'sfos',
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
      coverage: this.ctx.coverage((line) => this.entityOfLine.get(line) ?? 'other'),
      warnings: this.warnings,
    };
  }

  // ---- positions ----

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

  /** The name of an entity, defined where it is written. */
  private define(kind: SymbolKind, e: XmlElement, name: string) {
    const n = child(e, 'Name');
    this.ctx.define(kind, name, this.lineOf((n ?? e).from));
  }

  /** A name written as the text of an element, that points to its definition. */
  private ref(e: XmlElement | undefined, kind: SymbolKind | SymbolKind[]) {
    if (!e || e.text === '') return;
    const open = this.text.indexOf('>', e.from) + 1;
    const at = this.text.indexOf(e.text, open);
    if (at < 0 || at >= e.to) return;
    const line = this.lineOf(at);
    const column = at - this.starts[line - 1]!;
    this.ctx.refAt(line, column, column + e.text.length, kind, e.text);
  }

  /** The texts of a list, each a reference. */
  private names(parent: XmlElement | undefined, list: string, kind: SymbolKind | SymbolKind[]) {
    const l = child(parent, list);
    for (const item of l?.children ?? []) this.ref(item, kind);
    return listOf(parent, list);
  }

  // ---- interfaces and zones ----

  private ipv4(e: XmlElement): Interface['ipv4'] {
    if (textOf(e, 'IPv4Configuration') === 'Disable') return [];
    const ip = textOf(e, 'IPAddress') ?? textOf(e, 'IPv4Address');
    const mask = textOf(e, 'Netmask');
    if (!ip || !isIpv4(ip) || !mask) return [];
    const prefix = isIpv4(mask) ? maskToPrefix(mask) : Number(mask);
    return prefix === null || !Number.isInteger(prefix) ? [] : [{ ip, prefix }];
  }

  private addInterface(e: XmlElement, iface: Interface, zone: string | undefined) {
    this.interfaces.set(iface.name, iface);
    this.define('interface', e, iface.name);
    if (zone && zone !== 'None') this.zoneOf.set(iface.name, zone);
    this.understood(e);
  }

  private readInterfaces(byName: (name: string) => XmlElement[]) {
    for (const e of byName('Interface')) {
      const name = textOf(e, 'Name') ?? textOf(e, 'Hardware');
      if (!name) continue;
      const description = textOf(e, 'Description');
      const mtu = Number(textOf(e, 'MTU'));
      const zone = child(e, 'NetworkZone');
      this.ref(zone, 'zone');
      this.addInterface(
        e,
        {
          name,
          kind: 'physical',
          shutdown: false,
          ipv4: this.ipv4(e),
          ...(description ? { description } : {}),
          ...(Number.isInteger(mtu) && mtu > 0 ? { mtu } : {}),
          src: this.src(e),
        },
        zone?.text,
      );
      // The gateway of a WAN interface is its default route.
      const gateway = textOf(e, 'GatewayAddress');
      if (gateway && isIpv4(gateway)) {
        const gatewayName = textOf(e, 'GatewayName');
        this.context.routing.statics.push({
          dst: { ip: '0.0.0.0', prefix: 0 },
          gateway,
          device: name,
          ...(gatewayName ? { name: gatewayName } : {}),
          enabled: true,
          kind: 'route',
          src: this.src(child(e, 'GatewayAddress')!),
        });
      }
    }
    for (const e of byName('VLAN')) {
      const name = textOf(e, 'Name') ?? textOf(e, 'Hardware');
      const parent = child(e, 'Interface');
      const id = Number(textOf(e, 'VLANID'));
      if (!name) continue;
      this.ref(parent, 'interface');
      const zone = child(e, 'Zone');
      this.ref(zone, 'zone');
      const description = textOf(e, 'Description');
      this.addInterface(
        e,
        {
          name,
          kind: 'subinterface',
          shutdown: false,
          ipv4: this.ipv4(e),
          ...(parent?.text ? { parent: parent.text } : {}),
          ...(Number.isInteger(id) ? { vlanId: id } : {}),
          ...(description ? { description } : {}),
          src: this.src(e),
        },
        zone?.text,
      );
    }
    for (const e of byName('LAG')) {
      const name = textOf(e, 'Name') ?? textOf(e, 'Hardware');
      if (!name) continue;
      const members = this.names(e, 'MemberInterface', 'interface');
      const mode = textOf(e, 'Mode');
      const zone = child(e, 'NetworkZone');
      this.ref(zone, 'zone');
      this.addInterface(
        e,
        {
          name,
          kind: 'lag',
          shutdown: false,
          ipv4: this.ipv4(e),
          members,
          src: this.src(e),
        },
        zone?.text,
      );
      for (const m of members) {
        const port = this.interfaces.get(m);
        if (port) port.lag = { group: name, ...(mode ? { mode } : {}) };
      }
    }
    for (const e of byName('Alias')) {
      const parent = child(e, 'Interface');
      const port = parent ? this.interfaces.get(parent.text) : undefined;
      this.ref(parent, 'interface');
      const [address] = this.ipv4(e);
      this.understood(e);
      if (!port || !address) continue;
      port.ipv4.push({ ...address, secondary: true });
      port.src = [...port.src, ...this.src(e)];
      const name = textOf(e, 'Name');
      if (name) this.define('interface', e, name);
    }
  }

  private readZones(zones: XmlElement[]) {
    for (const e of zones) {
      const name = textOf(e, 'Name');
      if (!name) continue;
      this.define('zone', e, name);
      this.understood(e);
      const zone: Zone = {
        name,
        interfaces: [...this.zoneOf].filter(([, z]) => z === name).map(([i]) => i),
        src: this.src(e),
      };
      this.context.zones.push(zone);
    }
    // Zones named by the interfaces only (the predefined ones, when the export leaves them out).
    for (const [iface, name] of this.zoneOf) {
      if (this.context.zones.some((z) => z.name === name)) continue;
      this.context.zones.push({ name, interfaces: [iface], src: [] });
    }
  }

  /** The address the device is managed at: an interface of a zone that lets HTTPS in. */
  private management(zones: XmlElement[], interfaces: Interface[]) {
    for (const z of zones) {
      const https = textOf(child(child(z, 'ApplianceAccess'), 'AdminServices'), 'HTTPS');
      if (https !== 'Enable') continue;
      const name = textOf(z, 'Name');
      const i = interfaces.find((x) => this.zoneOf.get(x.name) === name && x.ipv4[0]);
      if (i) return { ip: i.ipv4[0]!.ip, interface: i.name };
    }
    return undefined;
  }

  private readRoutes(routes: XmlElement[]) {
    for (const e of routes) {
      this.understood(e);
      const ip = textOf(e, 'DestinationIP');
      const mask = textOf(e, 'Netmask');
      const prefix = mask && isIpv4(mask) ? maskToPrefix(mask) : Number(mask);
      if (!ip || !isIpv4(ip) || prefix === null || !Number.isInteger(prefix)) continue;
      const gateway = textOf(e, 'Gateway');
      const device = child(e, 'Interface');
      this.ref(device, 'interface');
      const distance = Number(textOf(e, 'AdministrativeDistance') ?? textOf(e, 'Distance'));
      const route: StaticRoute = {
        dst: { ip, prefix },
        ...(gateway && isIpv4(gateway) ? { gateway } : {}),
        ...(device?.text ? { device: device.text } : {}),
        ...(Number.isInteger(distance) && distance > 0 ? { distance } : {}),
        enabled: textOf(e, 'Status') !== 'Disable',
        kind: 'route',
        src: this.src(e),
      };
      this.context.routing.statics.push(route);
    }
  }

  // ---- objects ----

  private readObjects(byName: (name: string) => XmlElement[]) {
    const c = this.context;
    c.addresses.push({
      name: 'Any',
      type: 'subnet',
      subnet: { ip: '0.0.0.0', prefix: 0 },
      inline: true,
      src: [],
    });
    c.services.push({
      name: 'Any',
      protocol: 'ALL',
      tcp: [],
      udp: [],
      sctp: [],
      inline: true,
      src: [],
    });
    for (const e of byName('IPHost')) {
      const name = textOf(e, 'Name');
      if (!name) continue;
      this.define('address', e, name);
      this.understood(e);
      const comment = textOf(e, 'Description');
      const base = { name, src: this.src(e), ...(comment ? { comment } : {}) };
      const ip = textOf(e, 'IPAddress');
      switch (textOf(e, 'HostType')) {
        case 'IP':
          if (ip && isIpv4(ip))
            c.addresses.push({ ...base, type: 'subnet', subnet: { ip, prefix: 32 } });
          else c.addresses.push({ ...base, type: 'other' });
          break;
        case 'Network': {
          const mask = textOf(e, 'Subnet');
          const prefix = mask && isIpv4(mask) ? maskToPrefix(mask) : Number(mask);
          if (ip && isIpv4(ip) && prefix !== null && Number.isInteger(prefix))
            c.addresses.push({ ...base, type: 'subnet', subnet: { ip, prefix } });
          else c.addresses.push({ ...base, type: 'other' });
          break;
        }
        case 'IPRange': {
          const start = textOf(e, 'StartIPAddress');
          const end = textOf(e, 'EndIPAddress');
          if (start && end && isIpv4(start) && isIpv4(end))
            c.addresses.push({ ...base, type: 'iprange', range: { start, end } });
          else c.addresses.push({ ...base, type: 'other' });
          break;
        }
        case 'IPList': {
          // A list of addresses: a group of the addresses written in it.
          const ips = (textOf(e, 'ListOfIPAddresses') ?? '')
            .split(/[,\s]+/)
            .filter((x) => isIpv4(x));
          for (const x of ips) this.inlineHost(x);
          c.addressGroups.push({ ...base, members: ips, exclude: [] });
          break;
        }
        default:
          c.addresses.push({ ...base, type: 'other' });
      }
    }
    for (const e of byName('FQDNHost')) {
      const name = textOf(e, 'Name');
      const fqdn = textOf(e, 'FQDN');
      if (!name) continue;
      this.define('address', e, name);
      this.understood(e);
      const comment = textOf(e, 'Description');
      c.addresses.push({
        name,
        type: 'fqdn',
        ...(fqdn ? { fqdn } : {}),
        ...(comment ? { comment } : {}),
        src: this.src(e),
      });
    }
    for (const e of [...byName('IPHostGroup'), ...byName('FQDNHostGroup')]) {
      const name = textOf(e, 'Name');
      if (!name) continue;
      this.define('address', e, name);
      this.understood(e);
      const members = [
        ...this.names(e, 'HostList', 'address'),
        ...this.names(e, 'FQDNHostList', 'address'),
      ];
      const comment = textOf(e, 'Description');
      const group: AddressGroup = {
        name,
        members,
        exclude: [],
        ...(comment ? { comment } : {}),
        src: this.src(e),
      };
      c.addressGroups.push(group);
    }
    for (const e of byName('Services')) {
      const name = textOf(e, 'Name');
      if (!name) continue;
      this.define('service', e, name);
      this.understood(e);
      c.services.push(this.service(e, name));
    }
    for (const e of byName('ServiceGroup')) {
      const name = textOf(e, 'Name');
      if (!name) continue;
      this.define('service', e, name);
      this.understood(e);
      const comment = textOf(e, 'Description');
      const group: ServiceGroup = {
        name,
        members: this.names(e, 'ServiceList', 'service'),
        ...(comment ? { comment } : {}),
        src: this.src(e),
      };
      c.serviceGroups.push(group);
    }
  }

  private service(e: XmlElement, name: string): ServiceObject {
    const details = childrenOf(child(e, 'ServiceDetails'), 'ServiceDetail');
    const type = textOf(e, 'Type') ?? '';
    const comment = textOf(e, 'Description');
    const base: ServiceObject = {
      name,
      protocol: 'TCP/UDP/SCTP',
      tcp: [],
      udp: [],
      sctp: [],
      ...(DEFAULT_SERVICES.has(name) ? { builtin: true } : {}),
      ...(comment ? { comment } : {}),
      src: this.src(e),
    };
    if (type === 'ICMP' || type === 'ICMPv6') {
      const d = details[0];
      const icmpType = ICMP_TYPES[textOf(d, 'ICMPType') ?? ''];
      return {
        ...base,
        protocol: type === 'ICMP' ? 'ICMP' : 'ICMP6',
        ...(icmpType !== undefined ? { icmpType } : {}),
      };
    }
    if (type === 'IP') {
      const proto = textOf(details[0], 'ProtocolName') ?? '';
      const number =
        IP_PROTOCOLS[proto.toUpperCase()] ?? (/^\d+$/.test(proto) ? Number(proto) : undefined);
      return {
        ...base,
        protocol: 'IP',
        ...(number !== undefined ? { protocolNumber: number } : {}),
      };
    }
    for (const d of details) {
      const dst = portRange(textOf(d, 'DestinationPort'));
      const src = portRange(textOf(d, 'SourcePort'));
      if (!dst) continue;
      const ports: ServicePorts = {
        dst,
        ...(src && !(src.low <= 1 && src.high === 65535) ? { src } : {}),
      };
      const proto = (textOf(d, 'Protocol') ?? '').toUpperCase();
      if (proto === 'TCP') base.tcp.push(ports);
      else if (proto === 'UDP') base.udp.push(ports);
      else if (proto === 'SCTP') base.sctp.push(ports);
    }
    return base;
  }

  /** An address written as an IP: a host of its own, not in the lists of objects. */
  private inlineHost(ip: string): string {
    if (!this.context.addresses.some((a) => a.name === ip))
      this.context.addresses.push({
        name: ip,
        type: 'subnet',
        subnet: { ip, prefix: 32 },
        inline: true,
        src: [],
      });
    return ip;
  }

  /**
   * The addresses of a rule: "#Port2" is the address of an interface; a name that is not an
   * object stays as it is (the lookup cannot judge it).
   */
  private networks(parent: XmlElement | undefined, list: string): string[] {
    const names = this.names(parent, list, 'address');
    return names.map((n) => {
      if (!n.startsWith('#')) return n;
      if (this.context.addresses.some((a) => a.name === n)) return n;
      const port = this.interfaces.get(n.slice(1));
      const ip = port?.ipv4[0]?.ip;
      this.context.addresses.push(
        ip
          ? { name: n, type: 'subnet', subnet: { ip, prefix: 32 }, inline: true, src: [] }
          : { name: n, type: 'other', inline: true, src: [] },
      );
      return n;
    });
  }

  // ---- IPsec ----

  private readVpn(profiles: XmlElement[], connections: XmlElement[]) {
    const byName = new Map<string, XmlElement>();
    for (const p of profiles) {
      const name = textOf(p, 'Name');
      if (name) byName.set(name, p);
      this.understood(p);
    }
    for (const e of connections) {
      const conf = child(e, 'Configuration') ?? e;
      const name = textOf(conf, 'Name');
      const type = textOf(conf, 'ConnectionType') ?? '';
      if (!name || !/^SiteToSite$/i.test(type)) continue;
      this.understood(e);
      const profileName = textOf(conf, 'Policy');
      const profile = profileName ? byName.get(profileName) : undefined;
      const p1 = child(profile, 'Phase1');
      const p2 = child(profile, 'Phase2');
      const wan = child(conf, 'LocalWANPort');
      this.ref(wan, 'interface');
      const remote = textOf(conf, 'RemoteHost');
      // The local subnets: repeated elements, or a list.
      const local = [
        ...childrenOf(conf, 'LocalSubnet')
          .filter((x) => x.children.length === 0)
          .map((x) => x.text),
        ...childrenOf(conf, 'LocalSubnet').flatMap((x) => x.children.map((y) => y.text)),
      ].filter((x) => x !== '');
      const remoteNets = listOf(conf, 'RemoteNetwork');
      for (const l of childrenOf(conf, 'LocalSubnet')) {
        if (l.children.length === 0) this.ref(l, 'address');
        for (const x of l.children) this.ref(x, 'address');
      }
      for (const x of child(conf, 'RemoteNetwork')?.children ?? []) this.ref(x, 'address');
      const pfs = textOf(p2, 'PFSGroup');
      const pairs: { src?: string; dst?: string }[] = [];
      for (const s of this.subnets(local))
        for (const d of this.subnets(remoteNets)) pairs.push({ src: s, dst: d });
      const phase2 = pairs.map((p, i) => ({
        name: `${name}${i > 0 ? ` #${i + 1}` : ''}`,
        proposals: proposals(p2),
        dhgrp: pfs && !/none/i.test(pfs) ? dhGroups([pfs]) : [],
        pfs: !!pfs && !/none/i.test(pfs),
        ...(p.src ? { srcSubnet: p.src } : {}),
        ...(p.dst ? { dstSubnet: p.dst } : {}),
        autoNegotiate: /initiate/i.test(textOf(conf, 'ActionOnVPNRestart') ?? ''),
        ...(keylife(p2) ? { keylifeSeconds: keylife(p2)! } : {}),
        src: this.src(e),
      }));
      const auth = textOf(conf, 'AuthenticationType') ?? '';
      const tunnel: IpsecTunnel = {
        name,
        ...(wan?.text ? { interface: wan.text } : {}),
        type: remote && isIpv4(remote) ? 'static' : 'dynamic',
        ...(remote && isIpv4(remote)
          ? { remoteGw: remote }
          : remote
            ? { remoteGwDdns: remote }
            : {}),
        ikeVersion: /IKEv2/i.test(textOf(profile, 'KeyExchange') ?? '') ? 2 : 1,
        proposals: proposals(p1),
        dhgrp: dhGroups(listOf(p1, 'DHGroups')),
        netDevice: false,
        addRoute: false,
        ...(/preshared/i.test(auth)
          ? { authMethod: 'psk' }
          : /certificate|rsa/i.test(auth)
            ? { authMethod: 'signature' }
            : {}),
        ...(keylife(p1) ? { keylife: keylife(p1)! } : {}),
        zone: 'VPN',
        phase2,
        src: this.src(e),
      };
      this.context.ipsec.push(tunnel);
      // The traffic of the tunnel is in the VPN zone, named as the tunnel.
      let zone = this.context.zones.find((z) => z.name === 'VPN');
      if (!zone) {
        zone = { name: 'VPN', interfaces: [], src: [] };
        this.context.zones.push(zone);
      }
      zone.interfaces.push(name);
    }
  }

  /** The prefixes of objects: networks and hosts. */
  private subnets(names: string[]): string[] {
    const out: string[] = [];
    for (const n of names) {
      const a = this.context.addresses.find((x) => x.name === n);
      if (a?.subnet) out.push(`${a.subnet.ip}/${a.subnet.prefix}`);
      else if (isIpv4(n)) out.push(`${n}/32`);
      const g = this.context.addressGroups.find((x) => x.name === n);
      if (g) out.push(...this.subnets(g.members));
    }
    return out;
  }

  // ---- rules ----

  private readRules(rules: XmlElement[], groups: XmlElement[]) {
    const sectionOf = new Map<string, string>();
    for (const g of groups) {
      const name = textOf(g, 'Name');
      this.understood(g);
      if (!name) continue;
      for (const p of childrenOf(child(g, 'SecurityPolicyList'), 'SecurityPolicy')) {
        sectionOf.set(p.text, name);
        this.ref(p, []);
      }
    }
    const readable = rules.filter((e) =>
      /^(?:Network|User)$/.test(textOf(e, 'PolicyType') ?? 'Network'),
    );
    const ordered = order(readable);
    ordered.forEach((e, index) => {
      const name = textOf(e, 'Name') ?? `#${index + 1}`;
      const user = textOf(e, 'PolicyType') === 'User';
      const p = child(e, user ? 'UserPolicy' : 'NetworkPolicy') ?? child(e, 'NetworkPolicy');
      this.understood(e);
      const srcZones = this.names(p, 'SourceZones', 'zone');
      const dstZones = this.names(p, 'DestinationZones', 'zone');
      const srcaddr = this.networks(p, 'SourceNetworks');
      const dstaddr = this.networks(p, 'DestinationNetworks');
      const service = this.names(p, 'Services', 'service');
      const identity = listOf(p, 'Identity');
      const actionText = (textOf(p, 'Action') ?? '').toLowerCase();
      const schedule = textOf(p, 'Schedule');
      const log = textOf(p, 'LogTraffic');
      const profiles: Record<string, string> = {};
      const profile = (key: string, tag: string) => {
        const v = textOf(p, tag);
        if (v && v !== 'None' && v !== 'Disable') profiles[key] = v;
      };
      profile('webfilter-profile', 'WebFilter');
      profile('application-list', 'ApplicationControl');
      profile('ips-sensor', 'IntrusionPrevention');
      profile('av-profile', 'ScanVirus');
      const comments = textOf(e, 'Description');
      const section = sectionOf.get(name);
      const policy: FirewallPolicy = {
        id: index + 1,
        order: index + 1,
        name,
        enabled: textOf(e, 'Status') !== 'Disable',
        srcintf: srcZones,
        dstintf: dstZones,
        ...(section ? { section } : {}),
        srcaddr: srcaddr.length > 0 ? srcaddr : ['Any'],
        dstaddr: dstaddr.length > 0 ? dstaddr : ['Any'],
        srcaddrNegate: false,
        dstaddrNegate: false,
        service: service.length > 0 ? service : ['Any'],
        serviceNegate: false,
        action: actionText === 'accept' ? 'accept' : 'deny',
        ...(schedule && schedule !== 'All The Time' ? { schedule } : {}),
        nat: false,
        ippool: false,
        poolname: [],
        logtraffic: log === 'Disable' ? 'disable' : 'all',
        profiles,
        users: [],
        groups: user && textOf(p, 'MatchIdentity') !== 'Disable' ? identity : [],
        internetService: [],
        ...(comments ? { comments } : {}),
        src: this.src(e),
      };
      this.context.policies.push(policy);
      const line = this.lineOf(e.from);
      if (!policy.enabled) this.warnings.push({ code: 'policy-disabled', line, context: 'root' });
      else if (policy.action === 'accept' && policy.logtraffic === 'disable')
        this.warnings.push({ code: 'policy-no-log', line, context: 'root' });
    });
  }

  private readNat(rules: XmlElement[]) {
    const c = this.context;
    const out: NatRule[] = [];
    order(rules).forEach((e, index) => {
      this.understood(e);
      const name = textOf(e, 'Name');
      const linked = textOf(e, 'LinkedFirewallrule');
      const policy =
        linked && linked !== 'None' ? c.policies.find((p) => p.name === linked) : undefined;
      if (linked && linked !== 'None') this.ref(child(e, 'LinkedFirewallrule'), []);
      const fromPolicy = (names: string[] | undefined) => (names ?? []).filter((n) => n !== 'Any');
      let osrc = this.networks(e, 'OriginalSourceNetworks');
      let odst = this.networks(e, 'OriginalDestinationNetworks');
      let osvc = this.names(e, 'OriginalServices', 'service');
      if (policy) {
        // A linked rule matches what its firewall rule matches.
        if (osrc.length === 0) osrc = fromPolicy(policy.srcaddr);
        if (odst.length === 0) odst = fromPolicy(policy.dstaddr);
        if (osvc.length === 0) osvc = fromPolicy(policy.service);
      }
      const inbound = this.names(e, 'InboundInterfaces', 'interface');
      const outbound = this.names(e, 'OutboundInterfaces', 'interface');
      const tsrc = child(e, 'TranslatedSource');
      const tdst = child(e, 'TranslatedDestination');
      const tsvc = textOf(e, 'TranslatedService');
      const side = (x: XmlElement | undefined): NatSide | undefined => {
        if (!x || x.text === '' || x.text === 'Original') return undefined;
        if (x.text === 'MASQ') return { names: [], interface: true };
        this.ref(x, 'address');
        return { names: [x.text] };
      };
      const translatedSource = side(tsrc);
      const translatedDestination = side(tdst);
      const identity =
        !translatedSource && !translatedDestination && (!tsvc || tsvc === 'Original');
      const description = textOf(e, 'Description');
      const text = [
        `${osrc.join(', ') || 'Any'} → ${odst.join(', ') || 'Any'}${osvc.length > 0 ? `: ${osvc.join(', ')}` : ''}`,
        `⇒ ${tsrc?.text || 'Original'} → ${tdst?.text || 'Original'}`,
        ...(policy ? [`(${policy.name})`] : []),
      ].join(' ');
      const rule: NatRule = {
        order: index + 1,
        section: 'manual',
        type: 'dynamic',
        ...(name ? { name } : {}),
        oneWay: true,
        originalSource: { names: osrc },
        ...(translatedSource ? { translatedSource } : {}),
        ...(odst.length > 0 ? { originalDestination: { names: odst } } : {}),
        ...(translatedDestination ? { translatedDestination } : {}),
        ...(osvc.length === 1 ? { originalService: osvc[0]! } : {}),
        ...(tsvc && tsvc !== 'Original' ? { translatedService: tsvc } : {}),
        ...(identity ? { identity: true } : {}),
        ...(inbound.length > 0 ? { ingressInterfaces: inbound } : {}),
        ...(outbound.length > 0 ? { egressInterfaces: outbound } : {}),
        ...(policy?.name ? { linkedPolicy: policy.name } : {}),
        enabled: textOf(e, 'Status') !== 'Disable',
        ...(description ? { description } : {}),
        text,
        src: this.src(e),
      };
      out.push(rule);
    });
    c.natRules = out;
  }
}

/**
 * The rules in the order Sophos evaluates them: "Top", "Bottom", "After" or "Before" another
 * rule, applied in the order of the file; a rule whose anchor is not placed yet waits for it.
 */
function order(rules: XmlElement[]): XmlElement[] {
  const out: XmlElement[] = [];
  const nameOf = (e: XmlElement) => textOf(e, 'Name') ?? '';
  let pending = [...rules];
  for (let pass = 0; pending.length > 0 && pass < 5; pass++) {
    const waiting: XmlElement[] = [];
    for (const e of pending) {
      const position = textOf(e, 'Position') ?? 'Bottom';
      const anchor =
        position === 'After'
          ? textOf(child(e, 'After'), 'Name')
          : position === 'Before'
            ? textOf(child(e, 'Before'), 'Name')
            : undefined;
      if (position === 'Top') {
        out.unshift(e);
        continue;
      }
      if (!anchor) {
        out.push(e);
        continue;
      }
      const at = out.findIndex((x) => nameOf(x) === anchor);
      if (at < 0) {
        waiting.push(e);
        continue;
      }
      out.splice(position === 'After' ? at + 1 : at, 0, e);
    }
    if (waiting.length === pending.length) {
      out.push(...waiting);
      break;
    }
    pending = waiting;
  }
  return out;
}

function portRange(text: string | undefined): { low: number; high: number } | null {
  const m = /^(\d+)(?:[:-](\d+))?$/.exec((text ?? '').trim());
  if (!m) return null;
  const low = Number(m[1]);
  const high = Number(m[2] ?? m[1]);
  return { low, high };
}

/** Sophos algorithms in the names of FortiOS: AES256 with SHA2_256 is aes256-sha256. */
function proposals(phase: XmlElement | undefined): string[] {
  const out: string[] = [];
  for (let i = 1; i <= 3; i++) {
    const cipher = cipherName(textOf(phase, `EncryptionAlgorithm${i}`));
    if (!cipher) continue;
    const hash = hashName(textOf(phase, `AuthenticationAlgorithm${i}`));
    out.push(
      /gcm/.test(cipher) ? `${cipher}-prf${hash ?? 'sha256'}` : `${cipher}-${hash ?? 'sha1'}`,
    );
  }
  return out;
}

function cipherName(text: string | undefined): string | undefined {
  const t = (text ?? '').toUpperCase().replace(/[\s_-]/g, '');
  if (!t || t === 'NONE') return undefined;
  const m = /^AES(128|192|256)(GCM)?/.exec(t);
  if (m) return `aes${m[1]}${m[2] ? 'gcm' : ''}`;
  if (t === '3DES') return '3des';
  if (t === 'DES') return 'des';
  if (t.startsWith('CHACHA20')) return 'chacha20poly1305';
  return t.toLowerCase();
}

function hashName(text: string | undefined): string | undefined {
  const t = (text ?? '').toUpperCase().replace(/[\s-]/g, '');
  if (!t || t === 'NONE') return undefined;
  const m = /^SHA2?_?(256|384|512)$/.exec(t);
  if (m) return `sha${m[1]}`;
  if (t === 'SHA1' || t === 'SHA') return 'sha1';
  if (t === 'MD5') return 'md5';
  return t.toLowerCase();
}

/** "14(DH2048)" is group 14. */
function dhGroups(texts: string[]): number[] {
  return texts
    .map((t) => /^(\d+)/.exec(t.trim())?.[1])
    .filter((x): x is string => x !== undefined)
    .map(Number);
}

function keylife(phase: XmlElement | undefined): number | undefined {
  const n = Number(textOf(phase, 'KeyLife'));
  return Number.isInteger(n) && n > 0 ? n : undefined;
}
