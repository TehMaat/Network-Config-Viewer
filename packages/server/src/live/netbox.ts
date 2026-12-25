// Reads the racks of NetBox with its REST API (#129): the racks, what is in them, and the front and
// rear ports of the patch panels, that also say what is at the other end of their cables. As with the
// devices, the calls are these and no others, a GET each.
//
// NetBox often has the racks of many clients: only what is in the racks of the tenant and of the
// site that were asked for is read, and nothing of it is saved in the client. The answers go to the page,
// that shows what they would change (packages/core/src/rack/netbox.ts).

import type { Device } from './devices.js';
import { Api } from './https.js';
import { parse, pick, plain, record, same, string, type Json } from './log.js';
import type { Keep } from './read.js';
import { chosenSites } from './sites.js';
import { LiveError, type Credentials, type LiveOptions } from './ssh.js';

/** "{ids}" are numbers of the answers before: "rack_id=1&rack_id=2". */
export const NETBOX_CALLS = {
  status: 'status/',
  sites: 'dcim/sites/?fields=id,name,slug,tenant',
  racks: 'dcim/racks/?fields=id,name,site,location,tenant,u_height,starting_unit,desc_units',
  devices:
    'dcim/devices/?exclude=config_context&fields=id,name,display,device_type,role,rack,position,face,virtual_chassis,vc_position&{ids}',
  types: 'dcim/device-types/?fields=id,u_height&{ids}',
  front:
    'dcim/front-ports/?fields=id,device,name,label,description,rear_port,rear_ports,link_peers,link_peers_type&{ids}',
  rear: 'dcim/rear-ports/?fields=id,device,name,label,description,link_peers,link_peers_type&{ids}',
} as const;
type Call = Exclude<keyof typeof NETBOX_CALLS, 'status'>;

const BASE = '/api/';
/** What a call gives at once; NetBox can give less. */
const PAGE = 500;
/** The numbers in a call: a path cannot be too long. */
const IDS = 50;
/** Far more than the racks of a large client: another number is a mistake. */
const MOST = 200_000;

/** Before 4.0 "fields" is not known, and the answers have everything: only this is kept. */
const FIELDS = Object.fromEntries(
  Object.entries(NETBOX_CALLS).map(([name, call]) => [
    name,
    /fields=([\w,]+)/.exec(call)?.[1]?.split(',') ?? [],
  ]),
) as Record<Call, string[]>;

export async function readNetbox(
  target: Device,
  { password }: Credentials,
  options: LiveOptions,
  keep: Keep,
): Promise<string[]> {
  const netbox = new Netbox(
    await Api.open({ ...target, signed: true }, options),
    password,
    options,
  );
  const version = await netbox.status();

  const sites = await netbox.all('sites');
  const racks = await netbox.all('racks');
  if (!sites || !racks) throw new LiveError('api-refused');
  const chosen = chosenRacks(sites, racks, target);
  if (chosen.length === 0) throw new LiveError('no-racks');

  const inRacks = { rack_id: chosen.map((r) => r.id) };
  const devices = await netbox.all('devices', inRacks);
  if (!devices) throw new LiveError('api-refused');
  const types = [...new Set(devices.map((d) => record(d.device_type).id))];
  const refused: string[] = [];
  const answers: Json = { version, racks: chosen, devices };
  for (const [name, ids] of [
    ['types', { id: types }],
    ['front', inRacks],
    ['rear', inRacks],
  ] as const) {
    const items = await netbox.all(name, ids);
    if (items) answers[name] = items;
    else refused.push(NETBOX_CALLS[name].replace(/\/\?.*/, ''));
  }
  await keep({ name: 'NetBox', extension: 'json', data: Buffer.from(JSON.stringify(answers)) });
  return refused;
}

/** Those of the site and of the tenant that were asked for: the tenant can be of the rack or of its site. */
function chosenRacks(sites: Json[], racks: Json[], { site, console: tenant }: Device): Json[] {
  const place = (s: Json) => ({
    id: s.id,
    name: string(s.slug),
    label: plain(string(s.name)),
    tenant: record(s.tenant),
  });
  const places = chosenSites(sites.map(place), site);
  const siteOf = new Map(places.map((s) => [s.id, s]));
  const inside = racks.filter((r) => siteOf.has(record(r.site).id));
  if (!tenant) return inside;
  const owners = (r: Json) => [record(r.tenant), siteOf.get(record(r.site).id)!.tenant];
  const names = (t: Json) => [t.name, t.slug].map(string).filter(Boolean);
  const own = inside.filter((r) => owners(r).some((t) => names(t).some((n) => same(n, tenant))));
  if (own.length > 0) return own;
  const all = new Set(inside.flatMap(owners).flatMap((t) => names(t).slice(0, 1)));
  const choices = [...all].map(plain).sort((a, b) => a.localeCompare(b));
  throw new LiveError('tenant-not-found', undefined, choices);
}

/** The API, with its token and its pages. */
class Netbox {
  private readonly headers: Record<string, string>;
  private done = 0;

  constructor(
    private readonly api: Api,
    token: string,
    private readonly options: LiveOptions,
  ) {
    // From 4.5 there is another kind of token, that says what it is.
    this.headers = {
      Accept: 'application/json',
      Authorization: `${token.startsWith('nbt_') ? 'Bearer' : 'Token'} ${token}`,
    };
  }

  /** The version: whoever gets in may see it, so a refusal here is of the token. */
  async status(): Promise<string> {
    const { status, body } = await this.get(NETBOX_CALLS.status);
    if (status === 401 || status === 403) throw new LiveError('login-refused');
    const version = status === 200 ? string(parse(body)?.['netbox-version']) : '';
    if (!version) throw new LiveError('no-api');
    return version;
  }

  /** Everything a call gives, or null when the token may not see it. */
  async all(name: Call, ids: Record<string, readonly unknown[]> = {}): Promise<Json[] | null> {
    const items = new Map<unknown, Json>();
    const [key, every] = Object.entries(ids)[0] ?? [];
    const numbers = (every ?? []).filter((n) => Number.isSafeInteger(n));
    const groups = key
      ? Array.from({ length: Math.ceil(numbers.length / IDS) }, (_, i) =>
          numbers
            .slice(i * IDS, (i + 1) * IDS)
            .map((n) => `${key}=${String(n)}`)
            .join('&'),
        )
      : [''];
    for (const group of groups) {
      const call = NETBOX_CALLS[name].replace('{ids}', group);
      for (let offset = 0; ;) {
        const { status, body } = await this.get(`${call}&limit=${PAGE}&offset=${offset}`);
        if (status === 401 || status === 403) return null;
        const answer = status === 200 ? parse(body) : null;
        if (!answer || !Array.isArray(answer.results)) throw new LiveError('api-refused');
        for (const item of answer.results.map(record)) items.set(item.id, pick(item, FIELDS[name]));
        offset += answer.results.length;
        if (items.size > MOST) throw new LiveError('too-large');
        // The address of the next page is not followed: only how many there are.
        if (answer.results.length === 0 || offset >= Number(answer.count)) break;
      }
    }
    return [...items.values()];
  }

  private async get(call: string) {
    const path = BASE + call;
    this.options.progress?.(`GET ${path.replace(/\?.*/, '')}`, this.done, this.done + 1);
    const answer = await this.api.get(path, this.headers);
    this.done++;
    return answer;
  }
}
