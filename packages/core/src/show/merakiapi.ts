// The state of a Meraki network read with the Dashboard API (#118): the WAN of the firewall, its VPN,
// the ports of the switches with their PoE and neighbours, the access points and the clients. It is
// in "state" of the text the app makes from the answers (input/meraki-api.ts).

import { JsonError, parseJson, type JsonDocument } from '../drivers/json';
import { isIpv4 } from '../model/ip';
import { merakiInterfaceName, normalizeMac } from '../model/names';
import { array, known, mac, number, object, stateOutputs, text, type Obj } from './json';
import type { DeviceState, MacEntry, ShowOutput, StateItem } from './types';

export const MERAKI_API = [
  'GET devices/availabilities',
  'GET appliance/uplink/statuses',
  'GET appliance/vpn/statuses',
  'GET devices/switch/ports/statuses',
  'GET devices/lldpCdp',
  'GET wireless/ssids/statuses/byDevice',
  'GET networks/clients',
] as const;
export type MerakiApiCall = (typeof MERAKI_API)[number];

export const isMerakiApi = (lines: readonly string[]): boolean =>
  lines[0] === '{' && lines[1] === '  "merakiApi": {';

export const merakiApiOutputs = (lines: readonly string[]): ShowOutput[] =>
  stateOutputs(lines, MERAKI_API);

/** A device of the network. */
interface Place {
  /** As the app calls it: the one of its stack, or of the pair of firewalls. */
  name: string;
  /** What its state goes by: the first switch of its stack. */
  serial: string;
  own: string;
  type: string;
  ip?: string;
  /** Of a stack: which of its switches, from 1. */
  member?: number;
}

interface Network {
  doc: JsonDocument;
  state: Obj;
  id: string | undefined;
  /** By serial number and by MAC address. */
  places: Map<string, Place>;
  main: Place | undefined;
  /** Of the firewall, or of the whole network when it has none. */
  name: string | undefined;
  /** The networks of the firewall, by their VLAN. */
  vlans: Map<number, string>;
}

/** The answers are of one text: read once. */
const networks = new WeakMap<readonly string[], Network | null>();

function networkOf(lines: readonly string[]): Network | null {
  const before = networks.get(lines);
  if (before !== undefined) return before;
  const network = readNetwork(lines);
  networks.set(lines, network);
  return network;
}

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
  const devices = array(collections?.['devices']);
  const stacks = array(collections?.['switch/stacks']);
  const [spare] = array(collections?.['appliance/warmSpare']);
  const serialOf = (d: Obj) => text(d, 'serial') ?? mac(d, 'mac') ?? '';
  const appliances = devices.filter((d) => text(d, 'productType') === 'appliance');
  const primary = spare?.['enabled'] === true ? text(spare, 'primarySerial') : undefined;
  const first = appliances.find((d) => serialOf(d) === primary) ?? appliances[0];
  const places = new Map<string, Place>();
  for (const d of devices) {
    const own = serialOf(d);
    const type = text(d, 'productType') ?? '';
    const stack = stacks.find((s) => serials(s).includes(own));
    const position = stack
      ? serials(stack).filter((s) => devices.some((x) => serialOf(x) === s))
      : [];
    const head = type === 'appliance' ? first! : d;
    const address = mac(d, 'mac');
    const place: Place = {
      name: (stack && text(stack, 'name')) ?? text(head, 'name') ?? mac(head, 'mac') ?? own,
      serial: position[0] ?? serialOf(head),
      own,
      type,
      ...known({ ip: text(d, 'lanIp') }),
      ...(position.length > 0 ? { member: position.indexOf(own) + 1 } : {}),
    };
    places.set(own, place);
    if (address) places.set(address, place);
  }
  const vlans = new Map(
    array(collections?.['appliance/vlans']).flatMap((v): [number, string][] => {
      const id = number(v, 'id');
      return id === undefined ? [] : [[id, text(v, 'name') ?? `VLAN ${id}`]];
    }),
  );
  const main = first && places.get(serialOf(first));
  return {
    doc,
    state,
    id: text(array(collections?.['network'])[0], 'id'),
    places,
    main,
    name: main?.name ?? text(array(collections?.['network'])[0], 'name'),
    vlans,
  };
}

const serials = (stack: Obj): string[] =>
  Array.isArray(stack['serials']) ? stack['serials'].map(String) : [];

/** Reads one of the answers into the state. */
export function readMerakiApi(
  lines: readonly string[],
  out: ShowOutput,
  state: DeviceState,
): boolean {
  const network = networkOf(lines);
  const read = READERS[out.id as MerakiApiCall];
  if (!network || !read) return false;
  const at = (o: object): StateItem['src'] => {
    const where = network.doc.positions.get(o);
    return where
      ? [[network.doc.lineOf(where[0]), network.doc.lineOf(where[1] - 1)]]
      : [[out.from, out.to]];
  };
  for (const d of array(network.state[out.id!.slice(4)])) read(network, d, state, at);
  return true;
}

type Read = (
  network: Network,
  d: Obj,
  state: DeviceState,
  at: (o: object) => StateItem['src'],
) => void;

const READERS: Record<MerakiApiCall, Read> = {
  'GET devices/availabilities': device,
  'GET appliance/uplink/statuses': uplinks,
  'GET appliance/vpn/statuses': vpn,
  'GET devices/switch/ports/statuses': switchPort,
  'GET devices/lldpCdp': heard,
  'GET wireless/ssids/statuses/byDevice': radios,
  'GET networks/clients': client,
};

const placeOf = (network: Network, d: Obj, key = 'serial'): Place | undefined =>
  network.places.get(text(d, key) ?? '');

const portOf = (place: Place, port: string): string =>
  place.type === 'wireless'
    ? `wired${port}`
    : merakiInterfaceName(place.member ? `${place.member}/${port}` : port);

function device(network: Network, d: Obj, state: DeviceState, at: (o: object) => StateItem['src']) {
  const place = placeOf(network, d);
  if (!place) return;
  const src = at(d);
  state.hostname ??= network.name;
  const statusText = text(d, 'status') ?? '';
  // "alerting" works, with something to look at.
  const up = statusText === 'online' || statusText === 'alerting';
  if (place.type === 'appliance' && place.name === network.main?.name)
    state.serials.push(place.own);
  if (place.type === 'switch' && place.serial === place.own)
    state.managedSwitches.push({
      serial: place.serial,
      name: place.name,
      status: up ? 'up' : 'down',
      statusText,
      src,
    });
  if (place.type === 'wireless' && up)
    state.accessPoints.push({
      name: place.name,
      ip: place.ip ?? '',
      serial: place.serial,
      clients: array(network.state['networks/clients']).filter(
        (c) =>
          text(c, 'recentDeviceSerial') === place.serial && c['status'] === 'Online' && c['ssid'],
      ).length,
      channels: [],
      src,
    });
}

function uplinks(
  network: Network,
  d: Obj,
  state: DeviceState,
  at: (o: object) => StateItem['src'],
) {
  if (text(d, 'serial') !== network.main?.own) return;
  for (const u of array(d['uplinks'])) {
    const name = text(u, 'interface');
    const statusText = text(u, 'status') ?? '';
    // "ready" is the one that waits for the other to fail.
    const status = statusText === 'active' || statusText === 'ready' ? 'up' : 'down';
    if (name && /^wan/i.test(name))
      state.ports.push({ name: merakiInterfaceName(name), status, statusText, src: at(u) });
  }
}

function vpn(network: Network, d: Obj, state: DeviceState, at: (o: object) => StateItem['src']) {
  if (text(d, 'networkId') !== network.id) return;
  const add = (peer: Obj, name: string, remote?: string) => {
    const up = text(peer, 'reachability') === 'reachable';
    state.tunnels.push({
      name,
      instance: name,
      ...known({ remote }),
      selectorsTotal: 1,
      selectorsUp: up ? 1 : 0,
      ikeEstablished: up,
      src: at(peer),
    });
  };
  for (const p of array(d['merakiVpnPeers']))
    add(p, `AutoVPN ${text(p, 'networkName') ?? text(p, 'networkId')}`);
  for (const p of array(d['thirdPartyVpnPeers']))
    add(p, text(p, 'name') ?? '', text(p, 'publicIp'));
}

/** "1 Gbps", "2.5 Gbps", "100 Mbps": in megabits. */
function megabits(speed: string | undefined): string | undefined {
  const m = /^([\d.]+) ([GM])bps$/.exec(speed ?? '');
  return m ? String(Number(m[1]) * (m[2] === 'G' ? 1000 : 1)) : undefined;
}

function switchPort(
  network: Network,
  d: Obj,
  state: DeviceState,
  at: (o: object) => StateItem['src'],
) {
  const place = placeOf(network, d);
  const port = text(d, 'portId');
  if (!place || !port) return;
  const src = at(d);
  const name = portOf(place, port);
  const own = { switch: place.serial };
  const statusText = text(d, 'status') ?? '';
  const status = statusText === 'Connected' ? 'up' : d['enabled'] === false ? 'disabled' : 'down';
  const up = status === 'up';
  state.switchPorts.push({
    ...own,
    name,
    status,
    statusText,
    ...known({
      speed: up ? megabits(text(d, 'speed')) : undefined,
      duplex: up ? text(d, 'duplex') : undefined,
    }),
    src,
  });
  const poe = object(d['poe']);
  if (poe && typeof poe['isAllocated'] === 'boolean')
    state.switchPoe.push({ ...own, port: name, oper: poe['isAllocated'] ? 'on' : 'off', src });
  for (const n of neighbors(network, place, d, src))
    state.switchNeighbors.push({ ...own, ...n, local: name });
}

/** What a port hears: the devices of the network are known by their address. */
function neighbors(network: Network, place: Place, d: Obj, src: StateItem['src']) {
  return (['lldp', 'cdp'] as const).flatMap((protocol) => {
    const heard = object(d[protocol]);
    if (!heard) return [];
    const address = [text(object(d['cdp']), 'deviceId'), text(heard, 'chassisId')]
      .map((x) => (x ? normalizeMac(x) : null))
      .find((x) => x);
    const above = address ? network.places.get(address) : undefined;
    // "Meraki MS250-24P - SW-SRV-01": the name is the last part.
    const written = text(heard, 'systemName')?.replace(/^Meraki \S+(?: - | )/, '');
    const name = above?.name ?? (written || text(heard, 'deviceId') || text(heard, 'chassisId'));
    if (!name || (above && above.serial === place.serial)) return [];
    const raw = text(heard, 'portId');
    const port = raw && above ? portOf(above, raw.replace(/^port\s*/i, '')) : raw;
    const ip = text(heard, 'managementAddress') ?? text(heard, 'address');
    return [
      {
        protocol,
        device: name,
        ...known({
          port,
          ip: ip && isIpv4(ip) ? ip : undefined,
          platform: text(heard, 'platform'),
          description: text(heard, 'systemDescription'),
          capabilities: text(heard, 'capabilities') ?? text(heard, 'systemCapabilities'),
        }),
        src,
      },
    ];
  });
}

/** What the firewall hears: that of the access points is their uplink, read by the driver. */
function heard(network: Network, d: Obj, state: DeviceState, at: (o: object) => StateItem['src']) {
  const place = placeOf(network, d);
  if (!place || place.own !== network.main?.own) return;
  for (const [local, value] of Object.entries(object(d['ports']) ?? {})) {
    const port = object(value);
    if (!port) continue;
    for (const n of neighbors(network, place, port, at(port)))
      state.neighbors.push({ ...n, local: merakiInterfaceName(local) });
  }
}

function radios(_: Network, d: Obj, state: DeviceState) {
  const ap = state.accessPoints.find((a) => a.serial === text(d, 'serial'));
  if (!ap) return;
  const channels = array(d['basicServiceSets']).flatMap((b) => {
    const radio = object(b['radio']);
    const channel = number(radio, 'channel');
    return channel && radio?.['isBroadcasting'] !== false ? [channel] : [];
  });
  ap.channels = [...new Set(channels)].sort((a, b) => a - b).map(String);
}

function client(network: Network, d: Obj, state: DeviceState, at: (o: object) => StateItem['src']) {
  const address = mac(d, 'mac');
  // The list is of a day: those that are not there now are left out.
  if (!address || d['status'] !== 'Online') return;
  const src = at(d);
  const ip = text(d, 'ip');
  const vlan = number(d, 'vlan');
  if (ip && isIpv4(ip))
    state.arp.push({
      ip,
      mac: address,
      ...known({ interface: vlan === undefined ? undefined : network.vlans.get(vlan) }),
      src,
    });
  const place = placeOf(network, d, 'recentDeviceSerial');
  const ssid = text(d, 'ssid');
  if (ssid) {
    state.wifiClients.push({
      mac: address,
      ...known({
        ip,
        name: text(d, 'description'),
        system: text(d, 'os'),
        network: ssid,
        accessPoint: place?.name,
      }),
      src,
    });
    return;
  }
  const port = text(d, 'switchport');
  if (!place || !port || !/^\d/.test(port)) return;
  const entry: MacEntry = {
    mac: address,
    ...known({ vlan }),
    type: 'dynamic',
    port: portOf(place, port),
    src,
  };
  if (place.type === 'switch') state.switchMacs.push({ switch: place.serial, ...entry });
  else if (place.type === 'appliance') state.macs.push(entry);
}
