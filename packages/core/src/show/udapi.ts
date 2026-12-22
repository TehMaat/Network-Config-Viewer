// The state of a UniFi gateway (#61): the file of ubios-udapi-server, the configuration the
// gateway runs, as the Network application sent it. It is taken with SSH from
// /data/udapi-config/ubios-udapi-server/ubios-udapi-server.state and read as the state of the
// gateway: its ports, its addresses and its routes, to compare with the backup of the
// application. The names of the fields come from public sources and are to be checked.

import { JsonError, parseJson, type JsonValue } from '../drivers/json';
import { formatPrefix, isIpv4, networkOf, parsePrefix } from '../model/ip';
import type { DeviceState, PortStatus } from './types';

type Obj = { [key: string]: JsonValue };

const object = (v: JsonValue | undefined): Obj | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
const array = (v: JsonValue | undefined): Obj[] =>
  Array.isArray(v) ? v.flatMap((x) => (object(x) ? [x as Obj] : [])) : [];
const str = (o: Obj | null | undefined, ...keys: string[]): string | undefined => {
  for (const k of keys) {
    const v = o?.[k];
    if (typeof v === 'string' && v !== '') return v;
  }
  return undefined;
};

/** Whether the lines from..to are the JSON of the state of ubios-udapi-server. */
export function looksLikeUdapiState(
  lines: readonly string[],
  from = 0,
  to = lines.length,
): boolean {
  if ((lines[from] ?? '').trim() !== '{') return false;
  let interfaces = false;
  let identification = false;
  for (let i = from + 1; i < Math.min(to, from + 400); i++) {
    const line = lines[i]!;
    if (/^ {2}"interfaces": \[/.test(line)) interfaces = true;
    if (/^\s+"identification": \{/.test(line)) identification = true;
    if (interfaces && identification) return true;
  }
  return false;
}

/** The hostname written in the state, for the detection. */
export function udapiHostname(lines: readonly string[]): { name: string; index: number } | null {
  let inSystem = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^ {2}"system": \{/.test(line)) inSystem = true;
    else if (/^ {2}\S/.test(line)) inSystem = false;
    const m = inSystem ? /^ {4}"host[Nn]ame": "((?:[^"\\]|\\.)+)"/.exec(line) : null;
    if (m) return { name: JSON.parse(`"${m[1]}"`) as string, index: i };
  }
  return null;
}

/** Reads the state of ubios-udapi-server in lines from..to (0-based, to excluded). */
export function readUdapiState(
  lines: readonly string[],
  from: number,
  to: number,
  state: DeviceState,
): boolean {
  const text = lines.slice(from, to).join('\n');
  let doc;
  try {
    doc = parseJson(text);
  } catch (e) {
    if (e instanceof JsonError) return false;
    throw e;
  }
  const root = object(doc.value);
  if (!root) return false;
  const at = (o: object): [number, number] => {
    const pos = doc.positions.get(o);
    const line = pos ? doc.lineOf(pos[0]) + from : from + 1;
    return [line, line];
  };
  const system = object(root['system']);
  const hostname = str(system, 'hostname', 'hostName');
  if (hostname) state.hostname = hostname;
  const version = str(system, 'version', 'firmwareVersion');
  if (version) state.version = version;

  for (const iface of array(root['interfaces'])) {
    const id = str(object(iface['identification']), 'id');
    if (!id) continue;
    const type = str(object(iface['identification']), 'type');
    const status = object(iface['status']);
    const enabled = status?.['enabled'] !== false;
    // The ports: eth0 is "Port 1", as the application numbers them.
    const eth = type === 'ethernet' ? /^eth(\d+)$/.exec(id) : null;
    if (eth) {
      const plugged = status?.['plugged'];
      const s: PortStatus = !enabled ? 'disabled' : plugged === false ? 'down' : 'up';
      const speed = status?.['speed'];
      state.ports.push({
        name: `Port ${Number(eth[1]) + 1}`,
        status: s,
        statusText: `${id} ${s}`,
        ...(typeof speed === 'number' ? { speed: String(speed) } : {}),
        src: [at(iface)],
      });
    }
    if (!enabled) continue;
    // Its addresses: the networks it is connected to.
    for (const address of array(iface['addresses'])) {
      const cidr = str(address, 'cidr');
      const p = cidr ? parsePrefix(cidr) : null;
      if (!p || !isIpv4(p.ip)) continue;
      state.routes.push({
        code: 'C',
        prefix: formatPrefix(networkOf(p)),
        interface: id,
        selected: true,
        src: [at(address)],
      });
    }
  }
  const routes = [...array(root['routes']), ...array(root['staticRoutes'])];
  for (const route of routes) {
    const destination = str(route, 'destination', 'network', 'cidr');
    const p = destination ? parsePrefix(destination) : null;
    if (!p) continue;
    const gateway = str(route, 'nextHop', 'gateway', 'next-hop');
    const blackhole = str(route, 'type') === 'blackhole';
    const distance = route['distance'];
    state.routes.push({
      code: 'S',
      prefix: formatPrefix(networkOf(p)),
      ...(gateway && isIpv4(gateway) ? { gateway } : {}),
      ...(blackhole ? { interface: 'blackhole' } : {}),
      ...(str(route, 'interface') ? { interface: str(route, 'interface')! } : {}),
      ...(typeof distance === 'number' ? { distance } : {}),
      selected: true,
      src: [at(route)],
    });
  }
  return true;
}
