// UniFi driver (#61): the database of a backup of the UniFi Network application, as the app
// shows it (one array of documents per collection, see input/unifi.ts), or the answers of its API in
// the same form (#114, input/unifi-api.ts). The device is the
// gateway (Cloud Gateway, Dream Machine, UXG, USG); each site of the application is a logical
// context; the switches and the access points the application adopted are managed devices of
// the gateway, as the FortiSwitches and the FortiAPs of a FortiGate.
//
// The firewall comes in two models: the zone-based policies (Network 9 and later, collections
// firewall_zone and firewall_policy), and the rules of the older versions (firewallrule, in the
// rulesets LAN_IN, WAN_IN, GUEST_LOCAL...). The predefined policies and rules the application
// does not save are added with the defaults, to be confirmed on real devices. The names of the
// collections and of the fields come from public sources and are to be checked on real backups.

import { isIpv4, maskToPrefix, parsePrefix } from '../model/ip';
import {
  emptyContext,
  type AccessPoint,
  type AddressGroup,
  type AddressObject,
  type ConnectionState,
  type DeviceModel,
  type FeatureCode,
  type FirewallPolicy,
  type Interface,
  type IpsecTunnel,
  type LogicalContext,
  type ManagedSwitch,
  type ModelWarning,
  type ServiceObject,
  type ServicePorts,
  type Src,
  type StaticRoute,
  type Switchport,
  type VlanSet,
  type WifiSsid,
  type WirelessController,
  type Zone,
} from '../model/types';
import type { DriverInput } from './cisco';
import { DriverContext } from './context';
import { JsonError, parseJson, type JsonDocument, type JsonValue } from './json';

type Doc = { [key: string]: JsonValue };

/** Reads the JSON of a UniFi backup into the neutral model of its gateway. */
export function buildUnifiModel(input: DriverInput): DeviceModel {
  return new UnifiReader(input).read();
}

/** Collections that are not configuration: statistics, events, clients, the system. */
const IGNORED = new Set([
  'setting',
  'event',
  'alarm',
  'user',
  'guest',
  'voucher',
  'admin',
  'account',
  'privilege',
  'stat',
  'rogue',
  'rogueknown',
  'task',
  'wall',
  'map',
  'mediafile',
  'heatmap',
  'heatmappoint',
  'spectrumscan',
  'dpiapp',
  'dpigroup',
  'scheduletask',
  'broadcastgroup',
  'dashboard',
  'hotspotop',
  'hotspotpackage',
  'payment',
  'portalfile',
  'usergroup',
  'virtualdevice',
  'wlangroup',
  'apgroup',
  'tag',
  'dynamicdns',
  'radiusprofile',
  'firewall_policy_order',
]);

/** Fields of every document that are only for the application. */
const META = /^(_id|site_id|attr_.*|setting_preference|external_id)$/;

/** Gateways and the ports they have: the WAN port, from public data, to be checked. */
const GATEWAYS: Record<string, { name: string; ports: number; wan?: number }> = {
  UCGMAX: { name: 'UniFi Cloud Gateway Max', ports: 5, wan: 5 },
  UCGULTRA: { name: 'UniFi Cloud Gateway Ultra', ports: 5, wan: 5 },
  UCGFIBER: { name: 'UniFi Cloud Gateway Fiber', ports: 7, wan: 5 },
  UDM: { name: 'UniFi Dream Machine', ports: 5, wan: 5 },
  UDMPRO: { name: 'UniFi Dream Machine Pro', ports: 11, wan: 9 },
  UDMPROSE: { name: 'UniFi Dream Machine SE', ports: 11, wan: 9 },
  UDMPROMAX: { name: 'UniFi Dream Machine Pro Max', ports: 11, wan: 9 },
  UDR: { name: 'UniFi Dream Router', ports: 5, wan: 5 },
  UXGPRO: { name: 'UniFi Next-Gen Gateway Pro', ports: 4, wan: 1 },
  UXGLITE: { name: 'UniFi Next-Gen Gateway Lite', ports: 2, wan: 1 },
  UGW3: { name: 'UniFi Security Gateway', ports: 3, wan: 1 },
  UGW4: { name: 'UniFi Security Gateway Pro 4', ports: 4, wan: 3 },
};

/** Switches and how many ports they have, from public data, to be checked. */
const SWITCHES: Record<string, { name: string; ports: number }> = {
  US24PRO: { name: 'USW-Pro-24-PoE', ports: 26 },
  US24PRO2: { name: 'USW-Pro-24', ports: 26 },
  US48PRO: { name: 'USW-Pro-48-PoE', ports: 52 },
  US48PRO2: { name: 'USW-Pro-48', ports: 52 },
  USL8LP: { name: 'USW-Lite-8-PoE', ports: 8 },
  USL16LP: { name: 'USW-Lite-16-PoE', ports: 16 },
  USMINI: { name: 'USW-Flex-Mini', ports: 5 },
  US8P60: { name: 'US-8-60W', ports: 8 },
  US24P250: { name: 'US-24-250W', ports: 26 },
  US48P500: { name: 'US-48-500W', ports: 52 },
  USW24P: { name: 'USW-24-PoE', ports: 26 },
  USW48P: { name: 'USW-48-PoE', ports: 52 },
};

/** Access points, from public data, to be checked. */
const ACCESS_POINTS: Record<string, string> = {
  UALR6: 'U6-LR',
  UAL6: 'U6-Lite',
  UAP6MP: 'U6-Pro',
  U7PG2: 'UAP-AC-Pro',
  U7LT: 'UAP-AC-Lite',
  U7LR: 'UAP-AC-LR',
  UAPA6A4: 'U7-Pro',
};

/** The default actions between the zones of the zone-based firewall, to be checked. */
type ZoneKey = 'internal' | 'external' | 'gateway' | 'vpn' | 'hotspot' | 'dmz' | 'custom';

function defaultZoneAction(from: ZoneKey, to: ZoneKey, same: boolean): 'accept' | 'deny' {
  if (same) return 'accept';
  if (from === 'gateway') return 'accept';
  if (from === 'external') return 'deny';
  if (from === 'internal' || from === 'vpn')
    return to === 'hotspot' && from === 'vpn' ? 'deny' : 'accept';
  // The zones made by hand reach Internet and the gateway (DHCP, DNS); hotspot and DMZ only
  // Internet.
  if (from === 'custom' && to === 'gateway') return 'accept';
  return to === 'external' ? 'accept' : 'deny';
}

const IP_PROTOCOLS: Record<string, number> = {
  icmp: 1,
  igmp: 2,
  tcp: 6,
  udp: 17,
  gre: 47,
  esp: 50,
  ah: 51,
  ospf: 89,
  vrrp: 112,
};

/** The private networks the guests cannot reach in the rules of the older versions. */
const PRIVATE_NETWORKS = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'];

interface Network {
  doc: Doc;
  id: string;
  name: string;
  purpose: string;
  /** The interface of the gateway for the network, named as the network. */
  iface?: Interface;
  vlan?: number;
}

interface Site {
  doc: Doc;
  id: string;
  name: string;
  context: LogicalContext;
  networks: Map<string, Network>;
  gateway?: Doc;
}

class UnifiReader {
  private readonly ctx: DriverContext;
  private readonly text: string;
  private json: JsonDocument | null = null;
  private readonly sectionOfLine = new Map<number, string>();
  private readonly features = new Set<FeatureCode>();
  private readonly warnings: ModelWarning[] = [];
  private readonly interfaces: Interface[] = [];
  private readonly collections = new Map<string, Doc[]>();
  private readonly sites: Site[] = [];
  /** The state of the devices by MAC address, when it was read with the API (#114). */
  private readonly live = new Map<string, Doc>();
  private readonly switches: ManagedSwitch[] = [];
  private readonly wireless: WirelessController = {
    platform: 'unifi',
    ssids: [],
    profiles: [],
    accessPoints: [],
  };
  /** Several sites: the names of the interfaces of the other sites end with the site. */
  private several = false;

  constructor(private readonly input: DriverInput) {
    this.ctx = new DriverContext(input.lines);
    this.text = input.lines.join('\n');
  }

  read(): DeviceModel {
    try {
      this.json = parseJson(this.text);
    } catch (e) {
      if (!(e instanceof JsonError)) throw e;
    }
    const root = this.object(this.json?.value);
    if (root) {
      const [first, last] = this.linesOf(root);
      this.ctx.understood(first);
      this.ctx.understood(last);
      const head = this.object(root['unifiBackup']) ?? this.object(root['unifiApi']);
      if (head) this.understoodAll(head);
      this.readState(this.object(root['state']));
      const collections = this.object(root['collections']);
      if (collections) {
        const [cf, cl] = this.linesOf(collections);
        this.ctx.understood(cf);
        this.ctx.understood(cl);
        for (const [name, value] of Object.entries(collections)) {
          if (!Array.isArray(value)) continue;
          const docs = value.flatMap((v) => {
            const o = this.object(v);
            return o ? [o] : [];
          });
          this.collections.set(name, docs);
          const [first, last] = this.linesOf(value);
          for (let l = first; l <= last; l++) this.sectionOfLine.set(l, name);
          this.ctx.understood(first);
          this.ctx.understood(last);
          if (IGNORED.has(name)) for (let l = first; l <= last; l++) this.ctx.ignored(l);
          // The fields of the application in every document.
          for (const d of docs) {
            const [df, dl] = this.linesOf(d);
            this.ctx.understood(df);
            this.ctx.understood(dl);
            for (const key of Object.keys(d)) if (META.test(key)) this.ignoredField(d, key);
          }
        }
      }
    }

    this.readSites();
    for (const site of this.sites) this.readSite(site);
    this.readDevices();
    this.readWlans();

    const contexts = this.sites.map((s) => s.context);
    if (contexts.length === 0) contexts.push(emptyContext('default'));
    for (const c of contexts) {
      if (c.routing.statics.length > 0) this.features.add('static-routes');
      if (c.natRules && c.natRules.length > 0) this.features.add('nat');
      if (c.ipsec.length > 0) this.features.add('ipsec');
    }
    if (this.switches.length > 0) this.features.add('unifi-switch');
    if (this.wireless.accessPoints.length > 0) this.features.add('unifi-ap');
    if (this.interfaces.some((i) => i.kind === 'lag')) this.features.add('lag');
    if (this.interfaces.some((i) => i.vlanId !== undefined)) this.features.add('svi');

    const main = this.sites.find((s) => s.gateway) ?? this.sites[0];
    const gateway = main?.gateway;
    const hostname = this.str(gateway, 'name') ?? this.input.hostname;
    const code = this.str(gateway, 'model');
    const model = this.input.model ?? (code ? (GATEWAYS[code]?.name ?? code) : undefined);
    const version = this.input.version ?? this.str(gateway, 'version');
    const ip = this.str(gateway, 'ip');
    const managementIface = ip
      ? this.interfaces.find((i) => i.ipv4.some((a) => a.ip === ip))
      : undefined;
    const mac = this.str(gateway, 'mac')?.toLowerCase();
    const location = main
      ? (() => {
          const desc = this.str(main.doc, 'desc');
          return desc ? { text: desc, src: this.fieldSrc(main.doc, 'desc') } : undefined;
        })()
      : undefined;
    return {
      vendor: 'ubiquiti',
      os: 'unifi',
      ...(version ? { version } : {}),
      ...(model ? { model } : {}),
      ...(hostname ? { hostname } : {}),
      stack: [],
      interfaces: this.interfaces,
      vlans: [],
      contexts,
      ...(ip
        ? { management: { ip, ...(managementIface ? { interface: managementIface.name } : {}) } }
        : {}),
      ...(mac ? { mac } : {}),
      ...(location ? { location } : {}),
      // The controller sees the neighbours of its devices with LLDP.
      discovery: { lldp: true, cdp: false, src: [] },
      ...(this.switches.length > 0 ? { managedSwitches: this.switches } : {}),
      ...(this.wireless.accessPoints.length > 0 || this.wireless.ssids.length > 0
        ? { wireless: this.wireless }
        : {}),
      features: [...this.features].sort(),
      references: this.ctx.references(),
      coverage: this.ctx.coverage((line) => this.sectionOfLine.get(line) ?? 'other'),
      warnings: this.warnings,
    };
  }

  /** The answers of the API have how the devices are now (#114): not configuration. */
  private readState(state: Doc | null) {
    if (!state) return;
    const [first, last] = this.linesOf(state);
    for (let l = first; l <= last; l++) {
      this.sectionOfLine.set(l, 'state');
      this.ctx.ignored(l);
    }
    for (const d of this.array(state, 'device')) {
      const mac = this.str(d, 'mac');
      if (mac) this.live.set(mac, d);
    }
  }

  /** How many ports the device itself says it has. */
  private livePorts(d: Doc): number {
    const ports = this.array(this.live.get(this.str(d, 'mac') ?? ''), 'port_table');
    return Math.max(0, ...ports.map((p) => this.num(p, 'port_idx') ?? 0));
  }

  // ---- positions and coverage ----

  private object(v: JsonValue | undefined): Doc | null {
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
  }

  private linesOf(o: object): [number, number] {
    const at = this.json?.positions.get(o);
    if (!at || !this.json) return [0, 0];
    return [this.json.lineOf(at[0]), this.json.lineOf(Math.max(at[0], at[1] - 1))];
  }

  private readonly fieldCache = new WeakMap<object, Map<string, [number, number]>>();

  /** The lines of each field of an object: its key line, to the line before the next key. */
  private fields(o: Doc): Map<string, [number, number]> {
    const known = this.fieldCache.get(o);
    if (known) return known;
    const out = new Map<string, [number, number]>();
    const [first, last] = this.linesOf(o);
    const lines = this.input.lines;
    const indent = (lines[first - 1] ?? '').search(/\S/);
    let current: string | null = null;
    let start = 0;
    for (let l = first + 1; l < last; l++) {
      const raw = lines[l - 1] ?? '';
      const m = /^(\s*)"((?:[^"\\]|\\.)*)":/.exec(raw);
      if (m && m[1]!.length === indent + 2) {
        if (current !== null) out.set(current, [start, l - 1]);
        current = JSON.parse(`"${m[2]}"`) as string;
        start = l;
      }
    }
    if (current !== null) out.set(current, [start, last - 1]);
    // An object on one line: every field on that line.
    if (first === last) for (const key of Object.keys(o)) out.set(key, [first, first]);
    this.fieldCache.set(o, out);
    return out;
  }

  private fieldSrc(o: Doc, ...keys: string[]): Src {
    const f = this.fields(o);
    const out: Src = [];
    for (const k of keys) {
      const r = f.get(k);
      if (r) out.push(r);
    }
    return out;
  }

  private docSrc(o: Doc): Src {
    const [first, last] = this.linesOf(o);
    return first > 0 ? [[first, last]] : [];
  }

  /** The fields read: their lines are understood. */
  private used(o: Doc | undefined | null, ...keys: string[]) {
    if (!o) return;
    const f = this.fields(o);
    for (const k of keys) {
      const r = f.get(k);
      if (!r) continue;
      for (let l = r[0]; l <= r[1]; l++) this.ctx.understood(l);
    }
  }

  /** A field holding an object: its first and last line; the fields inside are read apart. */
  private frame(o: Doc | null, key: string) {
    const v = o?.[key];
    if (v === null || v === undefined || typeof v !== 'object') return;
    const [first, last] = this.linesOf(v);
    if (first > 0) {
      this.ctx.understood(first);
      this.ctx.understood(last);
    }
  }

  private ignoredField(o: Doc, key: string) {
    const r = this.fields(o).get(key);
    if (r) for (let l = r[0]; l <= r[1]; l++) this.ctx.ignored(l);
  }

  private understoodAll(o: object) {
    const [first, last] = this.linesOf(o);
    for (let l = first; l <= last; l++) if (l > 0) this.ctx.understood(l);
  }

  private str(o: Doc | undefined | null, key: string): string | undefined {
    const v = o?.[key];
    return typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : undefined;
  }

  private num(o: Doc | undefined | null, key: string): number | undefined {
    const v = o?.[key];
    if (typeof v === 'number') return v;
    if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v);
    return undefined;
  }

  private bool(o: Doc | undefined | null, key: string): boolean | undefined {
    const v = o?.[key];
    return typeof v === 'boolean' ? v : undefined;
  }

  private strings(o: Doc | undefined | null, key: string): string[] {
    const v = o?.[key];
    return Array.isArray(v) ? v.flatMap((x) => (typeof x === 'string' ? [x] : [])) : [];
  }

  private docs(name: string, site?: Site): Doc[] {
    const all = this.collections.get(name) ?? [];
    if (!site) return all;
    return all.filter((d) => {
      const id = this.str(d, 'site_id');
      return id === undefined ? this.sites[0] === site : id === site.id;
    });
  }

  // ---- sites and networks ----

  private readSites() {
    const docs = this.docs('site');
    const visible = docs.filter((d) => this.str(d, 'name') !== 'super');
    this.several = visible.length > 1;
    for (const d of visible) {
      const id = this.str(d, '_id') ?? '';
      const name = this.str(d, 'name') ?? 'default';
      this.used(d, 'name', 'desc');
      const contextName = this.several ? (this.str(d, 'desc') ?? name) : 'default';
      this.sites.push({
        doc: d,
        id,
        name,
        context: emptyContext(contextName),
        networks: new Map(),
      });
    }
    // The super site of the application holds no network.
    for (const d of docs) if (this.str(d, 'name') === 'super') this.ignoredAll(d);
    if (this.sites.length === 0 && this.collections.size > 0) {
      this.sites.push({
        doc: {},
        id: '',
        name: 'default',
        context: emptyContext('default'),
        networks: new Map(),
      });
    }
  }

  private ignoredAll(o: object) {
    const [first, last] = this.linesOf(o);
    for (let l = first; l <= last; l++) if (l > 0) this.ctx.ignored(l);
  }

  /** The name of an interface of a site: with several sites, the site of the others. */
  private ifName(site: Site, name: string): string {
    return this.several && site !== this.sites[0] ? `${name} (${site.context.name})` : name;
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
    site.gateway = this.docs('device', site).find((d) =>
      ['udm', 'ugw', 'uxg'].includes(this.str(d, 'type') ?? ''),
    );
    for (const d of this.docs('networkconf', site)) this.readNetwork(site, d);
    this.gatewayPorts(site);
    this.readVpns(site);
    this.readRoutes(site);
    this.readGroups(site);
    const zoneBased = this.docs('firewall_zone', site).length > 0;
    if (zoneBased) this.readZonePolicies(site);
    else this.readLegacyRules(site);
    this.readPortForwards(site, zoneBased);
    this.sourceNat(site);

    // The rules of the older versions repeat their numbers in every ruleset, and the policies the
    // application makes in every pair of zones (#114).
    const repeated = new Set(c.policies.map((p) => p.id)).size < c.policies.length;
    c.policies.forEach((p, i) => {
      p.order = i + 1;
      if (!zoneBased || repeated) p.id = i + 1;
      const line = p.src[0]?.[0];
      if (!p.enabled)
        this.warnings.push({ code: 'policy-disabled', ...(line ? { line } : {}), context: c.name });
      else if (
        p.action === 'accept' &&
        p.logtraffic === 'disable' &&
        !p.defaults?.includes('action') &&
        !p.natRule &&
        (!p.state || p.state.includes('new'))
      )
        this.warnings.push({ code: 'policy-no-log', ...(line ? { line } : {}), context: c.name });
    });
  }

  /** The ports of the gateway, with the WAN port; the networks are on the LAN ports. */
  private gatewayPorts(site: Site) {
    const g = site.gateway;
    if (!g) return;
    this.used(g, 'name', 'model', 'version', 'ip', 'type', 'mac', 'serial', 'adopted');
    const code = this.str(g, 'model') ?? '';
    const known = GATEWAYS[code];
    const overrides = this.portOverrides(g);
    const count = Math.max(known?.ports ?? 0, this.livePorts(g), ...overrides.keys());
    // The WAN ports: "ethernet_overrides" says which ports are WAN (eth4 is port 5).
    const wans = new Map<number, string>();
    for (const o of this.array(g, 'ethernet_overrides')) {
      const ifname = this.str(o, 'ifname');
      const group = this.str(o, 'networkgroup');
      const m = ifname ? /^eth(\d+)$/.exec(ifname) : null;
      if (m && group && /^WAN/.test(group)) wans.set(Number(m[1]) + 1, group);
    }
    if (wans.size > 0) this.used(g, 'ethernet_overrides');
    else if (known?.wan) wans.set(known.wan, 'WAN');
    const wanPorts = new Map<string, string>();
    for (let n = 1; n <= count; n++) {
      const o = overrides.get(n);
      const name = this.ifName(site, `Port ${n}`);
      const wan = wans.get(n);
      const iface: Interface = {
        name,
        kind: 'physical',
        shutdown: false,
        ipv4: [],
        context: site.context.name,
        position: { member: 1, slot: 0, port: n, uplink: wan !== undefined },
        ...(o?.name ? { description: o.name } : wan ? { description: wan } : {}),
        src: o ? this.docSrc(o.doc) : this.fieldSrc(g, 'model'),
        ...(o ? {} : { defaults: ['switchport'], unverified: ['position'] }),
      };
      if (!wan) {
        const settings = this.portSettings(site, o);
        if (settings.disabled) iface.shutdown = true;
        else iface.switchport = settings.switchport;
      }
      if (wan) wanPorts.set(wan, name);
      this.interfaces.push(iface);
    }
    // Each WAN network is on its port.
    for (const n of site.networks.values()) {
      if (n.purpose !== 'wan' || !n.iface) continue;
      const port = wanPorts.get(this.str(n.doc, 'wan_networkgroup') ?? 'WAN');
      if (port) n.iface.parent = port;
    }
  }

  private array(o: Doc | undefined, key: string): Doc[] {
    const v = o?.[key];
    return Array.isArray(v) ? v.flatMap((x) => (this.object(x) ? [x as Doc] : [])) : [];
  }

  private portOverrides(device: Doc): Map<number, { doc: Doc; name?: string }> {
    const out = new Map<number, { doc: Doc; name?: string }>();
    for (const o of this.array(device, 'port_overrides')) {
      const n = this.num(o, 'port_idx');
      if (n === undefined) continue;
      this.used(o, 'port_idx', 'name');
      const name = this.str(o, 'name');
      out.set(n, { doc: o, ...(name ? { name } : {}) });
    }
    if (out.size > 0) this.used(device, 'port_overrides');
    return out;
  }

  private readNetwork(site: Site, d: Doc) {
    const id = this.str(d, '_id') ?? '';
    const name = this.str(d, 'name') ?? id;
    const purpose = this.str(d, 'purpose') ?? 'corporate';
    const enabled = this.bool(d, 'enabled') !== false;
    this.used(d, 'name', 'purpose', 'enabled');
    const network: Network = { doc: d, id, name, purpose };
    site.networks.set(id, network);
    const c = site.context;
    if (purpose === 'wan') {
      const group = this.str(d, 'wan_networkgroup') ?? 'WAN';
      const type = this.str(d, 'wan_type') ?? 'dhcp';
      const ip = this.str(d, 'wan_ip');
      const mask = this.str(d, 'wan_netmask');
      const prefix = mask ? maskToPrefix(mask) : null;
      this.used(d, 'wan_networkgroup', 'wan_type', 'wan_ip', 'wan_netmask', 'wan_gateway');
      for (const k of Object.keys(d))
        if (/^wan_(dns|dhcp|smartq|load_balance|failover)/.test(k)) this.ignoredField(d, k);
      const iface: Interface = {
        name: this.ifName(site, name),
        kind: 'physical',
        description: group,
        shutdown: !enabled,
        context: c.name,
        role: 'wan',
        ipv4: type === 'static' && ip && isIpv4(ip) ? [{ ip, prefix: prefix ?? 32 }] : [],
        ...(type !== 'static' ? { dhcpClient: true, addressingMode: type } : {}),
        src: this.docSrc(d),
      };
      network.iface = iface;
      this.interfaces.push(iface);
      const gw = this.str(d, 'wan_gateway');
      const failover = group !== 'WAN';
      c.routing.statics.push({
        dst: { ip: '0.0.0.0', prefix: 0 },
        ...(gw && isIpv4(gw) ? { gateway: gw } : {}),
        device: iface.name,
        // The second WAN is the backup of the first.
        distance: failover ? 2 : 1,
        enabled,
        kind: 'route',
        src: this.fieldSrc(d, gw ? 'wan_gateway' : 'wan_type'),
        ...(gw ? {} : { defaults: ['gateway'] }),
        unverified: ['distance'],
      });
      return;
    }
    if (purpose === 'site-vpn' || purpose === 'remote-user-vpn' || purpose === 'vpn-client') return;
    // corporate, guest, vlan-only: a VLAN of the gateway; vlan-only has no address.
    const vlanEnabled = this.bool(d, 'vlan_enabled') === true;
    const vlan = vlanEnabled ? this.num(d, 'vlan') : undefined;
    if (vlan !== undefined) network.vlan = vlan;
    const subnet = this.str(d, 'ip_subnet');
    const p = subnet ? parsePrefix(subnet) : null;
    this.used(d, 'networkgroup', 'vlan_enabled', 'vlan', 'ip_subnet');
    for (const k of Object.keys(d))
      if (
        /^(dhcpd?_|dhcpdv6|domain_name|igmp|mdns|ipv6|upnp|lte|nat_outbound|auto_scale|gateway_type|internet_access|network_isolation|setting_preference|is_nat)/.test(
          k,
        )
      )
        this.ignoredField(d, k);
    const iface: Interface = {
      name: this.ifName(site, name),
      kind: vlan !== undefined ? 'svi' : 'virtual',
      description: purpose,
      shutdown: !enabled,
      context: c.name,
      ipv4: p && purpose !== 'vlan-only' ? [{ ip: subnet!.split('/')[0]!, prefix: p.prefix }] : [],
      ...(vlan !== undefined ? { vlanId: vlan } : {}),
      src: this.docSrc(d),
    };
    network.iface = iface;
    this.interfaces.push(iface);
  }

  // ---- VPN ----

  private readVpns(site: Site) {
    const c = site.context;
    for (const network of site.networks.values()) {
      const d = network.doc;
      if (network.purpose === 'remote-user-vpn' || network.purpose === 'vpn-client') {
        // VPN of the users and VPN clients: not links between sites.
        this.ignoredAll(d);
        continue;
      }
      if (network.purpose !== 'site-vpn') continue;
      const type = this.str(d, 'vpn_type') ?? 'ipsec-vpn';
      const name = this.ifName(site, network.name);
      const enabled = this.bool(d, 'enabled') !== false;
      this.used(
        d,
        'vpn_type',
        'remote_vpn_subnets',
        'route_distance',
        'ifname',
        'ipsec_dynamic_routing',
      );
      const iface: Interface = {
        name,
        kind: 'tunnel',
        description: type,
        shutdown: !enabled,
        context: c.name,
        ipv4: [],
        src: this.docSrc(d),
      };
      network.iface = iface;
      this.interfaces.push(iface);
      const distance = this.num(d, 'route_distance');
      for (const remote of this.strings(d, 'remote_vpn_subnets')) {
        const p = parsePrefix(remote);
        if (!p) continue;
        c.routing.statics.push({
          dst: p,
          device: name,
          ...(distance !== undefined ? { distance } : {}),
          enabled,
          kind: 'route',
          src: this.fieldSrc(d, 'remote_vpn_subnets'),
        });
      }
      if (type !== 'ipsec-vpn') continue;
      const wanGroup = (this.str(d, 'ipsec_interface') ?? 'wan').toUpperCase();
      const wan = [...site.networks.values()].find(
        (n) => n.purpose === 'wan' && (this.str(n.doc, 'wan_networkgroup') ?? 'WAN') === wanGroup,
      );
      const ike = this.str(d, 'ipsec_key_exchange') ?? 'ikev1';
      const proposal = (prefix: string) => {
        const enc = this.str(d, `${prefix}_encryption`) ?? 'aes256';
        const hash = this.str(d, `${prefix}_hash`) ?? 'sha1';
        return `${enc}-${hash}`;
      };
      const ikeDh = this.num(d, 'ipsec_ike_dh_group');
      const espDh = this.num(d, 'ipsec_esp_dh_group');
      const pfs = this.bool(d, 'ipsec_pfs') === true;
      this.used(
        d,
        'ipsec_interface',
        'ipsec_local_ip',
        'ipsec_peer_ip',
        'ipsec_key_exchange',
        'ipsec_ike_encryption',
        'ipsec_ike_hash',
        'ipsec_ike_dh_group',
        'ipsec_ike_lifetime',
        'ipsec_esp_encryption',
        'ipsec_esp_hash',
        'ipsec_esp_dh_group',
        'ipsec_esp_lifetime',
        'ipsec_pfs',
      );
      this.ignoredField(d, 'x_ipsec_pre_shared_key');
      const peer = this.str(d, 'ipsec_peer_ip');
      const keylife = this.num(d, 'ipsec_ike_lifetime');
      const espLife = this.num(d, 'ipsec_esp_lifetime');
      const tunnel: IpsecTunnel = {
        name,
        ...(wan?.iface ? { interface: wan.iface.name } : {}),
        type: peer && isIpv4(peer) ? 'static' : 'dynamic',
        ...(peer ? { remoteGw: peer } : {}),
        ikeVersion: ike === 'ikev2' ? 2 : 1,
        proposals: [proposal('ipsec_ike')],
        dhgrp: ikeDh !== undefined ? [ikeDh] : [],
        // The tunnel has its interface, named as the network: routes and zones use it.
        netDevice: true,
        addRoute: false,
        authMethod: 'psk',
        ...(keylife !== undefined ? { keylife } : {}),
        phase2: [
          {
            name,
            proposals: [proposal('ipsec_esp')],
            dhgrp: pfs && espDh !== undefined ? [espDh] : [],
            pfs,
            autoNegotiate: true,
            ...(espLife !== undefined ? { keylifeSeconds: espLife } : {}),
            src: this.fieldSrc(d, 'ipsec_esp_encryption', 'ipsec_esp_hash'),
          },
        ],
        src: this.docSrc(d),
        ...(this.str(d, 'ipsec_ike_hash')
          ? {}
          : { defaults: ['proposals'], unverified: ['proposals'] }),
      };
      c.ipsec.push(tunnel);
    }
  }

  // ---- routes ----

  private readRoutes(site: Site) {
    const c = site.context;
    for (const d of this.docs('routing', site)) {
      const type = this.str(d, 'static-route_type') ?? 'nexthop-route';
      const p = parsePrefix(this.str(d, 'static-route_network') ?? '');
      this.used(
        d,
        'name',
        'type',
        'static-route_type',
        'static-route_network',
        'static-route_nexthop',
        'static-route_distance',
        'static-route_interface',
        'enabled',
        'gateway_type',
        'gateway_device',
      );
      if (!p) continue;
      const hop = this.str(d, 'static-route_nexthop');
      const via = this.str(d, 'static-route_interface');
      const network = via ? site.networks.get(via) : undefined;
      const distance = this.num(d, 'static-route_distance');
      const name = this.str(d, 'name');
      const route: StaticRoute = {
        dst: p,
        ...(type === 'nexthop-route' && hop && isIpv4(hop) ? { gateway: hop } : {}),
        ...(type === 'interface-route' && network?.iface ? { device: network.iface.name } : {}),
        ...(type === 'blackhole' ? { blackhole: true } : {}),
        ...(distance !== undefined ? { distance } : {}),
        ...(name ? { name } : {}),
        enabled: this.bool(d, 'enabled') !== false,
        kind: 'route',
        src: this.docSrc(d),
      };
      c.routing.statics.push(route);
    }
  }

  // ---- objects ----

  private readonly groupNames = new Map<
    string,
    { name: string; type: string; members: string[] }
  >();

  private readGroups(site: Site) {
    const c = site.context;
    for (const d of this.docs('firewallgroup', site)) {
      const id = this.str(d, '_id') ?? '';
      const name = this.str(d, 'name') ?? id;
      const type = this.str(d, 'group_type') ?? 'address-group';
      const members = this.strings(d, 'group_members');
      this.used(d, 'name', 'group_type', 'group_members');
      this.groupNames.set(id, { name, type, members });
      if (type === 'port-group') {
        c.serviceGroups.push({
          name,
          members: members.map((m) => this.inlineService(c, 'tcp_udp', m)),
          src: this.docSrc(d),
        });
      } else if (type === 'address-group') {
        const group: AddressGroup = {
          name,
          members: members.map((m) => this.inlineAddress(c, m)),
          exclude: [],
          src: this.docSrc(d),
        };
        c.addressGroups.push(group);
      }
    }
  }

  /** An address written in a rule or a group: "10.0.0.1", "10.0.0.0/24", "10.0.0.1-10.0.0.9". */
  private inlineAddress(c: LogicalContext, text: string): string {
    const name = text.trim();
    if (c.addresses.some((a) => a.name === name)) return name;
    const range = /^(\d+\.\d+\.\d+\.\d+)\s*-\s*(\d+\.\d+\.\d+\.\d+)$/.exec(name);
    const p = parsePrefix(name.includes('/') ? name : `${name}/32`);
    const object: AddressObject = range
      ? {
          name,
          type: 'iprange',
          range: { start: range[1]!, end: range[2]! },
          inline: true,
          src: [],
        }
      : p
        ? { name, type: 'subnet', subnet: p, inline: true, src: [] }
        : { name, type: 'fqdn', fqdn: name, inline: true, src: [] };
    c.addresses.push(object);
    return name;
  }

  /** The address of a network: its subnet, as an inline object named as the network. */
  private networkAddress(c: LogicalContext, network: Network): string {
    const name = `${network.name} net`;
    if (c.addresses.some((a) => a.name === name)) return name;
    const a = network.iface?.ipv4[0];
    const p = a ? parsePrefix(`${a.ip}/${a.prefix}`) : null;
    c.addresses.push(
      p
        ? {
            name,
            type: 'subnet',
            subnet: { ip: networkIp(a!.ip, a!.prefix), prefix: a!.prefix },
            inline: true,
            src: [],
          }
        : { name, type: 'dynamic', inline: true, src: [] },
    );
    return name;
  }

  /** A service: a protocol with the ports of a rule, "tcp/80,443", "udp", "icmp". */
  private inlineService(c: LogicalContext, protocol: string, ports?: string): string {
    const proto = protocol.toLowerCase();
    if (proto === 'all' || proto === '' || proto === 'any')
      return this.service(c, 'any', { protocol: 'ALL' });
    const tcp = proto === 'tcp' || proto === 'tcp_udp';
    const udp = proto === 'udp' || proto === 'tcp_udp';
    if (!tcp && !udp) {
      if (proto === 'icmp') return this.service(c, 'icmp', { protocol: 'ICMP' });
      const number = IP_PROTOCOLS[proto] ?? (/^\d+$/.test(proto) ? Number(proto) : undefined);
      return this.service(c, proto, {
        protocol: 'IP',
        ...(number !== undefined ? { protocolNumber: number } : {}),
      });
    }
    const name = ports ? `${proto}/${ports}` : proto;
    const ranges = ports ? portRanges(ports) : [{ low: 1, high: 65535 }];
    const list: ServicePorts[] = (ranges ?? []).map((r) => ({ dst: r }));
    return this.service(c, name, {
      protocol: 'TCP/UDP/SCTP',
      tcp: tcp ? list : [],
      udp: udp ? list : [],
    });
  }

  private service(c: LogicalContext, name: string, values: Partial<ServiceObject>): string {
    if (!c.services.some((s) => s.name === name))
      c.services.push({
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

  /** The service of a port group with the protocol of a rule: "tcp/PORTE-WEB". */
  private groupService(c: LogicalContext, protocol: string, groupId: string): string | null {
    const g = this.groupNames.get(groupId);
    if (!g || g.type !== 'port-group') return null;
    return this.inlineService(c, protocol === 'all' ? 'tcp_udp' : protocol, g.members.join(','))
      ? this.renamed(c, protocol, g)
      : null;
  }

  private renamed(c: LogicalContext, protocol: string, g: { name: string; members: string[] }) {
    const proto = protocol === 'all' ? 'tcp_udp' : protocol.toLowerCase();
    const original = `${proto}/${g.members.join(',')}`;
    const name = `${proto}/${g.name}`;
    const s = c.services.find((x) => x.name === original);
    if (s && !c.services.some((x) => x.name === name)) c.services.push({ ...s, name });
    return name;
  }

  // ---- zone-based firewall (Network 9 and later) ----

  private readZonePolicies(site: Site) {
    const c = site.context;
    const zones = new Map<string, { zone: Zone; key: ZoneKey }>();
    const ifaceNames = new Set(
      this.interfaces.filter((i) => i.context === c.name).map((i) => i.name),
    );
    for (const d of this.docs('firewall_zone', site)) {
      const id = this.str(d, '_id') ?? '';
      const raw = this.str(d, 'zone_key');
      const key: ZoneKey = (
        ['internal', 'external', 'gateway', 'vpn', 'hotspot', 'dmz'] as const
      ).includes(raw as never)
        ? (raw as ZoneKey)
        : 'custom';
      this.used(d, 'name', 'zone_key', 'network_ids', 'default_zone');
      const members = this.strings(d, 'network_ids').flatMap((n) => {
        const iface = site.networks.get(n)?.iface;
        return iface ? [iface.name] : [];
      });
      let name = this.str(d, 'name') ?? id;
      // A zone named as an interface that is not in it would match that interface.
      if (ifaceNames.has(name) && !members.includes(name)) name = `${name} (zone)`;
      const zone: Zone = { name, interfaces: members, src: this.docSrc(d) };
      c.zones.push(zone);
      zones.set(id, { zone, key });
    }
    const policies = this.docs('firewall_policy', site)
      .map((d, i) => ({ d, i, index: this.num(d, 'index') ?? 0 }))
      .sort((a, b) => a.index - b.index || a.i - b.i);
    const predefined = policies.filter((p) => this.bool(p.d, 'predefined') === true);
    for (const { d } of policies.filter((p) => this.bool(p.d, 'predefined') !== true)) {
      const policy = this.zonePolicy(site, zones, d);
      if (policy) c.policies.push(policy);
    }
    // The policies the application makes: saved in the backup, or the defaults.
    for (const { d } of predefined) {
      const policy = this.zonePolicy(site, zones, d);
      if (policy) c.policies.push({ ...policy, section: 'predefined' });
    }
    if (predefined.length === 0) this.defaultZonePolicies(c, [...zones.values()]);
  }

  private zonePolicy(
    site: Site,
    zones: Map<string, { zone: Zone; key: ZoneKey }>,
    d: Doc,
  ): FirewallPolicy | null {
    const c = site.context;
    const source = this.object(d['source']);
    const destination = this.object(d['destination']);
    this.frame(d, 'source');
    this.frame(d, 'destination');
    const from = zones.get(this.str(source, 'zone_id') ?? '');
    const to = zones.get(this.str(destination, 'zone_id') ?? '');
    if (!from || !to) return null;
    this.used(
      d,
      'name',
      'enabled',
      'action',
      'index',
      'predefined',
      'protocol',
      'logging',
      'description',
    );
    this.used(d, 'ip_version', 'connection_state_type', 'connection_states', 'schedule');
    const protocol = (this.str(d, 'protocol') ?? 'all').toLowerCase();
    const side = (s: Doc | null) => this.zoneSide(site, s);
    const src = side(source);
    const dst = side(destination);
    const service = this.zoneService(c, protocol, destination);
    const action = (this.str(d, 'action') ?? 'BLOCK').toUpperCase();
    const index = this.num(d, 'index') ?? 0;
    const name = this.str(d, 'name') ?? String(index);
    const states = this.str(d, 'connection_state_type');
    const schedule = this.object(d['schedule']);
    const mode = this.str(schedule, 'mode');
    const policy: FirewallPolicy = {
      id: index,
      order: 0,
      name,
      enabled: this.bool(d, 'enabled') !== false,
      srcintf: [from.zone.name],
      // To the gateway itself: no interface out.
      dstintf: to.key === 'gateway' ? [] : [to.zone.name],
      ...(to.key === 'gateway' ? { stage: 'local' as const } : {}),
      ruleset: `${from.zone.name} → ${to.zone.name}`,
      text: `${action} ${from.zone.name} ${src.text} -> ${to.zone.name} ${dst.text} ${protocol}${service.text}`,
      srcaddr: src.names,
      dstaddr: dst.names,
      srcaddrNegate: src.negate,
      dstaddrNegate: dst.negate,
      service: [service.name],
      serviceNegate: false,
      action: action === 'ALLOW' ? 'accept' : 'deny',
      ...(mode && mode !== 'ALWAYS' ? { schedule: mode.toLowerCase() } : {}),
      nat: false,
      ippool: false,
      poolname: [],
      logtraffic: this.bool(d, 'logging') ? 'all' : 'disable',
      profiles: {},
      users: [],
      groups: [],
      internetService: [],
      ...(this.str(d, 'description') ? { comments: this.str(d, 'description')! } : {}),
      src: this.docSrc(d),
    };
    if (states === 'CUSTOM') {
      const list = this.strings(d, 'connection_states')
        .map((s) => s.toLowerCase())
        .filter((s): s is ConnectionState =>
          ['new', 'established', 'related', 'invalid'].includes(s),
        );
      if (list.length > 0) policy.state = list;
    } else if (states === 'RESPECT_RETURN') policy.state = ['established', 'related'];
    if (src.dynamic || dst.dynamic) policy.internetService = ['unifi'];
    return policy;
  }

  /** A side of a zone policy: any, IP addresses, networks, a group, or what cannot be known. */
  private zoneSide(
    site: Site,
    s: Doc | null,
  ): { names: string[]; negate: boolean; text: string; dynamic: boolean } {
    const c = site.context;
    if (!s) return { names: ['any'], negate: false, text: 'any', dynamic: false };
    this.used(s, 'zone_id', 'matching_target', 'matching_target_type', 'ips', 'network_ids');
    this.used(
      s,
      'ip_group_id',
      'port_matching_type',
      'port',
      'port_group_id',
      'match_opposite_ips',
    );
    this.used(s, 'match_opposite_ports', 'match_opposite_networks');
    const target = (this.str(s, 'matching_target') ?? 'ANY').toUpperCase();
    const negate =
      this.bool(s, 'match_opposite_ips') === true ||
      this.bool(s, 'match_opposite_networks') === true;
    if (target === 'NETWORK') {
      const networks = this.strings(s, 'network_ids').flatMap((id) => {
        const n = site.networks.get(id);
        return n ? [n] : [];
      });
      const names = networks.map((n) => this.networkAddress(c, n));
      return {
        names: names.length > 0 ? names : ['any'],
        negate,
        text: networks.map((n) => n.name).join(','),
        dynamic: false,
      };
    }
    if (target === 'IP') {
      const group = this.str(s, 'ip_group_id');
      const g = group ? this.groupNames.get(group) : undefined;
      if (g) return { names: [g.name], negate, text: g.name, dynamic: false };
      const ips = this.strings(s, 'ips');
      if (ips.length > 0)
        return {
          names: ips.map((ip) => this.inlineAddress(c, ip)),
          negate,
          text: ips.join(','),
          dynamic: false,
        };
    }
    if (target === 'ANY') return { names: ['any'], negate: false, text: 'any', dynamic: false };
    // Clients, regions, applications, domains: not known offline.
    return { names: ['any'], negate: false, text: target.toLowerCase(), dynamic: true };
  }

  private zoneService(
    c: LogicalContext,
    protocol: string,
    destination: Doc | null,
  ): { name: string; text: string } {
    const type = (this.str(destination, 'port_matching_type') ?? 'ANY').toUpperCase();
    if (type === 'OBJECT') {
      const name = this.groupService(c, protocol, this.str(destination, 'port_group_id') ?? '');
      if (name) return { name, text: ` ${name.split('/')[1]}` };
    }
    if (type === 'SPECIFIC') {
      const port = this.str(destination, 'port');
      if (port)
        return {
          name: this.inlineService(c, protocol, port.replace(/\s+/g, '')),
          text: ` ${port}`,
        };
    }
    return { name: this.inlineService(c, protocol), text: '' };
  }

  /**
   * The policies of the application between each pair of zones, from the defaults: the answers
   * of the connections pass, then each pair is allowed or blocked. The zones without networks
   * (DMZ when nothing is in it) and the traffic of the gateway itself are left out.
   */
  private defaultZonePolicies(c: LogicalContext, zones: { zone: Zone; key: ZoneKey }[]) {
    let id = 30000;
    const used = zones.filter((z) => z.key !== 'gateway' && z.zone.interfaces.length > 0);
    const gateway = zones.find((z) => z.key === 'gateway');
    const policy = (
      name: string,
      from: { zone: Zone; key: ZoneKey } | null,
      to: { zone: Zone; key: ZoneKey } | null,
      action: 'accept' | 'deny',
      local: boolean,
    ) =>
      this.builtinPolicy(c, {
        id: id++,
        name,
        srcintf: from ? [from.zone.name] : [],
        dstintf: to && !local ? [to.zone.name] : [],
        action,
        local,
        ruleset: from && to ? `${from.zone.name} → ${to.zone.name}` : 'predefined',
      });
    c.policies.push({
      ...policy('Allow Return Traffic', null, null, 'accept', false),
      state: ['established', 'related'],
    });
    if (gateway)
      c.policies.push({
        ...policy('Allow Return Traffic', null, gateway, 'accept', true),
        ruleset: `→ ${gateway.zone.name}`,
        state: ['established', 'related'],
      });
    for (const from of used) {
      for (const to of [...used, ...(gateway ? [gateway] : [])]) {
        const same = from === to;
        if (same && from.key === 'external') continue;
        const local = to.key === 'gateway';
        if (local && from.key === 'hotspot')
          c.policies.push({
            ...policy('Allow DHCP and DNS', from, to, 'accept', true),
            service: [this.inlineService(c, 'udp', '53,67'), this.inlineService(c, 'tcp', '53')],
          });
        const action = defaultZoneAction(from.key, to.key, same);
        c.policies.push(
          policy(
            action === 'accept' ? 'Allow All Traffic' : 'Block All Traffic',
            from,
            to,
            action,
            local,
          ),
        );
      }
    }
  }

  private builtinPolicy(
    c: LogicalContext,
    o: {
      id: number;
      name: string;
      srcintf: string[];
      dstintf: string[];
      action: 'accept' | 'deny';
      local: boolean;
      ruleset: string;
      stage?: 'in' | 'out' | 'local';
    },
  ): FirewallPolicy {
    const stage = o.stage ?? (o.local ? 'local' : undefined);
    return {
      id: o.id,
      order: 0,
      name: o.name,
      enabled: true,
      srcintf: o.srcintf,
      dstintf: o.dstintf,
      ...(stage && stage !== 'in' ? { stage } : {}),
      ruleset: o.ruleset,
      section: 'predefined',
      text: `${o.name} (${o.ruleset})`,
      srcaddr: ['any'],
      dstaddr: ['any'],
      srcaddrNegate: false,
      dstaddrNegate: false,
      service: [this.inlineService(c, 'all')],
      serviceNegate: false,
      action: o.action,
      nat: false,
      ippool: false,
      poolname: [],
      logtraffic: 'disable',
      profiles: {},
      users: [],
      groups: [],
      internetService: [],
      defaults: ['action'],
      unverified: ['action'],
      src: [],
    };
  }

  // ---- rules of the older versions ----

  private readLegacyRules(site: Site) {
    const c = site.context;
    // Without a rule for an interface (a tunnel), the flow passes, as in iptables.
    c.implicit = 'accept';
    c.outboundDefault = 'accept';
    const groups: Record<string, string[]> = { LAN: [], GUEST: [], WAN: [] };
    for (const n of site.networks.values()) {
      if (!n.iface) continue;
      if (n.purpose === 'wan') groups['WAN']!.push(n.iface.name);
      else if (n.purpose === 'guest') groups['GUEST']!.push(n.iface.name);
      else if (n.purpose === 'corporate' || n.purpose === 'vlan-only')
        groups['LAN']!.push(n.iface.name);
    }
    for (const [key, ifaces] of Object.entries(groups))
      if (ifaces.length > 0) c.zones.push({ name: key, interfaces: ifaces, src: [] });
    const rules = this.docs('firewallrule', site).map((d, i) => ({
      d,
      i,
      ruleset: this.str(d, 'ruleset') ?? '',
      index: this.num(d, 'rule_index') ?? 0,
    }));
    const order = [
      'WAN_IN',
      'WAN_OUT',
      'WAN_LOCAL',
      'LAN_IN',
      'LAN_OUT',
      'LAN_LOCAL',
      'GUEST_IN',
      'GUEST_OUT',
      'GUEST_LOCAL',
    ];
    for (const ruleset of order) {
      const [zone, dir] = ruleset.split('_') as [string, 'IN' | 'OUT' | 'LOCAL'];
      const ifaces = groups[zone] ?? [];
      const stage = dir === 'IN' ? 'in' : dir === 'OUT' ? 'out' : 'local';
      const mine = rules
        .filter((r) => r.ruleset === ruleset)
        .sort((a, b) => a.index - b.index || a.i - b.i);
      // The rules before the predefined ones (2000-2999), then those after (4000 and up).
      const before = mine.filter((r) => r.index < 3000);
      const after = mine.filter((r) => r.index >= 3000);
      for (const r of before) c.policies.push(this.legacyRule(site, r.d, ruleset, stage, ifaces));
      for (const p of this.predefinedRules(c, site, ruleset, stage, ifaces)) c.policies.push(p);
      for (const r of after) c.policies.push(this.legacyRule(site, r.d, ruleset, stage, ifaces));
      const deflt = this.legacyDefault(ruleset);
      if (deflt && (stage !== 'out' || deflt === 'deny'))
        c.policies.push(
          this.builtinPolicy(c, {
            id: 9999,
            name: 'default-action',
            srcintf: stage === 'out' ? [] : [zone],
            dstintf: stage === 'out' ? [zone] : [],
            action: deflt,
            local: stage === 'local',
            stage,
            ruleset,
          }),
        );
    }
    // IPv6 rules: the lookup is IPv4 only.
    for (const r of rules) if (/v6/.test(r.ruleset)) this.used(r.d, 'ruleset');
  }

  private legacyDefault(ruleset: string): 'accept' | 'deny' | null {
    if (ruleset === 'WAN_IN' || ruleset === 'WAN_LOCAL' || ruleset === 'GUEST_LOCAL') return 'deny';
    if (ruleset.endsWith('_OUT')) return null;
    return 'accept';
  }

  /** The rules the application puts between those written by hand, to be checked. */
  private predefinedRules(
    c: LogicalContext,
    site: Site,
    ruleset: string,
    stage: 'in' | 'out' | 'local',
    ifaces: string[],
  ): FirewallPolicy[] {
    if (ifaces.length === 0) return [];
    const zone = ruleset.split('_')[0]!;
    const base = (name: string, action: 'accept' | 'deny', id: number) =>
      this.builtinPolicy(c, {
        id,
        name,
        srcintf: stage === 'out' ? [] : [zone],
        dstintf: stage === 'out' ? [zone] : [],
        action,
        local: stage === 'local',
        stage,
        ruleset,
      });
    const out: FirewallPolicy[] = [];
    if (
      ruleset === 'WAN_IN' ||
      ruleset === 'WAN_LOCAL' ||
      ruleset === 'GUEST_IN' ||
      ruleset === 'GUEST_LOCAL'
    ) {
      out.push({
        ...base('allow established/related', 'accept', 3001),
        state: ['established', 'related'],
      });
      out.push({ ...base('drop invalid state', 'deny', 3002), state: ['invalid'] });
    }
    if (ruleset === 'GUEST_IN') {
      // Guests cannot reach the private networks.
      out.push({
        ...base('guest restricted access', 'deny', 3003),
        dstaddr: PRIVATE_NETWORKS.map((n) => this.inlineAddress(c, n)),
      });
    }
    if (ruleset === 'GUEST_LOCAL') {
      out.push({
        ...base('allow DHCP and DNS', 'accept', 3003),
        service: [this.inlineService(c, 'udp', '53,67'), this.inlineService(c, 'tcp', '53')],
      });
    }
    void site;
    return out;
  }

  private legacyRule(
    site: Site,
    d: Doc,
    ruleset: string,
    stage: 'in' | 'out' | 'local',
    ifaces: string[],
  ): FirewallPolicy {
    const c = site.context;
    const zone = ruleset.split('_')[0]!;
    this.used(d, 'name', 'ruleset', 'rule_index', 'action', 'enabled', 'protocol', 'logging');
    this.used(d, 'src_firewallgroup_ids', 'dst_firewallgroup_ids', 'src_address', 'dst_address');
    this.used(
      d,
      'src_networkconf_id',
      'src_networkconf_type',
      'dst_networkconf_id',
      'dst_networkconf_type',
    );
    this.used(
      d,
      'dst_port',
      'src_port',
      'state_established',
      'state_related',
      'state_new',
      'state_invalid',
    );
    this.used(
      d,
      'protocol_match_excepted',
      'icmp_typename',
      'ipsec',
      'src_mac_address',
      'protocol_v6',
    );
    const protocol = (this.str(d, 'protocol') ?? 'all').toLowerCase();
    const side = (prefix: 'src' | 'dst') => {
      const names: string[] = [];
      const words: string[] = [];
      for (const id of this.strings(d, `${prefix}_firewallgroup_ids`)) {
        const g = this.groupNames.get(id);
        if (g && g.type !== 'port-group') {
          names.push(g.name);
          words.push(g.name);
        }
      }
      const address = this.str(d, `${prefix}_address`);
      if (address) {
        names.push(this.inlineAddress(c, address));
        words.push(address);
      }
      const net = this.str(d, `${prefix}_networkconf_id`);
      const network = net ? site.networks.get(net) : undefined;
      if (network) {
        const type = this.str(d, `${prefix}_networkconf_type`) ?? 'NETv4';
        if (type === 'ADDRv4' && network.iface?.ipv4[0]) {
          names.push(this.inlineAddress(c, network.iface.ipv4[0].ip));
          words.push(`${network.name} address`);
        } else {
          names.push(this.networkAddress(c, network));
          words.push(network.name);
        }
      }
      return { names: names.length > 0 ? names : ['any'], text: words.join(',') || 'any' };
    };
    const src = side('src');
    const dst = side('dst');
    const portGroups = this.strings(d, 'dst_firewallgroup_ids').flatMap((id) => {
      const g = this.groupNames.get(id);
      return g?.type === 'port-group' ? [this.groupService(c, protocol, id) ?? ''] : [];
    });
    const port = this.str(d, 'dst_port');
    const service =
      portGroups.filter(Boolean).length > 0
        ? portGroups.filter(Boolean)
        : [this.inlineService(c, protocol, port?.replace(/\s+/g, ''))];
    const states = (['new', 'established', 'related', 'invalid'] as const).filter(
      (s) => this.bool(d, `state_${s}`) === true,
    );
    const action = (this.str(d, 'action') ?? 'drop').toLowerCase();
    const index = this.num(d, 'rule_index') ?? 0;
    return {
      id: index,
      order: 0,
      name: this.str(d, 'name') ?? String(index),
      enabled: this.bool(d, 'enabled') !== false,
      srcintf: stage === 'out' ? [] : [zone],
      dstintf: stage === 'out' ? [zone] : [],
      ...(stage !== 'in' ? { stage } : {}),
      ruleset,
      binding: `${stage} ${ifaces.join(', ')}`,
      text: `${ruleset} ${index} ${action} ${protocol} ${src.text} -> ${dst.text}${port ? ` ${port}` : ''}${
        portGroups.length > 0 ? ` ${portGroups.join(',')}` : ''
      }`,
      srcaddr: src.names,
      dstaddr: dst.names,
      srcaddrNegate: false,
      dstaddrNegate: false,
      service,
      serviceNegate: this.bool(d, 'protocol_match_excepted') === true,
      action: action === 'accept' ? 'accept' : 'deny',
      ...(states.length > 0 ? { state: [...states] } : {}),
      nat: false,
      ippool: false,
      poolname: [],
      logtraffic: this.bool(d, 'logging') ? 'all' : 'disable',
      profiles: {},
      users: [],
      groups: [],
      internetService: [],
      src: this.docSrc(d),
    };
  }

  // ---- NAT ----

  private readPortForwards(site: Site, zoneBased: boolean) {
    const c = site.context;
    const rules = c.natRules ?? [];
    const allow: FirewallPolicy[] = [];
    for (const d of this.docs('portforward', site)) {
      this.used(
        d,
        'name',
        'enabled',
        'pfwd_interface',
        'src',
        'dst_port',
        'fwd',
        'fwd_port',
        'proto',
        'log',
      );
      const name = this.str(d, 'name') ?? this.str(d, '_id') ?? 'port forward';
      const proto = (this.str(d, 'proto') ?? 'tcp_udp').toLowerCase();
      const port = this.str(d, 'dst_port');
      const target = this.str(d, 'fwd');
      if (!port || !target) continue;
      const fwdPort = this.str(d, 'fwd_port');
      const which = (this.str(d, 'pfwd_interface') ?? 'wan').toLowerCase();
      const wans = [...site.networks.values()].filter(
        (n) =>
          n.purpose === 'wan' &&
          n.iface &&
          (which === 'both' ||
            (this.str(n.doc, 'wan_networkgroup') ?? 'WAN').toLowerCase() === which),
      );
      const ingress = wans.flatMap((n) => (n.iface ? [n.iface.name] : []));
      const addresses = wans.flatMap((n) => n.iface?.ipv4.map((a) => a.ip) ?? []);
      const from = this.str(d, 'src');
      const enabled = this.bool(d, 'enabled') !== false;
      rules.push({
        order: rules.length + 1,
        section: 'manual',
        type: 'dynamic',
        direction: 'destination',
        oneWay: true,
        name,
        ...(ingress.length > 0 ? { ingressInterfaces: ingress } : {}),
        originalSource: { names: from && from !== 'any' ? [this.inlineAddress(c, from)] : [] },
        ...(addresses.length > 0
          ? { originalDestination: { names: addresses.map((a) => this.inlineAddress(c, a)) } }
          : {}),
        translatedDestination: { names: [this.inlineAddress(c, target)] },
        originalService: this.inlineService(c, proto, port),
        ...(fwdPort && fwdPort !== port
          ? { translatedService: this.inlineService(c, proto, fwdPort) }
          : {}),
        enabled,
        text: `port forward ${name}: ${proto} ${port} -> ${target}${fwdPort ? `:${fwdPort}` : ''}`,
        src: this.docSrc(d),
      });
      // The application lets the forwarded connections in by itself.
      const zone = zoneBased
        ? c.zones.find((z) => ingress.some((i) => z.interfaces.includes(i)))?.name
        : 'WAN';
      allow.push({
        ...this.builtinPolicy(c, {
          id: 20000 + allow.length,
          name: `port forward ${name}`,
          srcintf: zone ? [zone] : ingress,
          dstintf: [],
          action: 'accept',
          local: false,
          ruleset: zoneBased ? `${zone ?? ''}` : 'WAN_IN',
        }),
        enabled,
        natRule: name,
        logtraffic: this.bool(d, 'log') ? 'all' : 'disable',
        src: this.docSrc(d),
      });
    }
    if (rules.length > 0) c.natRules = rules;
    // Before the other rules: they apply only to the connections forwarded.
    if (allow.length > 0) c.policies.unshift(...allow);
  }

  /** The networks go out of every WAN with its address (masquerade), as the application does. */
  private sourceNat(site: Site) {
    const c = site.context;
    const rules = c.natRules ?? [];
    for (const n of site.networks.values()) {
      if (n.purpose !== 'wan' || !n.iface) continue;
      rules.push({
        order: rules.length + 1,
        section: 'manual',
        type: 'dynamic',
        direction: 'source',
        oneWay: true,
        name: `masquerade ${n.iface.name}`,
        egressInterfaces: [n.iface.name],
        originalSource: { names: [] },
        translatedSource: { names: [], interface: true },
        enabled: true,
        text: `masquerade on ${n.iface.name}`,
        defaults: ['translatedSource'],
        src: [],
      });
    }
    if (rules.length > 0) c.natRules = rules;
  }

  // ---- switches and access points ----

  private networkByVlan(site: Site): Map<number, Network> {
    const out = new Map<number, Network>();
    for (const n of site.networks.values()) {
      if (n.purpose === 'wan' || n.purpose === 'site-vpn' || n.purpose === 'remote-user-vpn')
        continue;
      out.set(n.vlan ?? 1, n);
    }
    return out;
  }

  /** What a port does: its profile, with what the port changes. */
  private portSettings(
    site: Site,
    o: { doc: Doc } | undefined,
  ): {
    switchport?: Switchport;
    disabled: boolean;
    poe?: string;
    aggregate?: number;
    profile?: string;
  } {
    const profiles = this.docs('portconf', site);
    const profileId = o ? this.str(o.doc, 'portconf_id') : undefined;
    const profile =
      (profileId ? profiles.find((p) => this.str(p, '_id') === profileId) : undefined) ??
      profiles.find((p) => this.str(p, 'name') === 'All');
    if (o) this.used(o.doc, 'portconf_id', 'poe_mode', 'op_mode', 'aggregate_num_ports', 'forward');
    if (o)
      this.used(o.doc, 'native_networkconf_id', 'tagged_vlan_mgmt', 'excluded_networkconf_ids');
    if (profile) {
      this.used(profile, 'name', 'forward', 'native_networkconf_id', 'tagged_vlan_mgmt');
      this.used(
        profile,
        'excluded_networkconf_ids',
        'tagged_networkconf_ids',
        'poe_mode',
        'op_mode',
      );
    }
    const get = (key: string) => (o && o.doc[key] !== undefined ? o.doc : profile);
    const forward = this.str(get('forward'), 'forward') ?? 'all';
    if (forward === 'disabled') return { disabled: true };
    const native = this.str(get('native_networkconf_id'), 'native_networkconf_id');
    const nativeVlan = native ? (site.networks.get(native)?.vlan ?? 1) : 1;
    const vlans = [...this.networkByVlan(site).entries()];
    const tagged = (): VlanSet => {
      const mode = this.str(get('tagged_vlan_mgmt'), 'tagged_vlan_mgmt') ?? 'auto';
      if (forward === 'all' || mode === 'auto') {
        return set(vlans.map(([v]) => v).filter((v) => v !== nativeVlan));
      }
      if (mode === 'block_all') return set([]);
      const excluded = new Set(
        this.strings(get('excluded_networkconf_ids'), 'excluded_networkconf_ids'),
      );
      const listed = this.strings(get('tagged_networkconf_ids'), 'tagged_networkconf_ids');
      const ids = listed.length > 0 ? new Set(listed) : null;
      return set(
        vlans
          .filter(([v, n]) => v !== nativeVlan && !excluded.has(n.id) && (!ids || ids.has(n.id)))
          .map(([v]) => v),
      );
    };
    const allowed = forward === 'native' ? set([]) : tagged();
    const switchport: Switchport =
      allowed.ranges.length > 0
        ? { mode: 'trunk', nativeVlan, allowed }
        : { mode: 'access', accessVlan: nativeVlan };
    const poe = this.str(get('poe_mode'), 'poe_mode');
    const opMode = this.str(get('op_mode'), 'op_mode');
    const aggregate =
      opMode === 'aggregate' ? (this.num(o?.doc, 'aggregate_num_ports') ?? 2) : undefined;
    const name = profile ? this.str(profile, 'name') : undefined;
    return {
      switchport,
      disabled: false,
      ...(poe ? { poe } : {}),
      ...(aggregate ? { aggregate } : {}),
      ...(name ? { profile: name } : {}),
    };
  }

  private readDevices() {
    for (const site of this.sites) {
      for (const d of this.docs('device', site)) {
        const type = this.str(d, 'type');
        if (d === site.gateway) continue;
        if (type === 'usw') this.readSwitch(site, d);
        else if (type === 'uap') this.readAccessPoint(site, d);
        else if (type === 'udm' || type === 'ugw' || type === 'uxg') this.used(d, 'name', 'type');
      }
    }
  }

  private uplinkOf(d: Doc): ManagedSwitch['uplink'] | undefined {
    const live = this.live.get(this.str(d, 'mac') ?? '');
    const u =
      this.object(d['last_uplink']) ?? this.object(d['uplink']) ?? this.object(live?.['uplink']);
    const mac = this.str(u, 'uplink_mac');
    if (!u || !mac) return undefined;
    this.used(d, 'last_uplink', 'uplink');
    const remote = this.num(u, 'uplink_remote_port');
    const local = this.num(u, 'port_idx');
    return {
      mac: mac.toLowerCase(),
      ...(remote !== undefined ? { port: `Port ${remote}` } : {}),
      ...(local !== undefined ? { localPort: `Port ${local}` } : {}),
      src: this.docSrc(u),
    };
  }

  private readSwitch(site: Site, d: Doc) {
    this.used(
      d,
      'name',
      'model',
      'version',
      'ip',
      'type',
      'mac',
      'serial',
      'adopted',
      'config_network',
      'mgmt_network_id',
    );
    const code = this.str(d, 'model') ?? '';
    const known = SWITCHES[code];
    const overrides = this.portOverrides(d);
    const count = Math.max(known?.ports ?? 0, this.livePorts(d), ...overrides.keys());
    const ports: Interface[] = [];
    const lags: Interface[] = [];
    let lagLeft = 0;
    let lag: Interface | null = null;
    for (let n = 1; n <= count; n++) {
      const o = overrides.get(n);
      const s = this.portSettings(site, o);
      const port: Interface = {
        name: `Port ${n}`,
        kind: 'physical',
        shutdown: s.disabled,
        ipv4: [],
        position: {
          member: 1,
          slot: 0,
          port: n,
          uplink: known ? n > count - 2 && count > 8 : false,
        },
        ...(o?.name ? { description: o.name } : {}),
        ...(s.switchport ? { switchport: s.switchport } : {}),
        ...(s.poe && s.poe !== 'off' ? { poe: { mode: s.poe } } : {}),
        src: o ? this.docSrc(o.doc) : this.fieldSrc(d, 'model'),
        ...(o ? {} : { defaults: ['switchport'] }),
      };
      if (s.aggregate) {
        lag = {
          name: `Aggregate ${n}`,
          kind: 'lag',
          shutdown: false,
          ipv4: [],
          members: [],
          ...(s.switchport ? { switchport: s.switchport } : {}),
          ...(o?.name ? { description: o.name } : {}),
          src: o ? this.docSrc(o.doc) : [],
        };
        lags.push(lag);
        lagLeft = s.aggregate;
      }
      if (lag && lagLeft > 0) {
        lag.members!.push(port.name);
        port.lag = { group: lag.name, mode: 'active' };
        lagLeft--;
      }
      ports.push(port);
    }
    const ip = this.str(this.object(d['config_network']), 'ip') ?? this.str(d, 'ip');
    const uplink = this.uplinkOf(d);
    const mac = this.str(d, 'mac');
    const version = this.str(d, 'version');
    this.switches.push({
      serial: this.str(d, 'serial') ?? mac ?? this.str(d, '_id') ?? '',
      name: this.str(d, 'name') ?? mac ?? 'switch',
      ...(code ? { model: known?.name ?? code } : {}),
      ports: [...ports, ...lags],
      platform: 'unifi',
      ...(mac ? { mac: mac.toLowerCase() } : {}),
      ...(version ? { version } : {}),
      ...(ip ? { ip } : {}),
      ...(this.several ? { context: site.context.name } : {}),
      ...(uplink ? { uplink } : {}),
      src: this.docSrc(d),
    });
  }

  private readAccessPoint(site: Site, d: Doc) {
    this.used(
      d,
      'name',
      'model',
      'version',
      'ip',
      'type',
      'mac',
      'serial',
      'adopted',
      'config_network',
    );
    const code = this.str(d, 'model') ?? '';
    const mac = this.str(d, 'mac');
    const ip = this.str(d, 'ip');
    const version = this.str(d, 'version');
    const uplink = this.uplinkOf(d);
    const ap: AccessPoint = {
      serial: this.str(d, 'serial') ?? mac ?? this.str(d, '_id') ?? '',
      name: this.str(d, 'name') ?? mac ?? 'AP',
      ...(code ? { model: ACCESS_POINTS[code] ?? code } : {}),
      enabled: this.bool(d, 'disabled') !== true,
      ...(mac ? { mac: mac.toLowerCase() } : {}),
      ...(ip ? { ip } : {}),
      ...(version ? { version } : {}),
      ...(uplink ? { uplink } : {}),
      src: this.docSrc(d),
    };
    void site;
    this.wireless.accessPoints.push(ap);
  }

  private readWlans() {
    for (const site of this.sites) {
      const radius = new Map(
        (this.collections.get('radiusprofile') ?? []).map((r) => [this.str(r, '_id') ?? '', r]),
      );
      for (const d of this.docs('wlanconf', site)) {
        this.used(
          d,
          'name',
          'enabled',
          'security',
          'wpa_mode',
          'networkconf_id',
          'radiusprofile_id',
          'is_guest',
        );
        this.ignoredField(d, 'x_passphrase');
        const name = this.str(d, 'name') ?? '';
        const network = site.networks.get(this.str(d, 'networkconf_id') ?? '');
        const security = this.str(d, 'security') ?? 'open';
        const wpa = this.str(d, 'wpa_mode') ?? 'wpa2';
        const r = radius.get(this.str(d, 'radiusprofile_id') ?? '');
        const ssid: WifiSsid = {
          name,
          ssid: name,
          security:
            security === 'wpapsk'
              ? `${wpa}-personal`
              : security === 'wpaeap'
                ? `${wpa}-enterprise`
                : security,
          ...(r ? { radiusServer: this.str(r, 'name') ?? '' } : {}),
          ...(network?.vlan !== undefined ? { vlanId: network.vlan } : {}),
          // The access points put the traffic on their LAN, in the VLAN of the network.
          localBridging: true,
          src: this.docSrc(d),
        };
        this.wireless.ssids.push(ssid);
      }
    }
  }
}

function set(vlans: number[]): VlanSet {
  const sorted = [...new Set(vlans)].sort((a, b) => a - b);
  const ranges: VlanSet['ranges'] = [];
  for (const v of sorted) {
    const last = ranges.at(-1);
    if (last && last.to === v - 1) last.to = v;
    else ranges.push({ from: v, to: v });
  }
  return { all: false, ranges };
}

function networkIp(ip: string, prefix: number): string {
  const parts = ip.split('.').map(Number);
  let n = ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
  n = prefix === 0 ? 0 : (n & (0xffffffff << (32 - prefix))) >>> 0;
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

/** "80,443,8000-8010": port ranges; null when a part is not a port. */
function portRanges(text: string): { low: number; high: number }[] | null {
  const out: { low: number; high: number }[] = [];
  for (const part of text
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)) {
    const m = /^(\d+)(?:[-:](\d+))?$/.exec(part);
    if (!m) return null;
    out.push({ low: Number(m[1]), high: Number(m[2] ?? m[1]) });
  }
  return out;
}
