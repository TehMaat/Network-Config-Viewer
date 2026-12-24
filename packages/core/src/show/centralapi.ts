// The state of the access points of a site of Aruba Central (#120): which ones are on, and the clients
// on them. It is in "state" of the text the app makes from the answers (input/central-api.ts).

import { JsonError, parseJson, type JsonDocument } from '../drivers/json';
import { array, known, mac, number, object, stateOutputs, text, type Obj } from './json';
import type { DeviceState, ShowOutput, StateItem } from './types';

/** The topology is of the configuration: it has the cable of each access point (drivers/central.ts). */
export const CENTRAL_API = ['GET site/aps', 'GET site/clients'] as const;
export type CentralApiCall = (typeof CENTRAL_API)[number];

export const isCentralApi = (lines: readonly string[]): boolean =>
  lines[0] === '{' && lines[1] === '  "centralApi": {';

export const centralApiOutputs = (lines: readonly string[]): ShowOutput[] =>
  stateOutputs(lines, CENTRAL_API);

/** The answers are of one text: read once. */
const documents = new WeakMap<readonly string[], JsonDocument | null>();

function documentOf(lines: readonly string[]): JsonDocument | null {
  const before = documents.get(lines);
  if (before !== undefined) return before;
  let doc: JsonDocument | null = null;
  try {
    doc = parseJson(lines.join('\n'));
  } catch (e) {
    if (!(e instanceof JsonError)) throw e;
  }
  documents.set(lines, doc);
  return doc;
}

/** Reads one of the answers into the state. */
export function readCentralApi(
  lines: readonly string[],
  out: ShowOutput,
  state: DeviceState,
): boolean {
  const doc = documentOf(lines);
  const root = object(object(doc?.value)?.['state']);
  if (!doc || !root) return false;
  const at = (o: Obj): StateItem['src'] => {
    const where = doc.positions.get(o);
    return where ? [[doc.lineOf(where[0]), doc.lineOf(where[1] - 1)]] : [[out.from, out.to]];
  };
  for (const d of array(root[out.id!.slice(4)])) {
    if (out.id === 'GET site/aps') accessPoint(d, state, at(d));
    else client(d, state, at(d));
  }
  return true;
}

function accessPoint(d: Obj, state: DeviceState, src: StateItem['src']) {
  const name = text(d, 'deviceName') ?? mac(d, 'macAddress') ?? text(d, 'serialNumber');
  if (!name || text(d, 'status')?.toUpperCase() !== 'ONLINE') return;
  state.accessPoints.push({
    name,
    ip: text(d, 'ipv4') ?? '',
    ...known({
      serial: text(d, 'serialNumber'),
      model: text(d, 'model'),
      clients: number(d, 'clientCount'),
    }),
    channels: [],
    src,
  });
}

function client(d: Obj, state: DeviceState, src: StateItem['src']) {
  const address = mac(d, 'macAddress');
  const status = text(d, 'status') ?? 'Connected';
  // Those on a cable are in the MAC table of their switch.
  if (!address || status !== 'Connected' || text(d, 'clientConnectionType') === 'Wired') return;
  state.wifiClients.push({
    mac: address,
    ...known({
      ip: text(d, 'ipv4'),
      name: text(d, 'hostName') ?? text(d, 'clientName'),
      system: text(d, 'clientOperatingSystem'),
      network: text(d, 'wlanName'),
      accessPoint: text(d, 'apName') ?? text(d, 'connectedTo'),
      channel: text(d, 'wirelessChannel'),
      role: text(d, 'apRole') ?? text(d, 'role'),
    }),
    src,
  });
}
