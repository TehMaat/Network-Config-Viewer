// The state of an Omada network read with the Open API of its controller (#116): the WAN of the
// gateway, the ports of the switches with their PoE and neighbours, the access points and the
// clients. It is in "state" of the text the app makes from the answers (input/omada-api.ts).

import { JsonError, parseJson, type JsonDocument } from '../drivers/json';
import { isIpv4 } from '../model/ip';
import { omadaInterfaceName } from '../model/names';
import { array, known, mac, number, object, text, type Obj } from './json';
import type { DeviceState, MacEntry, ShowOutput, StateItem } from './types';

export const OMADA_API = [
  'GET devices',
  'GET switches/ports/overview',
  'GET gateways/wan-status',
  'GET lldp-neighbors',
  'GET aps/radios',
  'GET clients',
] as const;
export type OmadaApiCall = (typeof OMADA_API)[number];

export const isOmadaApi = (lines: readonly string[]): boolean =>
  lines[0] === '{' && lines[1] === '  "omadaApi": {';

/** The answers with the state, where they are in the text; those with nothing are left out. */
export function omadaApiOutputs(lines: readonly string[]): ShowOutput[] {
  const state = lines.lastIndexOf('  "state": {');
  if (state < 0) return [];
  return OMADA_API.flatMap((command) => {
    const start = lines.indexOf(`    ${JSON.stringify(command.slice(4))}: [`, state);
    if (start < 0) return [];
    let end = start + 1;
    while (end < lines.length && !/^ {4}\]/.test(lines[end]!)) end++;
    return [
      {
        command,
        id: command,
        typed: false,
        line: start + 1,
        from: start + 1,
        to: end + 1,
        read: false,
      },
    ];
  });
}

/** A device of the controller. */
interface Place {
  name: string;
  /** Of a switch: what its state goes by, the one of its stack when it is in one. */
  serial: string;
  type: string;
  /** Of a gateway: what the names of its ports end with, as the driver writes them. */
  suffix: string;
}

interface Network {
  doc: JsonDocument;
  state: Obj;
  /** By MAC address, and a stack by its ID. */
  places: Map<string, Place>;
  main: Place | undefined;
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
  const sites = array(collections?.['sites']);
  const devices = array(collections?.['devices']);
  const stacks = array(collections?.['stacks']);
  const places = new Map<string, Place>();
  let main: Place | undefined;
  for (const site of sites) {
    const suffix = site === sites[0] ? '' : ` (${text(site, 'name') ?? ''})`;
    for (const d of devices) {
      if (d['siteId'] !== site['siteId']) continue;
      const address = mac(d, 'mac');
      if (!address) continue;
      const place: Place = {
        name: text(d, 'name') ?? address,
        serial: text(d, 'sn') ?? address,
        type: text(d, 'type') ?? '',
        suffix,
      };
      places.set(address, place);
      if (place.type === 'gateway') main ??= place;
    }
  }
  for (const stack of stacks) {
    const members = array(stack['member']).flatMap((m) => mac(m, 'mac') ?? []);
    const master = places.get(mac(stack, 'masterMac') ?? members[0] ?? '');
    const id = text(stack, 'id');
    if (!master || !id) continue;
    const place = { ...master, name: text(stack, 'name') ?? master.name };
    places.set(id, place);
    for (const m of members) places.set(m, place);
  }
  return { doc, state, places, main };
}

/** Reads one of the answers into the state. */
export function readOmadaApi(
  lines: readonly string[],
  out: ShowOutput,
  state: DeviceState,
): boolean {
  const network = networkOf(lines);
  const read = READERS[out.id as OmadaApiCall];
  if (!network || !read) return false;
  const at = (o: object): StateItem['src'] => {
    const where = network.doc.positions.get(o);
    return where
      ? [[network.doc.lineOf(where[0]), network.doc.lineOf(where[1] - 1)]]
      : [[out.from, out.to]];
  };
  for (const d of array(network.state[out.id!.slice(4)])) read(network, d, state, at(d));
  return true;
}

type Read = (network: Network, d: Obj, state: DeviceState, src: StateItem['src']) => void;

const READERS: Record<OmadaApiCall, Read> = {
  'GET devices': device,
  'GET switches/ports/overview': switchPort,
  'GET gateways/wan-status': gatewayPort,
  'GET lldp-neighbors': neighbor,
  'GET aps/radios': radios,
  'GET clients': client,
};

const placeOf = (network: Network, d: Obj, key = 'switchMac'): Place | undefined =>
  network.places.get(text(d, 'stackId') ?? '') ?? network.places.get(mac(d, key) ?? '');

/** The name of a port of a switch: "1/0/5", an object with its numbers, or the number alone. */
function portName(d: Obj): string | undefined {
  const at = object(d['standardPort']);
  const written = text(d, 'standardPort');
  if (at)
    return omadaInterfaceName(
      `${number(at, 'unit') ?? 1}/${number(at, 'slot') ?? 0}/${number(at, 'port') ?? 0}`,
    );
  const port = written ?? text(d, 'port') ?? text(d, 'portId');
  return port && omadaInterfaceName(port);
}

const DUPLEX: Record<number, string> = { 1: 'half', 2: 'full' };
const WAN_SPEED: Record<number, string> = { 1: '10', 2: '100', 3: '1000', 4: '2500', 5: '10000' };
/** 4 is 10G for one page of the specification and 2.5G for another: not said. */
const PORT_SPEED: Record<number, string> = { 1: '10', 2: '100', 3: '1000', 5: '10000' };

function device(network: Network, d: Obj, state: DeviceState, src: StateItem['src']) {
  const place = network.places.get(mac(d, 'mac') ?? '');
  if (!place) return;
  const up = number(d, 'status') === 1;
  if (place === network.main) state.serials.push(place.serial);
  if (place.type === 'switch' && !state.managedSwitches.some((s) => s.serial === place.serial)) {
    state.managedSwitches.push({
      serial: place.serial,
      name: place.name,
      status: up ? 'up' : 'down',
      statusText: up ? 'Connected' : 'Not connected',
      src,
    });
  }
  if (place.type === 'ap' && up) {
    state.accessPoints.push({
      name: place.name,
      ip: text(d, 'ip') ?? '',
      serial: place.serial,
      ...known({ clients: number(d, 'clientNum') }),
      channels: [],
      src,
    });
  }
}

function switchPort(network: Network, d: Obj, state: DeviceState, src: StateItem['src']) {
  const place = placeOf(network, d);
  const name = portName(d);
  const now = object(d['portStatus']);
  if (!place || !name || !now) return;
  const up = number(now, 'linkStatus') === 1;
  const status = up ? 'up' : 'down';
  const own = { switch: place.serial };
  const speed = up ? PORT_SPEED[number(now, 'linkSpeed') ?? 0] : undefined;
  const duplex = up ? DUPLEX[number(now, 'duplex') ?? 0] : undefined;
  state.switchPorts.push({
    ...own,
    name,
    status,
    statusText: status,
    ...known({ speed, duplex }),
    src,
  });
  if (typeof now['poe'] === 'boolean') {
    const watts = now['poe'] ? number(now, 'poePower') : undefined;
    state.switchPoe.push({
      ...own,
      port: name,
      oper: now['poe'] ? 'on' : 'off',
      ...known({ watts }),
      src,
    });
  }
}

function gatewayPort(network: Network, d: Obj, state: DeviceState, src: StateItem['src']) {
  const place = placeOf(network, d, 'gatewayMac');
  const port = text(d, 'name');
  if (!place || !port) return;
  const up = number(d, 'status') === 1;
  const status = up ? 'up' : 'down';
  const speed = up ? WAN_SPEED[number(d, 'speed') ?? 0] : undefined;
  const duplex = up ? DUPLEX[number(d, 'duplex') ?? 0] : undefined;
  const name = `${port}${place.suffix}`;
  state.ports.push({ name, status, statusText: status, ...known({ speed, duplex }), src });
}

function neighbor(network: Network, d: Obj, state: DeviceState, src: StateItem['src']) {
  const place = placeOf(network, d);
  const local = portName(d);
  // The controller knows its own devices by their address.
  const above = network.places.get(mac(d, 'deviceId') ?? '');
  const name = above?.name ?? text(d, 'systemName') ?? text(d, 'deviceId');
  if (!place || !local || !name || above === place) return;
  const port = text(d, 'neighborPortId');
  state.switchNeighbors.push({
    switch: place.serial,
    protocol: 'lldp',
    local,
    device: name,
    ...known({ port }),
    src,
  });
}

function radios(network: Network, d: Obj, state: DeviceState) {
  const place = network.places.get(mac(d, 'apMac') ?? '');
  const ap = place && state.accessPoints.find((a) => a.serial === place.serial);
  if (!ap) return;
  // "44 / 5220MHz"
  ap.channels = ['wp2g', 'wp5g', 'wp5g2', 'wp6g'].flatMap(
    (band) => text(object(d[band]), 'actualChannel')?.split('/')[0]!.trim() || [],
  );
}

function client(network: Network, d: Obj, state: DeviceState, src: StateItem['src']) {
  const address = mac(d, 'mac');
  if (!address || d['active'] === false) return;
  const ip = text(d, 'ip');
  const vlan = number(d, 'vid');
  if (ip && isIpv4(ip)) {
    state.arp.push({ ip, mac: address, ...known({ interface: text(d, 'networkName') }), src });
  }
  if (d['wireless'] === true) {
    const signal = number(d, 'rssi');
    state.wifiClients.push({
      mac: address,
      ...known({
        ip,
        name: text(d, 'name') ?? text(d, 'hostName'),
        network: text(d, 'ssid'),
        accessPoint: network.places.get(mac(d, 'apMac') ?? '')?.name,
        channel: text(d, 'channel'),
        signal: signal === undefined ? undefined : `${signal} dBm`,
      }),
      src,
    });
    return;
  }
  const place = placeOf(network, d);
  const lag = number(d, 'lagId');
  const port = lag !== undefined ? `LAG ${lag}` : portName(d);
  if (!place || !port) return;
  const entry: MacEntry = { mac: address, ...known({ vlan }), type: 'dynamic', port, src };
  state.switchMacs.push({ switch: place.serial, ...entry });
}
