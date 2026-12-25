// The answers of a Meraki network read with the Dashboard API (#118), as the server writes them: a log
// with the call after a prompt that has the name of the network, and the answer as it arrived.
//
//   Filiale-14 # GET /api/v1/networks/N_14/appliance/firewall/l3FirewallRules
//   {"rules":[{"comment":"…","policy":"deny","protocol":"tcp","destPort":"25",…
//
// The app shows them in order: in "collections" the configuration, by the name of its call, and in
// "state" how the devices are now. What was asked for one device, stack or SSID says which one.

type Doc = Record<string, unknown>;

const CALL = /^([\w.-]+) # GET \/api\/v1\/([\w.:/-]+)(?:\?\S*)?$/;

/** What comes before the name of a call, the name it goes by here, and the fields its IDs go in. */
const PLACES: [RegExp, string, ...string[]][] = [
  // The DHCP of an interface (#125).
  [
    /^networks\/[^/]+\/switch\/stacks\/([^/]+)\/routing\/interfaces\/([^/]+)\//,
    'switch/routing/interfaces/',
    'stackId',
    'interfaceId',
  ],
  [
    /^devices\/([^/]+)\/switch\/routing\/interfaces\/([^/]+)\//,
    'switch/routing/interfaces/',
    'serial',
    'interfaceId',
  ],
  [/^networks\/[^/]+\/switch\/stacks\/([^/]+)\/routing\//, 'switch/routing/', 'stackId'],
  [/^devices\/([^/]+)\/switch\/routing\//, 'switch/routing/', 'serial'],
  [/^networks\/[^/]+\/wireless\/ssids\/(\d+)\/firewall\//, 'wireless/ssids/', 'number'],
  [/^devices\/([^/]+)\//, 'devices/', 'serial'],
  [/^networks\/[^/]+$/, 'network'],
  [/^networks\/[^/]+\/(?=clients$)/, 'networks/'],
  [/^(?:networks|organizations)\/[^/]+\//, ''],
];

/** What says how things are now, in this order. */
export const MERAKI_STATE = [
  'devices/availabilities',
  'appliance/uplink/statuses',
  'appliance/vpn/statuses',
  'devices/switch/ports/statuses',
  'devices/lldpCdp',
  'wireless/ssids/statuses/byDevice',
  'networks/clients',
] as const;

/** The lists that are inside an answer: each of their rows is a document. */
const INSIDE: Record<string, string> = {
  'appliance/vpn/thirdPartyVPNPeers': 'peers',
  'appliance/vpn/vpnFirewallRules': 'rules',
  'appliance/firewall/l3FirewallRules': 'rules',
  'appliance/firewall/l7FirewallRules': 'rules',
  'appliance/firewall/inboundFirewallRules': 'rules',
  'appliance/firewall/portForwardingRules': 'rules',
  'appliance/firewall/oneToOneNatRules': 'rules',
  'appliance/firewall/oneToManyNatRules': 'rules',
  'switch/accessControlLists': 'rules',
  'appliance/vpn/statuses': 'vpnstatusentities',
};

const record = (value: unknown): Doc | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Doc) : null;

export const looksLikeMerakiApi = (text: string): boolean => {
  const end = text.indexOf('\n');
  return end > 0 && end < 1000 && CALL.test(text.slice(0, end).trimEnd());
};

/** The text the app shows for the answers, or null when there is nothing to read in them. */
export function renderMerakiApi(text: string): string | null {
  const collections: Record<string, Doc[]> = { network: [] };
  const state: Record<string, Doc[]> = Object.fromEntries(MERAKI_STATE.map((k) => [k, []]));
  let name = '';
  let call: RegExpExecArray | null = null;
  let body: string[] = [];
  const end = () => {
    if (!call) return;
    const path = call[2]!;
    const place = PLACES.find(([re]) => re.test(path));
    if (!place) return;
    const [re, prefix, ...fields] = place;
    const key = path.replace(re, prefix);
    const docs = documents(body.join('\n'), INSIDE[key]);
    if (!docs) return;
    name ||= call[1]!;
    const ids = re.exec(path)!;
    const own: Doc = Object.fromEntries(
      fields.map((field, i) => [field, field === 'number' ? Number(ids[i + 1]) : ids[i + 1]]),
    );
    const list = key in state ? state[key]! : (collections[key] ??= []);
    list.push(...docs.map((d) => ({ ...own, ...d, ...own })));
  };
  for (const line of text.split(/\r?\n/)) {
    const next = CALL.exec(line);
    if (next) {
      end();
      call = next;
      body = [];
    } else body.push(line);
  }
  end();
  if (!name) return null;
  return `${JSON.stringify({ merakiApi: { name }, collections, state }, null, 2)}\n`;
}

/** The documents of an answer: a list, the one inside it, a page in "items", or one thing alone. */
function documents(text: string, inside?: string): Doc[] | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const own = record(value);
  const rows = Array.isArray(value) ? value : (own?.[inside ?? 'items'] ?? own?.['items']);
  if (Array.isArray(rows)) return (rows as unknown[]).map(record).filter((d) => d !== null);
  return own && Object.keys(own).length > 0 ? [own] : null;
}
