// Reads a controller of TP-Link Omada with its Open API (#116): the software installed on a server,
// a hardware controller, or one in the cloud of TP-Link. As with the other devices, the calls are
// these and no others: a GET each, plus the one that gives a token for two hours. What comes back is
// a log, every answer as it arrived, with the site in the prompt.
//
// The API is official and has a specification; which versions of the controller have which call
// is not written there, so a call that is missing does not stop the reading. The details of the Wi-Fi
// networks are left out on purpose: they have the passwords, and nothing reads them.

import type { Device } from './devices.js';
import { isCloud } from './devices.js';
import { Api, type ApiAnswer } from './https.js';
import { Log, parse, pick, plain, promptName, record, string, type Json } from './log.js';
import type { Keep } from './read.js';
import { chosenSites, type Site } from './sites.js';
import { LiveError, pause, type Credentials, type LiveOptions, type Seen } from './ssh.js';

/**
 * A list has the same call in the newer and in the older versions: the first that answers is used.
 * What a call is of, "{gateway}" or "{network}", comes from the answers before it.
 */
export const OMADA_CALLS = {
  /** Who the controller is; also without a token. */
  info: '/api/info',
  token: '/openapi/authorize/token?grant_type=client_credentials',
  sites: '/openapi/v1/{omada}/sites',
  /** Of every site. */
  site: [
    ['v1', 'devices'],
    ['v3 v2 v1', 'lan-networks'],
    ['v2 v1', 'lan-profiles'],
    ['v1', 'switches/ports/overview'],
    ['v1', 'stacks'],
    ['v1', 'acls/osw-acls'],
    ['v1', 'acls/eap-acls'],
    ['v1', 'profiles/groups'],
    ['v2 v1', 'wireless-network/ssids'],
    ['v1', 'clients'],
  ],
  /** Of the sites that have a gateway: the others answer with what is not anywhere. */
  gateway: [
    ['v1', 'internet'],
    ['v1', 'acls/osg-config-mode'],
    ['v1', 'acls/osg-acls'],
    ['v1', 'acls/osg-custom-acls'],
    ['v1', 'routing/static-routings'],
    ['v1', 'routing/policy-routings'],
    ['v1', 'nat/port-forwardings'],
    ['v1', 'nat/one-to-one-nats'],
    ['v1', 'wired-networks/disable-nats'],
    ['v2 v1', 'vpn/site-to-site-vpns'],
    ['v1', 'vpn/wireguards'],
    ['v1', 'vpn/wireguard-peers'],
    ['v1', 'gateways/{gateway}/ports'],
    ['v1', 'gateways/{gateway}/wan-status'],
  ],
  network: [['v1', 'networks/{network}/vlan/{vlan}/ports']],
  vpn: [['v2 v1', 'vpn/site-to-site-vpns/{vpn}']],
  switch: [
    ['v1', 'switches/{switch}/networks'],
    ['v1', 'switches/{switch}/static-routings'],
    ['v1', 'switches/{switch}/lldp-neighbors'],
  ],
  stack: [
    ['v1', 'stacks/{stack}/networks'],
    ['v1', 'stacks/{stack}/static-routings'],
    ['v1', 'stacks/{stack}/lldp-neighbors'],
  ],
  accessPoint: [['v1', 'aps/{ap}/radios']],
} as const;
type Call = readonly [versions: string, path: string];

/** What is one thing, or a list without pages. */
const WITHOUT_PAGES = new Set<string>([
  'profiles/groups',
  'internet',
  'acls/osg-config-mode',
  'gateways/{gateway}/ports',
  'gateways/{gateway}/wan-status',
  'vpn/site-to-site-vpns/{vpn}',
  'aps/{ap}/radios',
]);

/** The rows of a page: the most that every version allows. */
const PAGE = 100;
const PAGES = 200;

/** What the controller says no with, in "errorCode", with an HTTP that is always 200. */
const UNKNOWN_PATH = -1600;
const TOKEN_REFUSED = new Set([-44112, -44113]);

/** The pieces of the paths: the IDs come from the answers. */
const PIECE = /^\w[\w.:-]{0,79}$/;

/** Gets into the controller, and finds the sites to read. */
async function enterOmada(target: Device, { user, password }: Credentials, options: LiveOptions) {
  const cloud = isCloud(target.kind);
  const api = await Api.open({ ...target, ...(cloud ? { cloud } : {}) }, options);
  const calls = { done: 0, total: 3 };
  const get = async (path: string, headers: Record<string, string> = {}): Promise<ApiAnswer> => {
    options.progress?.(`GET ${path}`, calls.done, Math.max(calls.total, calls.done + 1));
    const answer = await api.get(path, headers);
    calls.done++;
    return answer;
  };

  // The controller says its own ID; in the cloud there are many at the same address.
  let omada = target.console ?? '';
  if (!cloud) {
    const { status, body } = await get(OMADA_CALLS.info);
    omada = status === 200 ? string(record(parse(body)?.result).omadacId) : '';
    if (!PIECE.test(omada)) throw new LiveError('no-api');
  }

  const login = await api.send({
    method: 'POST',
    path: OMADA_CALLS.token,
    body: JSON.stringify({ omadacId: omada, client_id: user, client_secret: password }),
  });
  const said = parse(login.body);
  if (login.status === 429) throw new LiveError('too-many-requests');
  // Before the 5.12, or on a gateway that is its own controller.
  if (login.status === 404 || !said || said.errorCode === UNKNOWN_PATH) {
    throw new LiveError(cloud ? 'no-api' : 'no-open-api');
  }
  const token = string(record(said.result).accessToken);
  if (login.status !== 200 || said.errorCode !== 0 || !token) {
    throw new LiveError(login.status >= 500 ? 'no-api' : 'application-refused');
  }
  const headers = { Authorization: `AccessToken=${token}` };

  /** All the pages of a call, or why there are none: "missing" is no refusal. */
  const pages = async (
    path: string,
    whole = false,
    more = {},
  ): Promise<Page[] | 'missing' | 'refused'> => {
    const out: Page[] = [];
    let rows = 0;
    for (let page = 1; page <= PAGES; page++) {
      const query = whole ? '' : `?page=${page}&pageSize=${PAGE}`;
      const { status, body } = await get(path + query, { ...headers, ...more });
      const answer = parse(body);
      if (status === 404 || answer?.errorCode === UNKNOWN_PATH) return 'missing';
      if (status !== 200 || answer?.errorCode !== 0) {
        const lost = status === 401 || TOKEN_REFUSED.has(Number(answer?.errorCode));
        // The permission has gone while it was reading: the rest would be refused as well.
        if (lost && calls.done > 3) throw new LiveError('closed');
        return 'refused';
      }
      const { items, all } = itemsOf(answer.result);
      out.push({ path: path + query, body, items });
      rows += items.length;
      if (whole || all === null || items.length === 0 || rows >= all) break;
    }
    return out;
  };

  const first = await pages(OMADA_CALLS.sites.replace('{omada}', omada));
  if (typeof first === 'string') {
    throw new LiveError(first === 'missing' ? 'no-open-api' : 'api-refused');
  }
  const sites = chosenSites(sitesOf(first.flatMap((p) => p.items)), target.site);

  /** A call of a site, in the first version that has it. */
  const ofSite = async (
    site: Site,
    versions: string,
    tail: string,
    whole = false,
  ): ReturnType<typeof pages> => {
    for (const [n, version] of versions.split(' ').entries()) {
      const path = `/openapi/${version}/${omada}/sites/${site.name}/${tail}`;
      // The newest versions have one path, and the number in a header.
      const newest = n > 0 ? { 'api-version': versions.split(' ')[0]! } : {};
      const got = await pages(path, whole, newest);
      if (got !== 'missing') return got;
    }
    return 'missing';
  };
  return { sites, ofSite, calls };
}

/** What tells the ports of the switches, out of the answers with everything (#127). */
const WATCHED = {
  devices: ['name', 'mac', 'type', 'sn'],
  stacks: ['id', 'name', 'member', 'masterMac'],
  ports: ['switchMac', 'stackId', 'port', 'portId', 'standardPort', 'portStatus'],
} as const;

/** The state of the ports of the switches, again and again until it is stopped (#127). */
export async function watchOmada(
  target: Device,
  credentials: Credentials,
  options: LiveOptions,
  seen: Seen,
): Promise<never> {
  const { sites, ofSite } = await enterOmada(target, credentials, options);
  const all = async (what: keyof typeof WATCHED, call: string) => {
    const [versions, tail] = OMADA_CALLS.site.find(([, path]) => path === call)!;
    const out: Json[] = [];
    let refused = 0;
    for (const site of sites) {
      const got = await ofSite(site, versions, tail, WITHOUT_PAGES.has(tail));
      if (typeof got === 'string') refused++;
      else out.push(...got.flatMap((p) => p.items).map((item) => pick(item, WATCHED[what])));
    }
    if (what === 'ports' && refused === sites.length) throw new LiveError('no-ports');
    return out;
  };
  const names = { devices: await all('devices', 'devices'), stacks: await all('stacks', 'stacks') };
  for (;;) {
    seen({ omada: { ...names, ports: await all('ports', 'switches/ports/overview') } });
    await pause(options);
  }
}

export async function readOmada(
  target: Device,
  credentials: Credentials,
  options: LiveOptions,
  keep: Keep,
): Promise<string[]> {
  const { sites, ofSite, calls: counted } = await enterOmada(target, credentials, options);
  const refused: string[] = [];
  const answers: { site: string; path: string; body: Buffer }[] = [];
  let name = '';
  /** Asks one after the other, and gives what is in the answers of each. */
  const ask = async (site: Site, calls: readonly Call[], of: Record<string, string> = {}) => {
    const found = new Map<string, Json[]>();
    if (Object.values(of).some((v) => !PIECE.test(v))) return found;
    for (const [versions, call] of calls) {
      const tail = call.replace(/\{(\w+)\}/g, (_, key: string) => encodeURIComponent(of[key]!));
      const got = await ofSite(site, versions, tail, WITHOUT_PAGES.has(call));
      if (typeof got === 'string') {
        if (got === 'refused') refused.push(`${site.label}: ${tail}`);
        continue;
      }
      const items = got.flatMap((p) => p.items);
      found.set(call, items);
      if (items.length === 0) continue;
      for (const { path, body } of got) answers.push({ site: site.label, path, body });
    }
    return found;
  };

  counted.total =
    counted.done + sites.length * (OMADA_CALLS.site.length + OMADA_CALLS.gateway.length);
  for (const site of sites) {
    const found = await ask(site, OMADA_CALLS.site);
    const devices = found.get('devices') ?? [];
    const ofType = (type: string) => devices.filter((d) => string(d.type) === type);
    const gateway = ofType('gateway')[0];
    const stacks = (found.get('stacks') ?? []).map((s) => string(s.id) || string(s.stackId));
    const members = new Set(
      (found.get('stacks') ?? []).flatMap((s) =>
        (Array.isArray(s.member) ? s.member : []).map((m) => string(record(m).mac)),
      ),
    );
    const switches = ofType('switch').filter((d) => !members.has(string(d.mac)));
    const networks = (found.get('lan-networks') ?? []).filter((n) => typeof n.vlan === 'number');
    counted.total =
      counted.done +
      (gateway ? OMADA_CALLS.gateway.length : 0) +
      networks.length +
      switches.length * OMADA_CALLS.switch.length +
      stacks.length * OMADA_CALLS.stack.length +
      ofType('ap').length;

    if (switches.length + stacks.length > 0) {
      for (const n of networks) {
        await ask(site, OMADA_CALLS.network, { network: string(n.id), vlan: String(n.vlan) });
      }
    }
    if (gateway) {
      name ||= string(gateway.name);
      const own = await ask(site, OMADA_CALLS.gateway, { gateway: string(gateway.mac) });
      const vpns = own.get('vpn/site-to-site-vpns') ?? [];
      for (const vpn of vpns) await ask(site, OMADA_CALLS.vpn, { vpn: string(vpn.id) });
    }
    for (const d of switches) await ask(site, OMADA_CALLS.switch, { switch: string(d.mac) });
    for (const stack of stacks) await ask(site, OMADA_CALLS.stack, { stack });
    for (const d of ofType('ap')) await ask(site, OMADA_CALLS.accessPoint, { ap: string(d.mac) });
  }
  if (answers.length === 0) throw new LiveError('api-refused');
  const log = new Log(promptName(plain(name).replace(/\s+/g, '-'), target.name));
  for (const { site, path, body } of answers) log.add(site, `GET ${path}`, body);
  await keep(log.file());
  return refused;
}

interface Page {
  path: string;
  body: Buffer;
  items: Json[];
}

/**
 * What is in an answer: a page of rows, with how many there are in all; a list; or one thing alone.
 */
function itemsOf(result: unknown): { items: Json[]; all: number | null } {
  if (Array.isArray(result)) return { items: result.map(record), all: null };
  const { data, totalRows } = record(result);
  if (Array.isArray(data)) return { items: data.map(record), all: Number(totalRows ?? 0) };
  return { items: Object.keys(record(result)).length > 0 ? [record(result)] : [], all: null };
}

const sitesOf = (list: readonly Json[]): Site[] =>
  list.flatMap((site) => {
    const id = string(site.siteId);
    return PIECE.test(id) ? [{ name: id, label: plain(string(site.name)) || id }] : [];
  });
