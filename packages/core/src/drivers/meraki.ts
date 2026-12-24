// Cisco Meraki driver (#118): the answers of the Dashboard API about a network, as the app shows them
// (see input/meraki-api.ts). The device is the MX firewall of the network; its switches (MS) and access
// points (MR) are managed devices, as those of UniFi and Omada. A network can have no firewall: then
// nobody has its addresses, and nobody is made up.
//
// There are three lists of rules: those of the SSIDs, in the access points, those of the switches
// (ACL) and those of the firewall. In each the first that matches decides, and what matches none
// passes. The firewall has more than one list of its own, each for a part of the traffic: they become
// one, in an order that gives the same answer.
//   from Internet    what the forwards and the NAT let in, the inbound rules, then nothing more
//   to the VPN       the rules of the VPN, which are of the whole organization
//   the rest         the layer 7 rules that say addresses or ports, the policy of the VLAN, layer 3
// A layer 7 rule blocks also what layer 3 lets through, so it can come first.
// The layer 7 rules on applications are only shown, as the profiles of the rules that let through.

import { isIpv4, parsePrefix } from '../model/ip';
import { merakiInterfaceName, normalizeMac } from '../model/names';
import {
  emptyContext,
  type AccessPoint,
  type AddressObject,
  type DeviceModel,
  type FeatureCode,
  type FirewallPolicy,
  type Interface,
  type IpsecPhase2,
  type LogicalContext,
  type ManagedSwitch,
  type ModelWarning,
  type NatRule,
  type Ospf,
  type StaticRoute,
  type Switchport,
  type Uplink,
  type VlanSet,
  type WifiSsid,
  type WirelessController,
} from '../model/types';
import { merakiVersion } from '../detect/meraki';
import type { DriverInput } from './cisco';
import { JsonReader, networkIp, portRanges, vlanSet, type Doc } from './json-reader';

/** Reads the answers about a Meraki network into the neutral model of its firewall. */
export function buildMerakiModel(input: DriverInput): DeviceModel {
  return new MerakiReader(input).read();
}

/** The calls whose fields are all in the specification: what is not read is left out on purpose. */
const KNOWN = [
  'network',
  'devices',
  'policyObjects',
  'policyObjects/groups',
  'groupPolicies',
  'appliance/settings',
  'appliance/vlans/settings',
  'appliance/vlans',
  'appliance/singleLan',
  'appliance/ports',
  'appliance/staticRoutes',
  'appliance/firewall/l3FirewallRules',
  'appliance/firewall/l7FirewallRules',
  'appliance/firewall/inboundFirewallRules',
  'appliance/firewall/firewalledServices',
  'appliance/firewall/portForwardingRules',
  'appliance/firewall/oneToOneNatRules',
  'appliance/firewall/oneToManyNatRules',
  'appliance/trafficShaping/uplinkSelection',
  'appliance/vpn/siteToSiteVpn',
  'appliance/vpn/bgp',
  'appliance/vpn/thirdPartyVPNPeers',
  'appliance/vpn/vpnFirewallRules',
  'appliance/warmSpare',
  'appliance/ssids',
  'devices/appliance/uplinks/settings',
  'devices/switch/ports',
  'devices/switch/warmSpare',
  'devices/managementInterface',
  'switch/stacks',
  'switch/linkAggregations',
  'switch/accessControlLists',
  'switch/settings',
  'switch/routing/interfaces',
  // The conversion of a switch to a Meraki reads its own calls again (#124).
  'switch/routing/interfaces/dhcp',
  'switch/routing/staticRoutes',
  'wireless/ssids',
  'wireless/ssids/l3FirewallRules',
];

export const MERAKI_LAYERS = {
  ssids: 'SSID',
  switches: 'Switch ACL',
  firewall: 'MX',
} as const;

/** What the Dashboard writes at the end of every list. */
const DEFAULT_RULE = /^default rule$/i;
const PRIVATE = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'];
const CIPHERS: Record<string, string> = { tripledes: '3des' };
/** The services of the firewall itself, for who asks from Internet. */
const SERVICES: Record<string, [protocol: string, ports?: string]> = {
  icmp: ['icmp'],
  web: ['tcp', '80,443'],
  snmp: ['udp', '161'],
};

/** A side of a rule, as it is written: "10.0.0.0/8,OBJ(12)", "VLAN(10).*", "any". */
interface Side {
  names: string[];
  text: string;
  /** Of IPv6: nothing to say of the flows the app looks up. */
  v6?: true;
}

class MerakiReader extends JsonReader {
  private readonly warnings: ModelWarning[] = [];
  private readonly interfaces: Interface[] = [];
  private readonly c: LogicalContext = emptyContext('default');
  private state: Doc | null = null;
  private appliance: Doc | undefined;
  /** The networks of the firewall, by their VLAN; the only one, without VLANs, is 0. */
  private readonly networks = new Map<number, Interface>();
  /** The WAN interfaces, by the name the API gives them: "wan1". */
  private readonly wans = new Map<string, Interface>();
  private readonly tunnels: Interface[] = [];
  private readonly switches: ManagedSwitch[] = [];
  private readonly wireless: WirelessController = {
    platform: 'meraki',
    ssids: [],
    profiles: [],
    accessPoints: [],
  };

  read(): DeviceModel {
    const root = this.parse();
    if (root) {
      this.used(root, 'merakiApi');
      const [first, last] = this.linesOf(root);
      this.ctx.understood(first);
      this.ctx.understood(last);
      this.state = this.object(root['state']);
      if (this.state) {
        const [from, to] = this.linesOf(this.state);
        for (let l = from; l <= to; l++) this.sectionOfLine.set(l, 'state');
        this.ignoredAll(this.state);
      }
      this.readCollections(root, new Set(), /^$/);
    }
    const [network] = this.docs('network');
    const appliances = this.devices('appliance');
    const [spare] = this.docs('appliance/warmSpare');
    const primary = this.bool(spare, 'enabled') ? this.str(spare, 'primarySerial') : undefined;
    this.appliance = appliances.find((d) => this.str(d, 'serial') === primary) ?? appliances[0];
    this.used(network, 'id', 'name', 'productTypes', 'tags');

    this.c.addresses.push({
      name: 'any',
      type: 'subnet',
      subnet: { ip: '0.0.0.0', prefix: 0 },
      inline: true,
      src: [],
    });
    this.readObjects();
    if (this.appliance) {
      this.readWans(spare);
      this.readNetworks();
      this.readPorts();
      this.readRoutes();
      this.readVpn(network);
      this.readBgp();
      this.readPolicyRoutes();
    }
    this.readSwitches();
    this.readWireless();
    this.readRules();
    this.ownObjects();
    for (const key of KNOWN) for (const d of this.docs(key)) this.ignoredAll(d);

    const gw = this.appliance;
    const hostname = this.str(gw, 'name') ?? this.input.hostname ?? this.str(network, 'name');
    const model = this.input.model ?? this.str(gw, 'model');
    const version = this.input.version ?? this.versionOf(gw);
    const mac = this.mac(gw, 'mac');
    const place = this.str(network, 'name');
    const [switching] = this.docs('switch/settings');
    // The network the switches and the access points are managed from, when it says one.
    const managed = this.networks.get(this.num(switching, 'vlan') ?? 0);
    const lan = [managed, ...this.networks.values()].find((i) => i?.ipv4[0]);
    const both = this.bool(spare, 'enabled') && appliances.length > 1;
    if (gw) this.used(gw, 'name', 'model', 'mac', 'serial', 'lanIp', 'productType', 'networkId');
    this.used(spare, 'enabled', 'primarySerial', 'spareSerial', 'uplinkMode');
    this.used(switching, 'vlan');
    return {
      vendor: 'cisco',
      os: 'meraki',
      ...(version ? { version } : {}),
      ...(model ? { model } : {}),
      ...(hostname ? { hostname } : {}),
      stack: both
        ? [gw!, ...appliances.filter((d) => d !== gw)].map((d, n) => ({
            member: n + 1,
            ...(this.str(d, 'model') ? { model: this.str(d, 'model')! } : {}),
            src: this.docSrc(d),
          }))
        : [],
      interfaces: this.interfaces,
      vlans: [],
      contexts: [this.c],
      ...(lan ? { management: { ip: lan.ipv4[0]!.ip, interface: lan.name } } : {}),
      ...(mac ? { mac } : {}),
      ...(place ? { location: { text: place, src: this.fieldSrc(network!, 'name') } } : {}),
      discovery: { lldp: true, cdp: true, src: [] },
      ...(this.switches.length > 0 ? { managedSwitches: this.switches } : {}),
      ...(this.wireless.accessPoints.length > 0 || this.wireless.ssids.length > 0
        ? { wireless: this.wireless }
        : {}),
      features: this.features(both === true),
      references: this.ctx.references(),
      coverage: this.ctx.coverage((line) => this.sectionOfLine.get(line) ?? 'other'),
      warnings: this.warnings,
    };
  }

  private features(ha: boolean): FeatureCode[] {
    const { c } = this;
    const out: FeatureCode[] = [];
    if (ha) out.push('ha');
    if (c.routing.statics.length > 0) out.push('static-routes');
    if (c.routing.policyRoutes.length > 0) out.push('pbr');
    if (c.routing.bgp) out.push('bgp');
    if ((c.natRules ?? []).length > 0) out.push('nat');
    if (c.ipsec.some((t) => !t.autoVpn)) out.push('ipsec');
    if (c.ipsec.some((t) => t.autoVpn)) out.push('autovpn');
    if (this.interfaces.some((i) => i.vlanId !== undefined)) out.push('svi');
    if (this.switches.length > 0) out.push('meraki-switch');
    if (this.wireless.accessPoints.length > 0) out.push('meraki-ap');
    return out.sort();
  }

  // ---- what the answers have in common ----

  private docs(name: string): Doc[] {
    return this.collections.get(name) ?? [];
  }

  /** What was asked for one device. */
  private of(name: string, serial: string | undefined): Doc[] {
    return this.docs(name).filter((d) => this.str(d, 'serial') === serial);
  }

  private devices(type: string): Doc[] {
    return this.docs('devices').filter((d) => this.str(d, 'productType') === type);
  }

  private mac(d: Doc | undefined, key: string): string | undefined {
    const text = this.str(d, key);
    return text ? (normalizeMac(text) ?? undefined) : undefined;
  }

  private versionOf(d: Doc | undefined): string | undefined {
    this.used(d, 'firmware');
    const firmware = this.str(d, 'firmware');
    return firmware ? merakiVersion(firmware) : undefined;
  }

  /** "192.0.2.210/29", or an address and the subnet it is in. */
  private address(ip: string | undefined, subnet: string | undefined): Interface['ipv4'] {
    const p = subnet ? parsePrefix(subnet) : null;
    const own = ip?.split('/')[0];
    return own && isIpv4(own) && p ? [{ ip: own, prefix: p.prefix }] : [];
  }

  // ---- objects ----

  private readonly objects = new Map<string, string>();
  /** The objects are of the organization: these are in the rules of some network. */
  private readonly elsewhere = new Set<string>();
  private readonly named = new Set<string>();

  private readObjects() {
    const { c } = this;
    for (const d of this.docs('policyObjects')) {
      const id = this.str(d, 'id') ?? '';
      const name = this.str(d, 'name') ?? id;
      const fqdn = this.str(d, 'fqdn');
      const cidr = this.str(d, 'cidr') ?? [this.str(d, 'ip'), this.str(d, 'mask')].join('/');
      this.used(d, 'id', 'name', 'category', 'type', 'cidr', 'fqdn', 'ip', 'mask', 'groupIds');
      if (Array.isArray(d['networkIds']) && d['networkIds'].length > 0) this.elsewhere.add(name);
      const p = parsePrefix(cidr.includes('/') ? cidr : `${cidr}/32`);
      const object: AddressObject = fqdn
        ? { name, type: 'fqdn', fqdn, src: this.docSrc(d) }
        : p
          ? { name, type: 'subnet', subnet: p, src: this.docSrc(d) }
          : { name, type: 'dynamic', src: this.docSrc(d) };
      this.objects.set(`OBJ(${id})`, name);
      c.addresses.push(object);
    }
    for (const d of this.docs('policyObjects/groups')) {
      const id = this.str(d, 'id') ?? '';
      const name = this.str(d, 'name') ?? id;
      const ids = Array.isArray(d['objectIds']) ? d['objectIds'].map(String) : [];
      this.used(d, 'id', 'name', 'category', 'objectIds');
      if (Array.isArray(d['networkIds']) && d['networkIds'].length > 0) this.elsewhere.add(name);
      const members = ids.map((o) => this.objects.get(`OBJ(${o})`) ?? this.unknownAddress(o));
      this.objects.set(`GRP(${id})`, name);
      if (members.length > 0)
        c.addressGroups.push({ name, members, exclude: [], src: this.docSrc(d) });
      else this.unknownAddress(name);
    }
  }

  /** Leaves out the objects that only the other networks use: here they are not left unused. */
  private ownObjects() {
    const { c } = this;
    const out = (o: { name: string }) => this.elsewhere.has(o.name) && !this.named.has(o.name);
    c.addressGroups = c.addressGroups.filter((g) => !out(g));
    for (const g of c.addressGroups) for (const m of g.members) this.named.add(m);
    c.addresses = c.addresses.filter((a) => !out(a));
  }

  /** What cannot be known from here: a country, an object that is not there. */
  private unknownAddress(name: string): string {
    const { addresses } = this.c;
    if (!addresses.some((a) => a.name === name))
      addresses.push({ name, type: 'dynamic', inline: true, src: [] });
    return name;
  }

  /** The address of a network of the firewall, or of a switch that routes it. */
  private vlanAddress(vlan: number, host?: string): string {
    const { addresses } = this.c;
    const iface = this.networks.get(vlan);
    const name = `${iface?.name ?? `VLAN ${vlan}`} net`;
    const a =
      iface?.ipv4[0] ??
      this.docs('switch/routing/interfaces')
        .filter((d) => this.num(d, 'vlanId') === vlan)
        .flatMap((d) => this.address(this.str(d, 'interfaceIp'), this.str(d, 'subnet')))[0];
    if (host && a)
      return this.inlineAddress(this.c, networkIp(a.ip, a.prefix).replace(/\d+$/, host));
    if (!addresses.some((x) => x.name === name))
      addresses.push({
        name,
        inline: true,
        src: [],
        ...(a
          ? { type: 'subnet', subnet: { ip: networkIp(a.ip, a.prefix), prefix: a.prefix } }
          : { type: 'dynamic' }),
      });
    return name;
  }

  private namedObject(text: string): string {
    const name = this.objects.get(text.toUpperCase()) ?? this.unknownAddress(text);
    this.named.add(name);
    return name;
  }

  private side(text: string | undefined): Side {
    const parts = (text ?? 'any')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    if (parts.length === 0 || parts.some((x) => /^any$/i.test(x)))
      return { names: ['any'], text: 'any' };
    const v4 = parts.filter((x) => !x.includes(':'));
    if (v4.length === 0) return { names: [], text: '', v6: true };
    const names = v4.map((x) => {
      const vlan = /^VLAN\((\d+)\)\.(\*|\d+)$/i.exec(x);
      if (vlan) return this.vlanAddress(Number(vlan[1]), vlan[2] === '*' ? undefined : vlan[2]);
      if (/^(?:OBJ|GRP)\(/i.test(x)) return this.namedObject(x);
      return this.inlineAddress(this.c, x);
    });
    return { names, text: names.map((n) => n.replace(/ net$/, '')).join(', ') };
  }

  // ---- networks and ports of the firewall ----

  private readWans(spare: Doc | undefined) {
    const { c } = this;
    const [settings] = this.of(
      'devices/appliance/uplinks/settings',
      this.str(this.appliance, 'serial'),
    );
    // A model that does not say its settings: at least the WAN it has, by their state.
    const [seen] = this.array(this.state ?? undefined, 'appliance/uplink/statuses').filter(
      (d) => this.str(d, 'serial') === this.str(this.appliance, 'serial'),
    );
    const interfaces =
      this.object(settings?.['interfaces']) ??
      Object.fromEntries(
        this.array(seen, 'uplinks').map((u) => [this.str(u, 'interface') ?? '', {}]),
      );
    const [selection] = this.docs('appliance/trafficShaping/uplinkSelection');
    this.used(selection, 'defaultUplink', 'loadBalancingEnabled');
    const first = this.str(selection, 'defaultUplink') ?? 'wan1';
    const together = this.bool(selection, 'loadBalancingEnabled') === true;
    this.used(settings, 'serial');
    if (settings) this.frame(settings, 'interfaces');
    for (const [key, value] of Object.entries(interfaces ?? {})) {
      const w = this.object(value);
      if (!w || !/^(?:wan|internet)\d$/i.test(key)) continue;
      this.frame(interfaces, key);
      this.used(w, 'enabled');
      for (const inner of ['svis', 'pppoe', 'vlanTagging']) this.frame(w, inner);
      const v4 = this.object(this.object(w['svis'])?.['ipv4']);
      this.frame(this.object(w['svis']), 'ipv4');
      this.used(v4, 'assignmentMode', 'address', 'gateway');
      const pppoe = this.object(w['pppoe']);
      this.used(pppoe, 'enabled');
      const tag = this.object(w['vlanTagging']);
      this.used(tag, 'enabled', 'vlanId');
      const fixed = this.str(v4, 'assignmentMode') === 'static' && !this.bool(pppoe, 'enabled');
      const written = this.str(v4, 'address');
      const own = fixed ? this.address(written, written) : [];
      // With two firewalls the address that answers can be one of both.
      const shared = this.object(spare?.[key]);
      const virtual =
        this.bool(spare, 'enabled') && this.str(spare, 'uplinkMode') === 'virtual'
          ? this.address(this.str(shared, 'ip'), this.str(shared, 'subnet') ?? written)
          : [];
      if (shared) this.used(spare, key);
      const gateway = fixed ? this.str(v4, 'gateway') : undefined;
      const enabled = this.bool(w, 'enabled') !== false;
      const src = this.fieldSrc(interfaces!, key);
      const iface: Interface = {
        name: merakiInterfaceName(key),
        kind: 'physical',
        shutdown: !enabled,
        role: 'wan',
        ipv4: [...virtual, ...own.filter((a) => a.ip !== virtual[0]?.ip)],
        ...(fixed
          ? {}
          : {
              dhcpClient: true,
              addressingMode: this.bool(pppoe, 'enabled') === true ? 'pppoe' : 'dhcp',
            }),
        src,
      };
      this.wans.set(key.replace(/^internet/, 'wan'), iface);
      this.interfaces.push(iface);
      if (!enabled) continue;
      c.routing.statics.push({
        dst: { ip: '0.0.0.0', prefix: 0 },
        ...(gateway && isIpv4(gateway) ? { gateway } : {}),
        device: iface.name,
        distance: together || key === first ? 1 : 2,
        enabled: true,
        kind: 'route',
        src,
        ...(gateway ? {} : { defaults: ['gateway'] }),
        ...(selection ? {} : { unverified: ['distance'] }),
      });
    }
  }

  private readNetworks() {
    const add = (d: Doc, iface: Omit<Interface, 'shutdown' | 'src'>) => {
      const taken = this.interfaces.some((i) => i.name === iface.name);
      const own: Interface = {
        ...iface,
        ...(taken ? { name: `${iface.name} (${iface.vlanId ?? 'LAN'})` } : {}),
        shutdown: false,
        src: this.docSrc(d),
      };
      this.networks.set(iface.vlanId ?? 0, own);
      this.interfaces.push(own);
    };
    for (const d of this.docs('appliance/vlans')) {
      const vlan = this.num(d, 'id');
      if (vlan === undefined) continue;
      const relay = this.strings(d, 'dhcpRelayServerIps');
      this.used(d, 'id', 'name', 'subnet', 'applianceIp', 'dhcpHandling', 'dhcpRelayServerIps');
      this.used(d, 'groupPolicyId', 'networkId', 'interfaceId');
      add(d, {
        name: this.str(d, 'name') ?? `VLAN ${vlan}`,
        kind: 'svi',
        vlanId: vlan,
        ipv4: this.address(this.str(d, 'applianceIp'), this.str(d, 'subnet')),
        ...(relay.length > 0 ? { helperAddresses: relay } : {}),
      });
    }
    if (this.networks.size > 0) return;
    for (const d of this.docs('appliance/singleLan')) {
      this.used(d, 'subnet', 'applianceIp');
      const ipv4 = this.address(this.str(d, 'applianceIp'), this.str(d, 'subnet'));
      if (ipv4.length > 0) add(d, { name: 'LAN', kind: 'virtual', ipv4 });
    }
  }

  private readPorts() {
    for (const d of this.docs('appliance/ports')) {
      const number = this.num(d, 'number');
      if (number === undefined) continue;
      this.used(d, 'number', 'enabled', 'type', 'dropUntaggedTraffic', 'vlan', 'allowedVlans');
      this.used(d, 'accessPolicy');
      const switchport = this.networks.has(0) ? undefined : this.switchport(d);
      this.interfaces.push({
        name: `Port ${number}`,
        kind: 'physical',
        shutdown: this.bool(d, 'enabled') === false,
        ipv4: [],
        position: { member: 1, slot: 0, port: number, uplink: false },
        ...(switchport ? { switchport } : {}),
        src: this.docSrc(d),
      });
    }
  }

  /** What a port does: the same words for a firewall and for a switch. */
  private switchport(d: Doc): Switchport | undefined {
    const type = this.str(d, 'type');
    const vlan = this.num(d, 'vlan');
    const voiceVlan = this.num(d, 'voiceVlan');
    if (type === 'access')
      return {
        mode: 'access',
        accessVlan: vlan ?? 1,
        ...(voiceVlan !== undefined ? { voiceVlan } : {}),
      };
    if (type !== 'trunk') return undefined;
    const native = this.bool(d, 'dropUntaggedTraffic') === true ? undefined : vlan;
    return {
      mode: 'trunk',
      ...(native !== undefined ? { nativeVlan: native } : {}),
      allowed: this.allowed(this.str(d, 'allowedVlans')),
    };
  }

  /** "all", or "1,10,20-25". */
  private allowed(text: string | undefined): VlanSet {
    if (!text || /^all$/i.test(text)) return { all: true, ranges: [{ from: 1, to: 4094 }] };
    return vlanSet(
      (portRanges(text) ?? []).flatMap((r) =>
        Array.from({ length: Math.min(4094, r.high) - r.low + 1 }, (_, n) => r.low + n),
      ),
    );
  }

  // ---- routes ----

  private route(d: Doc, gateway: string | undefined): StaticRoute[] {
    const dst = parsePrefix(this.str(d, 'subnet') ?? '');
    const name = this.str(d, 'name');
    this.used(d, 'name', 'subnet');
    if (!dst) return [];
    return [
      {
        dst,
        ...(gateway && isIpv4(gateway) ? { gateway } : {}),
        ...(name ? { name } : {}),
        enabled: this.bool(d, 'enabled') !== false,
        kind: 'route',
        src: this.docSrc(d),
      },
    ];
  }

  private readRoutes() {
    for (const d of this.docs('appliance/staticRoutes')) {
      this.used(d, 'id', 'networkId', 'enabled', 'gatewayIp', 'gatewayVlanId', 'ipVersion');
      this.c.routing.statics.push(...this.route(d, this.str(d, 'gatewayIp')));
    }
  }

  /** The traffic that prefers one of the WAN: a route by policy. */
  private readPolicyRoutes() {
    const { c } = this;
    const [selection] = this.docs('appliance/trafficShaping/uplinkSelection');
    if (!selection) return;
    this.frame(selection, 'wanTrafficUplinkPreferences');
    for (const d of this.array(selection, 'wanTrafficUplinkPreferences')) {
      const out = this.wans.get(this.str(d, 'preferredUplink') ?? '');
      this.understoodAll(d);
      if (!out) continue;
      const gateway = c.routing.statics.find((r) => r.device === out.name)?.gateway;
      for (const f of this.array(d, 'trafficFilters')) {
        const value = this.object(f['value']);
        const [from, to] = [this.object(value?.['source']), this.object(value?.['destination'])];
        const vlan = this.num(from, 'vlan');
        const source = vlan ? [this.vlanAddress(vlan)] : this.side(this.str(from, 'cidr')).names;
        const named = this.str(to, 'fqdn') ?? this.str(to, 'cidr');
        const protocol = { icmp: 1, tcp: 6, udp: 17 }[this.str(value, 'protocol') ?? ''];
        const ports = [this.str(from, 'port'), this.str(to, 'port')].filter(
          (p) => p && !/^(any|0)$/i.test(p),
        );
        // By an application, or by a port: whether a flow is of it cannot be said from the route.
        const partial = this.array(to ?? undefined, 'applications').length > 0;
        c.routing.policyRoutes.push({
          id: String(c.routing.policyRoutes.length + 1),
          inputDevices: [],
          srcaddr: source,
          dstaddr: partial ? [this.unknownAddress('application')] : this.side(named).names,
          ...(protocol ? { protocol } : {}),
          ...(gateway ? { gateway } : {}),
          outputDevice: out.name,
          enabled: true,
          defaultOnly: true,
          ...(ports.length > 0 ? { comment: `port ${ports.join(', ')}` } : {}),
          src: this.docSrc(d),
        });
      }
    }
  }

  private readBgp() {
    const [d] = this.docs('appliance/vpn/bgp');
    if (!d || this.bool(d, 'enabled') !== true) return;
    this.used(d, 'enabled', 'asNumber', 'ibgpHoldTimer');
    this.frame(d, 'neighbors');
    const asn = this.str(d, 'asNumber') ?? '';
    this.c.routing.bgp = {
      asn,
      neighbors: this.array(d, 'neighbors').flatMap((n) => {
        this.used(n, 'ip', 'remoteAsNumber', 'sourceInterface', 'nextHopIp', 'ebgpHoldTimer');
        this.used(n, 'ebgpMultihop', 'receiveLimit', 'allowTransit');
        const ip = this.str(n, 'ip');
        const remoteAs = this.str(n, 'remoteAsNumber');
        return ip ? [{ address: ip, ...(remoteAs ? { remoteAs } : {}), src: this.docSrc(n) }] : [];
      }),
      groups: [],
      ranges: [],
      networks: [],
      redistribute: [],
      src: this.docSrc(d),
    };
  }

  // ---- VPN ----

  private tunnel(name: string, description: string, src: Interface['src']): Interface {
    const taken = this.interfaces.some((i) => i.name === name);
    const iface: Interface = {
      name: taken ? `${name} (VPN)` : name,
      kind: 'tunnel',
      description,
      shutdown: false,
      ipv4: [],
      src,
    };
    this.tunnels.push(iface);
    this.interfaces.push(iface);
    return iface;
  }

  private readVpn(network: Doc | undefined) {
    const [d] = this.docs('appliance/vpn/siteToSiteVpn');
    const mode = this.str(d, 'mode') ?? 'none';
    this.used(d, 'mode');
    if (!d || mode === 'none') return;
    this.frame(d, 'hubs');
    this.frame(d, 'subnets');
    const hubs = this.array(d, 'hubs');
    for (const h of hubs) this.used(h, 'hubId', 'useDefaultRoute');
    const local = this.array(d, 'subnets').flatMap((s) => {
      this.used(s, 'localSubnet', 'useVpn');
      const subnet = this.str(s, 'localSubnet');
      return this.bool(s, 'useVpn') === true && subnet ? [subnet] : [];
    });
    const own = this.str(network, 'id') ?? '';
    this.readAutoVpn(d, own, mode, hubs);
    this.readPeers(network, own, local);
  }

  /**
   * The AutoVPN: a tunnel for every network this one talks to. A spoke only has those to its hubs, and
   * reaches the others through the first; what each network has comes from the state of the VPN.
   */
  private readAutoVpn(d: Doc, own: string, mode: string, hubs: Doc[]) {
    const { c } = this;
    const all = this.array(this.state ?? undefined, 'appliance/vpn/statuses');
    const nameOf = (id: string) =>
      this.str(
        all.find((s) => this.str(s, 'networkId') === id),
        'networkName',
      );
    const mine = all.find((s) => this.str(s, 'networkId') === own);
    const seen = this.array(mine, 'merakiVpnPeers');
    const named = new Map(
      seen.map((p) => [this.str(p, 'networkId') ?? '', this.str(p, 'networkName')]),
    );
    const above = hubs.map((h) => this.str(h, 'hubId') ?? '').filter(Boolean);
    const ids =
      mode === 'spoke' ? above : [...new Set([...above, ...named.keys()])].filter(Boolean);
    const tunnels = new Map<string, Interface>();
    for (const id of ids) {
      const peerName = nameOf(id) ?? named.get(id) ?? id;
      const hub = hubs.find((h) => this.str(h, 'hubId') === id);
      const src = this.docSrc(hub ?? d);
      const iface = this.tunnel(`AutoVPN ${peerName}`, 'autovpn', src);
      tunnels.set(id, iface);
      c.ipsec.push({
        name: iface.name,
        type: 'autovpn',
        ikeVersion: 2,
        proposals: [],
        dhgrp: [],
        netDevice: true,
        addRoute: true,
        autoVpn: { network: own, peer: id, peerName },
        phase2: [],
        src,
      });
      if (hub && this.bool(hub, 'useDefaultRoute') === true)
        c.routing.statics.push({
          dst: { ip: '0.0.0.0', prefix: 0 },
          device: iface.name,
          distance: 0,
          enabled: true,
          kind: 'route',
          src,
        });
    }
    for (const s of all) {
      const id = this.str(s, 'networkId') ?? '';
      const device =
        tunnels.get(id) ?? (mode === 'spoke' ? tunnels.get(above[0] ?? '') : undefined);
      if (id === own || !device) continue;
      for (const e of this.array(s, 'exportedSubnets')) {
        const dst = parsePrefix(this.str(e, 'subnet') ?? '');
        const name = this.str(e, 'name');
        if (!dst) continue;
        c.routing.statics.push({
          dst,
          device: device.name,
          ...(name ? { name } : {}),
          enabled: true,
          kind: 'route',
          src: this.docSrc(e),
        });
      }
    }
  }

  /** The VPN towards the devices of others: of the organization, for the networks with a tag. */
  private readPeers(network: Doc | undefined, own: string, local: string[]) {
    const { c } = this;
    const tags = this.strings(network, 'tags');
    for (const d of this.docs('appliance/vpn/thirdPartyVPNPeers')) {
      const wanted = this.strings(d, 'networkTags');
      const ids = this.strings(this.object(d['network']), 'ids');
      this.used(d, 'name', 'publicIp', 'privateSubnets', 'networkTags', 'ikeVersion', 'localId');
      this.used(d, 'remoteId', 'ipsecPoliciesPreset', 'network', 'publicHostname');
      if (!ids.includes(own) && !wanted.some((t) => t === 'all' || tags.includes(t))) continue;
      const src = this.docSrc(d);
      const iface = this.tunnel(this.str(d, 'name') ?? 'VPN', 'ipsec', src);
      const remotes = this.strings(d, 'privateSubnets');
      for (const text of remotes) {
        const dst = parsePrefix(text);
        if (dst)
          c.routing.statics.push({
            dst,
            device: iface.name,
            enabled: true,
            kind: 'route',
            src: this.fieldSrc(d, 'privateSubnets'),
          });
      }
      const p = this.object(d['ipsecPolicies']);
      this.frame(d, 'ipsecPolicies');
      this.used(p, 'ikeCipherAlgo', 'ikeAuthAlgo', 'ikePrfAlgo', 'ikeDiffieHellmanGroup');
      this.used(p, 'ikeLifetime', 'childCipherAlgo', 'childAuthAlgo', 'childPfsGroup');
      this.used(p, 'childLifetime');
      const pairs = (cipher: string, hash: string) =>
        this.strings(p, cipher).flatMap((e) =>
          this.strings(p, hash).map((h) => `${CIPHERS[e] ?? e}-${h}`),
        );
      const groups = (key: string) =>
        this.strings(p, key).flatMap((g) => {
          const n = /^group(\d+)$/.exec(g)?.[1];
          return n ? [Number(n)] : [];
        });
      const pfs = groups('childPfsGroup');
      const lifetime = this.num(p, 'childLifetime');
      const phase2: IpsecPhase2 = {
        name: iface.name,
        proposals: pairs('childCipherAlgo', 'childAuthAlgo'),
        dhgrp: pfs,
        pfs: pfs.length > 0,
        autoNegotiate: true,
        ...(lifetime ? { keylifeSeconds: lifetime } : {}),
        src,
      };
      const selectors = local.flatMap((srcSubnet) =>
        remotes.map((dstSubnet) => ({ srcSubnet, dstSubnet })),
      );
      const peer = this.str(d, 'publicIp');
      const known = peer !== undefined && isIpv4(peer);
      const ddns = this.str(d, 'publicHostname');
      const [wan] = this.uplinks();
      const proposals = pairs('ikeCipherAlgo', 'ikeAuthAlgo');
      const [localId, peerId] = [this.str(d, 'localId'), this.str(d, 'remoteId')];
      c.ipsec.push({
        name: iface.name,
        ...(wan ? { interface: wan.name } : {}),
        type: known ? 'static' : ddns ? 'ddns' : 'dynamic',
        ...(known ? { remoteGw: peer } : ddns ? { remoteGwDdns: ddns } : {}),
        ikeVersion: this.str(d, 'ikeVersion') === '2' ? 2 : 1,
        proposals,
        dhgrp: groups('ikeDiffieHellmanGroup'),
        netDevice: true,
        addRoute: false,
        authMethod: 'psk',
        ...(localId ? { localId } : {}),
        ...(peerId ? { peerId } : {}),
        ...(this.num(p, 'ikeLifetime') ? { keylife: this.num(p, 'ikeLifetime')! } : {}),
        phase2:
          selectors.length > 0
            ? selectors.map((pair, n) => ({
                ...phase2,
                ...pair,
                ...(selectors.length > 1 ? { name: `${iface.name}-${n + 1}` } : {}),
              }))
            : [phase2],
        src,
        ...(proposals.length > 0 ? {} : { unverified: ['proposals'] }),
      });
    }
  }

  /** The WAN interfaces that are on, the preferred one first. */
  private uplinks(): Interface[] {
    const distance = (i: Interface) =>
      this.c.routing.statics.find((r) => r.device === i.name && r.dst.prefix === 0)?.distance ?? 9;
    return [...this.wans.values()]
      .filter((w) => !w.shutdown)
      .sort((a, b) => distance(a) - distance(b));
  }

  // ---- rules ----

  /** A rule of one of the lists: they are all written in the same way. */
  private rule(
    d: Doc,
    o: {
      ruleset: string;
      label: string;
      srcintf?: string[];
      dstintf?: string[];
      appliedTo?: string[];
      source?: string[];
      profiles?: Record<string, string>;
    },
  ): FirewallPolicy[] {
    const { c } = this;
    this.used(d, 'comment', 'policy', 'protocol', 'srcCidr', 'srcPort', 'destCidr', 'destPort');
    this.used(d, 'dstCidr', 'dstPort', 'syslogEnabled', 'ipVersion', 'ipVer', 'vlan');
    const source = this.side(this.str(d, 'srcCidr'));
    const destination = this.side(this.str(d, 'destCidr') ?? this.str(d, 'dstCidr'));
    const protocol = (this.str(d, 'protocol') ?? 'any').toLowerCase();
    const v6 = source.v6 ?? destination.v6 ?? protocol === 'icmp6';
    if (v6 || /ipv?6/i.test(this.str(d, 'ipVersion') ?? this.str(d, 'ipVer') ?? '')) return [];
    const port = (key: string) => {
      const text = this.str(d, key)?.replace(/\s/g, '');
      return text && !/^any$/i.test(text) ? text : undefined;
    };
    const service = this.serviceOf(protocol, port('destPort') ?? port('dstPort'), port('srcPort'));
    const accept = this.str(d, 'policy') === 'allow';
    const comment = this.str(d, 'comment');
    const last = DEFAULT_RULE.test(comment ?? '');
    const {
      defaults: _d,
      unverified: _u,
      section,
      ...base
    } = this.builtin(o, comment ?? o.label, accept);
    return [
      {
        ...base,
        ...(last ? { section } : {}),
        label: o.label,
        text: `${o.label} ${accept ? 'allow' : 'deny'} ${service} ${source.text} -> ${destination.text}`,
        srcaddr: o.source ?? source.names,
        dstaddr: destination.names,
        service: [service],
        ...(o.appliedTo ? { appliedTo: o.appliedTo } : {}),
        ...(accept && o.profiles ? { profiles: o.profiles } : {}),
        logtraffic: this.bool(d, 'syslogEnabled') === true ? 'all' : 'disable',
        src: this.docSrc(d),
      },
    ].map((p) => ({ ...p, service: p.service.map((s) => s || this.inlineService(c, 'all')) }));
  }

  private serviceOf(protocol: string, to?: string, from?: string): string {
    const { c } = this;
    if (protocol === 'any') return this.inlineService(c, 'all');
    if (!/^(?:tcp|udp)$/.test(protocol) || !from) return this.inlineService(c, protocol, to);
    const all = [{ low: 1, high: 65535 }];
    const list = (portRanges(from) ?? all).flatMap((src) =>
      ((to && portRanges(to)) || all).map((dst) => ({ src, dst })),
    );
    return this.service(c, `${protocol}/${to ?? '*'} (${from})`, {
      protocol: 'TCP/UDP/SCTP',
      tcp: protocol === 'tcp' ? list : [],
      udp: protocol === 'udp' ? list : [],
    });
  }

  private builtin(
    o: { ruleset: string; srcintf?: string[]; dstintf?: string[] },
    name: string,
    accept: boolean,
    local = false,
  ): FirewallPolicy {
    return this.builtinPolicy(this.c, {
      id: 0,
      name,
      srcintf: o.srcintf ?? [],
      dstintf: o.dstintf ?? [],
      action: accept ? 'accept' : 'deny',
      local,
      ruleset: o.ruleset,
    });
  }

  private readRules() {
    const { c } = this;
    c.implicit = 'accept';
    c.policyIdentity = 'name';
    const layers = [
      { name: MERAKI_LAYERS.ssids, rules: this.ssidRules() },
      { name: MERAKI_LAYERS.switches, rules: this.switchRules() },
      { name: MERAKI_LAYERS.firewall, rules: this.appliance ? this.firewallRules() : [] },
    ].filter((l) => l.rules.length > 0);
    if (layers.length > 0)
      c.layers = layers.map(({ name }) => ({ name, cleanup: 'accept', inline: false, src: [] }));
    c.policies = layers.flatMap((l) => l.rules);
    c.policies.forEach((p, i) => {
      p.id = p.order = i + 1;
      const line = p.src[0]?.[0];
      // Only the firewall writes what its rules let through.
      const silent =
        p.ruleset === MERAKI_LAYERS.firewall &&
        p.action === 'accept' &&
        p.logtraffic === 'disable' &&
        p.section !== 'predefined' &&
        !p.natRule;
      if (silent)
        this.warnings.push({ code: 'policy-no-log', ...(line ? { line } : {}), context: c.name });
    });
  }

  private switchRules(): FirewallPolicy[] {
    const ruleset = MERAKI_LAYERS.switches;
    return this.docs('switch/accessControlLists').flatMap((d, n) => {
      const vlan = this.num(d, 'vlan');
      // The VLAN it comes in from: known, when the firewall has it.
      const iface = vlan === undefined ? undefined : this.networks.get(vlan);
      return this.rule(d, {
        ruleset,
        label: `ACL ${n + 1}`,
        ...(iface ? { srcintf: [iface.name] } : {}),
        ...(vlan !== undefined && !iface ? { appliedTo: [`VLAN ${vlan}`] } : {}),
      });
    });
  }

  private ssidRules(): FirewallPolicy[] {
    const ruleset = MERAKI_LAYERS.ssids;
    return this.docs('wireless/ssids/l3FirewallRules').flatMap((d) => {
      const ssid = this.docs('wireless/ssids').find(
        (s) => this.num(s, 'number') === this.num(d, 'number'),
      );
      const name = this.str(ssid, 'name') ?? this.str(d, 'number') ?? '';
      const toLan = (r: Doc) =>
        /^(?:local lan|wireless clients accessing lan)$/i.test(this.str(r, 'comment') ?? '') ||
        /^local lan$/i.test(this.str(r, 'destCidr') ?? '');
      const lan =
        this.bool(d, 'allowLanAccess') ??
        !this.array(d, 'rules').some((r) => toLan(r) && this.str(r, 'policy') === 'deny');
      this.used(d, 'number', 'allowLanAccess');
      this.frame(d, 'rules');
      const vlan = this.ssidVlan(ssid);
      const network = vlan === undefined ? undefined : this.networks.get(vlan);
      // Its clients are known by their network, not whether they are on the cable.
      const source = network && vlan !== undefined ? [this.vlanAddress(vlan)] : ['any'];
      const appliedTo = [`SSID ${name}`];
      const written = this.array(d, 'rules').filter((r) => !toLan(r));
      for (const r of this.array(d, 'rules')) this.understoodAll(r);
      const rules = written.flatMap((r, n) =>
        this.rule(r, { ruleset, label: `${name} ${n + 1}`, appliedTo, source }),
      );
      const only = rules.every((r) => r.section === 'predefined' && r.action === 'accept');
      if (only && lan) return [];
      const at = rules.findIndex((r) => r.section === 'predefined');
      const noLan: FirewallPolicy[] = lan
        ? []
        : [
            {
              ...this.builtin({ ruleset }, `${name}: Local LAN`, false),
              dstaddr: PRIVATE.map((p) => this.inlineAddress(this.c, p)),
              srcaddr: source,
              appliedTo,
              label: `${name} LAN`,
              src: this.fieldSrc(d, 'allowLanAccess'),
            },
          ];
      return at < 0 ? [...rules, ...noLan] : [...rules.slice(0, at), ...noLan, ...rules.slice(at)];
    });
  }

  private zone(label: string, members: string[]): string[] {
    if (members.length < 2) return members;
    // A zone named as an interface would match that interface.
    const taken = this.interfaces.some((i) => i.name === label);
    const name = taken ? `${label} (zone)` : label;
    this.c.zones.push({ name, interfaces: members, src: [] });
    return [name];
  }

  private firewallRules(): FirewallPolicy[] {
    const { c } = this;
    const ruleset = MERAKI_LAYERS.firewall;
    const lan = this.zone(
      'LAN',
      [...this.networks.values()].map((n) => n.name),
    );
    const wan = this.zone(
      'WAN',
      [...this.wans.values()].map((w) => w.name),
    );
    const vpn = this.zone(
      'VPN',
      this.tunnels.map((t) => t.name),
    );
    const out = [...this.localRules(wan), ...this.readNat()];
    const list = (
      name: string,
      prefix: string,
      place: { srcintf?: string[]; dstintf?: string[] },
    ) =>
      this.docs(name).flatMap((d, n) =>
        this.rule(d, { ruleset, label: `${prefix} ${n + 1}`, ...place }),
      );
    const inbound = list('appliance/firewall/inboundFirewallRules', 'IN', { srcintf: wan });
    if (wan.length > 0) {
      out.push(...inbound);
      if (!inbound.some((p) => p.section === 'predefined'))
        out.push(this.builtin({ ruleset, srcintf: wan }, 'Inbound', false));
    }
    if (vpn.length > 0) {
      // What comes from the VPN has passed the rules of who sends it.
      out.push(this.builtin({ ruleset, srcintf: vpn }, 'From the VPN', true));
      const rules = list('appliance/vpn/vpnFirewallRules', 'VPN', { dstintf: vpn });
      out.push(...rules);
      if (!rules.some((p) => p.section === 'predefined'))
        out.push(this.builtin({ ruleset, dstintf: vpn }, 'To the VPN', true));
    }

    const { rules: seven, applications } = this.layer7(
      this.docs('appliance/firewall/l7FirewallRules'),
      'L7',
      {},
    );
    out.push(...seven);
    for (const d of this.docs('appliance/vlans')) {
      const iface = this.networks.get(this.num(d, 'id') ?? -1);
      const policy = this.docs('groupPolicies').find(
        (g) => this.str(g, 'groupPolicyId') === this.str(d, 'groupPolicyId'),
      );
      if (iface && policy && this.str(d, 'groupPolicyId'))
        out.push(...this.vlanPolicy(policy, iface));
    }
    const profiles: Record<string, string> =
      applications.length > 0 ? { application: applications.join(', ') } : {};
    const three = this.docs('appliance/firewall/l3FirewallRules').flatMap((d, n) =>
      this.rule(d, { ruleset, label: `L3 ${n + 1}`, srcintf: lan, profiles }),
    );
    out.push(...three);
    if (!three.some((p) => p.section === 'predefined'))
      out.push({ ...this.builtin({ ruleset, srcintf: lan }, 'Default rule', true), profiles });
    c.zones = c.zones.filter((z) => z.interfaces.length > 0);
    return out;
  }

  /** The policy of a VLAN: with rules of its own, they are in the place of those of the network. */
  private vlanPolicy(d: Doc, iface: Interface): FirewallPolicy[] {
    const ruleset = MERAKI_LAYERS.firewall;
    const f = this.object(d['firewallAndTrafficShaping']);
    const name = this.str(d, 'name') ?? '';
    const how = this.str(f, 'settings');
    this.used(d, 'name', 'groupPolicyId');
    this.frame(d, 'firewallAndTrafficShaping');
    this.used(f, 'settings');
    if (how !== 'custom' && how !== 'ignore') return [];
    const place = { srcintf: [iface.name] };
    const { rules: seven, applications } = this.layer7(
      this.array(f!, 'l7FirewallRules'),
      `${name} L7`,
      place,
    );
    this.frame(f, 'l3FirewallRules');
    this.frame(f, 'l7FirewallRules');
    const profiles: Record<string, string> =
      applications.length > 0 ? { application: applications.join(', ') } : {};
    const three = this.array(f!, 'l3FirewallRules').flatMap((r, n) =>
      this.rule(r, { ruleset, label: `${name} ${n + 1}`, ...place, profiles }),
    );
    return [
      ...(how === 'custom' ? [...seven, ...three] : []),
      {
        ...this.builtin({ ruleset, ...place }, `${name} (${iface.name})`, true),
        label: name,
        profiles,
        src: this.fieldSrc(d, 'name'),
      },
    ];
  }

  /**
   * The layer 7 rules only block. Those with a name, a port or a range of addresses are rules as the
   * others; those on applications cannot be told from the addresses of a flow.
   */
  private layer7(docs: Doc[], label: string, place: { srcintf?: string[] }) {
    const { c } = this;
    const rules: FirewallPolicy[] = [];
    const applications: string[] = [];
    docs.forEach((d, n) => {
      const type = this.str(d, 'type') ?? '';
      const own = this.object(d['value']);
      const list = Array.isArray(d['value']) ? d['value'].map(String).join(' ') : undefined;
      const value =
        this.str(d, 'value') ?? this.str(own, 'name') ?? this.str(own, 'id') ?? list ?? '';
      this.used(d, 'policy', 'type', 'value');
      const [ip, port] = type === 'ipRange' ? value.split(':') : [];
      const service =
        type === 'port'
          ? this.inlineService(c, 'tcp_udp', value)
          : port
            ? this.inlineService(c, 'tcp_udp', port)
            : null;
      if (!['host', 'port', 'ipRange'].includes(type)) {
        applications.push(/countries$/i.test(type) ? `${type} ${value}` : value || type);
        return;
      }
      const {
        defaults: _d,
        unverified: _u,
        section: _s,
        ...base
      } = this.builtin({ ruleset: MERAKI_LAYERS.firewall, ...place }, `${label} ${n + 1}`, false);
      // What comes from Internet or goes to the VPN is already decided by the rules before these.
      rules.push({
        ...base,
        label: `${label} ${n + 1}`,
        text: `${label} ${n + 1} deny ${type} ${value}`,
        dstaddr: type === 'port' ? ['any'] : this.side(type === 'host' ? value : ip).names,
        ...(service ? { service: [service] } : {}),
        src: this.docSrc(d),
      });
    });
    return { rules, applications };
  }

  /** Who can ask the firewall itself from Internet. */
  private localRules(wan: string[]): FirewallPolicy[] {
    const ruleset = MERAKI_LAYERS.firewall;
    return this.docs('appliance/firewall/firewalledServices').flatMap((d) => {
      const service = this.str(d, 'service') ?? '';
      const [protocol, ports] = SERVICES[service.toLowerCase()] ?? [];
      const access = this.str(d, 'access');
      this.used(d, 'service', 'access', 'allowedIps');
      if (!protocol || wan.length === 0) return [];
      const from = this.strings(d, 'allowedIps').join(',');
      const policy = (accept: boolean, srcaddr: string[]): FirewallPolicy => {
        const {
          defaults: _d,
          unverified: _u,
          ...base
        } = this.builtin({ ruleset, srcintf: wan }, `${service} ${access ?? ''}`, accept, true);
        return {
          ...base,
          label: service,
          srcaddr,
          service: [this.inlineService(this.c, protocol, ports)],
          src: this.docSrc(d),
        };
      };
      return [
        ...(access === 'unrestricted' ? [policy(true, ['any'])] : []),
        ...(access === 'restricted' && from ? [policy(true, this.side(from).names)] : []),
        ...(access === 'unrestricted' ? [] : [policy(false, ['any'])]),
      ];
    });
  }

  // ---- NAT ----

  /** The NAT, and the rules that let in what it forwards. */
  private readNat(): FirewallPolicy[] {
    const { c } = this;
    const [settings] = this.docs('appliance/settings');
    this.used(settings, 'deploymentMode');
    const rules: NatRule[] = [];
    const allow: FirewallPolicy[] = [];
    const push = (rule: Omit<NatRule, 'order' | 'section' | 'enabled'>) =>
      rules.push({ ...rule, enabled: true, section: 'manual', order: rules.length + 1 });
    const from = (d: Doc) => this.strings(d, 'allowedIps').join(',') || 'any';
    const letIn = (d: Doc, name: string, wans: Interface[], ips: string, service?: string) =>
      allow.push({
        ...this.builtin(
          { ruleset: MERAKI_LAYERS.firewall, srcintf: wans.map((w) => w.name) },
          name,
          true,
        ),
        srcaddr: this.side(ips).names,
        ...(service ? { service: [service] } : {}),
        natRule: name,
        src: this.docSrc(d),
      });
    const wansOf = (d: Doc): Interface[] => {
      const n = /\d/.exec(this.str(d, 'uplink') ?? '')?.[0];
      const one = n ? this.wans.get(`wan${n}`) : undefined;
      return one ? [one] : this.uplinks();
    };
    const names = new Set<string>();
    const unique = (name: string) => {
      let free = name;
      for (let n = 2; names.has(free); n++) free = `${name} (${n})`;
      names.add(free);
      return free;
    };
    const forward = (
      d: Doc,
      name: string,
      wan: Interface | undefined,
      address: string | undefined,
      target: string | undefined,
    ) => {
      this.used(d, 'name', 'protocol', 'publicPort', 'localPort', 'allowedIps', 'uplink');
      if (!target || !wan) return;
      const written = (this.str(d, 'protocol') ?? 'tcp').toLowerCase();
      const proto = /tcp.*udp|any/.test(written) ? 'tcp_udp' : written;
      const [port, inside] = [this.str(d, 'publicPort'), this.str(d, 'localPort')];
      const source = from(d);
      push({
        type: 'dynamic',
        direction: 'destination',
        oneWay: true,
        name,
        ingressInterfaces: [wan.name],
        originalSource: { names: /^any$/i.test(source) ? [] : this.side(source).names },
        ...(address ? { originalDestination: { names: [this.inlineAddress(c, address)] } } : {}),
        translatedDestination: { names: [this.inlineAddress(c, target)] },
        originalService: this.inlineService(c, proto, port),
        ...(inside && inside !== port
          ? { translatedService: this.inlineService(c, proto, inside) }
          : {}),
        text: `port forward ${name}: ${proto} ${port ?? ''} -> ${target}${inside ? `:${inside}` : ''}`,
        src: this.docSrc(d),
      });
      letIn(d, name, [wan], source);
    };
    for (const d of this.docs('appliance/firewall/portForwardingRules')) {
      const wans = wansOf(d);
      const target = this.str(d, 'lanIp');
      this.used(d, 'lanIp');
      const name = this.str(d, 'name') ?? target ?? '';
      // On every WAN it has another address.
      for (const wan of wans)
        forward(
          d,
          unique(wans.length > 1 ? `${name} (${wan.name})` : name),
          wan,
          wan.ipv4[0]?.ip,
          target,
        );
    }
    for (const d of this.docs('appliance/firewall/oneToOneNatRules')) {
      const [outside, inside] = [this.str(d, 'publicIp'), this.str(d, 'lanIp')];
      this.used(d, 'name', 'publicIp', 'lanIp', 'uplink');
      this.frame(d, 'allowedInbound');
      if (!outside || !inside) continue;
      const name = unique(this.str(d, 'name') ?? inside);
      const wans = wansOf(d);
      push({
        type: 'static',
        name,
        ...(wans[0] ? { mappedInterface: wans[0].name } : {}),
        originalSource: { names: [this.inlineAddress(c, inside)] },
        translatedSource: { names: [this.inlineAddress(c, outside)] },
        text: `one-to-one ${name}: ${inside} <-> ${outside}`,
        src: this.docSrc(d),
      });
      for (const a of this.array(d, 'allowedInbound')) {
        this.understoodAll(a);
        const ports = Array.isArray(a['destinationPorts']) ? a['destinationPorts'].map(String) : [];
        const some = ports.filter((p) => !/^any$/i.test(p)).join(',');
        const protocol = (this.str(a, 'protocol') ?? 'any').toLowerCase().replace('-ping', '');
        letIn(a, name, wans, from(a), this.serviceOf(protocol, some || undefined));
      }
    }
    for (const d of this.docs('appliance/firewall/oneToManyNatRules')) {
      const outside = this.str(d, 'publicIp');
      this.used(d, 'publicIp', 'uplink');
      this.frame(d, 'portRules');
      if (!outside) continue;
      const wans = wansOf(d);
      for (const p of this.array(d, 'portRules')) {
        const [first, last] = this.linesOf(p);
        this.ctx.understood(first);
        this.ctx.understood(last);
        const target = this.str(p, 'localIp');
        this.used(p, 'localIp');
        forward(p, unique(this.str(p, 'name') ?? `${outside} ${target}`), wans[0], outside, target);
      }
    }
    // The networks go out of every WAN with its address, but not in a firewall that is transparent.
    if (this.str(settings, 'deploymentMode') !== 'passthrough') {
      for (const wan of this.uplinks()) {
        push({
          type: 'dynamic',
          direction: 'source',
          oneWay: true,
          name: `masquerade ${wan.name}`,
          egressInterfaces: [wan.name],
          originalSource: { names: [] },
          translatedSource: { names: [], interface: true },
          text: `masquerade on ${wan.name}`,
          defaults: ['translatedSource'],
          src: [],
        });
      }
    }
    if (rules.length > 0) c.natRules = rules;
    return allow;
  }

  // ---- switches ----

  private readSwitches() {
    const devices = this.devices('switch');
    const inStack = new Set<Doc>();
    const lags = this.docs('switch/linkAggregations');
    for (const stack of this.docs('switch/stacks')) {
      const serials = this.strings(stack, 'serials');
      const members = serials.flatMap((s) => devices.filter((d) => this.str(d, 'serial') === s));
      this.used(stack, 'id', 'name', 'serials');
      for (const m of members) inStack.add(m);
      if (members.length > 0) this.readSwitch(members, lags, stack);
    }
    for (const d of devices) if (!inStack.has(d)) this.readSwitch([d], lags);
  }

  private readSwitch(members: Doc[], aggregations: Doc[], stack?: Doc) {
    const [main] = members as [Doc];
    const serials = members.map((d) => this.str(d, 'serial') ?? '');
    const nameOf = (serial: string | undefined, port: string) =>
      merakiInterfaceName(stack ? `${serials.indexOf(serial ?? '') + 1}/${port}` : port);
    const lags = new Map<string, Interface>();
    const groupOf = new Map<string, string>();
    for (const d of aggregations) {
      const ports = this.array(d, 'switchPorts').filter((p) =>
        serials.includes(this.str(p, 'serial') ?? ''),
      );
      if (ports.length === 0) continue;
      this.understoodAll(d);
      const group = `LAG ${lags.size + 1}`;
      const names = ports.map((p) => nameOf(this.str(p, 'serial'), this.str(p, 'portId') ?? ''));
      for (const n of names) groupOf.set(n, group);
      lags.set(group, {
        name: group,
        kind: 'lag',
        shutdown: false,
        ipv4: [],
        members: names,
        src: this.docSrc(d),
      });
    }
    const ports = members.flatMap((device, n) => {
      this.used(device, 'name', 'model', 'mac', 'serial', 'lanIp', 'productType', 'networkId');
      return this.of('devices/switch/ports', serials[n]).map((d, i) => {
        const name = nameOf(serials[n], this.str(d, 'portId') ?? String(i + 1));
        const port = this.switchPort(d, name, { member: n + 1, port: i + 1 });
        const group = groupOf.get(name);
        const lag = group ? lags.get(group) : undefined;
        if (group && lag) {
          port.lag = { group, mode: 'active' };
          lag.switchport ??= port.switchport!;
          if (!lag.switchport) delete lag.switchport;
          if (port.description) lag.description ??= port.description;
        }
        return port;
      });
    });
    const layer3 = this.layer3(serials, stack);
    const mac = this.mac(main, 'mac');
    const model = this.str(main, 'model');
    const version = this.versionOf(main);
    const ip = this.str(main, 'lanIp') ?? this.staticIp(serials[0]);
    this.switches.push({
      serial: serials[0] || (mac ?? 'switch'),
      name: this.str(stack, 'name') ?? this.str(main, 'name') ?? mac ?? 'switch',
      ...(model ? { model } : {}),
      ports: [...ports, ...lags.values()],
      platform: 'meraki',
      ...(mac ? { mac } : {}),
      ...(members.length > 1
        ? {
            members: members.map((d, n) => ({
              serial: serials[n]!,
              ...(this.str(d, 'model') ? { model: this.str(d, 'model')! } : {}),
              src: this.docSrc(d),
            })),
          }
        : {}),
      ...(version ? { version } : {}),
      ...(ip ? { ip } : {}),
      ...(layer3 ? { layer3 } : {}),
      src: this.docSrc(stack ?? main),
    });
  }

  private staticIp(serial: string | undefined): string | undefined {
    const [d] = this.of('devices/managementInterface', serial);
    const wan = this.object(d?.['wan1']);
    return this.str(wan, 'staticIp');
  }

  private switchPort(d: Doc, name: string, at: { member: number; port: number }): Interface {
    const id = this.str(d, 'portId') ?? '';
    this.used(d, 'serial', 'portId', 'name', 'enabled', 'poeEnabled', 'type', 'vlan', 'voiceVlan');
    this.used(d, 'allowedVlans', 'rstpEnabled', 'stpGuard', 'linkNegotiation', 'accessPolicyType');
    this.used(d, 'accessPolicyNumber', 'macAllowList', 'stickyMacAllowList');
    this.used(d, 'stickyMacAllowListLimit', 'tags', 'isolationEnabled');
    this.used(d, 'stpPortFastTrunk');
    const description = this.str(d, 'name');
    const switchport = this.switchport(d);
    const access = this.str(d, 'accessPolicyType') ?? 'Open';
    const macs = (key: string, sticky: boolean) =>
      this.strings(d, key).flatMap((m) => {
        const mac = normalizeMac(m);
        return mac ? [{ mac, sticky }] : [];
      });
    const sticky = /sticky/i.test(access);
    const maximum = this.num(d, 'stickyMacAllowListLimit');
    const bpduguard = this.str(d, 'stpGuard') === 'bpdu guard';
    const portfast = this.bool(d, 'stpPortFastTrunk') === true;
    return {
      name,
      kind: 'physical',
      shutdown: this.bool(d, 'enabled') === false,
      ipv4: [],
      // The ports of a module, "1_MA-MOD-4X10G_2", come after the others.
      position: {
        member: at.member,
        slot: 0,
        port: /^\d+$/.test(id) ? Number(id) : at.port,
        uplink: /_/.test(id),
      },
      ...(description ? { description } : {}),
      ...(switchport ? { switchport } : {}),
      ...(this.bool(d, 'poeEnabled') === true ? { poe: { mode: 'auto' } } : {}),
      ...(bpduguard || portfast
        ? {
            stp: {
              ...(portfast ? { portfast: true } : {}),
              ...(bpduguard ? { bpduguard: true } : {}),
            },
          }
        : {}),
      ...(/custom/i.test(access) ? { dot1x: { dot1x: true, mab: false } } : {}),
      ...(/mac allow/i.test(access)
        ? {
            portSecurity: {
              enabled: true,
              sticky,
              ...(sticky && maximum !== undefined ? { maximum } : {}),
              macs: sticky ? macs('stickyMacAllowList', true) : macs('macAllowList', false),
            },
          }
        : {}),
      src: this.docSrc(d),
    };
  }

  /** The VLAN interfaces and the routes of a switch, or of a stack, that routes. */
  private layer3(serials: string[], stack: Doc | undefined): ManagedSwitch['layer3'] {
    const own = (name: string) =>
      this.docs(name).filter((d) =>
        stack
          ? this.str(d, 'stackId') === this.str(stack, 'id')
          : serials.includes(this.str(d, 'serial') ?? ''),
      );
    // Two switches with the same addresses, answered by the first while it is there.
    const [spare] = own('devices/switch/warmSpare').filter((d) => this.bool(d, 'enabled'));
    this.used(spare, 'enabled', 'primarySerial', 'spareSerial');
    const second = serials.includes(this.str(spare, 'spareSerial') ?? '');
    const statics: StaticRoute[] = [];
    const neighbours: Ospf['interfaces'] = [];
    const interfaces = own('switch/routing/interfaces').flatMap((d): Interface[] => {
      const vlan = this.num(d, 'vlanId');
      this.used(d, 'serial', 'stackId', 'interfaceId', 'name', 'subnet', 'interfaceIp', 'vlanId');
      this.used(d, 'multicastRouting', 'defaultGateway', 'uplinkV4');
      if (vlan === undefined) return [];
      const name = this.str(d, 'name');
      const ospf = this.object(d['ospfSettings']);
      const area = this.str(ospf, 'area');
      const cost = this.num(ospf, 'cost');
      this.frame(d, 'ospfSettings');
      this.used(ospf, 'area', 'cost', 'isPassiveEnabled');
      const inOspf = !!area && !/disabled/i.test(area);
      if (inOspf)
        neighbours.push({
          name: `Vlan${vlan}`,
          area,
          ...(cost !== undefined ? { cost } : {}),
          passive: this.bool(ospf, 'isPassiveEnabled') ?? false,
          src: this.fieldSrc(d, 'ospfSettings'),
        });
      const ipv4 = this.address(this.str(d, 'interfaceIp'), this.str(d, 'subnet'));
      const [relay] = own('switch/routing/interfaces/dhcp').filter(
        (x) => this.str(x, 'interfaceId') === this.str(d, 'interfaceId'),
      );
      this.used(relay, 'serial', 'stackId', 'interfaceId', 'dhcpMode', 'dhcpRelayServerIps');
      const helpers =
        this.str(relay, 'dhcpMode') === 'dhcpRelay'
          ? this.strings(relay, 'dhcpRelayServerIps')
          : [];
      const gateway = this.str(d, 'defaultGateway');
      if (gateway && isIpv4(gateway))
        statics.push({
          dst: { ip: '0.0.0.0', prefix: 0 },
          gateway,
          enabled: true,
          kind: 'route',
          src: this.fieldSrc(d, 'defaultGateway'),
        });
      return [
        {
          name: `Vlan${vlan}`,
          kind: 'svi',
          ...(name ? { description: name } : {}),
          shutdown: false,
          ipv4: second ? [] : ipv4,
          ...(helpers.length > 0 ? { helperAddresses: helpers } : {}),
          ...(spare
            ? { virtualIps: ipv4.map((a) => ({ protocol: 'vrrp', ip: a.ip, src: this.docSrc(d) })) }
            : {}),
          vlanId: vlan,
          ...(inOspf ? { ospf: { area, ...(cost !== undefined ? { cost } : {}) } } : {}),
          src: this.docSrc(d),
        },
      ];
    });
    for (const d of own('switch/routing/staticRoutes')) {
      this.used(d, 'serial', 'stackId', 'staticRouteId', 'nextHopIp', 'managementNextHop');
      this.used(d, 'advertiseViaOspfEnabled', 'preferOverOspfRoutesEnabled');
      statics.push(...this.route(d, this.str(d, 'nextHopIp')));
    }
    const defaults = new Set<string>();
    const once = statics.filter((r) => {
      const key = `${r.dst.ip}/${r.dst.prefix} ${r.gateway ?? ''}`;
      return !defaults.has(key) && defaults.add(key);
    });
    if (interfaces.length + once.length === 0) return undefined;
    const ospf: Ospf | undefined = neighbours.length
      ? {
          networks: [],
          areas: [...new Set(neighbours.map((n) => n.area!))].map((id) => ({ id, src: [] })),
          interfaces: neighbours,
          passiveDefault: false,
          passive: neighbours.filter((n) => n.passive).map((n) => n.name),
          notPassive: [],
          redistribute: [],
          src: neighbours.flatMap((n) => n.src),
        }
      : undefined;
    return { interfaces, statics: once, ...(ospf ? { ospf } : {}) };
  }

  // ---- Wi-Fi ----

  /** The device above an access point, from what it hears on its cable: another of the network. */
  private uplinkOf(serial: string): Uplink | undefined {
    const [d] = this.array(this.state ?? undefined, 'devices/lldpCdp').filter(
      (x) => this.str(x, 'serial') === serial,
    );
    const ports = this.object(d?.['ports']);
    for (const [local, value] of Object.entries(ports ?? {})) {
      const heard = this.object(value);
      const [cdp, lldp] = [this.object(heard?.['cdp']), this.object(heard?.['lldp'])];
      const mac =
        this.mac(cdp ?? undefined, 'deviceId') ?? this.mac(lldp ?? undefined, 'chassisId');
      const above = mac && this.docs('devices').find((x) => this.mac(x, 'mac') === mac);
      if (!above) continue;
      const stack = this.docs('switch/stacks').find((s) =>
        this.strings(s, 'serials').includes(this.str(above, 'serial') ?? ''),
      );
      const serials = this.strings(stack, 'serials');
      const master = this.docs('devices').find((x) => this.str(x, 'serial') === serials[0]);
      const raw = this.str(lldp, 'portId') ?? this.str(cdp, 'portId');
      const port = raw?.replace(/^port\s*/i, '');
      const member = serials.indexOf(this.str(above, 'serial') ?? '') + 1;
      return {
        mac: this.mac(master, 'mac') ?? mac,
        ...(port ? { port: merakiInterfaceName(member > 0 ? `${member}/${port}` : port) } : {}),
        localPort: local,
        src: this.fieldSrc(ports!, local),
      };
    }
    return undefined;
  }

  /** The VLAN of the clients of an SSID, when they are not in the one of the access point. */
  private ssidVlan(d: Doc | undefined): number | undefined {
    if (this.bool(d, 'useVlanTagging') === false) return undefined;
    return this.num(d, 'defaultVlanId') ?? this.num(d, 'vlanId');
  }

  private readWireless() {
    for (const d of this.devices('wireless')) {
      this.used(d, 'name', 'model', 'mac', 'serial', 'lanIp', 'productType', 'networkId', 'tags');
      const mac = this.mac(d, 'mac');
      const serial = this.str(d, 'serial') ?? mac ?? '';
      const [model, ip, version] = [this.str(d, 'model'), this.str(d, 'lanIp'), this.versionOf(d)];
      const uplink = this.uplinkOf(serial);
      const ap: AccessPoint = {
        serial,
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
    // Those of the access points, and those of a firewall with the Wi-Fi inside.
    for (const d of [...this.docs('wireless/ssids'), ...this.docs('appliance/ssids')]) {
      const name = this.str(d, 'name') ?? '';
      this.used(d, 'number', 'name', 'enabled', 'authMode', 'encryptionMode', 'wpaEncryptionMode');
      this.used(d, 'visible', 'ipAssignmentMode', 'useVlanTagging', 'defaultVlanId', 'vlanId');
      this.used(d, 'bandSelection', 'splashPage', 'availableOnAllAps', 'availabilityTags');
      this.used(d, 'radiusServers', 'radiusEnabled', 'apTagsAndVlanIds');
      // The fifteen places for an SSID are always there: those never used are not networks.
      if (this.bool(d, 'enabled') === false && /^Unconfigured SSID \d+$/.test(name)) continue;
      const vlanId = this.ssidVlan(d);
      const others = this.array(d, 'apTagsAndVlanIds').flatMap((x) => this.num(x, 'vlanId') ?? []);
      const mode = this.str(d, 'authMode') ?? 'open';
      const security = /^8021x/.test(mode)
        ? 'enterprise'
        : mode === 'psk'
          ? 'personal'
          : /^ipsk/.test(mode)
            ? /without/.test(mode)
              ? 'ppsk'
              : 'ppsk-radius'
            : 'open';
      const assignment = this.str(d, 'ipAssignmentMode') ?? 'Bridge mode';
      const band = /^(5|6|2\.4) GHz band only$/i.exec(this.str(d, 'bandSelection') ?? '')?.[1];
      const splash = this.str(d, 'splashPage') ?? 'None';
      const [radius] = this.array(d, 'radiusServers');
      const zones = this.strings(d, 'availabilityTags');
      const ssid: WifiSsid = {
        name,
        ssid: name,
        security,
        ...(this.str(radius, 'host') ? { radiusServer: this.str(radius, 'host')! } : {}),
        ...(vlanId ? { vlanId } : {}),
        ...(others.length > 0 ? { otherVlans: others } : {}),
        localBridging: /bridge|roaming/i.test(assignment),
        ...(/nat mode/i.test(assignment) ? { inside: true } : {}),
        ...(this.bool(d, 'enabled') === false ? { disabled: true } : {}),
        ...(this.bool(d, 'visible') === false ? { hidden: true } : {}),
        ...(band ? { band: `${band}GHz` } : {}),
        ...(splash !== 'None'
          ? { captivePortal: /external|cisco ise/i.test(splash) ? 'external' : 'internal' }
          : {}),
        ...(this.bool(d, 'availableOnAllAps') === false && zones.length > 0 ? { zones } : {}),
        src: this.docSrc(d),
      };
      this.wireless.ssids.push(ssid);
    }
  }
}
