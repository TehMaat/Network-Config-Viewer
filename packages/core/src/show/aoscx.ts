// Show commands of an Aruba AOS-CX (#79). Its prompt is the one of Cisco and some commands have
// the same words with another format, so the format is told by the header of the output. The
// columns move with the release: rows are read from their words, never from a position.

import { isIpv4 } from '../model/ip';
import { aoscxInterfaceName, normalizeMac } from '../model/names';
import { range, unit, type ReadFn } from './readers';
import type { DeviceState, MacType, Neighbor, PairState, ShowCommandId, ShowOutput } from './types';

const at = (i: number) => [[i + 1, i + 1] as const];
const iface = aoscxInterfaceName;

/** "Label   : value". */
const FIELD = /^\s*(\S.*?)\s*:\s+(.*?)\s*$/;
/** A port, a LAG or a VLAN at the start of a row; "lag10(mc)" is a multi-chassis one. */
const PORT = String.raw`(?:\d+\/\d+\/\d+(?::\d+)?|lag\d+|vlan\d+|loopback\d+|mgmt)`;

const cxVersion: ReadFn = (r) => {
  const [a, b] = range(r);
  for (let i = a; i <= b; i++) {
    const m = /^Version\s+:\s+(\S+)/.exec(r.lines[i]!);
    if (!m) continue;
    r.state.version ??= m[1]!;
    return true;
  }
  return false;
};

const cxSystem: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = FIELD.exec(r.lines[i]!);
    if (!m?.[2]) continue;
    const [, label, value] = m as unknown as [string, string, string];
    if (label === 'Hostname') r.state.hostname ??= value;
    else if (/^(AOS|ArubaOS)-CX Version$/.test(label)) r.state.version ??= value;
    else if (label === 'Product Name') r.state.model ??= value.split(/\s/)[0]!.toUpperCase();
    else if (label === 'Chassis Serial Nbr') {
      if (!r.state.serials.includes(value)) r.state.serials.push(value);
    } else if (label === 'Up Time') r.state.uptime ??= value;
    else continue;
    read = true;
  }
  return read;
};

/**
 * Port      Native  Mode   Type           Enabled Status  Reason                  Speed   Description
 * 1/1/1     100     access 1GbT           yes     up                              1000    --
 */
const cxInterfaceBrief: ReadFn = (r) => {
  const [a, b] = range(r);
  const row = new RegExp(
    String.raw`^(${PORT})\s+(\S+)\s+(access|trunk|routed|native-\w+|--)\s+(.*?)\s*\b(yes|no)\s+(up|down)\b\s*(.*)$`,
  );
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = row.exec(r.lines[i]!);
    if (!m) continue;
    // The reason is some words, then the speed as a number or "--", then the description.
    const words = m[7]!.split(/\s+/).filter(Boolean);
    const speed = words.findIndex((w) => /^(?:\d+|--|auto)$/.test(w));
    const reason = words.slice(0, speed < 0 ? words.length : speed).join(' ');
    const description = speed < 0 ? '' : words.slice(speed + 1).join(' ');
    const up = m[6] === 'up';
    r.state.ports.push({
      name: iface(m[1]!),
      status: up ? 'connected' : m[5] === 'no' ? 'disabled' : 'notconnect',
      statusText: up ? 'up' : reason || 'down',
      vlan: m[3] === 'access' && m[2] !== '--' ? m[2]! : m[3]!,
      ...(speed >= 0 && words[speed] !== '--' ? { speed: words[speed]! } : {}),
      ...(m[4] && m[4] !== '--' ? { type: m[4] } : {}),
      ...(description && description !== '--' ? { description } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** "100   SERVER      up      ok      static   1/1/1,lag1", the ports on more lines. */
const cxVlan: ReadFn = (r) => {
  const [a, b] = range(r);
  const list = (text: string) => text.split(',').map((p) => iface(p.replace(/\(\w+\)$/, '')));
  let last: { ports: string[] } | undefined;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const m = /^(\d+)\s+(\S+)\s+(up|down)\s+(\S+)\s+(\S+)\s*(\S.*)?$/.exec(line);
    if (m) {
      const vlan = {
        id: Number(m[1]),
        name: m[2]!,
        status: m[3]!,
        ports: m[6] ? list(m[6].replace(/\s+/g, '')) : [],
        src: at(i),
      };
      r.state.vlans.push(vlan);
      last = vlan;
    } else if (last && /^\s{6,}\S/.test(line))
      last.ports.push(...list(line.trim().replace(/\s+/g, '')));
  }
  return !!last;
};

/** "1   00:00:5e:00:53:d0   JL727B         Conductor". */
const cxVsf: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let member: number | undefined;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    let m = /^\s*(\d+)\s+([0-9a-f:]{17})\s+(\S+)\s+(\S.*?)\s*$/i.exec(line);
    if (m) {
      const u = unit(r.state, Number(m[1]));
      u.model ??= m[3]!.toUpperCase();
      u.role ??= m[4]!;
      u.src = at(i);
      read = true;
    } else if ((m = /^Member ID\s+:\s+(\d+)/.exec(line))) member = Number(m[1]);
    else if (member !== undefined && (m = FIELD.exec(line))) {
      // "show vsf detail".
      const u = unit(r.state, member);
      if (m[1] === 'Type' || m[1] === 'Model') u.model ??= m[2]!.split(/\s/)[0]!.toUpperCase();
      else if (m[1] === 'Status') u.role ??= m[2]!;
      else if (m[1] === 'Serial Number') u.serial ??= m[2]!;
      else continue;
      if (u.src.length === 0) u.src = at(i);
      read = true;
    }
  }
  return read;
};

/** The state of the pair, in "show vsx brief", "show vsx status" and "show lacp interfaces". */
function pairOf(state: DeviceState, from: number, to: number): PairState {
  return (state.pair ??= { kind: 'vsx', lags: [], src: [[from + 1, to + 1]] });
}

/**
 * Intf       Aggr       Port  Port  State   System-ID         System Aggr Forwarding
 * 1/1/1      lag10(mc)  1     1     ALFNCD  00:00:5e:00:53:01 65534  10   up
 */
const cxLacp: ReadFn = (r) => {
  const [a, b] = range(r);
  const row = new RegExp(
    String.raw`^(${PORT})\s+(lag\d+)(\(mc\))?\s+(?:\d+\s+\d+\s+)?([A-Z]+)?\s*(.*?)\s*\b(up|down|lacp-block)\s*$`,
  );
  let read = false;
  const multi = new Set<string>();
  for (let i = a; i <= b; i++) {
    if (/^Partner details/i.test(r.lines[i]!)) break;
    const m = row.exec(r.lines[i]!);
    if (!m) continue;
    const name = m[2]!;
    let channel = r.state.etherchannels.find((e) => e.name === name);
    if (!channel) {
      channel = {
        group: Number(name.slice(3)),
        name,
        flags: 'down',
        protocol: 'LACP',
        members: [],
        src: at(i),
      };
      r.state.etherchannels.push(channel);
    } else channel.src = [[channel.src[0]![0], i + 1]];
    channel.members.push({ name: iface(m[1]!), flags: m[6]! });
    if (m[6] === 'up') channel.flags = 'up';
    if (m[3]) multi.add(name);
    read = true;
  }
  if (multi.size > 0) {
    const pair = pairOf(r.state, a, b);
    for (const channel of r.state.etherchannels) {
      if (!multi.has(channel.name) || pair.lags.some((l) => l.port === channel.name)) continue;
      pair.lags.push({
        id: String(channel.group),
        port: channel.name,
        up: channel.flags === 'up',
        statusText: channel.flags,
        src: channel.src,
      });
    }
  }
  return read;
};

const cxMacTable: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    // "00:00:5e:00:53:21    100      dynamic                   1/1/1"
    const m = /^([0-9a-f:]{17})\s+(\d+)\s+(\S+)\s+(\S+)\s*$/i.exec(r.lines[i]!);
    if (!m) continue;
    const type: MacType = m[3] === 'dynamic' || m[3] === 'static' ? m[3] : 'other';
    r.state.macs.push({
      mac: normalizeMac(m[1]!)!,
      vlan: Number(m[2]),
      type: /^port-access/.test(m[3]!) ? 'secure' : type,
      port: iface(m[4]!.replace(/\(\w+\)$/, '')),
      src: at(i),
    });
    read = true;
  }
  return read;
};

const cxArp: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    // "192.0.2.21       00:00:5e:00:53:21  vlan100     1/1/1       reachable"
    const m = /^(\S+)\s+([0-9a-f:]{17})\s+(\S+)\s+(\S+)\s+(\w+)/i.exec(r.lines[i]!);
    if (!m || !isIpv4(m[1]!)) continue;
    r.state.arp.push({
      ip: m[1]!,
      mac: normalizeMac(m[2]!)!,
      interface: iface(m[3]!),
      src: at(i),
    });
    read = true;
  }
  return read;
};

const cxLldp: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  const summary = new RegExp(
    String.raw`^(${PORT})\s+(\S+)\s+(\S.*?)\s{2,}(\d{1,5})(?:\s{2,}(\S.*?))?\s*$`,
  );
  let one: (Neighbor & { chassis?: string }) | undefined;
  const flush = () => {
    if (!one) return;
    const { chassis, ...n } = one;
    if (!n.device) n.device = chassis ?? '';
    if (n.device) {
      r.state.neighbors.push(n);
      read = true;
    }
    one = undefined;
  };
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    // "show lldp neighbor-info detail": a block for every neighbour.
    const port = /^Port\s+:\s+(\S+)/.exec(line);
    if (port) {
      flush();
      one = { protocol: 'lldp', local: iface(port[1]!), device: '', src: at(i) };
      continue;
    }
    if (one) {
      const m = FIELD.exec(line);
      if (!m) continue;
      const [, label, value] = m as unknown as [string, string, string];
      one.src = [[one.src[0]![0], i + 1]];
      if (!value) continue;
      if (/^Neighbor (Chassis|System)-Name$/.test(label)) one.device = value;
      else if (/^Neighbor (Chassis|System)-Description$/.test(label)) one.platform = value;
      else if (label === 'Neighbor Chassis-ID') one.chassis = value;
      else if (label === 'Neighbor Port-ID') one.port = value;
      else if (label === 'Neighbor Port-Desc') one.description = value;
      else if (label === 'Neighbor Management-Address') {
        if (isIpv4(value)) one.ip = value;
      } else if (label === 'Chassis Capabilities Enabled') one.capabilities = value;
      continue;
    }
    const m = summary.exec(line);
    if (!m) continue;
    // The port and its description, apart when there are two spaces between them.
    const [id, description] = m[3]!.split(/\s{2,}/);
    r.state.neighbors.push({
      protocol: 'lldp',
      local: iface(m[1]!),
      device: m[5] ?? m[2]!,
      port: id!,
      ...(description ? { description } : {}),
      src: at(i),
    });
    read = true;
  }
  flush();
  return read;
};

/** "show vsx brief" and "show vsx status". */
const cxVsx: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const field = FIELD.exec(line);
    // The attributes of the two switches, in two columns: the first is this one.
    const local = /^(ISL link|Device Role)\s{2,}(\S+)\s+(\S+)\s*$/.exec(line);
    if (!field && !local) continue;
    const label = field ? field[1]! : local![1]!;
    const value = field ? field[2]! : local![2]!;
    const pair = pairOf(r.state, a, b);
    if (/^ISL (State|channel)$/i.test(label)) {
      const up = /^in-sync/i.test(value);
      pair.peerText = value;
      pair.peerUp = up;
      if (pair.peerLink) pair.peerLink.up = up;
    } else if (/^Keepalive State$/i.test(label)) {
      pair.keepaliveText = value;
      pair.keepaliveUp = /established/i.test(value);
    } else if (/^Config Sync Status$/i.test(label)) {
      pair.consistencyText = value;
      pair.consistent = /^in-sync/i.test(value);
    } else if (label === 'Device Role') pair.role = value.toLowerCase();
    else if (label === 'ISL link') pair.peerLink = { port: iface(value), up: pair.peerUp ?? true };
    else continue;
    read = true;
  }
  return read;
};

/**
 * Port    Pwr Power    Pre-std Alloc  PSE Pwr PD Pwr PoE Port     PD  Type
 *         En  Priority Detect  Act    Rsrvd   Draw   Status       Cls
 * 1/1/5   Yes low      off     usage  4.4 W   3.9 W  Delivering   2   2
 */
const cxPoe: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m =
      /^(\d+\/\d+\/\d+)\*?\s+(yes|no)\b(.*)\b(delivering|searching|disabled|denied|\w*\s?fault|off)\b\s*(\S+)?/i.exec(
        r.lines[i]!,
      );
    if (!m) continue;
    // What the switch keeps for the port, then what the device takes.
    const watts = [...m[3]!.matchAll(/([\d.]+)\s*W\b/g)].map((w) => Number(w[1]));
    r.state.poe.push({
      port: iface(m[1]!),
      admin: m[2]!.toLowerCase() === 'yes' ? 'auto' : 'never',
      oper: m[4]!.toLowerCase(),
      ...(watts.length > 0 ? { watts: watts.at(-1)! } : {}),
      ...(m[5] && /^\d$/.test(m[5]) && !/^(searching|disabled|off)$/i.test(m[4]!)
        ? { class: m[5] }
        : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** The commands only AOS-CX has. */
const OWN: Partial<Record<ShowCommandId, ReadFn>> = {
  'show system': cxSystem,
  'show vsf': cxVsf,
  'show lacp interfaces': cxLacp,
  'show lldp neighbor-info': cxLldp,
  'show vsx brief': cxVsx,
  'show vsx status': cxVsx,
  'show power-over-ethernet brief': cxPoe,
};

/** The commands others have too, with the line that tells the format of AOS-CX. */
const SHAPES: Partial<Record<ShowCommandId, [RegExp, ReadFn]>> = {
  'show version': [/^(AOS|ArubaOS)-CX\s*$/, cxVersion],
  'show interface brief': [/^Port\s+Native\s+Mode\s+Type\s+Enabled/, cxInterfaceBrief],
  'show vlan': [/^VLAN\s+Name\s+Status\s+Reason\s+Type/, cxVlan],
  'show mac address-table': [/^MAC Address\s+VLAN\s+Type\s+Port/, cxMacTable],
  'show arp': [/^IPv4 Address\s+MAC\s+Port\s+Physical Port/, cxArp],
};

/** The reader of an output of AOS-CX, or undefined when it is of another system. */
export function aoscxReader(lines: string[], out: ShowOutput): ReadFn | undefined {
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
