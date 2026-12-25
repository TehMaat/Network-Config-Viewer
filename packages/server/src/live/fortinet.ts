// Reads a FortiGate with its REST API and a FortiManager with its JSON-RPC one (#112). As the
// commands over SSH, the calls are these and no others, and they only read: on the FortiGate a GET,
// or the backup, which from FortiOS 7.6 is a POST; on the FortiManager a "get", plus what lets in
// and out and what gives back a revision that is already there. No ADOM is ever locked.
//
// What comes back is a log: every call after a prompt as the one of the device, and its answer as
// it arrived. The formats are those of the public documentation and of the Ansible collections of
// Fortinet, to be checked on real devices.

import { vdomNames } from './commands.js';
import { Api, type ApiAnswer, type ApiTarget } from './https.js';
import { Log, parse, promptName, record, string, type Json } from './log.js';
import type { Keep } from './read.js';
import { LiveError, pause, type Credentials, type LiveOptions, type Seen } from './ssh.js';

// ---- FortiGate --------------------------------------------------------------------------

const BACKUP = '/api/v2/monitor/system/config/backup';
const BACKUP_OPTIONS = { destination: 'file', scope: 'global' };
/** The backup is a POST from this version. */
const BACKUP_POST = [7, 6] as const;

const SWITCHES = '/api/v2/monitor/switch-controller/managed-switch/status';

export const FORTIGATE_CALLS = {
  status: '/api/v2/monitor/system/status',
  /** The names of the VDOMs, when the token cannot take the backup. */
  vdoms: '/api/v2/cmdb/system/vdom?format=name',
  backup: BACKUP,
  /** Of the whole device. */
  device: ['/api/v2/monitor/system/interface', '/api/v2/monitor/network/lldp/neighbors'],
  /** Of every VDOM. */
  vdom: [
    '/api/v2/monitor/firewall/policy',
    '/api/v2/monitor/router/ipv4',
    '/api/v2/monitor/router/bgp/neighbors',
    '/api/v2/monitor/vpn/ipsec',
    '/api/v2/monitor/virtual-wan/health-check',
    '/api/v2/monitor/network/arp',
    SWITCHES,
    '/api/v2/monitor/switch-controller/detected-device',
  ],
} as const;

const withQuery = (path: string, query: Record<string, string>) =>
  `${path}${path.includes('?') ? '&' : '?'}${new URLSearchParams(query).toString()}`;

/** "results" has nothing in it. */
function isEmpty(answer: Json): boolean {
  const { results } = answer;
  if (results === undefined || results === null) return true;
  return Array.isArray(results) ? results.length === 0 : Object.keys(record(results)).length === 0;
}

export async function readFortigate(
  target: ApiTarget,
  credentials: Credentials,
  options: LiveOptions,
  keep: Keep,
): Promise<string[]> {
  const api = await Api.open(target, options);
  const headers = { Authorization: `Bearer ${credentials.password}` };
  const refused: string[] = [];
  let done = 0;
  let total: number = 2 + FORTIGATE_CALLS.device.length + FORTIGATE_CALLS.vdom.length;
  const get = async (path: string): Promise<ApiAnswer> => {
    options.progress?.(`GET ${path.split('?')[0]}`, done, total);
    const answer = await api.send({ method: 'GET', path, headers });
    done++;
    return answer;
  };

  const status = await get(FORTIGATE_CALLS.status);
  if (status.status === 401 || status.status === 403) throw new LiveError('login-refused');
  const about = status.status === 200 ? parse(status.body) : null;
  if (!about || !('results' in about)) throw new LiveError('no-api');
  const log = new Log(promptName(string(record(about.results).hostname), target.host));
  log.add(null, `GET ${FORTIGATE_CALLS.status}`, status.body);

  // The configuration, with the method of this version and then with the other one.
  const backupPath = withQuery(BACKUP, BACKUP_OPTIONS);
  const backups = {
    GET: () => get(backupPath),
    POST: async () => {
      options.progress?.(`POST ${BACKUP}`, done, total);
      const body = JSON.stringify(BACKUP_OPTIONS);
      const answer = await api.send({ method: 'POST', path: BACKUP, headers, body });
      done++;
      return answer;
    },
  };
  const version = /v?(\d+)\.(\d+)/.exec(string(about.version));
  const [major, minor] = [Number(version?.[1] ?? 0), Number(version?.[2] ?? 0)];
  const post = major > BACKUP_POST[0] || (major === BACKUP_POST[0] && minor >= BACKUP_POST[1]);
  let vdoms: string[] | null = null;
  for (const method of post ? (['POST', 'GET'] as const) : (['GET', 'POST'] as const)) {
    const { status: code, body } = await backups[method]();
    if (code === 200 && /^#config-version=/m.test(body.toString('latin1', 0, 2000))) {
      log.add('global', `${method} ${method === 'GET' ? backupPath : BACKUP}`, body);
      vdoms = vdomNames(body.toString('latin1'));
      break;
    }
    // Only "this is not the method" is worth another try.
    if (code !== 404 && code !== 405) break;
  }
  if (vdoms === null) {
    // A token that only reads: the state is still useful next to a configuration taken elsewhere.
    refused.push(BACKUP);
    const names = await get(FORTIGATE_CALLS.vdoms);
    const { results } = parse(names.body) ?? {};
    const list = names.status === 200 && Array.isArray(results) ? results : [];
    vdoms = list.map((v) => string(record(v).name)).filter((v) => /^[\w-]{1,31}$/.test(v));
  }
  if (vdoms.length < 2) vdoms = [];
  total = done + FORTIGATE_CALLS.device.length + FORTIGATE_CALLS.vdom.length * (vdoms.length || 1);

  let read = 0;
  const state = async (path: string, vdom: string | null, call: string) => {
    const answer = await get(path);
    const json = answer.status === 200 ? parse(answer.body) : null;
    if (!json) {
      if (!refused.includes(call)) refused.push(call);
      return;
    }
    read++;
    // What this VDOM does not use: nothing to keep.
    if (!isEmpty(json)) log.add(vdom, `GET ${path}`, answer.body);
  };
  for (const path of FORTIGATE_CALLS.device) {
    const whole = vdoms.length > 0 ? withQuery(path, { global: '1' }) : path;
    await state(whole, vdoms.length > 0 ? 'global' : null, path.split('?')[0]!);
  }
  for (const path of FORTIGATE_CALLS.vdom) {
    if (vdoms.length === 0) await state(path, null, path);
    for (const vdom of vdoms) await state(withQuery(path, { vdom }), vdom, path);
  }
  if (read === 0 && refused.includes(BACKUP)) throw new LiveError('api-refused');
  await keep(log.file());
  return refused;
}

/** The state of the ports, and of those of its FortiSwitches, until it is stopped (#127). */
export async function watchFortigate(
  target: ApiTarget,
  credentials: Credentials,
  options: LiveOptions,
  seen: Seen,
): Promise<never> {
  const api = await Api.open(target, options);
  const headers = { Authorization: `Bearer ${credentials.password}` };
  const get = (path: string) => api.send({ method: 'GET', path, headers });
  const status = await get(FORTIGATE_CALLS.status);
  if (status.status === 401 || status.status === 403) throw new LiveError('login-refused');
  const about = status.status === 200 ? parse(status.body) : null;
  if (!about || !('results' in about)) throw new LiveError('no-api');
  const name = promptName(string(record(about.results).hostname), target.host);
  const vdoms = await get(FORTIGATE_CALLS.vdoms);
  const { results } = (vdoms.status === 200 && parse(vdoms.body)) || {};
  const whole = Array.isArray(results) && results.length > 1;
  const [interfaces] = FORTIGATE_CALLS.device;
  const paths = [whole ? withQuery(interfaces, { global: '1' }) : interfaces, SWITCHES];
  for (;;) {
    const log = new Log(name);
    let read = 0;
    for (const path of paths) {
      const answer = await get(path);
      if (answer.status !== 200 || !parse(answer.body)) continue;
      read++;
      log.add(null, `GET ${path}`, answer.body);
    }
    if (read === 0) throw new LiveError('no-ports');
    seen({ log: log.file().data.toString('utf8') });
    await pause(options);
  }
}

// ---- FortiManager -----------------------------------------------------------------------

const OBJECTS = '/pm/config/adom/{adom}/obj';
const PACKAGE = '/pm/config/adom/{adom}/pkg/{pkg}';

export const FORTIMANAGER_CALLS = {
  login: ['exec', '/sys/login/user'],
  logout: ['exec', '/sys/logout'],
  status: ['get', '/sys/status'],
  adom: ['get', '/dvmdb/adom/{adom}'],
  devices: ['get', '/dvmdb/adom/{adom}/device'],
  packages: ['get', '/pm/pkg/adom/{adom}'],
  /** The last configuration the FortiManager has of a FortiGate: a "get" by another name. */
  revision: ['exec', '/deployment/checkout/revision'],
  /** Of the ADOM. */
  objects: [
    ['get', `${OBJECTS}/dynamic/interface`],
    ['get', `${OBJECTS}/firewall/address`],
    ['get', `${OBJECTS}/firewall/addrgrp`],
    ['get', `${OBJECTS}/firewall/service/custom`],
    ['get', `${OBJECTS}/firewall/service/group`],
    ['get', `${OBJECTS}/firewall/vip`],
    ['get', `${OBJECTS}/firewall/ippool`],
    ['get', `${OBJECTS}/cli/template`],
    ['get', `${OBJECTS}/cli/template-group`],
    ['get', '/pm/devprof/adom/{adom}'],
    ['get', '/pm/wanprof/adom/{adom}'],
  ],
  /** Of every policy package. */
  package: [
    ['get', `${PACKAGE}/firewall/policy`],
    ['get', `${PACKAGE}/firewall/central-snat-map`],
    ['get', `${PACKAGE}/firewall/local-in-policy`],
  ],
} as const;
type FmgCall = readonly [method: 'get' | 'exec', url: string];

/** Only what is worth reading of a device: never the user and the password it is managed with. */
const DEVICE_FIELDS = [
  'name',
  'hostname',
  'sn',
  'ip',
  'platform_str',
  'os_type',
  'os_ver',
  'mr',
  'patch',
  'conn_status',
  'conf_status',
  'ha_mode',
];

/** Codes of the answers: no such object, no permission. */
const NO_OBJECT = -3;
const NO_PERMISSION = -11;

interface FmgAnswer {
  code: number;
  data: unknown;
  session: string;
  raw: Buffer;
}

/** The packages, those in the folders included, with the path they are asked with. */
export function packagePaths(list: unknown, folder = ''): string[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    const { name, type, subobj } = record(item);
    if (typeof name !== 'string' || !name) return [];
    const path = folder + name;
    return type === 'folder' ? packagePaths(subobj, `${path}/`) : [path];
  });
}

export async function readFortimanager(
  target: ApiTarget & { adom?: string; withoutDevices?: true },
  credentials: Credentials,
  options: LiveOptions,
  keep: Keep,
): Promise<string[]> {
  const api = await Api.open(target, options);
  const adom = target.adom ?? 'root';
  const refused: string[] = [];
  let session = '';
  let id = 0;
  let done = 0;
  // Status, ADOM, devices and packages, after the login.
  let total = (credentials.user ? 5 : 4) + FORTIMANAGER_CALLS.objects.length;

  const url = (call: FmgCall, pkg = '') =>
    // The functions: a "$" in the name of a package is only a "$".
    call[1].replace('{adom}', () => adom).replace('{pkg}', () => pkg);
  const send = async (call: FmgCall, more: Json = {}, pkg?: string): Promise<FmgAnswer> => {
    const answer = await api.send({
      method: 'POST',
      path: '/jsonrpc',
      headers: credentials.user ? {} : { Authorization: `Bearer ${credentials.password}` },
      body: JSON.stringify({
        id: ++id,
        method: call[0],
        params: [{ url: url(call, pkg), ...more }],
        ...(session ? { session } : {}),
        // The names of the values, not their numbers.
        verbose: 1,
      }),
    });
    if (answer.status === 401 || answer.status === 403) throw new LiveError('login-refused');
    const json = answer.status === 200 ? parse(answer.body) : null;
    const list = json?.result;
    const result = record(Array.isArray(list) ? list[0] : list);
    const code = record(result.status).code;
    if (typeof code !== 'number') throw new LiveError('no-api');
    return { code, data: result.data, session: string(json?.session), raw: answer.body };
  };
  const ask = async (call: FmgCall, more?: Json, pkg?: string): Promise<FmgAnswer> => {
    options.progress?.(`${call[0]} ${url(call, pkg)}`, done, total);
    const answer = await send(call, more, pkg);
    done++;
    return answer;
  };

  if (credentials.user) {
    const { user, password } = credentials;
    const login = await ask(FORTIMANAGER_CALLS.login, { data: { user, passwd: password } });
    if (login.code !== 0 || !login.session) throw new LiveError('login-refused');
    session = login.session;
  }
  try {
    const status = await ask(FORTIMANAGER_CALLS.status);
    if (status.code !== 0) throw new LiveError(session ? 'api-refused' : 'login-refused');
    const about = record(status.data);
    const log = new Log(promptName(string(about.Hostname), target.host));
    log.add(adom, 'get /sys/status', status.raw);

    const found = await ask(FORTIMANAGER_CALLS.adom);
    if (found.code === NO_OBJECT) throw new LiveError('adom-not-found');
    if (found.code !== 0) throw new LiveError('api-refused');
    log.add(adom, `get ${url(FORTIMANAGER_CALLS.adom)}`, found.raw);

    /** A list, when there is one: what this version does not have is not a refusal. */
    const list = async (call: FmgCall, more?: Json, pkg?: string): Promise<unknown[]> => {
      const { code, data, raw } = await ask(call, more, pkg);
      if (code !== 0) {
        if (code !== NO_OBJECT) refused.push(url(call, pkg));
        return [];
      }
      if (!Array.isArray(data) || data.length === 0) return [];
      log.add(adom, `get ${url(call, pkg)}`, raw);
      return data as unknown[];
    };
    const devices = await list(FORTIMANAGER_CALLS.devices, { fields: DEVICE_FIELDS });
    const packages = packagePaths(await list(FORTIMANAGER_CALLS.packages));
    const managed = target.withoutDevices
      ? []
      : devices.map(record).filter((d) => d.os_type === undefined || d.os_type === 'fos');
    total += packages.length * FORTIMANAGER_CALLS.package.length + managed.length;
    for (const call of FORTIMANAGER_CALLS.objects) await list(call);
    for (const pkg of packages) {
      for (const call of FORTIMANAGER_CALLS.package) await list(call, undefined, pkg);
    }
    await keep(log.file(adom === 'root' ? log.name : `${log.name}_${adom}`));

    for (const { name } of managed) {
      if (typeof name !== 'string' || !name) continue;
      const { code, data } = await ask(FORTIMANAGER_CALLS.revision, {
        data: { adom, device: name, revision: -1 },
      });
      const { content } = record(data);
      if (code !== 0 || typeof content !== 'string' || !content) {
        refused.push(`${url(FORTIMANAGER_CALLS.revision)} (${name})`);
        // Not allowed for one, not allowed for any.
        if (code === NO_PERMISSION) break;
        continue;
      }
      await keep({ name, extension: 'conf', data: Buffer.from(content, 'utf8') });
    }
    return refused;
  } finally {
    // Whatever happened, the session does not stay open; if it cannot be closed, it expires.
    if (session) {
      api.closing();
      await send(FORTIMANAGER_CALLS.logout).catch(() => undefined);
    }
  }
}
