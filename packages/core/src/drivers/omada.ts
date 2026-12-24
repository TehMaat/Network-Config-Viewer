// TP-Link Omada driver (#116): the answers of the Open API of a controller, as the app shows them (one
// array of documents per call, see input/omada-api.ts). The device is the gateway; each site of
// the controller is a logical context; the switches and the access points are managed devices, as those
// of UniFi. A site can have no gateway: its networks then have no address, and nobody is made up.
//
// There are three lists of rules, and a flow must pass them all: those of the access points (EAP
// ACL), of the switches (switch ACL) and of the gateway (gateway ACL). In each the first that matches
// decides, and what matches none passes. The rules the gateway has of its own are not in the answers:
// they are added with the defaults, to be confirmed on real devices. The names of the fields come
// from the specification of TP-Link; the numbers of the protocols are not in it.

import { isIpv4, maskToPrefix, parsePrefix } from '../model/ip';
import { normalizeMac, omadaInterfaceName } from '../model/names';
import {
  emptyContext,
  type AccessPoint,
  type ConnectionState,
  type DeviceModel,
  type FeatureCode,
  type FirewallPolicy,
  type Interface,
  type IpsecPhase2,
  type LogicalContext,
  type ManagedSwitch,
  type ModelWarning,
  type NatRule,
  type StaticRoute,
  type Switchport,
  type Uplink,
  type VlanSet,
  type WirelessController,
} from '../model/types';
import type { DriverInput } from './cisco';
import { JsonReader, networkIp, portRanges, vlanSet, type Doc } from './json-reader';

/** Reads the answers of an Omada controller into the neutral model of its gateway. */
export function buildOmadaModel(input: DriverInput): DeviceModel {
  return new OmadaReader(input).read();
}

const META = /^siteId$/;
/** The calls whose fields are all in the specification: what is not read is left out on purpose. */
const KNOWN = [
  'sites',
  'devices',
  'lan-networks',
  'lan-profiles',
  'switches/ports/overview',
  'networks/ports',
  'switches/networks',
  'switches/static-routings',
  'stacks',
  'acls/osw-acls',
  'acls/eap-acls',
  'acls/osg-config-mode',
  'acls/osg-acls',
  'acls/osg-custom-acls',
  'profiles/groups',
  'wireless-network/ssids',
  'internet',
  'gateways/ports',
  'routing/static-routings',
  'routing/policy-routings',
  'nat/port-forwardings',
  'nat/one-to-one-nats',
  'wired-networks/disable-nats',
  'vpn/site-to-site-vpns',
  'vpn/wireguards',
  'vpn/wireguard-peers',
];

export const OMADA_LAYERS = {
  accessPoints: 'EAP ACL',
  switches: 'Switch ACL',
  gateway: 'Gateway ACL',
} as const;

const PROTOCOLS: Record<number, string> = {
  1: 'icmp',
  2: 'igmp',
  6: 'tcp',
  17: 'udp',
  47: 'gre',
  50: 'esp',
  51: 'ah',
};
/** What stands for every protocol: to be checked. */
const ANY_PROTOCOL = 256;

const WAN_TYPES = ['static', 'dhcp', 'pppoe', 'l2tp', 'pptp', 'ds-lite', 'map-e'];
const HASHES = ['md5', 'sha1', 'sha256', 'sha384', 'sha512'];
const CIPHERS = ['des', '3des', 'aes128', 'aes192', 'aes256'];
const DH_GROUPS = [1, 2, 5, 14, 15, 16, 19, 20, 21, 25, 26];
/** The groups of the PFS go by other numbers. */
const PFS_GROUPS: Record<number, number> = { 1: 1, 2: 2, 3: 5 };
const SECURITY = ['open', 'open', 'enterprise', 'personal', 'ppsk', 'ppsk-radius'];

interface Network {
  doc: Doc;
  id: string;
  name: string;
  vlan?: number;
  /** All of them, when it is made of more than one. */
  vlans: number[];
  iface: Interface;
}
interface Group {
  doc: Doc;
  name: string;
  type: number;
  members: string[];
  ports?: string;
}
interface Side {
  names: string[];
  negate: boolean;
  text: string;
  ports?: string;
  appliedTo?: string;
  /** Of IPv6: nothing to say of the flows the app looks up. */
  v6?: true;
}

interface Site {
  doc: Doc;
  id: string;
  context: LogicalContext;
  networks: Map<string, Network>;
  groups: Map<string, Group>;
  gateway?: Doc;
  /** The WAN interfaces, by the ID of their port. */
  wans: Map<string, Interface>;
  /** The names of the ports of the gateway, by their number. */
  ports: Map<number, string>;
  /** The tunnels, by the ID of their VPN. */
  tunnels: Map<string, Interface>;
}

/** What a switch, or a stack of them, goes by in the answers. */
interface SwitchOf {
  site: Site;
  stack?: Doc;
  devices: Doc[];
  key: string;
}

class OmadaReader extends JsonReader {
  private readonly warnings: ModelWarning[] = [];
  private readonly interfaces: Interface[] = [];
  private readonly sites: Site[] = [];
  private readonly switches: ManagedSwitch[] = [];
  private readonly wireless: WirelessController = {
    platform: 'omada',
    ssids: [],
    profiles: [],
    accessPoints: [],
  };

  read(): DeviceModel {
    const root = this.parse();
    if (root) {
      this.used(root, 'omadaApi');
      const [first, last] = this.linesOf(root);
      this.ctx.understood(first);
      this.ctx.understood(last);
      const state = this.object(root['state']);
      if (state) {
        const [from, to] = this.linesOf(state);
        for (let l = from; l <= to; l++) this.sectionOfLine.set(l, 'state');
        this.ignoredAll(state);
      }
      this.readCollections(root, new Set(), META);
    }
    for (const d of this.collections.get('sites') ?? []) {
      this.used(d, 'siteId', 'name');
      const several = (this.collections.get('sites') ?? []).length > 1;
      const site: Site = {
        doc: d,
        id: this.str(d, 'siteId') ?? '',
        context: emptyContext(several ? (this.str(d, 'name') ?? '') : 'default'),
        networks: new Map(),
        groups: new Map(),
        wans: new Map(),
        ports: new Map(),
        tunnels: new Map(),
      };
      const gateway = this.docs('devices', site).find((x) => this.str(x, 'type') === 'gateway');
      if (gateway) site.gateway = gateway;
      this.sites.push(site);
    }
    for (const site of this.sites) this.readSite(site);
    for (const key of KNOWN) for (const d of this.collections.get(key) ?? []) this.ignoredAll(d);

    const contexts = this.sites.map((s) => s.context);
    if (contexts.length === 0) contexts.push(emptyContext('default'));
    const main = this.sites.find((s) => s.gateway) ?? this.sites[0];
    const gateway = main?.gateway;
    const hostname = this.str(gateway, 'name') ?? this.input.hostname;
    const model = this.input.model ?? this.modelOf(gateway);
    const version = this.input.version ?? this.versionOf(gateway);
    const mac = this.mac(gateway, 'mac');
    const lan = [...(main?.networks.values() ?? [])].find((n) => n.iface.ipv4.length > 0);
    const place = this.str(main?.doc, 'name');
    return {
      vendor: 'tplink',
      os: 'omada',
      ...(version ? { version } : {}),
      ...(model ? { model } : {}),
      ...(hostname ? { hostname } : {}),
      stack: [],
      interfaces: this.interfaces,
      vlans: [],
      contexts,
      ...(lan ? { management: { ip: lan.iface.ipv4[0]!.ip, interface: lan.iface.name } } : {}),
      ...(mac ? { mac } : {}),
      ...(main && place ? { location: { text: place, src: this.fieldSrc(main.doc, 'name') } } : {}),
      discovery: { lldp: true, cdp: false, src: [] },
      ...(this.switches.length > 0 ? { managedSwitches: this.switches } : {}),
      ...(this.wireless.accessPoints.length > 0 || this.wireless.ssids.length > 0
        ? { wireless: this.wireless }
        : {}),
      features: this.features(contexts),
      references: this.ctx.references(),
      coverage: this.ctx.coverage((line) => this.sectionOfLine.get(line) ?? 'other'),
      warnings: this.warnings,
    };
  }

  private features(contexts: readonly LogicalContext[]): FeatureCode[] {
    const out: FeatureCode[] = [];
    if (contexts.some((c) => c.routing.statics.length > 0)) out.push('static-routes');
    if (contexts.some((c) => (c.natRules ?? []).length > 0)) out.push('nat');
    if (contexts.some((c) => c.ipsec.length > 0)) out.push('ipsec');
    if (this.interfaces.some((i) => i.vlanId !== undefined)) out.push('svi');
    if (this.switches.length > 0) out.push('omada-switch');
    if (this.wireless.accessPoints.length > 0) out.push('omada-ap');
    return out.sort();
  }

  // ---- what the answers have in common ----

  private docs(name: string, site: Site): Doc[] {
    return (this.collections.get(name) ?? []).filter((d) => this.str(d, 'siteId') === site.id);
  }

  private mac(d: Doc | undefined, key: string): string | undefined {
    const text = this.str(d, key);
    return text ? (normalizeMac(text) ?? undefined) : undefined;
  }

  private id(d: Doc): string {
    return this.str(d, 'id') ?? '';
  }

  /** On, unless it says it is not. */
  private on(d: Doc, key = 'status'): boolean {
    return this.bool(d, key) !== false;
  }

  /** "ER7206" of "ER7206 v2.0". */
  private modelOf(d: Doc | undefined): string | undefined {
    this.used(d, 'model', 'modelName', 'modelVersion');
    return this.str(d, 'modelName') ?? this.str(d, 'model')?.replace(/\s+v[\d.]+$/i, '');
  }

  private versionOf(d: Doc | undefined): string | undefined {
    this.used(d, 'version', 'firmwareVersion');
    return this.str(d, 'version') ?? this.str(d, 'firmwareVersion')?.split(' ')[0];
  }

  /** With several sites, the names of the others end with the site. */
  private ifName(site: Site, name: string): string {
    return site !== this.sites[0] ? `${name} (${site.context.name})` : name;
  }

  private readSite(site: Site) {
    const c = site.context;
    c.addresses.push({
      name: 'any',
      type: 'subnet',
      subnet: { ip: '0.0.0.0', prefix: 0 },
      inline: true,
      src: [],
    });
    if (site.gateway) this.used(site.gateway, 'name', 'type', 'mac', 'ip', 'sn');
    this.readNetworks(site);
    if (site.gateway) {
      this.readWans(site);
      this.gatewayPorts(site);
      this.readTunnels(site);
      this.readRoutes(site);
    }
    this.readGroups(site);
    if (site.gateway) this.readPolicyRoutes(site);
    this.readSwitches(site);
    this.readWireless(site);
    this.readRules(site);
  }

  // ---- networks ----

  private readNetworks(site: Site) {
    const c = site.context;
    for (const d of this.docs('lan-networks', site)) {
      const id = this.id(d);
      const name = this.str(d, 'name') ?? id;
      const vlan = this.num(d, 'vlan');
      const list = this.str(d, 'vlans');
      const vlans = [
        ...(vlan !== undefined ? [vlan] : []),
        ...(this.num(d, 'vlanType') === 1 && list
          ? (portRanges(list) ?? []).flatMap((r) =>
              Array.from({ length: Math.min(4094, r.high) - r.low + 1 }, (_, n) => r.low + n),
            )
          : []),
      ];
      this.used(d, 'id', 'name', 'purpose', 'vlan', 'vlanType', 'vlans', 'gatewaySubnet');
      this.used(d, 'interfaceIds', 'isolation', 'allowInternetAccess', 'primary');
      // Its address is the one of the gateway: where there is none, nobody has it.
      const subnet = site.gateway ? this.str(d, 'gatewaySubnet') : undefined;
      const p = subnet ? parsePrefix(subnet) : null;
      const iface: Interface = {
        name: this.ifName(site, name),
        kind: vlan !== undefined ? 'svi' : 'virtual',
        shutdown: false,
        context: c.name,
        ipv4: p ? [{ ip: subnet!.split('/')[0]!, prefix: p.prefix }] : [],
        ...(vlan !== undefined ? { vlanId: vlan } : {}),
        src: this.docSrc(d),
      };
      site.networks.set(id, { doc: d, id, name, vlans, iface, ...(vlan ? { vlan } : {}) });
      this.interfaces.push(iface);
    }
  }

  /** The network the ports without a profile are in. */
  private primary(site: Site): Network | undefined {
    const all = [...site.networks.values()];
    return all.find((n) => this.bool(n.doc, 'primary')) ?? all.find((n) => n.vlan === 1) ?? all[0];
  }

  /** The address of a network: its subnet, also when a switch has it and not the gateway. */
  private networkAddress(site: Site, id: string): string | null {
    const network = site.networks.get(id);
    if (!network) return null;
    const c = site.context;
    const name = `${network.name} net`;
    if (c.addresses.some((a) => a.name === name)) return name;
    const own = this.docs('switches/networks', site)
      .filter((d) => this.num(d, 'vlan') === network.vlan)
      .flatMap((d) => this.sviAddress(d));
    const a = network.iface.ipv4[0] ?? own[0];
    c.addresses.push({
      name,
      inline: true,
      src: [],
      ...(a
        ? { type: 'subnet', subnet: { ip: networkIp(a.ip, a.prefix), prefix: a.prefix } }
        : { type: 'dynamic' }),
    });
    return name;
  }

  // ---- WAN and ports of the gateway ----

  private readWans(site: Site) {
    const c = site.context;
    const [d] = this.docs('internet', site);
    if (!d) return;
    this.frame(d, 'wanPortSettings');
    const balance = this.object(d['wanLoadBalance']);
    this.used(d, 'wanLoadBalance');
    const backup =
      this.bool(balance, 'linkBackup') === true ? this.str(balance, 'backupWan') : undefined;
    for (const w of this.array(d, 'wanPortSettings')) {
      const id = this.str(w, 'id') ?? this.str(w, 'portId') ?? '';
      const port = this.str(w, 'portName') ?? id;
      const description = this.str(w, 'portDescription');
      this.used(w, 'id', 'portId', 'portName', 'portDescription');
      const v4 = this.object(w['wanPortIpv4Setting']);
      this.frame(w, 'wanPortIpv4Setting');
      this.used(v4, 'protoType');
      const type = WAN_TYPES[this.num(v4, 'protoType') ?? 1] ?? 'dhcp';
      const fixed = type === 'static' ? this.object(v4?.['ipv4Static']) : null;
      if (fixed) this.used(v4, 'ipv4Static');
      const ip = this.str(fixed, 'ipAddress');
      const gateway = this.str(fixed, 'defaultGateway');
      const prefix = maskToPrefix(this.str(fixed, 'subnetMask') ?? '');
      const iface: Interface = {
        name: this.ifName(site, port),
        kind: 'physical',
        ...(description ? { description } : {}),
        shutdown: false,
        context: c.name,
        role: 'wan',
        ipv4: ip && isIpv4(ip) ? [{ ip, prefix: prefix ?? 32 }] : [],
        ...(fixed ? {} : { dhcpClient: true, addressingMode: type }),
        src: this.docSrc(w),
      };
      site.wans.set(id, iface);
      this.interfaces.push(iface);
      c.routing.statics.push({
        dst: { ip: '0.0.0.0', prefix: 0 },
        ...(gateway && isIpv4(gateway) ? { gateway } : {}),
        device: iface.name,
        distance: id === backup ? 2 : 1,
        enabled: true,
        kind: 'route',
        src: this.docSrc(w),
        ...(gateway ? {} : { defaults: ['gateway'] }),
        unverified: ['distance'],
      });
    }
  }

  private gatewayPorts(site: Site) {
    const settings = this.docs('internet', site).flatMap((d) =>
      this.array(this.object(d['osgPortInfo']) ?? undefined, 'wanLanPortSettings'),
    );
    const uuid = new Map(
      settings.map((s) => [this.str(s, 'portName') ?? '', this.str(s, 'portUuid') ?? '']),
    );
    const listed = this.docs('gateways/ports', site);
    const ports = listed.length > 0 ? listed : settings;
    const networks = [...site.networks.values()].filter((n) => n.vlans.length > 0);
    const primary = this.primary(site);
    ports.forEach((d, i) => {
      const number = this.num(d, 'port') ?? i + 1;
      const label = this.str(d, 'name') ?? this.str(d, 'portName') ?? `Port ${number}`;
      const name = this.ifName(site, label);
      this.used(d, 'port', 'name', 'portName', 'portUuid', 'mode', 'type', 'physicalType');
      site.ports.set(number, name);
      const position = {
        member: 1,
        slot: 0,
        port: number,
        uplink: (this.num(d, 'physicalType') ?? 0) > 0,
      };
      const wan = [...site.wans.values()].find((w) => w.name === name);
      if (wan) {
        wan.position = position;
        return;
      }
      const lan = this.num(d, 'mode') === 1;
      const id = uuid.get(label);
      const here = networks.filter((n) => {
        const ids = this.strings(n.doc, 'interfaceIds');
        return n.iface.ipv4.length > 0 && (ids.length === 0 || !id || ids.includes(id));
      });
      const native = here.includes(primary!) ? primary : undefined;
      const tagged = here.filter((n) => n !== native).flatMap((n) => n.vlans);
      this.interfaces.push({
        name,
        kind: 'physical',
        shutdown: false,
        ipv4: [],
        context: site.context.name,
        position,
        ...(lan && here.length > 0
          ? { switchport: portMode(native?.vlan ?? 1, vlanSet(tagged)) }
          : {}),
        src: this.docSrc(d),
      });
    });
  }

  // ---- VPN ----

  private readTunnels(site: Site) {
    const c = site.context;
    const tunnel = (d: Doc, id: string, description: string, address?: string): Interface => {
      const p = address ? parsePrefix(address.includes('/') ? address : `${address}/32`) : null;
      const iface: Interface = {
        name: this.ifName(site, this.str(d, 'name') ?? id),
        kind: 'tunnel',
        description,
        shutdown: !this.on(d),
        context: c.name,
        ipv4: p ? [{ ip: address!.split('/')[0]!, prefix: p.prefix }] : [],
        src: this.docSrc(d),
      };
      this.used(d, 'id', 'name', 'status');
      site.tunnels.set(id, iface);
      this.interfaces.push(iface);
      return iface;
    };
    const route = (d: Doc, key: string, iface: Interface, enabled = !iface.shutdown) => {
      this.used(d, key);
      for (const remote of this.strings(d, key)) {
        const dst = parsePrefix(remote.includes('/') ? remote : `${remote}/32`);
        if (!dst) continue;
        const src = this.fieldSrc(d, key);
        c.routing.statics.push({ dst, device: iface.name, enabled, kind: 'route', src });
      }
    };
    for (const d of this.docs('vpn/site-to-site-vpns', site)) {
      const wireguard = this.num(d, 'vpnType') === 4;
      this.used(d, 'vpnType', 'siteVpnType', 'wans', 'networkType', 'networkList');
      this.used(d, 'customNetwork', 'remoteIp', 'remoteSiteName');
      const iface = tunnel(d, this.id(d), wireguard ? 'wireguard' : 'ipsec');
      route(d, 'remoteSubnet', iface);
      for (const peer of this.array(d, 'peers')) route(peer, 'remoteSubnet', iface);
      if (!wireguard) this.readIpsec(site, d, iface);
    }
    for (const d of this.docs('vpn/wireguards', site)) {
      this.used(d, 'localIp');
      tunnel(d, this.id(d), 'wireguard', this.str(d, 'localIp'));
    }
    for (const d of this.docs('vpn/wireguard-peers', site)) {
      const iface = site.tunnels.get(this.str(d, 'interfaceId') ?? '');
      this.used(d, 'interfaceId', 'name', 'status', 'endPoint');
      if (iface) route(d, 'allowAddress', iface, !iface.shutdown && this.on(d));
    }
  }

  private readIpsec(site: Site, d: Doc, iface: Interface) {
    const a = this.object(d['advancedSetting']);
    this.frame(d, 'advancedSetting');
    this.used(a, 'keyExchangeVersion', 'exchangeMode', 'phase1Proposal1', 'phase1Proposal2');
    this.used(a, 'phase1Proposal3', 'phase2Proposal2', 'phase2Proposal3', 'pfs', 'saLifetime');
    this.used(a, 'saLifetime2', 'dpd');
    const proposal = (phase: 1 | 2, hash: 1 | 2, cipher: 2 | 3): string[] => {
      const h = HASHES[this.num(a, `phase${phase}Proposal${hash}`) ?? -1];
      const e = CIPHERS[this.num(a, `phase${phase}Proposal${cipher}`) ?? -1];
      return h && e ? [`${e}-${h}`] : [];
    };
    const pfs = this.num(a, 'pfs') ?? 0;
    const local =
      this.num(d, 'networkType') === 1
        ? this.array(d, 'customNetwork').map((n) => `${this.str(n, 'ip')}/${this.str(n, 'mask')}`)
        : this.strings(d, 'networkList').flatMap((id) => {
            const [address] = site.networks.get(id)?.iface.ipv4 ?? [];
            return address ? [`${networkIp(address.ip, address.prefix)}/${address.prefix}`] : [];
          });
    const phase2: IpsecPhase2 = {
      name: iface.name,
      proposals: proposal(2, 2, 3),
      dhgrp: pfs > 0 ? [PFS_GROUPS[pfs] ?? pfs] : [],
      pfs: pfs > 0,
      autoNegotiate: true,
      ...(this.num(a, 'saLifetime2') ? { keylifeSeconds: this.num(a, 'saLifetime2')! } : {}),
      src: this.docSrc(d),
    };
    // Every network of here with every one of there.
    const pairs = local.flatMap((srcSubnet) =>
      this.strings(d, 'remoteSubnet').map((dstSubnet) => ({ srcSubnet, dstSubnet })),
    );
    const wan = this.strings(d, 'wans')
      .map((id) => site.wans.get(id))
      .find((w) => w !== undefined);
    const peer = this.str(d, 'remoteIp');
    const known = peer !== undefined && isIpv4(peer) && peer !== '0.0.0.0';
    const dh = DH_GROUPS[this.num(a, 'phase1Proposal3') ?? -1];
    const proposals = proposal(1, 1, 2);
    site.context.ipsec.push({
      name: iface.name,
      ...(wan ? { interface: wan.name } : {}),
      type: known ? 'static' : 'dynamic',
      ...(known ? { remoteGw: peer } : {}),
      ikeVersion: this.num(a, 'keyExchangeVersion') === 1 ? 2 : 1,
      proposals,
      dhgrp: dh ? [dh] : [],
      netDevice: true,
      addRoute: false,
      authMethod: 'psk',
      ...(this.num(a, 'saLifetime') ? { keylife: this.num(a, 'saLifetime')! } : {}),
      phase2:
        pairs.length > 0
          ? pairs.map((pair, n) => ({
              ...phase2,
              ...pair,
              ...(pairs.length > 1 ? { name: `${iface.name}-${n + 1}` } : {}),
            }))
          : [phase2],
      src: this.docSrc(d),
      ...(proposals.length > 0 ? {} : { unverified: ['proposals'] }),
    });
  }

  // ---- routes ----

  private staticRoute(d: Doc, rest: Partial<StaticRoute>): StaticRoute[] {
    const hop = this.str(d, 'nextHopIp');
    const name = this.str(d, 'name');
    this.used(d, 'id', 'name', 'status', 'destinations', 'nextHopIp');
    return this.strings(d, 'destinations').flatMap((text) => {
      const dst = parsePrefix(text.includes('/') ? text : `${text}/32`);
      if (!dst) return [];
      return [
        {
          dst,
          ...(hop && isIpv4(hop) ? { gateway: hop } : {}),
          ...(name ? { name } : {}),
          enabled: this.on(d),
          kind: 'route' as const,
          src: this.docSrc(d),
          ...rest,
        },
      ];
    });
  }

  private readRoutes(site: Site) {
    for (const d of this.docs('routing/static-routings', site)) {
      this.used(d, 'routeType', 'interfaceId', 'interfaceType', 'metric');
      const id = this.str(d, 'interfaceId') ?? '';
      const iface =
        this.num(d, 'routeType') === 1
          ? (site.wans.get(id) ?? site.networks.get(id)?.iface ?? site.tunnels.get(id))
          : undefined;
      const distance = this.num(d, 'metric');
      site.context.routing.statics.push(
        ...this.staticRoute(d, {
          ...(iface ? { device: iface.name } : {}),
          ...(distance !== undefined ? { distance } : {}),
        }),
      );
    }
  }

  private readPolicyRoutes(site: Site) {
    const c = site.context;
    const docs = this.docs('routing/policy-routings', site);
    const list = docs.sort((a, b) => (this.num(a, 'index') ?? 0) - (this.num(b, 'index') ?? 0));
    for (const d of list) {
      this.used(d, 'id', 'name', 'index', 'status', 'protocols', 'interfaceType', 'interfaceId');
      this.used(d, 'wanPortIds', 'vpnIds');
      const id = [this.str(d, 'interfaceId'), ...this.strings(d, 'wanPortIds')].find(Boolean) ?? '';
      const out = site.wans.get(id) ?? site.tunnels.get(this.strings(d, 'vpnIds')[0] ?? id);
      const gateway = c.routing.statics.find(
        (r) => out && r.device === out.name && r.dst.prefix === 0,
      )?.gateway;
      const source = this.side(site, d, 'source');
      const destination = this.side(site, d, 'destination');
      const [protocol] = this.protocols(d);
      const comment = this.str(d, 'name');
      c.routing.policyRoutes.push({
        id: String(c.routing.policyRoutes.length + 1),
        inputDevices: [],
        srcaddr: source.names,
        dstaddr: destination.names,
        ...(protocol !== undefined ? { protocol } : {}),
        ...(gateway ? { gateway } : {}),
        ...(out ? { outputDevice: out.name } : {}),
        enabled: this.on(d),
        ...(comment ? { comment } : {}),
        src: this.docSrc(d),
      });
    }
  }

  // ---- groups ----

  private readGroups(site: Site) {
    const c = site.context;
    for (const d of this.docs('profiles/groups', site)) {
      const type = this.num(d, 'type') ?? 0;
      const id = this.str(d, 'id') ?? this.str(d, 'groupId') ?? '';
      const name = this.str(d, 'name') ?? id;
      this.used(d, 'id', 'groupId', 'name', 'type', 'ipList', 'portList', 'portType');
      this.used(d, 'countryList', 'domainName', 'domainNamePort', 'macAddressList');
      const members =
        type === 0 || type === 1
          ? this.array(d, 'ipList').map((e) => {
              const [ip, mask] = [this.str(e, 'ip') ?? '', this.num(e, 'mask') ?? 32];
              return this.inlineAddress(c, mask === 32 ? ip : `${networkIp(ip, mask)}/${mask}`);
            })
          : type === 7
            ? this.domains(d).map((domain) => this.inlineAddress(c, domain))
            : type === 5
              ? this.strings(d, 'countryList').map((country) =>
                  this.unknownAddress(c, country, 'geography'),
                )
              : [];
      const ports =
        type === 1 && this.num(d, 'portType') !== 1 ? this.strings(d, 'portList').join(',') : '';
      site.groups.set(id, { doc: d, name, type, members, ...(ports ? { ports } : {}) });
      if (members.length > 0) {
        c.addressGroups.push({ name, members, exclude: [], src: this.docSrc(d) });
      }
    }
  }

  private domains(d: Doc): string[] {
    const plain = this.strings(d, 'domainName');
    return plain.length > 0
      ? plain
      : this.array(d, 'domainNamePort').flatMap((x) => this.str(x, 'address') ?? []);
  }

  /** What cannot be known from here: a country, the MAC addresses, a group that is not there. */
  private unknownAddress(c: LogicalContext, name: string, type: string): string {
    if (!c.addresses.some((a) => a.name === name)) {
      c.addresses.push({ name, type, inline: true, src: [] });
    }
    return name;
  }

  // ---- rules ----

  private protocols(d: Doc): number[] {
    const many = d['protocols'];
    const list = Array.isArray(many) ? many : [d['protocol'] ?? ANY_PROTOCOL];
    const numbers = list.flatMap((n) => (typeof n === 'number' ? [n] : []));
    return numbers.includes(ANY_PROTOCOL) ? [] : numbers;
  }

  /** The source or the destination of a rule. */
  private side(site: Site, d: Doc, which: 'source' | 'destination'): Side {
    const c = site.context;
    const type = this.num(d, `${which}Type`) ?? 0;
    const ids = this.strings(d, `${which}Ids`);
    this.used(d, `${which}Type`, `${which}Ids`);
    const any = { names: ['any'], negate: false, text: 'any' };
    if ([6, 7, 14, 15].includes(type)) return { ...any, v6: true };
    if (ids.length === 0) return any;
    if (type === 4) {
      // Who is on the Wi-Fi: its network is known, not whether a client is on the cable.
      const ssids = this.docs('wireless-network/ssids', site).filter((s) =>
        ids.includes(this.id(s) || (this.str(s, 'ssidId') ?? '')),
      );
      const names = ssids.flatMap((s) => {
        const network = this.ssidNetwork(site, s);
        const name = network && this.networkAddress(site, network.id);
        return name ? [name] : [];
      });
      const text = ssids.map((s) => this.str(s, 'name') ?? '').join(', ');
      return {
        names: names.length === ssids.length && names.length > 0 ? [...new Set(names)] : ['any'],
        negate: false,
        text,
        appliedTo: `SSID ${text}`,
      };
    }
    const network = type === 0 || type === 11;
    const groups = ids.map((id) => site.groups.get(id));
    const names = ids.map((id, n) => {
      if (network) return this.networkAddress(site, id) ?? this.unknownAddress(c, id, 'dynamic');
      const group = groups[n];
      return group && group.members.length > 0
        ? group.name
        : this.unknownAddress(c, group?.name ?? id, 'dynamic');
    });
    const ports = groups.flatMap((g) => g?.ports ?? []).join(',');
    return {
      names,
      negate: type >= 11 && type <= 13,
      text: names.map((n) => n.replace(/ net$/, '')).join(', '),
      ...(ports ? { ports } : {}),
    };
  }

  /** The services of a rule: each protocol, with the ports of the two sides. */
  private services(c: LogicalContext, protocols: number[], to?: string, from?: string): string[] {
    if (protocols.length === 0 && !to && !from) return [this.inlineService(c, 'all')];
    const names =
      protocols.length > 0 ? protocols.map((p) => PROTOCOLS[p] ?? String(p)) : ['tcp_udp'];
    return names.map((proto) => {
      if (!/tcp|udp/.test(proto) || !from) return this.inlineService(c, proto, to);
      const all = [{ low: 1, high: 65535 }];
      const list = (portRanges(from) ?? all).flatMap((src) =>
        ((to && portRanges(to)) || all).map((dst) => ({ src, dst })),
      );
      return this.service(c, `${proto}/${to ?? '*'} (${from})`, {
        protocol: 'TCP/UDP/SCTP',
        tcp: proto.startsWith('tcp') ? list : [],
        udp: proto.endsWith('udp') ? list : [],
      });
    });
  }

  private rule(
    site: Site,
    d: Doc,
    ruleset: string,
    place: { srcintf?: string[]; dstintf?: string[]; stage?: 'local'; appliedTo?: string[] },
    sides?: { source: Side; destination: Side; log: boolean },
  ): FirewallPolicy[] {
    const c = site.context;
    const source = sides?.source ?? this.side(site, d, 'source');
    const destination = sides?.destination ?? this.side(site, d, 'destination');
    this.used(d, 'id', 'index', 'description', 'status', 'policy', 'protocols', 'protocol');
    this.used(d, 'syslog', 'timeRangeId', 'stateMode', 'states');
    if (source.v6 || destination.v6) return [];
    const index = this.num(d, 'index') ?? 0;
    const service = this.services(c, this.protocols(d), destination.ports, source.ports);
    const accept = this.num(d, 'policy') === 1;
    const states = this.object(d['states']);
    const state =
      this.num(d, 'stateMode') === 1 && states
        ? (['new', 'established', 'related', 'invalid'] as ConnectionState[]).filter(
            (s) => this.bool(states, s === 'new' ? 'stateNew' : s) === true,
          )
        : [];
    const appliedTo = [
      ...(place.appliedTo ?? []),
      ...[source.appliedTo, destination.appliedTo].filter((x) => x !== undefined),
    ];
    const {
      defaults: _d,
      unverified: _u,
      section: _s,
      ...base
    } = this.builtinPolicy(c, {
      id: 0,
      name: this.str(d, 'description') ?? `${ruleset} ${index}`,
      srcintf: place.srcintf ?? [],
      dstintf: place.dstintf ?? [],
      action: accept ? 'accept' : 'deny',
      local: place.stage === 'local',
      ruleset,
    });
    return [
      {
        ...base,
        enabled: this.on(d),
        text: `${ruleset} ${index} ${accept ? 'allow' : 'drop'} ${service.join(', ')} ${source.negate ? '!' : ''}${source.text} -> ${destination.negate ? '!' : ''}${destination.text}`,
        srcaddr: source.names,
        dstaddr: destination.names,
        srcaddrNegate: source.negate,
        dstaddrNegate: destination.negate,
        service,
        ...(state.length > 0 ? { state } : {}),
        ...(this.str(d, 'timeRangeId') ? { schedule: 'time range' } : {}),
        ...(appliedTo.length > 0 ? { appliedTo } : {}),
        logtraffic: (sides?.log ?? this.bool(d, 'syslog')) ? 'all' : 'disable',
        src: this.docSrc(d),
      },
    ];
  }

  private sorted(name: string, site: Site): Doc[] {
    return this.docs(name, site)
      .map((d, n) => ({ d, n, index: this.num(d, 'index') ?? 0 }))
      .sort((a, b) => a.index - b.index || a.n - b.n)
      .map(({ d }) => d);
  }

  private readRules(site: Site) {
    const c = site.context;
    c.implicit = 'accept';
    c.policyIdentity = 'name';
    const eap = this.sorted('acls/eap-acls', site).flatMap((d) => {
      const wifi = this.num(d, 'sourceType') === 4 || this.num(d, 'destinationType') === 4;
      return this.rule(site, d, OMADA_LAYERS.accessPoints, wifi ? {} : { appliedTo: ['Wi-Fi'] });
    });
    const osw = this.sorted('acls/osw-acls', site).flatMap((d) => {
      const appliedTo = this.boundTo(site, d);
      return this.rule(site, d, OMADA_LAYERS.switches, appliedTo ? { appliedTo } : {});
    });
    const own = site.gateway ? this.gatewayRules(site) : [];
    const layers = [
      { name: OMADA_LAYERS.accessPoints, rules: eap, there: eap.length > 0 },
      { name: OMADA_LAYERS.switches, rules: osw, there: osw.length > 0 },
      { name: OMADA_LAYERS.gateway, rules: own, there: site.gateway !== undefined },
    ].filter((l) => l.there);
    if (layers.length > 0) {
      c.layers = layers.map(({ name }) => ({ name, cleanup: 'accept', inline: false, src: [] }));
    }
    c.policies = layers.flatMap((l) => l.rules);
    c.policies.forEach((p, i) => {
      p.id = p.order = i + 1;
      const line = p.src[0]?.[0];
      const where = { ...(line ? { line } : {}), context: c.name };
      if (!p.enabled) this.warnings.push({ code: 'policy-disabled', ...where });
      else if (
        // Only the gateway can write what its rules let through.
        p.ruleset === OMADA_LAYERS.gateway &&
        p.action === 'accept' &&
        p.logtraffic === 'disable' &&
        !p.defaults?.includes('action') &&
        !p.natRule
      )
        this.warnings.push({ code: 'policy-no-log', ...where });
    });
  }

  /** The ports or the VLANs a rule of the switches is only on. */
  private boundTo(site: Site, d: Doc): string[] | null {
    const type = this.num(d, 'bindingType') ?? 0;
    this.used(d, 'bindingType', 'networkId', 'customAclPorts', 'customAclDevices');
    this.used(d, 'customAclOsws', 'customAclStacks');
    const nameOf = (mac?: string, stack?: string) => {
      const list = [...this.docs('stacks', site), ...this.docs('devices', site)];
      const found = list.find(
        (x) => (stack && this.id(x) === stack) || (mac && this.str(x, 'mac') === mac),
      );
      return this.str(found, 'name') ?? mac ?? stack ?? '';
    };
    if (type === 1) {
      return this.array(d, 'customAclPorts').flatMap((p) => {
        const device = nameOf(this.str(p, 'mac'), this.str(p, 'stackId'));
        const standard = this.strings(p, 'standardCustomPortIds');
        const numbers = (key: string) => {
          const v = p[key];
          return Array.isArray(v)
            ? v.flatMap((n) => (typeof n === 'number' ? [String(n)] : []))
            : [];
        };
        const ports = standard.length > 0 ? standard : numbers('customPortIds');
        return [
          ...ports.map((n) => omadaInterfaceName(n)),
          ...numbers('customLagIds').map((n) => `LAG ${n}`),
        ].map((port) => `${device} ${port}`);
      });
    }
    if (type !== 3) return null;
    const network = site.networks.get(this.str(d, 'networkId') ?? '');
    return [network ? `VLAN ${network.vlan ?? ''} ${network.name}`.replace('  ', ' ') : 'VLAN'];
  }

  private gatewayRules(site: Site): FirewallPolicy[] {
    const c = site.context;
    const name = OMADA_LAYERS.gateway;
    const zone = (label: string, members: string[]) => {
      if (members.length === 0) return undefined;
      // A zone named as an interface would match that interface.
      const taken = this.interfaces.some((i) => i.name === label);
      const z = { name: taken ? `${label} (zone)` : label, interfaces: members, src: [] };
      c.zones.push(z);
      return z.name;
    };
    const networks = [...site.networks.values()].filter((n) => n.iface.ipv4.length > 0);
    const lan = zone(
      'LAN',
      networks.map((n) => n.iface.name),
    );
    const wan = zone(
      'WAN',
      [...site.wans.values()].map((w) => w.name),
    );
    zone(
      'VPN',
      [...site.tunnels.values()].map((t) => t.name),
    );
    const names = (z: string | undefined) => (z ? [z] : []);
    const out: FirewallPolicy[] = [];
    const [mode] = this.docs('acls/osg-config-mode', site);
    this.used(mode, 'mode');
    if (this.num(mode, 'mode') === 1) {
      for (const d of this.sorted('acls/osg-custom-acls', site))
        out.push(...this.customRule(site, d, names(lan), names(wan)));
    } else {
      for (const d of this.sorted('acls/osg-acls', site)) {
        const direction = this.object(d['direction']);
        this.used(d, 'direction');
        const from = [
          ...this.strings(direction, 'wanInIds').flatMap((id) => site.wans.get(id)?.name ?? []),
          ...this.strings(direction, 'vpnInIds').flatMap((id) => site.tunnels.get(id)?.name ?? []),
        ];
        const places = [
          ...(this.bool(direction, 'lanToLan')
            ? [{ srcintf: names(lan), dstintf: names(lan) }]
            : []),
          ...(this.bool(direction, 'lanToWan')
            ? [{ srcintf: names(lan), dstintf: names(wan) }]
            : []),
          ...(from.length > 0 ? [{ srcintf: from }] : []),
        ];
        for (const place of places) out.push(...this.rule(site, d, name, place));
      }
    }
    out.push(...this.readNat(site));
    // What the gateway does of its own, to be confirmed.
    const builtin = (
      label: string,
      srcintf: string[],
      dstintf: string[],
      action: 'accept' | 'deny',
    ) =>
      this.builtinPolicy(c, {
        id: 0,
        name: label,
        srcintf,
        dstintf,
        action,
        local: false,
        ruleset: name,
      });
    if (wan) {
      out.push({
        ...builtin('Allow Return Traffic', [wan], [], 'accept'),
        state: ['established', 'related'],
      });
      out.push(builtin('Block Incoming Traffic', [wan], [], 'deny'));
    }
    for (const n of networks) {
      if (this.bool(n.doc, 'isolation') && lan) {
        const others = networks.filter((o) => o !== n).map((o) => o.iface.name);
        if (others.length > 0) {
          out.push({
            ...builtin(`Network Isolation ${n.name}`, [n.iface.name], others, 'deny'),
            state: ['new'],
            src: this.fieldSrc(n.doc, 'isolation'),
          });
          out.push({
            ...builtin(`Network Isolation ${n.name}`, others, [n.iface.name], 'deny'),
            state: ['new'],
            src: this.fieldSrc(n.doc, 'isolation'),
          });
        }
      }
      if (this.bool(n.doc, 'allowInternetAccess') === false && wan) {
        out.push({
          ...builtin(`No Internet Access ${n.name}`, [n.iface.name], [wan], 'deny'),
          src: this.fieldSrc(n.doc, 'allowInternetAccess'),
        });
      }
    }
    return out;
  }

  /** A rule with its addresses written in it, not taken from the profiles. */
  private customRule(site: Site, d: Doc, lan: string[], wan: string[]): FirewallPolicy[] {
    const side = (which: 'source' | 'destination'): Side => {
      this.used(d, `${which}List`, `${which}Port`);
      const list = this.strings(d, `${which}List`).filter((x) => !/^(any|all)$/i.test(x));
      const ports = this.str(d, `${which}Port`);
      if (list.some((x) => x.includes(':')))
        return { names: [], negate: false, text: '', v6: true };
      return {
        names: list.length > 0 ? list.map((x) => this.inlineAddress(site.context, x)) : ['any'],
        negate: false,
        text: list.join(', ') || 'any',
        ...(ports && !/^(any|all)$/i.test(ports) ? { ports } : {}),
      };
    };
    this.used(d, 'direction', 'logStatus');
    const place = [
      { srcintf: lan, dstintf: lan },
      { srcintf: lan, dstintf: wan },
      { srcintf: wan, dstintf: lan },
      { stage: 'local' as const },
    ][this.num(d, 'direction') ?? 0];
    return this.rule(site, d, OMADA_LAYERS.gateway, place ?? {}, {
      source: side('source'),
      destination: side('destination'),
      log: this.bool(d, 'logStatus') === true,
    });
  }

  // ---- NAT ----

  /** The NAT, and the rules that let in what it forwards. */
  private readNat(site: Site): FirewallPolicy[] {
    const c = site.context;
    const rules: NatRule[] = [];
    const allow: FirewallPolicy[] = [];
    const push = (rule: Omit<NatRule, 'order' | 'section'>) =>
      rules.push({ ...rule, section: 'manual', order: rules.length + 1 });
    const letIn = (d: Doc, name: string, ingress: string[], from: string[] = []) =>
      allow.push({
        ...this.builtinPolicy(c, {
          id: 0,
          name,
          srcintf: ingress,
          dstintf: [],
          action: 'accept',
          local: false,
          ruleset: OMADA_LAYERS.gateway,
        }),
        enabled: this.on(d),
        ...(from.length > 0 ? { srcaddr: from } : {}),
        natRule: name,
        src: this.docSrc(d),
      });
    const wansOf = (d: Doc, key: string) => {
      const ids = this.strings(d, key);
      return ids.length > 0
        ? ids.flatMap((id) => site.wans.get(id) ?? [])
        : [...site.wans.values()];
    };
    for (const d of this.docs('nat/port-forwardings', site)) {
      this.used(d, 'id', 'name', 'status', 'from', 'limitedAddresses', 'interfaceWanPortId');
      this.used(d, 'externalPort', 'forwardIp', 'forwardPort', 'protocol', 'dMZ', 'wanIps');
      const target = this.str(d, 'forwardIp');
      if (!target) continue;
      const name = this.str(d, 'name') ?? this.id(d);
      const wans = wansOf(d, 'interfaceWanPortId');
      const ingress = wans.map((w) => w.name);
      const written = this.array(d, 'wanIps').flatMap((x) => this.str(x, 'ip') ?? []);
      const addresses = written.length > 0 ? written : wans.flatMap((w) => w.ipv4.map((a) => a.ip));
      const everything = this.bool(d, 'dMZ') === true;
      const proto = ['tcp_udp', 'tcp', 'udp'][this.num(d, 'protocol') ?? 0] ?? 'tcp_udp';
      const port = everything ? undefined : this.str(d, 'externalPort');
      const inside = everything ? undefined : this.str(d, 'forwardPort');
      const from =
        this.num(d, 'from') === 1
          ? this.strings(d, 'limitedAddresses').map((a) => this.inlineAddress(c, a))
          : [];
      push({
        type: 'dynamic',
        direction: 'destination',
        oneWay: true,
        name,
        ...(ingress.length > 0 ? { ingressInterfaces: ingress } : {}),
        originalSource: { names: from },
        ...(addresses.length > 0
          ? { originalDestination: { names: addresses.map((a) => this.inlineAddress(c, a)) } }
          : {}),
        translatedDestination: { names: [this.inlineAddress(c, target)] },
        ...(everything ? {} : { originalService: this.inlineService(c, proto, port) }),
        ...(inside && inside !== port
          ? { translatedService: this.inlineService(c, proto, inside) }
          : {}),
        enabled: this.on(d),
        text: `port forward ${name}: ${everything ? 'all' : `${proto} ${port ?? ''}`} -> ${target}${inside ? `:${inside}` : ''}`,
        src: this.docSrc(d),
      });
      letIn(d, name, ingress, from);
    }
    for (const d of this.docs('nat/one-to-one-nats', site)) {
      this.used(d, 'id', 'name', 'status', 'externalIp', 'internalIp', 'interfaceIds', 'dmz');
      this.used(d, 'description');
      const [outside, inside] = [this.str(d, 'externalIp'), this.str(d, 'internalIp')];
      if (!outside || !inside) continue;
      const name = this.str(d, 'name') ?? this.id(d);
      const wans = wansOf(d, 'interfaceIds');
      push({
        type: 'static',
        name,
        ...(wans[0] ? { mappedInterface: wans[0].name } : {}),
        originalSource: { names: [this.inlineAddress(c, inside)] },
        translatedSource: { names: [this.inlineAddress(c, outside)] },
        enabled: this.on(d),
        text: `one-to-one ${name}: ${inside} <-> ${outside}`,
        src: this.docSrc(d),
      });
      if (this.bool(d, 'dmz'))
        letIn(
          d,
          name,
          wans.map((w) => w.name),
        );
    }
    for (const d of this.docs('wired-networks/disable-nats', site)) {
      this.used(d, 'id', 'name', 'status', 'interface', 'lanList');
      const wan = site.wans.get(this.str(d, 'interface') ?? '');
      const names = this.strings(d, 'lanList').flatMap((id) => this.networkAddress(site, id) ?? []);
      const name = this.str(d, 'name') ?? this.id(d);
      push({
        type: 'dynamic',
        direction: 'source',
        oneWay: true,
        name,
        ...(wan ? { egressInterfaces: [wan.name] } : {}),
        originalSource: { names },
        identity: true,
        enabled: this.on(d),
        text: `no nat ${name} on ${wan?.name ?? 'any'}`,
        src: this.docSrc(d),
      });
    }
    // The networks go out of every WAN with its address.
    for (const wan of site.wans.values()) {
      push({
        type: 'dynamic',
        direction: 'source',
        oneWay: true,
        name: `masquerade ${wan.name}`,
        egressInterfaces: [wan.name],
        originalSource: { names: [] },
        translatedSource: { names: [], interface: true },
        enabled: true,
        text: `masquerade on ${wan.name}`,
        defaults: ['translatedSource'],
        src: [],
      });
    }
    if (rules.length > 0) c.natRules = rules;
    return allow;
  }

  // ---- switches ----

  private readSwitches(site: Site) {
    const devices = this.docs('devices', site);
    const all: SwitchOf[] = [];
    const inStack = new Set<Doc>();
    for (const stack of this.docs('stacks', site)) {
      const macs = this.array(stack, 'member').map((m) => this.str(m, 'mac'));
      const master = this.str(stack, 'masterMac');
      const members = devices
        .filter((d) => macs.includes(this.str(d, 'mac')))
        .sort(
          (a, b) => Number(this.str(b, 'mac') === master) - Number(this.str(a, 'mac') === master),
        );
      for (const m of members) inStack.add(m);
      this.used(stack, 'id', 'name', 'masterMac', 'member');
      if (members.length > 0) all.push({ site, stack, devices: members, key: this.id(stack) });
    }
    for (const d of devices) {
      if (this.str(d, 'type') !== 'switch' || inStack.has(d)) continue;
      all.push({ site, devices: [d], key: this.str(d, 'mac') ?? '' });
    }
    for (const sw of all) this.readSwitch(sw);
  }

  /** What the answers say of a switch, by its address or by the ID of its stack. */
  private ofSwitch(sw: SwitchOf, name: string): Doc[] {
    return this.docs(name, sw.site).filter((d) =>
      sw.stack
        ? this.str(d, 'stackId') === sw.key
        : this.str(d, 'switchMac') === sw.key || this.str(d, 'mac') === sw.key,
    );
  }

  private sviAddress(d: Doc): { ip: string; prefix: number }[] {
    const own = this.object(d['ip']);
    if (this.num(own, 'mode') === 1) return [];
    const ip = this.str(own, 'ip');
    const prefix = maskToPrefix(this.str(own, 'netmask') ?? '');
    return ip && isIpv4(ip) && prefix !== null ? [{ ip, prefix }] : [];
  }

  private readSwitch(sw: SwitchOf) {
    const { site, stack } = sw;
    const [main] = sw.devices as [Doc];
    for (const d of sw.devices) this.used(d, 'name', 'type', 'mac', 'ip', 'sn');
    const { tagged, untagged } = this.portVlans(sw);
    const lags = new Map<string, Interface>();
    const ports: Interface[] = [];
    for (const d of this.ofSwitch(sw, 'switches/ports/overview')) {
      const at = this.object(d['standardPort']);
      const number = this.num(at, 'port') ?? this.num(d, 'port');
      if (number === undefined) continue;
      const unit = this.num(at, 'unit') ?? this.num(d, 'unit') ?? 1;
      const slot = this.num(at, 'slot') ?? 0;
      const name = omadaInterfaceName(`${unit}/${slot}/${number}`);
      this.used(d, 'switchMac', 'stackId', 'standardPort', 'port', 'unit', 'portName', 'disable');
      this.used(
        d,
        'operation',
        'lagSetting',
        'nativeNetworkId',
        'networkMode',
        'networkTagsSetting',
      );
      this.used(
        d,
        'profileId',
        'profileName',
        'profileOverrideEnable',
        'supportPoe',
        'poe',
        'type',
      );
      const label = this.str(d, 'portName');
      // The name it has when nobody gave it one.
      const description = label && !/^port\s*[\d/]+$/i.test(label) ? label : undefined;
      const profile = this.docs('lan-profiles', site).find(
        (p) => this.id(p) === this.str(d, 'profileId'),
      );
      const switchport = this.switchport(site, d, profile, {
        tagged: tagged.get(name),
        untagged: untagged.get(name),
      });
      const port: Interface = {
        name,
        kind: 'physical',
        shutdown: this.bool(d, 'disable') === true || this.num(profile, 'type') === 1,
        ipv4: [],
        position: { member: unit, slot, port: number, uplink: this.num(d, 'type') === 3 },
        ...(description ? { description } : {}),
        ...(switchport ? { switchport } : {}),
        ...(this.bool(d, 'supportPoe') && this.num(d, 'poe') === 1
          ? { poe: { mode: 'auto' } }
          : {}),
        src: this.docSrc(d),
      };
      const lag = this.object(d['lagSetting']);
      const id = this.str(lag, 'id') ?? this.str(lag, 'lagId');
      if (id && this.str(d, 'operation') === 'AGGREGATING') {
        const group = `LAG ${id}`;
        const type = this.num(lag, 'lagType');
        const known = lags.get(group) ?? {
          name: group,
          kind: 'lag' as const,
          shutdown: false,
          ipv4: [],
          members: [],
          ...(switchport ? { switchport } : {}),
          ...(description ? { description } : {}),
          src: this.docSrc(d),
        };
        known.members!.push(name);
        lags.set(group, known);
        port.lag = { group, mode: type === 1 ? 'on' : type === 4 ? 'passive' : 'active' };
      }
      ports.push(port);
    }
    const layer3 = this.layer3(sw);
    const mac = this.mac(main, 'mac');
    const model = this.modelOf(main);
    const version = this.versionOf(main);
    const ip = this.str(main, 'ip');
    const uplink = this.uplinkOf(site, main);
    this.switches.push({
      serial: this.str(main, 'sn') ?? mac ?? sw.key,
      name: this.str(stack, 'name') ?? this.str(main, 'name') ?? mac ?? 'switch',
      ...(model ? { model } : {}),
      ports: [...ports, ...lags.values()],
      platform: 'omada',
      ...(mac ? { mac } : {}),
      ...(sw.devices.length > 1
        ? {
            members: sw.devices.map((d) => ({
              serial: this.str(d, 'sn') ?? '',
              ...(this.modelOf(d) ? { model: this.modelOf(d)! } : {}),
              src: this.docSrc(d),
            })),
          }
        : {}),
      ...(version ? { version } : {}),
      ...(ip ? { ip } : {}),
      ...(this.sites.length > 1 ? { context: site.context.name } : {}),
      ...(uplink ? { uplink } : {}),
      ...(layer3 ? { layer3 } : {}),
      src: this.docSrc(stack ?? main),
    });
  }

  /** The VLANs of the ports, from what the controller says of each network. */
  private portVlans(sw: SwitchOf) {
    const tagged = new Map<string, number[]>();
    const untagged = new Map<string, number[]>();
    for (const d of this.ofSwitch(sw, 'networks/ports')) {
      const vlan = this.num(d, 'vlan');
      const ports = this.object(d['affectedPorts']);
      this.understoodAll(d);
      if (vlan === undefined || !ports) continue;
      const add = (map: Map<string, number[]>, kind: 'tag' | 'untag' | 'native') => {
        const standard = this.strings(ports, `${kind}StPorts`);
        const plain = ports[`${kind}Ports`];
        const names =
          standard.length > 0
            ? standard
            : Array.isArray(plain)
              ? plain.flatMap((n) => (typeof n === 'number' ? [String(n)] : []))
              : [];
        for (const name of names.map(omadaInterfaceName)) {
          map.set(name, [...(map.get(name) ?? []), vlan]);
        }
      };
      add(tagged, 'tag');
      add(untagged, 'native');
      // Known to the answer: a port in no list has no VLAN with a tag, and it is not unknown.
      add(untagged, 'untag');
    }
    return { tagged, untagged };
  }

  /** What a port does: what it says itself, or else its profile. */
  private switchport(
    site: Site,
    port: Doc,
    profile: Doc | undefined,
    seen: { tagged?: number[] | undefined; untagged?: number[] | undefined },
  ): Switchport | undefined {
    if (profile) {
      this.used(profile, 'id', 'name', 'type', 'nativeNetworkId', 'networkTagsSetting');
      this.used(profile, 'tagNetworkIds', 'untagNetworkIds', 'poe', 'flag');
    }
    const from = (key: string) => (port[key] !== undefined ? port : profile);
    const vlanOf = (id: string | undefined) => (id ? site.networks.get(id)?.vlan : undefined);
    const native =
      vlanOf(this.str(from('nativeNetworkId'), 'nativeNetworkId')) ??
      seen.untagged?.[0] ??
      this.primary(site)?.vlan;
    if (native === undefined) return undefined;
    if (this.num(port, 'networkMode') === 1) return portMode(native, vlanSet([]));
    const every = [...site.networks.values()].flatMap((n) => n.vlans);
    const custom = () =>
      seen.tagged ??
      // Known only from the profile, which the port may have changed.
      this.strings(profile, 'tagNetworkIds').flatMap((id) => site.networks.get(id)?.vlans ?? []);
    const setting = this.num(from('networkTagsSetting'), 'networkTagsSetting') ?? 0;
    const tags = setting === 0 ? every : setting === 1 ? [] : custom();
    return portMode(native, vlanSet(tags.filter((v) => v !== native)));
  }

  /** The VLAN interfaces and the routes of a switch that routes. */
  private layer3(sw: SwitchOf): ManagedSwitch['layer3'] {
    const interfaces = this.ofSwitch(sw, 'switches/networks').flatMap((d): Interface[] => {
      const vlan = this.num(d, 'vlan');
      this.used(d, 'switchMac', 'stackId', 'id', 'networkId', 'name', 'vlan', 'ip', 'status');
      this.used(d, 'mvlan');
      if (vlan === undefined) return [];
      const name = this.str(d, 'name');
      const ipv4 = this.sviAddress(d);
      return [
        {
          name: `Vlan${vlan}`,
          kind: 'svi',
          ...(name ? { description: name } : {}),
          shutdown: !this.on(d),
          ipv4,
          ...(ipv4.length === 0 ? { dhcpClient: true } : {}),
          vlanId: vlan,
          src: this.docSrc(d),
        },
      ];
    });
    const statics = this.ofSwitch(sw, 'switches/static-routings').flatMap((d) => {
      this.used(d, 'switchMac', 'stackId', 'distance', 'entryId', 'description');
      const distance = this.num(d, 'distance');
      return this.staticRoute(d, distance !== undefined ? { distance } : {});
    });
    return interfaces.length + statics.length > 0 ? { interfaces, statics } : undefined;
  }

  /** The device above, as the controller sees it. */
  private uplinkOf(site: Site, d: Doc): Uplink | undefined {
    const above = this.str(d, 'uplinkDeviceMac');
    if (!above) return undefined;
    this.used(d, 'uplinkDeviceMac', 'uplinkDeviceName', 'uplinkDevicePort');
    const raw = this.str(d, 'uplinkDevicePort');
    const gateway = site.gateway && this.str(site.gateway, 'mac') === above;
    const port = raw && gateway && /^\d+$/.test(raw) ? site.ports.get(Number(raw)) : raw;
    // A stack goes by the address of its master.
    const stack = this.docs('stacks', site).find((s) =>
      this.array(s, 'member').some((m) => this.str(m, 'mac') === above),
    );
    const mac = normalizeMac(this.str(stack, 'masterMac') ?? above);
    if (!mac) return undefined;
    return {
      mac,
      ...(port ? { port: gateway ? port : omadaInterfaceName(port) } : {}),
      src: this.fieldSrc(d, 'uplinkDeviceMac', 'uplinkDevicePort'),
    };
  }

  // ---- Wi-Fi ----

  private ssidNetwork(site: Site, d: Doc): Network | undefined {
    if (this.bool(d, 'vlanEnable') !== true) return this.primary(site);
    const vlan = this.num(d, 'vlanId');
    return [...site.networks.values()].find((n) => vlan !== undefined && n.vlans.includes(vlan));
  }

  private readWireless(site: Site) {
    for (const d of this.docs('devices', site)) {
      if (this.str(d, 'type') !== 'ap') continue;
      this.used(d, 'name', 'type', 'mac', 'ip', 'sn');
      const mac = this.mac(d, 'mac');
      const model = this.modelOf(d);
      const version = this.versionOf(d);
      const ip = this.str(d, 'ip');
      const uplink = this.uplinkOf(site, d);
      const ap: AccessPoint = {
        serial: this.str(d, 'sn') ?? mac ?? '',
        name: this.str(d, 'name') ?? mac ?? 'AP',
        ...(model ? { model } : {}),
        enabled: true,
        ...(mac ? { mac } : {}),
        ...(ip ? { ip } : {}),
        ...(version ? { version } : {}),
        ...(uplink ? { uplink } : {}),
        src: this.docSrc(d),
      };
      this.wireless.accessPoints.push(ap);
    }
    for (const d of this.docs('wireless-network/ssids', site)) {
      this.used(d, 'id', 'ssidId', 'name', 'ssidEnable', 'broadcast', 'band', 'security');
      this.used(d, 'vlanEnable', 'vlanId', 'vlanPoolIds', 'guestNetEnable');
      const name = this.str(d, 'name') ?? '';
      const tagged = this.bool(d, 'vlanEnable') === true;
      const pool = tagged ? (portRanges(this.str(d, 'vlanPoolIds') ?? '') ?? []) : [];
      const vlans = pool.flatMap((r) =>
        Array.from({ length: Math.min(4094, r.high) - r.low + 1 }, (_, n) => r.low + n),
      );
      const vlanId = tagged ? (this.num(d, 'vlanId') ?? vlans[0]) : undefined;
      const others = vlans.filter((v) => v !== vlanId);
      const mask = this.num(d, 'band') ?? 0;
      const bands = ['2.4GHz', '5GHz', '6GHz'].filter((_, n) => (mask & (1 << n)) !== 0);
      this.wireless.ssids.push({
        name,
        ssid: name,
        security: SECURITY[this.num(d, 'security') ?? 0] ?? 'open',
        ...(vlanId !== undefined ? { vlanId } : {}),
        ...(others.length > 0 ? { otherVlans: others } : {}),
        localBridging: true,
        ...(this.bool(d, 'ssidEnable') === false ? { disabled: true } : {}),
        ...(this.bool(d, 'broadcast') === false ? { hidden: true } : {}),
        ...(this.bool(d, 'guestNetEnable') ? { usage: 'guest' } : {}),
        ...(bands.length === 1 ? { band: bands[0]! } : {}),
        src: this.docSrc(d),
      });
    }
  }
}

/** A port with VLANs with a tag is a trunk; without, it is in one VLAN. */
const portMode = (native: number, allowed: VlanSet): Switchport =>
  allowed.ranges.length > 0
    ? { mode: 'trunk', nativeVlan: native, allowed }
    : { mode: 'access', accessVlan: native };
