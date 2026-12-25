// Reads a UniFi Network application with its API (#114): on a gateway or a console of UniFi (UniFi
// OS), installed on a server of its own, or from the cloud, through the console the key belongs to.
// As with the other devices, the calls are these and no others: a GET each, plus what lets in and
// out. What comes back is a log, every answer as it arrived, with the site in the prompt.
//
// These are the calls the interface of the application itself makes: the official API says too little
// of the ports. They have no documentation: the names come from the public libraries that use them,
// and are to be checked on real controllers. The settings of the application are left out on purpose:
// nothing reads them, and they have more secrets than the rest.

import type { Device } from './devices.js';
import { Api, type ApiAnswer } from './https.js';
import {
  Log,
  parse,
  parseAny,
  pick,
  plain,
  promptName,
  record,
  same,
  string,
  type Json,
} from './log.js';
import type { Keep } from './read.js';
import { chosenSites, type Site } from './sites.js';
import { LiveError, pause, type Credentials, type LiveOptions, type Seen } from './ssh.js';

export const UNIFI_CALLS = {
  /** Which of the two applications answers. */
  front: '/',
  login: { console: '/api/auth/login', server: '/api/login' },
  logout: { console: '/api/auth/logout', server: '/api/logout' },
  /** The consoles of a key, in the cloud. */
  hosts: '/v1/hosts',
  sites: '/api/self/sites',
  /** Of every site. */
  site: [
    '/api/s/{site}/stat/sysinfo',
    '/api/s/{site}/stat/device',
    '/api/s/{site}/rest/networkconf',
    '/api/s/{site}/rest/portconf',
    '/api/s/{site}/rest/wlanconf',
    '/api/s/{site}/rest/radiusprofile',
    '/api/s/{site}/rest/routing',
    '/api/s/{site}/rest/firewallgroup',
    '/api/s/{site}/rest/firewallrule',
    '/api/s/{site}/rest/portforward',
    '/v2/api/site/{site}/firewall/zone',
    '/v2/api/site/{site}/firewall-policies',
    '/api/s/{site}/stat/sta',
  ],
} as const;

/** Where the application is on a console, and on the way to one from the cloud. */
const ON_CONSOLE = '/proxy/network';
const FROM_CLOUD = '/v1/connector/consoles/{console}/proxy/network';

/** The application, or the console, refuses an account with a second factor. */
const SECOND_FACTOR = 499;
const PAGES = 50;

/** The way in is given to the consoles it was made for, and not to one that has it already. */
interface Session {
  /** What comes before every path. */
  base: string;
  headers: Record<string, string>;
  close?(): Promise<unknown>;
}

export async function readUnifi(
  target: Device,
  credentials: Credentials,
  options: LiveOptions,
  keep: Keep,
): Promise<string[]> {
  const cloud = target.kind === 'unifi-cloud';
  const api = await Api.open({ ...target, ...(cloud ? { cloud } : {}) }, options);
  let done = 0;
  let total: number = 3 + UNIFI_CALLS.site.length;

  /** "shown" is the path without what comes before it: the same for every application. */
  const get = async (
    path: string,
    headers: Record<string, string>,
    shown = path,
  ): Promise<ApiAnswer> => {
    options.progress?.(`GET ${shown}`, done, total);
    const answer = await api.get(path, headers);
    done++;
    return answer;
  };

  const session = cloud
    ? await throughCloud(target.console, credentials, get)
    : await atHome(api, credentials, get);
  try {
    const sites = await sitesToRead(session, credentials, target, get);
    total = done + sites.length * UNIFI_CALLS.site.length;

    const refused: string[] = [];
    const answers: { site: string; path: string; body: Buffer }[] = [];
    let name = '';
    for (const site of sites) {
      for (const call of UNIFI_CALLS.site) {
        const shown = call.replace('{site}', () => site.name);
        const { status, body } = await get(session.base + shown, session.headers, shown);
        const items = status === 200 ? itemsOf(parseAny(body)) : null;
        if (!items) {
          // What this version does not have is not a refusal.
          if (status !== 404) refused.push(shown);
          continue;
        }
        if (items.length === 0) continue;
        name ||= gatewayName(items);
        answers.push({ site: site.label, path: session.base + shown, body });
      }
    }
    if (answers.length === 0) throw new LiveError('api-refused');
    const log = new Log(promptName(name.replace(/\s+/g, '-'), target.name));
    for (const { site, path, body } of answers) log.add(site, `GET ${path}`, body);
    await keep(log.file());
    return refused;
  } finally {
    await goodbye(api, session);
  }
}

/** What tells the ports of a device, out of an answer with everything (#127). */
const WATCHED = ['name', 'mac', 'type', 'state'] as const;
const WATCHED_PORT = ['port_idx', 'up', 'enable'] as const;

/** The state of the ports of the network, again and again until it is stopped (#127). */
export async function watchUnifi(
  target: Device,
  credentials: Credentials,
  options: LiveOptions,
  seen: Seen,
): Promise<never> {
  const cloud = target.kind === 'unifi-cloud';
  const api = await Api.open({ ...target, ...(cloud ? { cloud } : {}) }, options);
  const get: Get = (path, headers) => api.get(path, headers);
  const session = cloud
    ? await throughCloud(target.console, credentials, get)
    : await atHome(api, credentials, get);
  try {
    const sites = await sitesToRead(session, credentials, target, get);
    const [, call] = UNIFI_CALLS.site;
    for (let first = true; ; first = false) {
      const devices: Json[] = [];
      for (const site of sites) {
        const path = session.base + call.replace('{site}', () => site.name);
        const { status, body } = await get(path, session.headers);
        // What let in has expired: who watches comes in again.
        if (status === 401 && !first) throw new LiveError('closed');
        const items = status === 200 ? itemsOf(parseAny(body)) : null;
        if (!items) throw new LiveError(first ? 'api-refused' : 'closed');
        for (const d of items) {
          if (!Array.isArray(d.port_table)) continue;
          const ports = d.port_table.map((p) => pick(record(p), WATCHED_PORT));
          devices.push({ ...pick(d, WATCHED), port_table: ports });
        }
      }
      seen({ unifi: devices });
      await pause(options);
    }
  } finally {
    await goodbye(api, session);
  }
}

/** The sites of the application, or the one asked for. */
async function sitesToRead(
  session: Session,
  credentials: Credentials,
  target: Device,
  get: (path: string, headers: Record<string, string>, shown?: string) => Promise<ApiAnswer>,
): Promise<readonly Site[]> {
  const list = await get(session.base + UNIFI_CALLS.sites, session.headers, UNIFI_CALLS.sites);
  if (list.status === 401 || list.status === 403) {
    throw new LiveError(credentials.user ? 'api-refused' : 'key-refused');
  }
  const found = list.status === 200 ? parse(list.body)?.data : null;
  if (!Array.isArray(found)) {
    throw new LiveError(target.kind === 'unifi-cloud' ? 'console-offline' : 'no-api');
  }
  return chosenSites(sitesOf(found.map(record)), target.site);
}

/** Whatever happened, the session does not stay open; if it cannot be closed, it expires. */
async function goodbye(api: Api, session: Session): Promise<void> {
  if (!session.close) return;
  api.closing();
  await session.close().catch(() => undefined);
}

type Get = (path: string, headers: Record<string, string>) => Promise<ApiAnswer>;

/** In a controller on the network of the client: with its key, or with a user and a password. */
async function atHome(api: Api, { user, password }: Credentials, get: Get): Promise<Session> {
  const front = await get(UNIFI_CALLS.front, {});
  // The application on a server of its own sends to "/manage"; a console answers by itself.
  const place = `${string(front.headers.location)} ${front.body.toString('latin1', 0, 20_000)}`;
  const server = /^\S*\/manage\b|href="\/manage\//.test(place);
  const base = server ? '' : ON_CONSOLE;
  if (!user) return { base, headers: { 'X-API-KEY': password } };

  const kind = server ? 'server' : 'console';
  const login = await api.send({
    method: 'POST',
    path: UNIFI_CALLS.login[kind],
    body: JSON.stringify({ username: user, password, rememberMe: false }),
  });
  const said = parse(login.body);
  const why = `${string(record(said?.meta).msg)} ${string(said?.code)}`;
  if (login.status === SECOND_FACTOR || /2fa|mfa/i.test(why)) throw new LiveError('second-factor');
  if (login.status === 429) throw new LiveError('too-many-requests');
  if (login.status === 404 || login.status >= 500) throw new LiveError('no-api');
  const cookies = login.headers['set-cookie'] ?? [];
  if (login.status !== 200) throw new LiveError(said ? 'login-refused' : 'no-api');
  if (cookies.length === 0) throw new LiveError('no-api');
  const token = login.headers['x-updated-csrf-token'] ?? login.headers['x-csrf-token'];
  const headers = {
    Cookie: cookies.map((c) => c.split(';')[0]!).join('; '),
    ...(typeof token === 'string' ? { 'X-CSRF-Token': token } : {}),
  };
  return {
    base,
    headers,
    close: () => api.send({ method: 'POST', path: UNIFI_CALLS.logout[kind], headers, body: '{}' }),
  };
}

/** Through the cloud: the key opens the consoles of its owner, and one is read. */
async function throughCloud(
  wanted: string | undefined,
  { password }: Credentials,
  get: Get,
): Promise<Session> {
  const headers = { 'X-API-KEY': password };
  const consoles: { id: string; name: string }[] = [];
  let next = '';
  for (let page = 0; page < PAGES; page++) {
    const query = next ? `?${new URLSearchParams({ nextToken: next }).toString()}` : '';
    const { status, body } = await get(UNIFI_CALLS.hosts + query, headers);
    if (status === 401 || status === 403) throw new LiveError('login-refused');
    const answer = status === 200 ? parse(body) : null;
    if (!Array.isArray(answer?.data)) throw new LiveError('no-api');
    for (const host of answer.data.map(record)) {
      const id = string(host.id);
      const state = record(host.reportedState);
      // It becomes a piece of a path.
      if (/^[\w:.-]+$/.test(id)) {
        consoles.push({ id, name: plain(string(state.name) || string(state.hostname)) || id });
      }
    }
    next = string(answer.nextToken);
    if (!next) break;
  }
  const names = consoles.map((c) => c.name).sort((a, b) => a.localeCompare(b));
  const right = wanted
    ? consoles.filter((c) => same(c.id, wanted) || same(c.name, wanted))
    : consoles;
  if (right.length === 0) throw new LiveError('console-not-found', undefined, names);
  // Two with the same name: only the ID tells them apart.
  if (right.length > 1) {
    const choices = wanted ? right.map((c) => c.id) : names;
    throw new LiveError('console-needed', undefined, choices);
  }
  return { base: FROM_CLOUD.replace('{console}', () => right[0]!.id), headers };
}

/** The sites, with the name of their paths and the one people gave them. */
const sitesOf = (list: readonly Json[]): Site[] =>
  list.flatMap((site) => {
    const name = string(site.name);
    return /^[\w-]{1,64}$/.test(name) ? [{ name, label: plain(string(site.desc)) || name }] : [];
  });

/** What an answer has: in "data" with an "ok", or a list as it is; null when it says no. */
function itemsOf(value: unknown): Json[] | null {
  if (Array.isArray(value)) return value.map(record);
  const { meta, data } = record(value);
  return record(meta).rc === 'ok' && Array.isArray(data) ? data.map(record) : null;
}

/** The name of the gateway, when these are the devices of a site that has one. */
const gatewayName = (items: readonly Json[]) =>
  string(items.find((d) => ['udm', 'ugw', 'uxg'].includes(string(d.type)))?.name);
