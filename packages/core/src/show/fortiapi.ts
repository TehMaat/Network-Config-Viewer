// The state of a FortiGate read with its REST API (#112): the same things the commands of the CLI
// say, in the JSON of "/api/v2/monitor". Each answer has what was asked in "results". The names of
// the fields come from the public documentation and are to be checked on real devices.

import { JsonError, parseJson, type JsonDocument, type JsonValue } from '../drivers/json';
import { isIpv4 } from '../model/ip';
import type { DeviceState, ShowOutput } from './types';

/** The calls the app reads, by their path. */
export const FORTIGATE_API = [
  'GET /api/v2/monitor/system/status',
  'GET /api/v2/monitor/system/interface',
  'GET /api/v2/monitor/network/lldp/neighbors',
  'GET /api/v2/monitor/network/arp',
  'GET /api/v2/monitor/firewall/policy',
  'GET /api/v2/monitor/router/ipv4',
  'GET /api/v2/monitor/router/bgp/neighbors',
  'GET /api/v2/monitor/vpn/ipsec',
  'GET /api/v2/monitor/virtual-wan/health-check',
  'GET /api/v2/monitor/switch-controller/managed-switch/status',
  'GET /api/v2/monitor/switch-controller/detected-device',
] as const;
export type FortigateApiCall = (typeof FORTIGATE_API)[number];

/** The call as it is typed in a log, without its parameters. */
export function apiCallId(typed: string): FortigateApiCall | undefined {
  const call = /^(GET \/api\/v2\/[^\s?]+)(?:\?\S*)?$/.exec(typed.trim())?.[1];
  return FORTIGATE_API.find((c) => c === call);
}

type Obj = { [key: string]: JsonValue };
type Src = [number, number][];

const object = (v: JsonValue | undefined): Obj | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
/** The objects of a list, or of a table by name. */
const items = (v: JsonValue | undefined): [string, Obj][] => {
  const list = Array.isArray(v) ? v.map((x) => ['', x] as const) : Object.entries(object(v) ?? {});
  return list.flatMap(([name, x]) => (object(x) ? [[name, x as Obj]] : []));
};
const text = (v: JsonValue | undefined): string | undefined =>
  typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : undefined;
const number = (v: JsonValue | undefined): number | undefined => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};
/** Leaves out what the answer does not say. */
const known = <T extends object>(fields: T): { [K in keyof T]?: Exclude<T[K], undefined> } =>
  Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as never;

interface Answer {
  results: JsonValue | undefined;
  root: Obj;
  state: DeviceState;
  context: { context?: string };
  at(value: object): Src;
}

const ROUTE_CODES: Record<string, string> = {
  connect: 'C',
  static: 'S',
  bgp: 'B',
  ospf: 'O',
  rip: 'R',
  isis: 'I',
  kernel: 'K',
};

/** Seconds since 1970, in the form of the other counters: the answer has no time zone, so UTC. */
function moment(v: JsonValue | undefined): string | undefined {
  const seconds = number(v);
  if (!seconds) return undefined;
  return new Date(seconds * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

const READERS: Record<FortigateApiCall, (answer: Answer) => void> = {
  'GET /api/v2/monitor/system/status': ({ root, results, state }) => {
    const about = object(results);
    const hostname = text(about?.['hostname']);
    if (hostname) state.hostname = hostname;
    const version = text(root['version'])?.replace(/^v/, '');
    if (version) state.version = version;
    const [name, number] = [text(about?.['model_name']), text(about?.['model_number'])];
    if (name) state.model = number ? `${name}-${number}` : name;
    const serial = text(root['serial']);
    if (serial) state.serials.push(serial);
  },
  'GET /api/v2/monitor/system/interface': ({ results, state, at }) => {
    for (const [key, port] of items(results)) {
      const name = text(port['name']) ?? key;
      const type = text(port['type']);
      if (!name || typeof port['link'] !== 'boolean' || (type && type !== 'physical')) continue;
      const up = port['link'];
      const speed = up ? number(port['speed']) : undefined;
      state.ports.push({
        name,
        status: up ? 'up' : 'down',
        statusText: up ? 'up' : 'down',
        ...(speed ? { speed: String(speed) } : {}),
        src: at(port),
      });
    }
  },
  'GET /api/v2/monitor/network/lldp/neighbors': ({ results, state, at }) => {
    for (const [, n] of items(results)) {
      const local = text(n['port_name']);
      const device = text(n['system_name']) ?? text(n['chassis_id']) ?? text(n['mac']);
      if (!local || !device) continue;
      const addresses = Array.isArray(n['addresses']) ? n['addresses'] : [];
      const ip = addresses
        .map((a) => text(object(a)?.['address'] ?? a))
        .find((a) => a !== undefined && isIpv4(a));
      state.neighbors.push({
        protocol: 'lldp',
        local,
        device,
        ...known({
          port: text(n['port_id']) ?? text(n['port_desc']),
          ip,
          description: text(n['system_desc']),
        }),
        src: at(n),
      });
    }
  },
  'GET /api/v2/monitor/network/arp': ({ results, state, at }) => {
    for (const [, a] of items(results)) {
      const ip = text(a['ip']);
      if (!ip) continue;
      state.arp.push({
        ip,
        ...known({
          mac: text(a['mac'])?.toLowerCase(),
          interface: text(a['interface']),
          age: text(a['age']),
        }),
        src: at(a),
      });
    }
  },
  'GET /api/v2/monitor/firewall/policy': ({ results, state, context, at }) => {
    for (const [, p] of items(results)) {
      const policy = number(p['policyid']);
      // 0 is the rule at the end that denies the rest: it is not in the configuration.
      if (!policy) continue;
      state.policyHits.push({
        policy,
        hits: number(p['hit_count']) ?? number(p['session_count']) ?? 0,
        packets: number(p['packets']) ?? 0,
        bytes: number(p['bytes']) ?? 0,
        ...known({ firstHit: moment(p['first_used']), lastHit: moment(p['last_used']) }),
        ...context,
        src: at(p),
      });
    }
  },
  'GET /api/v2/monitor/router/ipv4': ({ results, state, context, at }) => {
    for (const [, r] of items(results)) {
      const prefix = text(r['ip_mask']);
      const type = text(r['type'])?.toLowerCase();
      if (!prefix || !type || number(r['ip_version']) === 6) continue;
      const gateway = text(r['gateway']);
      state.routes.push({
        code: ROUTE_CODES[type] ?? type.toUpperCase(),
        prefix,
        ...known({
          distance: number(r['distance']),
          metric: number(r['metric']),
          gateway: gateway === '0.0.0.0' ? undefined : gateway,
          interface: text(r['interface']),
        }),
        selected: true,
        ...context,
        src: at(r),
      });
    }
  },
  'GET /api/v2/monitor/router/bgp/neighbors': ({ results, state, context, at }) => {
    for (const [, n] of items(results)) {
      const neighbor = text(n['neighbor_ip']);
      if (!neighbor) continue;
      state.bgp.push({
        neighbor,
        ...known({ remoteAs: text(n['remote_as']) }),
        state: text(n['state']) ?? '',
        ...context,
        src: at(n),
      });
    }
  },
  'GET /api/v2/monitor/vpn/ipsec': ({ results, state, context, at }) => {
    for (const [, t] of items(results)) {
      const instance = text(t['name']);
      if (!instance) continue;
      const selectors = items(t['proxyid']);
      state.tunnels.push({
        name: text(t['parent']) ?? instance.replace(/_\d+$/, ''),
        instance,
        ...known({ remote: text(t['rgwy']) }),
        selectorsTotal: selectors.length,
        selectorsUp: selectors.filter(([, s]) => s['status'] === 'up').length,
        ...context,
        src: at(t),
      });
    }
  },
  'GET /api/v2/monitor/virtual-wan/health-check': ({ results, state, context, at }) => {
    for (const [healthCheck, members] of items(results)) {
      for (const [member, m] of items(members)) {
        const met = Array.isArray(m['sla_targets_met']) ? m['sla_targets_met'] : null;
        state.sla.push({
          healthCheck,
          member,
          alive: m['status'] === 'up',
          ...known({
            packetLoss: number(m['packet_loss']),
            latency: number(m['latency']),
            jitter: number(m['jitter']),
            slaMap: met?.reduce<number>((map, id) => map | (1 << ((number(id) ?? 1) - 1)), 0),
          }),
          ...context,
          src: at(m),
        });
      }
    }
  },
  'GET /api/v2/monitor/switch-controller/managed-switch/status': ({ results, state, at }) => {
    for (const [, s] of items(results)) {
      const serial = text(s['serial']);
      if (!serial) continue;
      const status = text(s['status']) ?? '';
      state.managedSwitches.push({
        serial,
        ...known({
          name: text(s['name']) ?? text(s['switch_id']),
          version: text(s['os_version']),
          address: text(s['connecting_from']),
        }),
        status: /^connected$/i.test(status) ? 'up' : 'down',
        statusText: [text(s['state']), status].filter(Boolean).join('/'),
        src: at(s),
      });
      for (const [, p] of items(s['ports'])) {
        const [name, link] = [text(p['interface']), text(p['status'])];
        if (!name || (link !== 'up' && link !== 'down')) continue;
        const speed = link === 'up' ? number(p['speed']) : undefined;
        state.switchPorts.push({
          switch: serial,
          name,
          status: link,
          statusText: link,
          ...(speed ? { speed: String(speed) } : {}),
          src: at(p),
        });
      }
    }
  },
  'GET /api/v2/monitor/switch-controller/detected-device': ({ results, state, at }) => {
    // The switch by its name, where the rest of the state goes by its serial number.
    const serials = new Map(state.managedSwitches.map((s) => [s.name, s.serial]));
    for (const [, d] of items(results)) {
      const [mac, port, id] = [text(d['mac']), text(d['port_name']), text(d['switch_id'])];
      if (!mac || !port || !id) continue;
      state.switchMacs.push({
        switch: serials.get(id) ?? id,
        mac: mac.toLowerCase(),
        port,
        ...known({ vlan: number(d['vlan_id']) }),
        type: 'dynamic',
        src: at(d),
      });
    }
  },
};

/** Reads one answer into the state; false when it is not the JSON of an answer. */
export function readFortigateApi(
  lines: readonly string[],
  out: ShowOutput,
  state: DeviceState,
): boolean {
  const call = apiCallId(out.command);
  if (!call) return false;
  let doc: JsonDocument;
  try {
    doc = parseJson(lines.slice(out.from - 1, out.to).join('\n'));
  } catch (e) {
    if (e instanceof JsonError) return false;
    throw e;
  }
  const root = object(doc.value);
  if (!root || !('results' in root)) return false;
  READERS[call]({
    root,
    results: root['results'],
    state,
    context: out.context ? { context: out.context } : {},
    at: (value) => {
      const where = doc.positions.get(value);
      if (!where) return [[out.from, out.to]];
      return [[doc.lineOf(where[0]) + out.from - 1, doc.lineOf(where[1] - 1) + out.from - 1]];
    },
  });
  return true;
}
