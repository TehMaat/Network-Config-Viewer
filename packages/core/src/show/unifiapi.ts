// The state of a UniFi network read with the API of its application (#114): the ports of the
// gateway and of the switches with their PoE, neighbours and MAC addresses, the access points and
// the clients. It is in "state" of the text the app makes from the answers (input/unifi-api.ts).
// The names of the fields come from the public libraries and are to be checked on real controllers.

import { JsonError, parseJson, type JsonDocument, type JsonValue } from '../drivers/json';
import { isIpv4 } from '../model/ip';
import { normalizeMac } from '../model/names';
import type {
  DeviceState,
  MacEntry,
  Neighbor,
  PoeState,
  PortState,
  ShowOutput,
  StateItem,
} from './types';

export const UNIFI_API = ['GET stat/device', 'GET stat/sta'] as const;
export type UnifiApiCall = (typeof UNIFI_API)[number];

type Obj = { [key: string]: JsonValue };

const object = (v: JsonValue | undefined): Obj | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
const array = (v: JsonValue | undefined): Obj[] =>
  Array.isArray(v) ? v.flatMap((x) => (object(x) ? [x as Obj] : [])) : [];
const text = (o: Obj | null | undefined, key: string): string | undefined => {
  const v = o?.[key];
  return typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : undefined;
};
const number = (o: Obj | null | undefined, key: string): number | undefined => {
  const v = o?.[key];
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};
const mac = (o: Obj | null | undefined, key: string): string | undefined => {
  const v = text(o, key);
  return v ? (normalizeMac(v) ?? undefined) : undefined;
};
/** Leaves out what the answer does not say. */
const known = <T extends object>(fields: T): { [K in keyof T]?: Exclude<T[K], undefined> } =>
  Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as never;

export const isUnifiApi = (lines: readonly string[]): boolean =>
  lines[0] === '{' && lines[1] === '  "unifiApi": {';

/** The two answers with the state, where they are in the text. */
export function unifiApiOutputs(lines: readonly string[]): ShowOutput[] {
  const state = lines.lastIndexOf('  "state": {');
  if (state < 0) return [];
  const line = (start: string) => lines.findIndex((l, i) => i > state && l.startsWith(start));
  const device = line('    "device": [');
  const client = line('    "client": [');
  // The end of "state": the lines after it are the end of the text.
  const last = lines.lastIndexOf('  }');
  const output = (command: UnifiApiCall, from: number, to: number): ShowOutput => ({
    command,
    id: command,
    typed: false,
    line: from,
    from,
    to,
    read: false,
  });
  return [
    ...(device >= 0 ? [output('GET stat/device', device + 1, client >= 0 ? client : last)] : []),
    ...(client >= 0 ? [output('GET stat/sta', client + 1, last)] : []),
  ];
}

/** A device of the application, by its MAC address. */
interface Place {
  name: string;
  /** Of a switch: what its state goes by. */
  serial: string;
  type: string;
  /** The gateway the state is of; those of the other sites end their ports with the site. */
  suffix: string | null;
}

interface Network {
  doc: JsonDocument;
  state: Obj;
  places: Map<string, Place>;
  main: string | undefined;
}

/** The two answers are of one text: read once. */
const networks = new WeakMap<readonly string[], Network | null>();

function networkOf(lines: readonly string[]): Network | null {
  const before = networks.get(lines);
  if (before !== undefined) return before;
  const network = readNetwork(lines);
  networks.set(lines, network);
  return network;
}

const GATEWAYS = new Set(['udm', 'ugw', 'uxg']);

function readNetwork(lines: readonly string[]): Network | null {
  let doc: JsonDocument;
  try {
    doc = parseJson(lines.join('\n'));
  } catch (e) {
    if (e instanceof JsonError) return null;
    throw e;
  }
  const root = object(doc.value);
  const state = object(root?.['state']);
  const collections = object(root?.['collections']);
  if (!state) return null;
  const sites = array(collections?.['site']);
  const devices = array(collections?.['device']);
  // As the driver does: the device is the first gateway, in the order of the sites.
  const gateways = sites.flatMap((s) => {
    const own = devices.find(
      (d) => d['site_id'] === s['_id'] && GATEWAYS.has(text(d, 'type') ?? ''),
    );
    return own ? [{ own, site: s }] : [];
  });
  const places = new Map<string, Place>();
  for (const d of devices) {
    const address = mac(d, 'mac');
    if (!address) continue;
    const gateway = gateways.find((g) => g.own === d);
    const site = gateway?.site;
    places.set(address, {
      name: text(d, 'name') ?? address,
      serial: text(d, 'serial') ?? text(d, 'mac') ?? text(d, '_id') ?? '',
      type: text(d, 'type') ?? '',
      suffix: !site
        ? null
        : site === sites[0]
          ? ''
          : ` (${text(site, 'desc') ?? text(site, 'name') ?? ''})`,
    });
  }
  return { doc, state, places, main: mac(gateways[0]?.own, 'mac') };
}

/** Reads one of the two answers into the state. */
export function readUnifiApi(
  lines: readonly string[],
  out: ShowOutput,
  state: DeviceState,
): boolean {
  const network = networkOf(lines);
  if (!network) return false;
  const at = (o: object): StateItem['src'] => {
    const where = network.doc.positions.get(o);
    return where
      ? [[network.doc.lineOf(where[0]), network.doc.lineOf(where[1] - 1)]]
      : [[out.from, out.to]];
  };
  if (out.id === 'GET stat/device') devicesOf(network, state, at);
  else clientsOf(network, state, at);
  return true;
}

type At = (o: object) => StateItem['src'];

function devicesOf(network: Network, state: DeviceState, at: At) {
  for (const d of array(network.state['device'])) {
    const address = mac(d, 'mac');
    const place = address ? network.places.get(address) : undefined;
    if (!address || !place) continue;
    // 1 is "connected"; the others are ways of not being, or not yet.
    const up = number(d, 'state') === 1;
    const statusText = up ? 'Connected' : 'Not connected';
    if (place.suffix !== null) {
      if (address === network.main && place.serial) state.serials.push(place.serial);
      for (const port of portsOf(d, network, at, place.suffix)) {
        state.ports.push(port.status);
        if (port.poe) state.poe.push(port.poe);
        state.neighbors.push(...port.neighbors);
        state.macs.push(...port.macs);
      }
    } else if (place.type === 'usw') {
      const own = { switch: place.serial };
      state.managedSwitches.push({
        serial: place.serial,
        name: place.name,
        status: up ? 'up' : 'down',
        statusText,
        src: at(d),
      });
      for (const port of portsOf(d, network, at, '')) {
        state.switchPorts.push({ ...own, ...port.status });
        if (port.poe) state.switchPoe.push({ ...own, ...port.poe });
        state.switchNeighbors.push(...port.neighbors.map((n) => ({ ...own, ...n })));
        state.switchMacs.push(...port.macs.map((m) => ({ ...own, ...m })));
      }
    } else if (place.type === 'uap' && up) {
      state.accessPoints.push({
        name: place.name,
        ip: text(d, 'ip') ?? '',
        serial: place.serial,
        ...known({ clients: number(d, 'num_sta') }),
        channels: array(d['radio_table_stats']).flatMap((r) => text(r, 'channel') ?? []),
        src: at(d),
      });
    }
  }
}

interface Port {
  status: PortState;
  poe?: PoeState;
  neighbors: Neighbor[];
  macs: MacEntry[];
}

function portsOf(d: Obj, network: Network, at: At, suffix: string): Port[] {
  const own = mac(d, 'mac');
  return array(d['port_table']).flatMap((p) => {
    const index = number(p, 'port_idx');
    if (index === undefined) return [];
    const name = `Port ${index}${suffix}`;
    const src = at(p);
    const up = p['up'] === true;
    const status = p['enable'] === false ? 'disabled' : up ? 'up' : 'down';
    const speed = up ? number(p, 'speed') : undefined;
    const watts = number(p, 'poe_power');
    const seen = new Map<string, Neighbor>();
    const neighbor = (o: Obj, chassis: string, port: string, system?: string) => {
      const address = mac(o, chassis);
      // The application knows its own devices by their address.
      const device =
        (address && network.places.get(address)?.name) ??
        (system && text(o, system)) ??
        address ??
        text(o, chassis);
      if (!device || address === own || seen.has(device)) return;
      seen.set(device, {
        protocol: 'lldp',
        local: name,
        device,
        ...known({ port: text(o, port) }),
        src: at(o),
      });
    };
    for (const n of array(p['lldp_table'])) {
      neighbor(n, 'lldp_chassis_id', 'lldp_port_id', 'lldp_system_name');
    }
    for (const n of array(d['lldp_table'])) {
      if (number(n, 'local_port_idx') === index) neighbor(n, 'chassis_id', 'port_id');
    }
    return [
      {
        status: {
          name,
          status,
          statusText: status,
          ...(speed ? { speed: String(speed) } : {}),
          ...(up && typeof p['full_duplex'] === 'boolean'
            ? { duplex: p['full_duplex'] ? 'full' : 'half' }
            : {}),
          ...known({ type: text(p, 'media') }),
          src,
        },
        ...(p['port_poe'] === true
          ? {
              poe: {
                port: name,
                oper: p['poe_good'] === true ? 'on' : 'off',
                ...known({ admin: text(p, 'poe_mode') }),
                ...(p['poe_good'] === true ? known({ watts, class: text(p, 'poe_class') }) : {}),
                src,
              },
            }
          : {}),
        neighbors: [...seen.values()],
        macs: array(p['mac_table']).flatMap((m) => {
          const address = mac(m, 'mac');
          if (!address) return [];
          return [
            {
              mac: address,
              ...known({ vlan: number(m, 'vlan') }),
              type: m['static'] === true ? ('static' as const) : ('dynamic' as const),
              port: name,
              src: at(m),
            },
          ];
        }),
      },
    ];
  });
}

function clientsOf(network: Network, state: DeviceState, at: At) {
  for (const c of array(network.state['client'])) {
    const address = mac(c, 'mac');
    if (!address) continue;
    const src = at(c);
    const ip = text(c, 'ip');
    const name = text(c, 'name') ?? text(c, 'hostname');
    const vlan = number(c, 'vlan');
    if (ip && isIpv4(ip)) {
      state.arp.push({ ip, mac: address, ...known({ interface: text(c, 'network') }), src });
    }
    if (c['is_wired'] === false) {
      const signal = number(c, 'signal');
      state.wifiClients.push({
        mac: address,
        ...known({
          ip,
          name,
          network: text(c, 'essid'),
          accessPoint: network.places.get(mac(c, 'ap_mac') ?? '')?.name,
          channel: text(c, 'channel'),
          signal: signal === undefined ? undefined : `${signal} dBm`,
        }),
        src,
      });
      continue;
    }
    // A port whose table of addresses did not have it: some switches do not send one.
    const place = network.places.get(mac(c, 'sw_mac') ?? '');
    const index = number(c, 'sw_port');
    if (!place || index === undefined) continue;
    const entry = {
      mac: address,
      ...known({ vlan }),
      type: 'dynamic' as const,
      port: `Port ${index}${place.suffix ?? ''}`,
      src,
    };
    const there = (m: MacEntry) => m.mac === address && m.port === entry.port;
    if (place.suffix !== null) {
      if (!state.macs.some(there)) state.macs.push(entry);
    } else if (!state.switchMacs.some((m) => m.switch === place.serial && there(m))) {
      state.switchMacs.push({ switch: place.serial, ...entry });
    }
  }
}
