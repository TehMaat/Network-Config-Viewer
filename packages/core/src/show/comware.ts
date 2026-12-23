// The display commands of HPE Comware (#83), 5.20 and 7.1. The interfaces are in their short
// form ("XGE1/0/49", "BAGG1") and take the name they have in the configuration.

import { isIpv4 } from '../model/ip';
import { comwareInterfaceName, normalizeMac } from '../model/names';
import { range, unit, type ReadFn, type Reader } from './readers';
import type { EtherChannel, Neighbor, ShowCommandId } from './types';

const at = (i: number) => [[i + 1, i + 1] as const];
const iface = comwareInterfaceName;
/** The name of an interface with a number, in either form. */
const IF = String.raw`[A-Za-z][A-Za-z-]*\d+(?:\/\d+)*(?::\d+)?(?:\.\d+)?`;

/** Runs a reader on every line of the output; true when one line at least was read. */
function eachLine(use: (r: Reader, line: string, i: number) => boolean): ReadFn {
  return (r) => {
    const [a, b] = range(r);
    let read = false;
    for (let i = a; i <= b; i++) if (use(r, r.lines[i]!, i)) read = true;
    return read;
  };
}

/** "HPE 5130 48G PoE+ 4SFP+ (370W) EI Switch uptime is 5 weeks, 2 days, 3 hours, 1 minute". */
const cwVersion = eachLine((r, line) => {
  const version = /Comware (?:Platform )?Software, Version (\d+(?:\.\d+)+)/.exec(line);
  if (version) r.state.version ??= version[1]!;
  const up = /^(?:HPE|H3C|HP)\s+(.+?)\s+uptime is\s+(.+?)\s*$/.exec(line);
  if (up) {
    r.state.model ??= up[1]!;
    r.state.uptime ??= up[2]!;
  }
  return !!version || !!up;
});

/**
 * "Slot 1 CPU 0:" (or "Chassis self:" alone) and its DEVICE_NAME, DEVICE_SERIAL_NUMBER; the
 * fans and the power supplies after it are other things.
 */
const cwManuinfo: ReadFn = (r) => {
  const [a, b] = range(r);
  let member: number | undefined;
  let read = false;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const slot = /^\s*(?:Slot|Member)\s+(\d+)(?:\s+CPU\s+\d+)?\s*:?\s*$/i.exec(line);
    if (slot) member = Number(slot[1]);
    else if (/^\s*(?:Fan|Power|Subslot|Chassis)\b/i.test(line)) member = undefined;
    if (member === undefined) continue;
    const m = /^\s*(DEVICE_NAME|DEVICE_SERIAL_NUMBER|PRODUCT[_ ]ID)\s*:\s*(\S.*?)\s*$/.exec(line);
    if (!m) continue;
    const u = unit(r.state, member);
    const part = /\bJ[A-Z0-9]\d{3}[A-Z]\b/.exec(m[2]!)?.[0];
    if (m[1] === 'DEVICE_SERIAL_NUMBER') {
      u.serial ??= m[2]!;
      if (!r.state.serials.includes(m[2]!)) r.state.serials.push(m[2]!);
    } else if (part) u.model = part;
    else u.model ??= m[2]!;
    u.src = u.src.length > 0 ? [[u.src[0]![0], i + 1]] : at(i);
    read = true;
  }
  return read;
};

const ROUTE_ROW = new RegExp(String.raw`^\s*(${IF})\s+(UP|DOWN|ADM|Stby)\s+(UP|DOWN)(?:\(s\))?\b`);
const BRIDGE_ROW = new RegExp(
  String.raw`^\s*(${IF})\s+(UP|DOWN|ADM|Stby|DEVM)\s+(\S+)\s+(\S+)\s+([ATH])\s+(\d+)(?:\s+(\S.*?))?\s*$`,
);

/**
 *   Interface   Link Speed  Duplex Type PVID Description      in bridge mode
 *   GE1/0/1     UP   1G(a)  F(a)   A    10   PC-01
 *   Vlan10      UP   UP     192.0.2.1  Uffici                 in route mode
 */
const cwBrief = eachLine((r, line, i) => {
  const state = (link: string) =>
    link === 'UP'
      ? ('connected' as const)
      : link === 'ADM'
        ? ('disabled' as const)
        : ('notconnect' as const);
  const bridge = BRIDGE_ROW.exec(line);
  if (bridge) {
    const [, name, link, speed, duplex, type, pvid, description] = bridge as unknown as string[];
    const up = link === 'UP';
    r.state.ports.push({
      name: iface(name!),
      status: state(link!),
      statusText: link!.toLowerCase(),
      vlan: type === 'A' ? pvid! : type === 'H' ? 'hybrid' : 'trunk',
      ...(up && /^\d/.test(speed!) ? { speed: speed!.replace(/\(a\)$/, '') } : {}),
      ...(up && /^[FH]/.test(duplex!) ? { duplex: duplex!.startsWith('F') ? 'full' : 'half' } : {}),
      ...(description ? { description } : {}),
      src: at(i),
    });
    return true;
  }
  const route = ROUTE_ROW.exec(line);
  if (!route || /^(?:InLoop|NULL|REG)/i.test(route[1]!)) return false;
  r.state.ports.push({
    name: iface(route[1]!),
    status: state(route[2]!),
    statusText: route[2]!.toLowerCase(),
    src: at(i),
  });
  return true;
});

/**
 * "Aggregate Interface: Bridge-Aggregation1", then under "Local:" its members: "XGE1/0/49(R)  S
 * 32768 ...", where S is selected, U is not and I works on its own, without the other side.
 */
const cwAggregation: ReadFn = (r) => {
  const [a, b] = range(r);
  const row = new RegExp(String.raw`^\s*(${IF})(?:\([A-Z]\))?\s+([SUI])\s+\d+`);
  let own: EtherChannel | undefined;
  let local = false;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const head = /^\s*Aggregat(?:e|ion) Interface:\s+(\S+)/.exec(line);
    if (head) {
      const name = iface(head[1]!);
      own = { group: Number(/\d+$/.exec(name)?.[0]), name, flags: 'down', members: [], src: at(i) };
      r.state.etherchannels.push(own);
      // On 5.20 a static LAG has its ports with no "Local:" before.
      local = true;
      continue;
    }
    if (!own) continue;
    if (/^\s*Aggregation Mode:\s+Dynamic/i.test(line)) own.protocol = 'LACP';
    else if (/^\s*Local:/.test(line)) local = true;
    else if (/^\s*Remote:/.test(line)) local = false;
    const m = local ? row.exec(line) : null;
    if (m) {
      const flags = { S: 'up', U: 'unselected', I: 'individual' }[m[2]!]!;
      own.members.push({ name: iface(m[1]!), flags });
      if (flags === 'up') own.flags = 'up';
    }
    if (line.trim()) own.src = [[own.src[0]![0], i + 1]];
  }
  return own !== undefined;
};

/** "10        UFFICI                           GE1/0/1  GE1/0/2", with other ports below. */
const cwVlanBrief: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = /^(\d{1,4})\s+(\S.*?)(?:\s{2,}(\S.*?))?\s*$/.exec(r.lines[i]!);
    if (m)
      r.state.vlans.push({
        id: Number(m[1]),
        name: m[2]!,
        ports: portsOf(m[3] ?? ''),
        src: at(i),
      });
    else {
      const more = /^\s{10,}(\S.*?)\s*$/.exec(r.lines[i]!);
      const last = r.state.vlans.at(-1);
      if (!read || !more || !last) continue;
      last.ports.push(...portsOf(more[1]!));
      last.src = [[last.src[0]![0], i + 1]];
    }
    read = true;
  }
  return read;
};

const portsOf = (text: string) =>
  text
    .split(/\s+/)
    .map((p) => p.replace(/\([A-Z]\)$/, ''))
    .filter((p) => new RegExp(`^${IF}$`).test(p))
    .map(iface);

/** "VLAN ID: 10", then "Name: UFFICI" and the ports. */
const cwVlanAll = eachLine((r, line, i) => {
  const id = /^\s*VLAN ID\s*:\s*(\d+)/.exec(line);
  if (id) {
    r.state.vlans.push({ id: Number(id[1]), name: '', ports: [], src: at(i) });
    return true;
  }
  const last = r.state.vlans.at(-1);
  if (!last) return false;
  const name = /^\s*Name\s*:\s*(\S.*?)\s*$/.exec(line);
  if (name) last.name = name[1]!;
  else if (/^\s{3,}\S/.test(line)) last.ports.push(...portsOf(line));
  if (line.trim()) last.src = [[last.src[0]![0], i + 1]];
  return false;
});

/** "0000-5e00-5301   10         Learned          GE1/0/1                  Y". */
const cwMac = eachLine((r, line, i) => {
  const m =
    /^\s*([0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4})\s+(\d+)\s+(\S+(?: \S+)?)\s+(\S+)\s+\S+\s*$/i.exec(
      line,
    );
  if (!m || !new RegExp(`^${IF}$`).test(m[4]!)) return false;
  const how = m[3]!.toLowerCase();
  r.state.macs.push({
    mac: normalizeMac(m[1]!)!,
    vlan: Number(m[2]),
    type: /^learn/.test(how)
      ? 'dynamic'
      : /static/.test(how)
        ? 'static'
        : /secur/.test(how)
          ? 'secure'
          : 'other',
    port: iface(m[4]!),
    src: at(i),
  });
  return true;
});

/** "192.0.2.10      0000-5e00-5301 10         GE1/0/1                  1047  D". */
const cwArp = eachLine((r, line, i) => {
  const m = /^\s*(\S+)\s+([0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4})\s+(\S+)\s+(\S+)\s+(\S+)/i.exec(line);
  if (!m || !isIpv4(m[1]!)) return false;
  r.state.arp.push({
    ip: m[1]!,
    mac: normalizeMac(m[2]!)!,
    ...(m[4] === '--' ? {} : { interface: iface(m[4]!) }),
    ...(/^\d+$/.test(m[5]!) ? { age: m[5]! } : {}),
    src: at(i),
  });
  return true;
});

const macOr = (text: string) => normalizeMac(text) ?? text;

/** One line for each neighbour, with the name last (7.1) or first (5.20). */
const cwLldpList: ReadFn = (r) => {
  const [a, b] = range(r);
  let nameFirst: boolean | undefined;
  let read = false;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    if (/^\s*(?:System Name\s+)?Local Interface\s/.test(line)) {
      nameFirst = /^\s*System Name/.test(line);
      continue;
    }
    if (nameFirst === undefined) continue;
    // The signs of the agents other than the nearest bridge: "* ", "# ".
    const text = line.replace(/^\s*[*#]\s*/, '');
    const m = nameFirst
      ? new RegExp(String.raw`^\s*(?:(\S.*?)\s+)?(${IF})\s+(\S+)\s+(\S.*?)\s*$`).exec(text)
      : new RegExp(String.raw`^\s*(${IF})\s+(\S+)\s+(\S+(?:\s\d+)?)(?:\s+(\S.*?))?\s*$`).exec(text);
    if (!m) continue;
    const [local, chassis, port, name] = nameFirst ? [m[2], m[3], m[4], m[1]] : m.slice(1);
    r.state.neighbors.push({
      protocol: 'lldp',
      local: iface(local!),
      // "-" is a neighbour that says no name.
      device: name && !/^-+$/.test(name) ? name : macOr(chassis!),
      port: macOr(port!),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** "LLDP neighbor-information of port 49[Ten-GigabitEthernet1/0/49]:" and its lines. */
const cwLldpVerbose: ReadFn = (r) => {
  const [a, b] = range(r);
  let one: (Neighbor & { chassis?: string }) | undefined;
  let local = '';
  let read = false;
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
    const head = /^LLDP neighbor-information of port \d+\s*\[([^\]]+)\]/.exec(line);
    if (head) {
      flush();
      local = iface(head[1]!);
      continue;
    }
    // A port can have more than one neighbour.
    if (/^\s*(?:LLDP )?[Nn]eighbor index\s*:/.test(line)) {
      flush();
      if (local) one = { protocol: 'lldp', local, device: '', src: at(i) };
      continue;
    }
    if (!one) continue;
    // The brief form of the command puts chassis and port on one line.
    const both = /^\s*Chassis ?ID\/subtype\s*:\s*(.+?)\/\S.*$/i.exec(line);
    const port = /^\s*Port ?ID\/subtype\s*:\s*(.+)\/[^/]+$/i.exec(line);
    const m = /^\s*(\S.*?)\s*:\s+(\S.*?)\s*$/.exec(line);
    if (both) one.chassis = macOr(both[1]!);
    else if (port) one.port = macOr(port[1]!);
    else if (m) {
      const [, label, value] = m as unknown as [string, string, string];
      if (label === 'Chassis ID') one.chassis = macOr(value);
      else if (label === 'Port ID') one.port = macOr(value);
      else if (/^Port description$/i.test(label)) one.description = value;
      else if (/^System name$/i.test(label)) one.device = value;
      else if (/^System description$/i.test(label)) one.platform = value;
      else if (/^System capabilities enabled$/i.test(label)) one.capabilities = value;
      else if (/^Management address$/i.test(label) && isIpv4(value)) one.ip ??= value;
      else continue;
    } else continue;
    one.src = [[one.src[0]![0], i + 1]];
  }
  flush();
  return read;
};

/** " *+1    Master  32    0000-5e00-5301  ---": "*" is the master, "+" where one is connected. */
const cwIrf = eachLine((r, line, i) => {
  const m = /^\s*[*+]*\s*(\d+)\s+(Master|Standby|Slave|Loading)\s+(\d+)\s+[0-9a-f-]{14}/i.exec(
    line,
  );
  if (!m) return false;
  const u = unit(r.state, Number(m[1]));
  u.role ??= m[2]!;
  if (u.src.length === 0) u.src = at(i);
  return true;
});

/**
 *   Interface  PoE      Priority  CurPower  Operating  IEEE   Detection
 *   GE1/0/1    Enabled  low       3.9       On         1      Delivering-power
 */
const cwPoe = eachLine((r, line, i) => {
  const m = new RegExp(
    String.raw`^\s*(${IF})\s+(Enabled|Disabled)\s+(\S+)\s+([\d.]+)\s+(\S+)\s+(\S+)\s+(\S.*?)\s*$`,
    'i',
  ).exec(line);
  if (!m) return false;
  const watts = Number(m[4]);
  const delivering = /deliver/i.test(m[7]!);
  r.state.poe.push({
    port: iface(m[1]!),
    admin: /^enabled$/i.test(m[2]!) ? 'auto' : 'never',
    oper: delivering ? 'delivering' : m[7]!.toLowerCase(),
    ...(delivering ? { watts } : {}),
    ...(delivering && /^\d$/.test(m[6]!) ? { class: m[6]! } : {}),
    src: at(i),
  });
  return true;
});

const ROUTE_CODES: Record<string, string> = {
  direct: 'C',
  static: 'S',
  ospf: 'O',
  o_intra: 'O',
  o_inter: 'O IA',
  o_ase: 'O E1',
  o_ase1: 'O E1',
  o_ase2: 'O E2',
  o_nssa: 'O N1',
  o_nssa1: 'O N1',
  o_nssa2: 'O N2',
  bgp: 'B',
  rip: 'R',
};

/** "0.0.0.0/0   Static  60  0   192.0.2.254   Vlan99"; the other next hops are below it. */
const cwRoutes: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let table = false;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    if (/^\s*Destination\/Mask\s/.test(line)) table = true;
    if (!table) continue;
    const m = /^\s*(\d+\.\d+\.\d+\.\d+\/\d+)\s+(\S+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s*$/.exec(
      line,
    );
    const more = m
      ? null
      : /^\s+(?:\S+\s+\d+\s+\d+\s+)?(\d+\.\d+\.\d+\.\d+)\s+(\S+)\s*$/.exec(line);
    const last = r.state.routes.at(-1);
    if (m) {
      // The addresses of the switch itself, and those of the loopback, say nothing.
      if (/^InLoop/i.test(m[6]!) || /^(?:127|224|255)\./.test(m[1]!)) continue;
      const code = ROUTE_CODES[m[2]!.toLowerCase()] ?? m[2]!;
      r.state.routes.push({
        code,
        prefix: m[1]!,
        distance: Number(m[3]),
        metric: Number(m[4]),
        ...(code !== 'C' && isIpv4(m[5]!) && m[5] !== '0.0.0.0' ? { gateway: m[5]! } : {}),
        interface: iface(m[6]!),
        selected: true,
        src: at(i),
      });
    } else if (more && last && read)
      r.state.routes.push({ ...last, gateway: more[1]!, interface: iface(more[2]!), src: at(i) });
    else continue;
    read = true;
  }
  return read;
};

/** "  192.0.2.2   65001   120   121   0   10 01:52:11 Established". */
const cwBgp = eachLine((r, line, i) => {
  const m = /^\s*(\d+\.\d+\.\d+\.\d+)\s+(\d+)\s+\d+\s+\d+\s+\d+\s+(\d+)\s+(\S+)\s+(\S+)\s*$/.exec(
    line,
  );
  if (!m) return false;
  r.state.bgp.push({
    neighbor: m[1]!,
    remoteAs: m[2]!,
    upDown: m[4]!,
    state: m[5]!,
    ...(m[5] === 'Established' ? { prefixes: Number(m[3]) } : {}),
    src: at(i),
  });
  return true;
});

export const COMWARE_READERS: Partial<Record<ShowCommandId, ReadFn>> = {
  'display version': cwVersion,
  'display device manuinfo': cwManuinfo,
  'display interface brief': cwBrief,
  'display link-aggregation verbose': cwAggregation,
  'display vlan brief': cwVlanBrief,
  'display vlan all': cwVlanAll,
  'display mac-address': cwMac,
  'display arp': cwArp,
  'display lldp neighbor-information list': cwLldpList,
  'display lldp neighbor-information verbose': cwLldpVerbose,
  'display irf': cwIrf,
  'display poe interface': cwPoe,
  'display ip routing-table': cwRoutes,
  'display bgp peer': cwBgp,
};
