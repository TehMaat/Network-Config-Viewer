// Show commands of a Ubiquiti EdgeSwitch (#91). The prompt has the name in brackets, and tells
// them from those of an EdgeRouter. The examples come from the CLI reference of Ubiquiti. The
// interfaces of the VLANs keep their number, "4/1": only the configuration says of which VLAN.

import { edgeswitchModel, edgeswitchVersion } from '../detect/edgeswitch';
import { isEdgeswitchPrompt } from '../detect/show';
import { edgeswitchInterfaceName, normalizeMac } from '../model/names';
import { range, type ReadFn } from './readers';
import type { MacType, Neighbor, ShowCommandId, ShowOutput } from './types';

const at = (i: number) => [[i + 1, i + 1] as const];
const iface = edgeswitchInterfaceName;
const IP = String.raw`\d+\.\d+\.\d+\.\d+`;
const MAC = String.raw`[0-9a-f]{2}(?::[0-9a-f]{2}){5}`;

/** The values of a table with fixed columns, as the line of dashes under its header says. */
function columns(dashes: string): (line: string) => string[] {
  const starts = [...dashes.matchAll(/-+/g)].map((m) => m.index);
  return (line) => starts.map((s, n) => line.slice(s, starts[n + 1]).trim());
}

/** Finds the rows of a table: those after its line of dashes that begin with an interface. */
function* rows(lines: string[], a: number, b: number): Generator<[number, string[]]> {
  let cells: ((line: string) => string[]) | undefined;
  for (let i = a; i <= b; i++) {
    const line = lines[i]!;
    if (/^\s*-{3,}(?:\s+-{3,})+\s*$/.test(line)) cells = columns(line);
    else if (cells && /^\s*\d+\/\d+\b/.test(line)) yield [i, cells(line)];
  }
}

/** "System Name.................................... SW-01", in "show version" and "show sysinfo". */
const systemInfo: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = /^([A-Z][A-Za-z ]+?)\.{3,}\s*(\S.*?)\s*$/.exec(r.lines[i]!);
    if (!m) continue;
    const [, label, value] = m;
    const model = label === 'Machine Model' || label === 'System Description';
    if (label === 'System Name') r.state.hostname ??= value!;
    else if (model && edgeswitchModel(value!)) r.state.model ??= edgeswitchModel(value!)!;
    else if (label === 'Software Version')
      r.state.version ??= edgeswitchVersion(value!)?.version ?? value!;
    else if (label === 'System Up Time') r.state.uptime ??= value!;
    else if (label === 'Serial Number') {
      if (!r.state.serials.includes(value!)) r.state.serials.push(value!);
    } else continue;
    read = true;
  }
  return read;
};

/**
 *                                          Link    Physical    Physical    Media  ...
 * Port       Name                          State   Mode        Status      Type   ...
 * 0/16       UPLINK LOCAL                  Up      Auto        1000 Full   Unknown
 */
const interfaceStatus: ReadFn = (r) => {
  let read = false;
  for (const [i, c] of rows(r.lines, ...range(r))) {
    const [name, description, text, mode, speed, type] = c;
    if (!text || /^4\//.test(name!)) continue;
    const up = /^up$/i.test(text);
    const now = up ? /^(\d+G?)\s+(Full|Half)$/i.exec(speed ?? '') : null;
    r.state.ports.push({
      name: iface(name!),
      status: up ? 'connected' : /^disabled?$/i.test(mode ?? '') ? 'disabled' : 'notconnect',
      statusText: text,
      ...(now ? { speed: now[1]!, duplex: now[2]!.toLowerCase() } : {}),
      ...(type && type !== 'Unknown' ? { type } : {}),
      ...(description ? { description } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** "0/1        Enable     Up      UPLINK LOCAL". */
const interfaceDescription: ReadFn = (r) => {
  let read = false;
  for (const [i, c] of rows(r.lines, ...range(r))) {
    const [name, admin, link, description] = c;
    if (!link || /^4\//.test(name!)) continue;
    r.state.ports.push({
      name: iface(name!),
      status: /^disable/i.test(admin!)
        ? 'disabled'
        : /^up$/i.test(link)
          ? 'connected'
          : 'notconnect',
      statusText: link,
      ...(description ? { description } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** "100     voice                            Static". */
const vlans: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = /^\s*(\d{1,4})\s+(\S.*?)\s{2,}(Default|Static|Dynamic.*|AUTO.*)\s*$/i.exec(
      r.lines[i]!,
    );
    if (!m) continue;
    r.state.vlans.push({ id: Number(m[1]), name: m[2]!, ports: [], src: at(i) });
    read = true;
  }
  return read;
};

/** "10       00:00:5E:00:53:01  0/5                   5        Learned". */
const macTable: ReadFn = (r) => {
  const [a, b] = range(r);
  const row = new RegExp(
    String.raw`^\s*(\d+)\s+(${MAC})\s+(\d+(?:\/\d+)+|lag\s*\d+|vlan\s*\d+|\S+)\s+(\d+)\s+(\S.*?)\s*$`,
    'i',
  );
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = row.exec(r.lines[i]!);
    if (!m) continue;
    const type: MacType = /learned/i.test(m[5]!)
      ? 'dynamic'
      : /^static$/i.test(m[5]!)
        ? 'static'
        : 'other';
    r.state.macs.push({
      mac: normalizeMac(m[2]!)!,
      vlan: Number(m[1]),
      type,
      port: iface(m[3]!),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** "192.0.2.10       00:00:5E:00:53:01  4/1         Dynamic   0h 2m 10s", also without the age. */
const arpTable: ReadFn = (r) => {
  const [a, b] = range(r);
  const row = new RegExp(
    String.raw`^\s*(${IP})\s+(${MAC})\s+(\d+\/\d+|(?:lag|vlan)\s*\d+|\S+)(?:\s+[A-Za-z]+(?:\s+(\S.*?))?)?\s*$`,
    'i',
  );
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = row.exec(r.lines[i]!);
    if (!m) continue;
    r.state.arp.push({
      ip: m[1]!,
      mac: normalizeMac(m[2]!)!,
      interface: /^management$/i.test(m[3]!) ? 'network' : iface(m[3]!),
      ...(m[4] && !/^n\/a$/i.test(m[4]) ? { age: m[4] } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** The name without its domain; a switch that says no name has its MAC address. */
const deviceName = (name: string) => name.replace(/\.[a-z].*$/i, '');

/** The summary, a row for every neighbour, and the detail, "Local Interface: 0/7" and its fields. */
const lldpNeighbors: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (const [i, c] of rows(r.lines, a, b)) {
    const [local, , chassis, port, name] = c;
    if (!chassis) continue;
    r.state.neighbors.push({
      protocol: 'lldp',
      local: iface(local!),
      device: name ? deviceName(name) : chassis,
      ...(port ? { port } : {}),
      src: at(i),
    });
    read = true;
  }
  let local = '';
  let start = -1;
  let fields = new Map<string, string>();
  const flush = (end: number) => {
    const get = (key: string) => fields.get(key) || undefined;
    const name = get('system name');
    const device = name ? deviceName(name) : get('chassis id');
    if (start >= 0 && local && device) {
      const port = get('port id');
      const ip = get('address');
      const description = get('system description');
      const capabilities = get('system capabilities enabled');
      const n: Neighbor = {
        protocol: 'lldp',
        local,
        device,
        ...(port ? { port } : {}),
        ...(ip && new RegExp(`^${IP}$`).test(ip) ? { ip } : {}),
        ...(description ? { description } : {}),
        ...(capabilities ? { capabilities } : {}),
        src: [[start + 1, end]],
      };
      r.state.neighbors.push(n);
      read = true;
    }
    start = -1;
    fields = new Map();
  };
  for (let i = a; i <= b; i++) {
    const text = r.lines[i]!.trim();
    const own = /^Local Interface: (\S+(?: \d+)?)$/.exec(text);
    const field = /^([A-Z][A-Za-z ]*?):\s*(.*)$/.exec(text);
    if (own) {
      flush(i);
      local = iface(own[1]!);
      start = i;
    } else if (start < 0 || !field) continue;
    else {
      const key = field[1]!.toLowerCase();
      // Another neighbour of the same port.
      if (key === 'remote identifier' && fields.has(key)) {
        flush(i);
        start = i;
      }
      if (!fields.has(key)) fields.set(key, field[2]!);
    }
  }
  flush(b + 1);
  return read;
};

/** "Local Interface....... 3/1" with its fields, then its ports: "0/1    actor/long    Auto   True". */
const portChannels: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let current: (typeof r.state.etherchannels)[number] | undefined;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const field = /^([A-Z][A-Za-z ]+?)\.{3,}\s*(\S.*?)\s*$/.exec(line);
    const member = /^\s*(0\/\d+)\s+\S.*?\s(True|False)\s*$/.exec(line);
    if (field?.[1] === 'Local Interface') {
      const name = iface(field[2]!);
      const group = Number(/\d+$/.exec(name)?.[0] ?? 0);
      current = { group, name, flags: '', members: [], src: at(i) };
      r.state.etherchannels.push(current);
      read = true;
    } else if (!current) continue;
    else if (field?.[1] === 'Link State') current.flags = /^up$/i.test(field[2]!) ? 'U' : 'D';
    else if (field?.[1] === 'Type')
      current.protocol = /^dynamic$/i.test(field[2]!) ? 'LACP' : 'static';
    else if (member)
      current.members.push({ name: member[1]!, flags: member[2] === 'True' ? 'P' : 'D' });
    else continue;
    current.src = [[current.src[0]![0], i + 1]];
  }
  return read;
};

/** "0/5       Good           Class3         4.20      53.10      79.00             41". */
const poeStatus: ReadFn = (r) => {
  let read = false;
  for (const [i, c] of rows(r.lines, ...range(r))) {
    const [name, detection, cls, watts] = c;
    if (!detection || !/^\d+(?:\.\d+)?$/.test(watts ?? '')) continue;
    const digit = /(\d)$/.exec(cls ?? '')?.[1];
    r.state.poe.push({
      port: iface(name!),
      oper: /^(?:good|on)$/i.test(detection) ? 'on' : detection.toLowerCase(),
      watts: Number(watts),
      ...(digit ? { class: digit } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** "S 10.3.2.0/24 [1/0] via 1.1.1.2,   0/11", "C 1.1.1.0/24 [0/1] directly connected,   0/11". */
const routes: ReadFn = (r) => {
  const [a, b] = range(r);
  const row = new RegExp(
    String.raw`^\s*([A-Z][A-Z0-9 ]{0,3}?)\s+(${IP}\/\d+)\s+\[(\d+)\/(\d+)\]\s+(?:directly connected|via (${IP}))(?:,\s*[\dhms:]+)?,\s*(\S+(?: \d+)?)(?:\s+T)?\s*$`,
  );
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = row.exec(r.lines[i]!);
    if (!m) continue;
    r.state.routes.push({
      code: m[1]!,
      prefix: m[2]!,
      distance: Number(m[3]),
      metric: Number(m[4]),
      ...(m[5] ? { gateway: m[5] } : {}),
      interface: iface(m[6]!),
      selected: true,
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** The commands only an EdgeSwitch has. */
const OWN: Partial<Record<ShowCommandId, ReadFn>> = {
  'show sysinfo': systemInfo,
  'show interfaces description': interfaceDescription,
  'show mac-addr-table': macTable,
  'show lldp remote-device': lldpNeighbors,
  'show port-channel': portChannels,
  'show poe status': poeStatus,
};

/** The commands others have too, with the line that tells their format without a prompt. */
const SHAPES: Partial<Record<ShowCommandId, [RegExp, ReadFn]>> = {
  'show version': [/^System Description\.+ .*EdgeSwitch/, systemInfo],
  'show interfaces status': [/^Port\s+Name\s+State\s+Mode\s+Status\s+Type/, interfaceStatus],
  'show vlan': [/^VLAN ID\s+VLAN Name\s+VLAN Type/, vlans],
  'show vlan brief': [/^VLAN ID\s+VLAN Name\s+VLAN Type/, vlans],
  // "sh mac-addr" is also the beginning of the command of the others.
  'show mac address-table': [/^VLAN ID\s+MAC Address\s+Interface\s+IfIndex/, macTable],
  'show arp': [/^Age Time \(seconds\)\.+/, arpTable],
  'show ip route': [/^Route Codes: C - Connected, S - Static/, routes],
};

/** The reader of an output of an EdgeSwitch, or undefined when it is of another system. */
export function edgeswitchReader(lines: string[], out: ShowOutput): ReadFn | undefined {
  if (!out.id) return undefined;
  const own = OWN[out.id];
  if (own) return own;
  const shape = SHAPES[out.id];
  if (!shape) return undefined;
  if (out.typed) return isEdgeswitchPrompt(lines[out.line - 1]) ? shape[1] : undefined;
  for (let i = out.from - 1; i < Math.min(out.to, out.from + 12); i++)
    if (shape[0].test(lines[i] ?? '')) return shape[1];
  return undefined;
}
