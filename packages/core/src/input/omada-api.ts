// The answers of a TP-Link Omada controller read with its Open API (#116), as the server writes them:
// a log with the call after a prompt that has the name of the gateway and the one of the site, and
// the answer as it arrived, on one line.
//
//   ER-BR13 (Filiale 13) # GET /openapi/v2/0a13…/sites/6560…/lan-profiles?page=1&pageSize=100
//   {"errorCode":0,"msg":"Success.","result":{"totalRows":7,"data":[{"id":"…","name":"All",…
//
// The app shows them in order: in "collections" the configuration, by the name of its call, and in
// "state" how the devices are now. What was asked for one device or one network says which one.

type Doc = Record<string, unknown>;

const CALL =
  /^([\w.-]+) \((.*)\) # GET \/openapi\/v\d+\/[\w-]+\/sites\/([\w-]+)\/([\w.:/-]+)(?:\?\S*)?$/;

/** The calls about one thing: the name without its ID, and the field the ID goes in. */
const ABOUT: [RegExp, string, string[]][] = [
  [/^networks\/([^/]+)\/vlan\/(\d+)\/ports$/, 'networks/ports', ['networkId', 'vlan']],
  [/^switches\/([^/]+)\/(networks|static-routings)$/, 'switches/$2', ['switchMac']],
  [/^stacks\/([^/]+)\/(networks|static-routings)$/, 'switches/$2', ['stackId']],
  [/^switches\/([^/]+)\/lldp-neighbors$/, 'lldp-neighbors', ['switchMac']],
  [/^stacks\/([^/]+)\/lldp-neighbors$/, 'lldp-neighbors', ['stackId']],
  [/^gateways\/([^/]+)\/(ports|wan-status)$/, 'gateways/$2', ['gatewayMac']],
  [/^aps\/([^/]+)\/radios$/, 'aps/radios', ['apMac']],
];

/** What says how things are now, in this order. */
export const OMADA_STATE = [
  'devices',
  'switches/ports/overview',
  'gateways/wan-status',
  'lldp-neighbors',
  'aps/radios',
  'clients',
] as const;

/** What an answer for a device has of its configuration; the rest is its state. */
const DEVICE = new Set(
  `siteId mac name type subtype model modelName modelVersion sn firmwareVersion version ip
  uplinkDeviceMac uplinkDeviceName uplinkDevicePort`.split(/\s+/),
);
const PORT_STATE = new Set(['portStatus', 'connectedStatus', 'switchStatus']);
/** Which port a state is of. */
const PORT = new Set(['siteId', 'switchMac', 'stackId', 'standardPort', 'port']);

const record = (value: unknown): Doc | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Doc) : null;
const pick = (doc: Doc, keep: (key: string) => boolean): Doc =>
  Object.fromEntries(Object.entries(doc).filter(([key]) => keep(key)));

export const looksLikeOmadaApi = (text: string): boolean => {
  const end = text.indexOf('\n');
  return end > 0 && end < 1000 && CALL.test(text.slice(0, end).trimEnd());
};

/** The text the app shows for the answers, or null when there is nothing to read in them. */
export function renderOmadaApi(text: string): string | null {
  const collections: Record<string, Doc[]> = { sites: [] };
  const state: Record<string, Doc[]> = Object.fromEntries(OMADA_STATE.map((k) => [k, []]));
  let name = '';
  let call: RegExpExecArray | null = null;
  let body: string[] = [];
  const end = () => {
    if (!call) return;
    const docs = documents(body.join('\n'));
    if (!docs) return;
    const [, prompt, site, siteId, path] = call as unknown as [
      string,
      string,
      string,
      string,
      string,
    ];
    name ||= prompt;
    if (!collections['sites']!.some((s) => s['siteId'] === siteId)) {
      collections['sites']!.push({ siteId, name: site });
    }
    const about = ABOUT.find(([re]) => re.test(path));
    const ids = about ? (about[0].exec(path) ?? []).slice(1) : [];
    const key = about ? path.replace(about[0], about[1]) : path;
    const own: Doc = { siteId };
    about?.[2].forEach((field, n) => (own[field] = field === 'vlan' ? Number(ids[n]) : ids[n]));
    add(
      key,
      docs.map((d) => ({ ...own, ...d, ...own })),
    );
  };
  const add = (key: string, docs: Doc[]) => {
    const list = (where: Record<string, Doc[]>, to: string) => (where[to] ??= []);
    const detail = /^(vpn\/site-to-site-vpns)\/[^/]+$/.exec(key);
    if (key === 'devices') {
      list(collections, key).push(...docs.map((d) => pick(d, (k) => DEVICE.has(k))));
      const rest = (k: string) => !DEVICE.has(k) || ['siteId', 'mac', 'name', 'ip'].includes(k);
      state[key]!.push(...docs.map((d) => pick(d, rest)));
    } else if (key === 'switches/ports/overview') {
      list(collections, key).push(...docs.map((d) => pick(d, (k) => !PORT_STATE.has(k))));
      state[key]!.push(...docs.map((d) => pick(d, (k) => PORT.has(k) || PORT_STATE.has(k))));
    } else if (key === 'networks/ports') {
      // The answer repeats all there is about every device and its clients: only the ports count.
      list(collections, key).push(...docs.map(portsOnly));
    } else if (detail) {
      // The whole of what the list has in short.
      const all = list(collections, detail[1]!);
      for (const d of docs) {
        const at = all.findIndex((x) => x['id'] === d['id']);
        if (at < 0) all.push(d);
        else all[at] = { ...all[at], ...d };
      }
    } else if (key in state) state[key]!.push(...docs);
    else list(collections, key).push(...docs);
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
  if (collections['sites']!.length === 0) return null;
  return `${JSON.stringify({ omadaApi: { name }, collections, state }, null, 2)}\n`;
}

function portsOnly(doc: Doc): Doc {
  const info =
    record(doc['switchInfo']) ?? record(doc['esInfo']) ?? record(doc['stackInfo']) ?? null;
  return {
    ...pick(doc, (k) => ['siteId', 'networkId', 'vlan', 'type', 'mac', 'stackId'].includes(k)),
    affectedPorts: record(info?.['affectedPorts']) ?? {},
  };
}

/** The documents of an answer: the rows of a page, a list, or one thing alone. */
function documents(text: string): Doc[] | null {
  let value: Doc | null;
  try {
    value = record(JSON.parse(text));
  } catch {
    return null;
  }
  if (!value || value['errorCode'] !== 0) return null;
  const result = value['result'];
  const rows = Array.isArray(result) ? result : record(result)?.['data'];
  if (Array.isArray(rows)) return (rows as unknown[]).map(record).filter((d) => d !== null);
  const one = record(result);
  return one ? [one] : null;
}
