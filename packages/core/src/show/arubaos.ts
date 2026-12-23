// Show commands of ArubaOS-Switch, formerly HP ProCurve (#81). Its prompt is the one of Cisco
// and many commands have the same words with another format, so the format is told by the header
// of the output. The rows are read from their words, never from a position.

import { isIpv4 } from '../model/ip';
import { arubaosInterfaceName, normalizeMac } from '../model/names';
import { range, unit, type ReadFn } from './readers';
import type { DeviceState, Neighbor, RouteState, ShowCommandId, ShowOutput } from './types';

const at = (i: number) => [[i + 1, i + 1] as const];
const iface = arubaosInterfaceName;

/** A port, alone or with its trunk: "5", "A1", "2/5", "Trk1", "47-Trk1". */
const PORT = String.raw`(?:(?:\d+\/)?[A-Z]?\d+(?:-(?:Trk|Dyn)\d+)?|(?:Trk|Dyn)\d+)`;
/** "1000FDx", "10GigFD", "2500FDx". */
const speedOf = (mode: string) => {
  const m = /^(\d+)(Gig)?(FD|HD)x?$/i.exec(mode);
  if (!m) return {};
  return { speed: m[2] ? `${m[1]}G` : m[1]!, duplex: /^F/i.test(m[3]!) ? 'full' : 'half' };
};

const aosVersion: ReadFn = (r) => {
  const [a, b] = range(r);
  for (let i = a; i <= b; i++) {
    const m = /^\s+([A-Z]{1,2}\.\d\d\.\d\d\S*)\s*$/.exec(r.lines[i]!);
    if (!m) continue;
    r.state.version ??= m[1]!;
    return true;
  }
  return false;
};

/** Two columns of "Label : value" on a line. */
const aosSystem: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const field = (label: string) =>
      new RegExp(String.raw`${label}\s*:\s+(\S.*?)(?:\s{2,}|\s*$)`).exec(line)?.[1];
    const name = field('System Name');
    const version = field('Software revision');
    const serial = field('Serial Number');
    const uptime = field('Up Time');
    if (name) r.state.hostname ??= name;
    if (version) r.state.version ??= version;
    if (serial && !r.state.serials.includes(serial)) r.state.serials.push(serial);
    if (uptime) r.state.uptime ??= uptime;
    read ||= !!(name ?? version ?? serial ?? uptime);
  }
  return read;
};

/**
 *   Port    Type    | Alert     Enabled Status Mode       Mode Ctrl  Limit
 *   1       100/1000T | No        Yes     Up     1000FDx    MDIX off   0
 */
const aosBrief: ReadFn = (r) => {
  const [a, b] = range(r);
  const row = new RegExp(
    String.raw`^\s*(${PORT})\*?\s+(\S*)\s*\|\s+(Yes|No)\s+(Yes|No)\s+(Up|Down)\s*(\S*)`,
    'i',
  );
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = row.exec(r.lines[i]!);
    if (!m) continue;
    const up = /^up$/i.test(m[5]!);
    r.state.ports.push({
      name: iface(m[1]!),
      status: up ? 'connected' : /^no$/i.test(m[4]!) ? 'disabled' : 'notconnect',
      statusText: up ? 'up' : 'down',
      // The mode of a port that is down is only the one it would have.
      ...(up ? speedOf(m[6]!) : {}),
      ...(m[2] ? { type: m[2] } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/**
 *   Port    Name       Status Config-mode   Speed    Type       Tagged Untagged
 *   1       PC-01      Up     Auto          1000FDx  100/1000T  No     10
 */
const aosStatus: ReadFn = (r) => {
  const [a, b] = range(r);
  const row = new RegExp(String.raw`^\s*(${PORT})\s+(.*?)\s*\b(Up|Down)\s+(\S.*?)\s*$`);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = row.exec(r.lines[i]!);
    if (!m) continue;
    const words = m[4]!.split(/\s+/);
    if (words.length < 2) continue;
    const untagged = words.at(-1)!;
    const tagged = words.at(-2)!;
    const up = m[3] === 'Up';
    // The speed is missing on a port without a link, and the type on one without a transceiver.
    const [, ...rest] = words.slice(0, -2);
    const speed = up ? rest.shift() : undefined;
    const type = rest[0];
    r.state.ports.push({
      name: iface(m[1]!),
      status: up ? 'connected' : 'notconnect',
      statusText: up ? 'up' : 'down',
      vlan: tagged === 'No' ? untagged : 'trunk',
      ...(speed ? speedOf(speed) : {}),
      ...(type ? { type } : {}),
      ...(m[2] ? { description: m[2] } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

const channel = (state: DeviceState, name: string, i: number) => {
  let c = state.etherchannels.find((e) => e.name === name);
  if (!c) {
    c = { group: Number(/\d+$/.exec(name)?.[0]), name, flags: '', members: [], src: at(i) };
    state.etherchannels.push(c);
  } else c.src = [[c.src[0]![0], i + 1]];
  return c;
};

/** "  47   | SW-CORE           100/1000T | Trk1  LACP": the members, without their state. */
const aosTrunks: ReadFn = (r) => {
  const [a, b] = range(r);
  const row = new RegExp(String.raw`^\s*(${PORT})\s+\|.*\|\s+((?:Trk|Dyn)\d+)\s+(\S+)`, 'i');
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = row.exec(r.lines[i]!);
    if (!m) continue;
    const c = channel(r.state, iface(m[2]!), i);
    c.protocol ??= m[3]!;
    const name = iface(m[1]!);
    if (!c.members.some((x) => x.name === name)) c.members.push({ name, flags: '' });
    read = true;
  }
  return read;
};

/** "   47     Active    Trk1      Up        Yes       Success   0       562". */
const aosLacp: ReadFn = (r) => {
  const [a, b] = range(r);
  const row = new RegExp(
    String.raw`^\s*(${PORT})\s+(Active|Passive)\s+((?:Trk|Dyn)\d+)\s+(Up|Down|Blocked)\s+(Yes|No)\s+(\S+)`,
    'i',
  );
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = row.exec(r.lines[i]!);
    if (!m) continue;
    const c = channel(r.state, iface(m[3]!), i);
    c.protocol = 'LACP';
    const name = iface(m[1]!);
    // Up without a partner that speaks LACP is not a LAG for the other side.
    const flags = /^up$/i.test(m[4]!) && /^success$/i.test(m[6]!) ? 'up' : m[4]!.toLowerCase();
    const own = c.members.find((x) => x.name === name);
    if (own) own.flags = flags;
    else c.members.push({ name, flags });
    if (flags === 'up') c.flags = 'up';
    else c.flags ||= 'down';
    read = true;
  }
  return read;
};

/** "  10      UFFICI                           | Port-based No    No". */
const aosVlans: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = /^\s*(\d+)\s+(\S.*?)\s*(?:\|\s*|\s{2,})(Port-based|Dynamic|Protocol)\b/i.exec(
      r.lines[i]!,
    );
    if (!m) continue;
    r.state.vlans.push({
      id: Number(m[1]),
      name: m[2]!,
      status: m[3]!,
      ports: [],
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** "  00005e-005321 5                               10"; older releases have no VLAN. */
const aosMac: ReadFn = (r) => {
  const [a, b] = range(r);
  const row = new RegExp(
    String.raw`^\s*([0-9a-f]{6}-[0-9a-f]{6})\s+(${PORT})(?:\s+(\d+))?\s*$`,
    'i',
  );
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = row.exec(r.lines[i]!);
    if (!m) continue;
    r.state.macs.push({
      mac: normalizeMac(m[1]!)!,
      ...(m[3] ? { vlan: Number(m[3]) } : {}),
      type: 'dynamic',
      // The MAC addresses of a trunk are on the trunk, "47-Trk1" is how its member is written.
      port: iface(/-((?:Trk|Dyn)\d+)$/i.exec(m[2]!)?.[1] ?? m[2]!),
      src: at(i),
    });
    read = true;
  }
  return read;
};

const aosArp: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = /^\s*(\S+)\s+([0-9a-f]{6}-[0-9a-f]{6})\s+(\w+)(?:\s+(\S+))?/i.exec(r.lines[i]!);
    if (!m || !isIpv4(m[1]!)) continue;
    r.state.arp.push({
      ip: m[1]!,
      mac: normalizeMac(m[2]!)!,
      ...(m[4] ? { interface: iface(m[4]) } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** Six pairs of hex digits, with spaces or not, as the switch writes a MAC: one format. */
const macOr = (text: string) => normalizeMac(text.replace(/\s/g, '')) ?? text;

/** "show lldp info remote-device", as a table or, with a port or "detail", in blocks. */
const aosLldp: ReadFn = (r) => {
  const [a, b] = range(r);
  const row = new RegExp(
    String.raw`^\s*(${PORT})\s+\|\s+((?:[0-9a-f]{2}\s){5}[0-9a-f]{2}|\S+)\s+(\S.*?)\s*$`,
    'i',
  );
  let read = false;
  let one: (Neighbor & { chassis?: string }) | undefined;
  const flush = () => {
    if (!one) return;
    const { chassis, ...n } = one;
    n.device ||= chassis ?? '';
    if (n.device) {
      r.state.neighbors.push(n);
      read = true;
    }
    one = undefined;
  };
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const local = /^\s*Local Port\s+:\s+(\S+)/.exec(line);
    if (local) {
      flush();
      one = { protocol: 'lldp', local: iface(local[1]!), device: '', src: at(i) };
      continue;
    }
    if (one) {
      const m = /^\s*(\S.*?)\s*:\s+(\S.*?)\s*$/.exec(line);
      if (!m) continue;
      const [, label, value] = m as unknown as [string, string, string];
      if (label === 'ChassisId') one.chassis = macOr(value);
      else if (label === 'PortId') one.port = macOr(value);
      else if (label === 'SysName') one.device = value;
      else if (label === 'System Descr') one.platform = value;
      else if (label === 'PortDescr') one.description = value;
      else if (label === 'System Capabilities Enabled') one.capabilities = value;
      else if (label === 'Address' && isIpv4(value)) one.ip = value;
      else continue;
      one.src = [[one.src[0]![0], i + 1]];
      continue;
    }
    const m = row.exec(line);
    if (!m) continue;
    // The port, maybe its description, then the name: the last word.
    const rest = /^((?:[0-9a-f]{2}\s){5}[0-9a-f]{2}|\S+)(?:\s+(.*?))??(?:\s+(\S+))?$/i.exec(m[3]!);
    if (!rest) continue;
    const description = rest[2]?.trim();
    r.state.neighbors.push({
      protocol: 'lldp',
      local: iface(m[1]!),
      device: rest[3] ?? macOr(m[2]!),
      port: macOr(rest[1]!),
      ...(description ? { description } : {}),
      src: at(i),
    });
    read = true;
  }
  flush();
  return read;
};

const aosCdp: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let one: Neighbor | undefined;
  for (let i = a; i <= b; i++) {
    const m = /^\s*(\S.*?)\s*:\s+(\S.*?)\s*$/.exec(r.lines[i]!);
    if (!m) continue;
    const [, label, value] = m as unknown as [string, string, string];
    if (label === 'Port') one = { protocol: 'cdp', local: iface(value), device: '', src: at(i) };
    else if (!one) continue;
    else if (label === 'Device ID') {
      one.device = macOr(value);
      r.state.neighbors.push(one);
      read = true;
    } else if (label === 'Address' && isIpv4(value)) one.ip = value;
    else if (label === 'Platform') one.platform = value;
    else if (label === 'Capability') one.capabilities = value;
    else if (label === 'Device Port') one.port = value;
    else continue;
    one.src = [[one.src[0]![0], i + 1]];
  }
  return read;
};

/**
 *   PoE    Pwr  Pwr      Pre-std Alloc Alloc  PSE Pwr PD Pwr  PoE Port     PLC PLC
 *   5      Yes  low      off     usage usage  5.3 W   5.2 W   Delivering   2   1
 */
const aosPoe: ReadFn = (r) => {
  const [a, b] = range(r);
  const row = new RegExp(
    String.raw`^\s*(${PORT})\*?\s+(Yes|No)\b(.*)\b(Delivering|Searching|Disabled|Denied|\w*\s?Fault|Off)\b\s*(\S+)?`,
    'i',
  );
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = row.exec(r.lines[i]!);
    if (!m) continue;
    // What the switch keeps for the port, then what the device takes.
    const watts = [...m[3]!.matchAll(/([\d.]+)\s*W\b/g)].map((w) => Number(w[1]));
    const oper = m[4]!.toLowerCase();
    r.state.poe.push({
      port: iface(m[1]!),
      admin: /^yes$/i.test(m[2]!) ? 'auto' : 'never',
      oper,
      ...(watts.length > 0 ? { watts: watts.at(-1)! } : {}),
      ...(oper === 'delivering' && /^\d$/.test(m[5] ?? '') ? { class: m[5]! } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** "show stacking" and "show vsf": "*1  00005e-005310  Aruba JL256A 2930F-48G...  200 Commander". */
const aosStack: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = /^\s*\*?(\d+)\s+[0-9a-f]{6}-[0-9a-f]{6}\s+(\S.*?)\s+(\d+)\s+(\S.*?)\s*$/i.exec(
      r.lines[i]!,
    );
    if (!m) continue;
    const u = unit(r.state, Number(m[1]));
    const model = /\bJ[A-Z0-9]\w{3}[A-Z]\b/.exec(m[2]!)?.[0] ?? m[2]!;
    u.model ??= model;
    u.role ??= m[4]!;
    u.src = at(i);
    read = true;
  }
  return read;
};

/** "  0.0.0.0/0          192.0.2.1       10   static               1          1". */
const aosRoute: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m =
      /^\s*(\d+\.\d+\.\d+\.\d+\/\d+)\s+(\S+)\s+(?:(\d+)\s+)?(connected|static|ospf|rip|bgp)\s+(?:(\S+)\s+)?(\d+)\s+(\d+)\s*$/i.exec(
        r.lines[i]!,
      );
    if (!m) continue;
    const type = m[4]!.toLowerCase();
    const route: RouteState = {
      code: { connected: 'C', static: 'S', ospf: 'O', rip: 'R', bgp: 'B' }[type]!,
      prefix: m[1]!,
      metric: Number(m[6]),
      distance: Number(m[7]),
      selected: true,
      src: at(i),
    };
    if (isIpv4(m[2]!)) route.gateway = m[2]!;
    if (m[3]) route.interface = `vlan${m[3]}`;
    r.state.routes.push(route);
    read = true;
  }
  return read;
};

/** The commands only ArubaOS-Switch has. */
const OWN: Partial<Record<ShowCommandId, ReadFn>> = {
  'show trunks': aosTrunks,
  'show lacp': aosLacp,
  'show stacking': aosStack,
  'show lldp info remote-device': aosLldp,
};

/** The commands others have too, with the line that tells the format of ArubaOS-Switch. */
const SHAPES: Partial<Record<ShowCommandId, [RegExp, ReadFn]>> = {
  'show version': [/^\s*Image stamp:/, aosVersion],
  'show system': [/^\s*System Name\s+:/, aosSystem],
  'show interface brief': [/^\s*Port\s+Type\s+\|\s+Alert\s+Enabled/, aosBrief],
  'show interfaces status': [/^\s*Port\s+Name\s+Status\s+Config-mode/, aosStatus],
  'show vlan': [/^\s*VLAN ID\s+Name\s+(?:\|\s+)?Status/, aosVlans],
  'show mac address-table': [/^\s*MAC Address\s+(?:Located on )?Ports?\b/, aosMac],
  'show arp': [/^\s*IP Address\s+MAC Address\s+Type\s+Port/, aosArp],
  'show cdp neighbors detail': [/^\s*CDP neighbors information/i, aosCdp],
  'show power-over-ethernet brief': [/^\s*PoE\s+Pwr\s+Pwr\s+Pre-std/, aosPoe],
  'show vsf': [/^\s*VSF Domain ID\s+:/, aosStack],
  'show ip route': [/^\s*(?:IP Route Entries|Destination\s+Gateway\s+VLAN\s+Type)/, aosRoute],
};

/** The reader of an output of ArubaOS-Switch, or undefined when it is of another system. */
export function arubaosReader(lines: string[], out: ShowOutput): ReadFn | undefined {
  if (!out.id) return undefined;
  if (out.vendor === 'juniper' || out.vendor === 'ubiquiti') return undefined;
  const own = OWN[out.id];
  if (own) return own;
  const shape = SHAPES[out.id];
  if (!shape) return undefined;
  for (let i = out.from - 1; i < Math.min(out.to, out.from + 15); i++)
    if (shape[0].test(lines[i] ?? '')) return shape[1];
  return undefined;
}
