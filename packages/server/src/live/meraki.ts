// Reads the networks of an organization of Cisco Meraki with the Dashboard API (#118). As with the
// other devices, the calls are these and no others, a GET each. A network is nearly always a place of
// the client, so each one is a log of its own, with every answer as it arrived.
//
// The API is official and has a specification: the names of the fields come from there. An
// organization answers ten calls in a second, for all who ask: the reading stays below, and waits when
// it is told to. The list of the organizations is not kept: it can have those of other clients.

import { MERAKI_CLOUD, type Device } from './devices.js';
import { Api, type ApiAnswer } from './https.js';
import { freeName, Log, pacer, parseAny, plain, record, same, string, type Json } from './log.js';
import type { Keep } from './read.js';
import { chosenSites, type Site } from './sites.js';
import { LiveError, TIMES, type Credentials, type LiveOptions } from './ssh.js';

/** What a call is of, "{network}" or "{device}", comes from the answers before it. */
export const MERAKI_CALLS = {
  organizations: 'organizations',
  networks: 'organizations/{organization}/networks?perPage=1000',
  /** Of the organization, and in the log of every network with a firewall. */
  organization: [
    'organizations/{organization}/policyObjects?perPage=1000',
    'organizations/{organization}/policyObjects/groups?perPage=1000',
    'organizations/{organization}/appliance/vpn/thirdPartyVPNPeers',
    'organizations/{organization}/appliance/vpn/vpnFirewallRules',
    // Of every network: the routes to the others are made of what each one has.
    'organizations/{organization}/appliance/vpn/statuses?perPage=300',
  ],
  devices: 'organizations/{organization}/devices?networkIds%5B%5D={network}&perPage=1000',
  network: [
    'networks/{network}',
    'organizations/{organization}/devices/availabilities?networkIds%5B%5D={network}&perPage=1000',
    'networks/{network}/clients?perPage=1000',
  ],
  appliance: [
    'networks/{network}/groupPolicies',
    'networks/{network}/appliance/settings',
    'networks/{network}/appliance/vlans/settings',
    'networks/{network}/appliance/ports',
    'networks/{network}/appliance/staticRoutes',
    'networks/{network}/appliance/firewall/l3FirewallRules',
    'networks/{network}/appliance/firewall/l7FirewallRules',
    'networks/{network}/appliance/firewall/inboundFirewallRules',
    'networks/{network}/appliance/firewall/firewalledServices',
    'networks/{network}/appliance/firewall/portForwardingRules',
    'networks/{network}/appliance/firewall/oneToOneNatRules',
    'networks/{network}/appliance/firewall/oneToManyNatRules',
    'networks/{network}/appliance/trafficShaping/uplinkSelection',
    'networks/{network}/appliance/vpn/siteToSiteVpn',
    'networks/{network}/appliance/vpn/bgp',
    'networks/{network}/appliance/warmSpare',
    'organizations/{organization}/appliance/uplink/statuses?networkIds%5B%5D={network}&perPage=1000',
  ],
  /** One or the other: with the VLANs, or with a network alone. */
  vlans: 'networks/{network}/appliance/vlans',
  singleLan: 'networks/{network}/appliance/singleLan',
  applianceDevice: ['devices/{device}/appliance/uplinks/settings', 'devices/{device}/lldpCdp'],
  /** Only the models with the Wi-Fi inside. */
  applianceWifi: 'networks/{network}/appliance/ssids',
  switch: [
    'networks/{network}/switch/stacks',
    'networks/{network}/switch/linkAggregations',
    'networks/{network}/switch/accessControlLists',
    'networks/{network}/switch/settings',
  ],
  switchDevice: [
    'devices/{device}/switch/ports',
    'devices/{device}/switch/ports/statuses',
    'devices/{device}/managementInterface',
  ],
  /** A stack routes as one switch. */
  switchAlone: [
    'devices/{device}/switch/routing/interfaces',
    'devices/{device}/switch/routing/staticRoutes',
    'devices/{device}/switch/warmSpare',
  ],
  stack: [
    'networks/{network}/switch/stacks/{stack}/routing/interfaces',
    'networks/{network}/switch/stacks/{stack}/routing/staticRoutes',
  ],
  /** Where an interface sends who asks for an address (#125): it is not among its other settings. */
  dhcp: 'devices/{device}/switch/routing/interfaces/{interface}/dhcp',
  stackDhcp: 'networks/{network}/switch/stacks/{stack}/routing/interfaces/{interface}/dhcp',
  wireless: [
    'networks/{network}/wireless/ssids',
    'organizations/{organization}/wireless/ssids/statuses/byDevice?networkIds%5B%5D={network}&perPage=500',
  ],
  ssid: 'networks/{network}/wireless/ssids/{ssid}/firewall/l3FirewallRules',
  accessPoint: ['devices/{device}/lldpCdp'],
} as const;

/** What a network or a model may not have: then the answer is a 400 or a 404, and no refusal. */
const OPTIONAL =
  /\/(?:appliance\/(?:vlans|singleLan|ssids|ports|vpn\/bgp|warmSpare|firewall\/inboundFirewallRules)|switch\/(?:.+\/)?routing\/(?:\w+|interfaces\/[\w-]+\/dhcp)|switch\/warmSpare|lldpCdp)$/;

const BASE = '/api/v1/';
/** The products that are read; cameras, sensors and phones are not. */
const PRODUCTS = ['appliance', 'switch', 'wireless'] as const;
type Product = (typeof PRODUCTS)[number];
const WITH_WIFI = /^(?:MX|Z)\d+C?W/i;

/** The pieces of the paths: the IDs come from the answers. */
const PIECE = /^\w[\w-]{0,79}$/;
const PAGES = 200;
const HOPS = 3;
/** The networks that are read together. */
const TOGETHER = 4;

/** Its ID is the name in the paths. */
interface Network extends Site {
  products: Product[];
}
interface Answer {
  path: string;
  body: Buffer;
}

export async function readMeraki(
  target: Device,
  { password }: Credentials,
  options: LiveOptions,
  keep: Keep,
): Promise<string[]> {
  const dashboard = new Dashboard(target, password, options);
  await dashboard.open();
  const organization = await theOrganization(dashboard, target.console);
  const list = await dashboard.all(MERAKI_CALLS.networks, { organization });
  if (typeof list === 'string') throw new LiveError('api-refused');
  const every = list.items.flatMap((n): Network[] => {
    const name = string(n.id);
    const own = Array.isArray(n.productTypes) ? n.productTypes : [];
    const products = PRODUCTS.filter((p) => own.includes(p));
    if (!PIECE.test(name) || products.length === 0) return [];
    return [{ name, label: plain(string(n.name)) || name, products }];
  });
  const networks = chosenSites(every, target.site, 'network-not-found');

  const refused: string[] = [];
  /** Those of the organization, once: only the firewalls use them. */
  const shared: Answer[] = [];
  if (networks.some((n) => n.products.includes('appliance'))) {
    for (const call of MERAKI_CALLS.organization) {
      const got = await dashboard.all(call, { organization });
      if (got === 'refused') refused.push(shown(call));
      else if (typeof got !== 'string') shared.push(...got.answers);
    }
  }

  const names = new Set<string>();
  let read = 0;
  const waiting = [...networks];
  const one = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const answers = await readNetwork(dashboard, organization, next, refused);
      if (!answers) continue;
      if (next.products.includes('appliance')) answers.push(...shared);
      const log = new Log(freeName(next.label, names));
      for (const { path, body } of answers) log.add(null, `GET ${path}`, body);
      await keep(log.file());
      read++;
    }
  };
  // What fails stops the others too: the networks already read are kept.
  await Promise.all(
    Array.from({ length: Math.min(TOGETHER, networks.length) }, () =>
      one().catch((error: unknown) => {
        waiting.length = 0;
        dashboard.stop();
        throw error;
      }),
    ),
  );
  if (read === 0) throw new LiveError('api-refused');
  return refused;
}

/** "{network}" alone is not a name: "appliance/ports", without what comes before it. */
const shown = (call: string, of: Record<string, string> = {}) =>
  call
    .replace(/\?.*/, '')
    .replace(/^(?:organizations|networks|devices)\/\{\w+\}\/?/, '')
    .replace(/\{(\w+)\}/g, (_, key: string) => of[key] ?? '') || 'network';

/** The organization of the key; with more than one, the one that was written. */
async function theOrganization(dashboard: Dashboard, wanted: string | undefined): Promise<string> {
  const list = await dashboard.all(MERAKI_CALLS.organizations, {});
  if (typeof list === 'string') throw new LiveError('api-refused');
  const all = list.items.flatMap((o) => {
    const id = string(o.id);
    return PIECE.test(id) ? [{ id, name: plain(string(o.name)) || id }] : [];
  });
  const right = wanted ? all.filter((o) => same(o.id, wanted) || same(o.name, wanted)) : all;
  const names = all.map((o) => o.name).sort((a, b) => a.localeCompare(b));
  if (right.length === 0) throw new LiveError('organization-not-found', undefined, names);
  // Two with the same name: only the ID tells them apart.
  if (right.length > 1) {
    const choices = wanted ? right.map((o) => o.id) : names;
    throw new LiveError('organization-needed', undefined, choices);
  }
  return right[0]!.id;
}

/** Everything about a network, or null when it has no devices. */
async function readNetwork(
  dashboard: Dashboard,
  organization: string,
  network: Network,
  refused: string[],
): Promise<Answer[] | null> {
  const answers: Answer[] = [];
  const has = (product: Product) => network.products.includes(product);
  const ask = async (call: string, of: Record<string, string> = {}): Promise<Json[]> => {
    if (Object.values(of).some((v) => !PIECE.test(v))) return [];
    const got = await dashboard.all(call, { organization, network: network.name, ...of });
    if (typeof got === 'string') {
      if (got === 'refused')
        refused.push(`${network.label}: ${of.device ? `${of.device} ` : ''}${shown(call, of)}`);
      return [];
    }
    answers.push(...got.answers);
    return got.items;
  };
  const each = async (calls: readonly string[], of?: Record<string, string>) => {
    const out: Json[][] = [];
    for (const call of calls) out.push(await ask(call, of));
    return out;
  };

  const relays = async (call: string, of: Record<string, string>, interfaces: Json[]) => {
    dashboard.expect(interfaces.length);
    for (const i of interfaces) await ask(call, { ...of, interface: string(i.interfaceId) });
  };

  const devices = await ask(MERAKI_CALLS.devices);
  if (answers.length > 0 && devices.length === 0) return null;
  const ofType = (type: Product) =>
    devices.filter((d) => string(d.productType) === type).map((d) => string(d.serial));
  const [appliances, switches, accessPoints] = PRODUCTS.map(ofType) as [
    string[],
    string[],
    string[],
  ];
  dashboard.expect(
    MERAKI_CALLS.network.length +
      (has('appliance') ? MERAKI_CALLS.appliance.length + 1 : 0) +
      appliances.length * MERAKI_CALLS.applianceDevice.length +
      (has('switch') ? MERAKI_CALLS.switch.length : 0) +
      switches.length * (MERAKI_CALLS.switchDevice.length + MERAKI_CALLS.switchAlone.length) +
      (has('wireless') ? MERAKI_CALLS.wireless.length + 2 : 0) +
      accessPoints.length,
  );

  await each(MERAKI_CALLS.network);
  if (has('appliance')) {
    const own = await each(MERAKI_CALLS.appliance);
    const settings =
      own[MERAKI_CALLS.appliance.indexOf('networks/{network}/appliance/vlans/settings')];
    await ask(settings?.[0]?.vlansEnabled === false ? MERAKI_CALLS.singleLan : MERAKI_CALLS.vlans);
    if (devices.some((d) => WITH_WIFI.test(string(d.model)))) await ask(MERAKI_CALLS.applianceWifi);
    for (const device of appliances) await each(MERAKI_CALLS.applianceDevice, { device });
  }
  if (has('switch')) {
    const [stacks] = (await each(MERAKI_CALLS.switch)) as [Json[]];
    const members = new Set(
      stacks.flatMap((s) => (Array.isArray(s.serials) ? s.serials.map(string) : [])),
    );
    for (const device of switches) {
      await each(MERAKI_CALLS.switchDevice, { device });
      if (members.has(device)) continue;
      const [interfaces] = (await each(MERAKI_CALLS.switchAlone, { device })) as [Json[]];
      await relays(MERAKI_CALLS.dhcp, { device }, interfaces);
    }
    for (const { id } of stacks) {
      const of = { stack: string(id) };
      const [interfaces] = (await each(MERAKI_CALLS.stack, of)) as [Json[]];
      await relays(MERAKI_CALLS.stackDhcp, of, interfaces);
    }
  }
  if (has('wireless')) {
    const [ssids] = (await each(MERAKI_CALLS.wireless)) as [Json[]];
    for (const s of ssids) {
      if (s.enabled === true) await ask(MERAKI_CALLS.ssid, { ssid: String(s.number) });
    }
    for (const device of accessPoints) await each(MERAKI_CALLS.accessPoint, { device });
  }
  return answers;
}

/** The API, with its key, its pace and its other addresses. */
class Dashboard {
  private api!: Api;
  private readonly domain: string;
  private readonly headers: Record<string, string>;
  private readonly turn: () => Promise<void>;
  private readonly stopping = new AbortController();
  private readonly options: LiveOptions;
  private done = 0;
  private total: number = 2 + MERAKI_CALLS.organization.length;

  constructor(
    private readonly target: Device,
    key: string,
    options: LiveOptions,
  ) {
    this.domain = MERAKI_CLOUD.domainOf(target.host);
    this.headers = { Authorization: `Bearer ${key}` };
    this.turn = pacer(options.times?.pace ?? TIMES.pace);
    const signal = options.signal
      ? AbortSignal.any([options.signal, this.stopping.signal])
      : this.stopping.signal;
    this.options = { ...options, signal };
  }

  async open(host = this.target.host): Promise<void> {
    this.api = await Api.open({ host, port: MERAKI_CLOUD.port, cloud: true }, this.options);
  }

  stop(): void {
    this.stopping.abort();
  }

  /** More calls than were known of. */
  expect(calls: number): void {
    this.total = Math.max(this.total, this.done) + calls;
  }

  /** All the pages of a call, or why there are none: "missing" is no refusal. */
  async all(
    call: string,
    of: Record<string, string>,
  ): Promise<{ answers: Answer[]; items: Json[] } | 'missing' | 'refused'> {
    let path = BASE + call.replace(/\{(\w+)\}/g, (_, key: string) => encodeURIComponent(of[key]!));
    const answers: Answer[] = [];
    const items: Json[] = [];
    for (let page = 0; page < PAGES; page++) {
      const { status, headers, body } = await this.get(path);
      if (status === 401) throw new LiveError('login-refused');
      const value = status === 200 ? parseAny(body) : undefined;
      if (typeof value !== 'object') {
        const missing = [400, 404].includes(status) && OPTIONAL.test(path);
        return missing ? 'missing' : 'refused';
      }
      answers.push({ path, body });
      items.push(...itemsOf(value));
      const next = nextOf(headers.link);
      if (!next) break;
      path = this.pathOf(next);
    }
    return { answers, items };
  }

  /** One call, wherever it is sent to: only inside the domain of Meraki. */
  private async get(path: string): Promise<ApiAnswer> {
    for (let hop = 0; hop <= HOPS; hop++) {
      await this.turn();
      this.options.progress?.(`GET ${path}`, this.done, Math.max(this.total, this.done + 1));
      const answer = await this.api.get(path, this.headers);
      if (answer.status < 300 || answer.status >= 400) {
        this.done++;
        return answer;
      }
      const to = string(answer.headers.location);
      path = this.pathOf(to);
      await this.open(new URL(to).hostname);
    }
    throw new LiveError('no-api');
  }

  private pathOf(address: string): string {
    const url = URL.canParse(address) ? new URL(address) : null;
    const inside =
      url?.protocol === 'https:' &&
      url.port === '' &&
      url.username === '' &&
      url.hostname.endsWith(`.${this.domain}`) &&
      url.pathname.startsWith(BASE);
    if (!inside) throw new LiveError('no-api');
    return url.pathname + url.search;
  }
}

/** What is in an answer: a list, a page of one in "items", or one thing alone. */
function itemsOf(value: object | null): Json[] {
  if (Array.isArray(value)) return value.map(record);
  const { items } = record(value);
  return Array.isArray(items) ? items.map(record) : [record(value)];
}

/** Where the next page is: '<https://…>; rel=next'. */
const nextOf = (link: string | string[] | undefined): string | undefined =>
  /<([^<>]+)>;\s*rel="?next"?/.exec([link ?? []].flat().join(','))?.[1];
