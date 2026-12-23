// Show commands of a TP-Link JetStream (#89). The prompt is the one of Cisco, and many commands
// have its words with another output, so the format is told by the header of the output. The
// examples come from the configuration guides of TP-Link.

import { normalizeMac, jetstreamInterfaceName } from '../model/names';
import { tplinkModel } from '../detect/tplink';
import { range, type ReadFn } from './readers';
import type { DeviceState, MacType, Neighbor, ShowCommandId, ShowOutput } from './types';

const at = (i: number) => [[i + 1, i + 1] as const];
const iface = jetstreamInterfaceName;
/** "Gi1/0/1", "Te1/0/25", "Po1", "LAG1", "Vlan10". */
const NAME = String.raw`[A-Za-z][A-Za-z-]*\d+(?:\/\d+)*`;

/** " System Name          - SW-01", with the value after a dash. */
const systemInfo: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = /^\s*([A-Z][A-Za-z ]+?)\s+-\s+(\S.*?)\s*$/.exec(r.lines[i]!);
    if (!m) continue;
    const [, label, value] = m;
    if (label === 'System Name') r.state.hostname ??= value!;
    else if (label === 'Hardware Version') r.state.model ??= tplinkModel(value!);
    else if (label === 'Software Version') r.state.version ??= value!.split(/\s/)[0]!;
    else if (label === 'Running Time') r.state.uptime ??= value!.replace(/ - /g, ', ');
    else if (label === 'Serial Number') {
      if (!r.state.serials.includes(value!)) r.state.serials.push(value!);
    } else continue;
    read = true;
  }
  return read;
};

/**
 *  Port      Status     Speed   Duplex   FlowCtrl   Jumbo     Active-Medium
 *  Gi1/0/3   LinkUp     1000M   Full     Disable    Disable   Copper
 */
const interfaceStatus: ReadFn = (r) => {
  const [a, b] = range(r);
  const row = new RegExp(
    String.raw`^\s*(${NAME})\s+(Link\s?Up|Link\s?Down|\S+)\s+(\S+)\s+(\S+)\s+(.*)$`,
    'i',
  );
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = row.exec(r.lines[i]!);
    if (!m) continue;
    const text = m[2]!;
    const up = /up$/i.test(text);
    const medium = m[5]!
      .trim()
      .split(/\s{2,}/)
      .at(-1);
    r.state.ports.push({
      name: iface(m[1]!),
      status: up ? 'connected' : /^disabled?$/i.test(text) ? 'disabled' : 'notconnect',
      statusText: text,
      ...(up && m[4] !== 'N/A' ? { duplex: m[4]!.toLowerCase() } : {}),
      ...(up && m[3] !== 'N/A' ? { speed: m[3]!.replace(/^(\d+)M$/i, '$1') } : {}),
      ...(medium && medium !== 'N/A' ? { type: medium } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** "1   System-VLAN   active   Gi1/0/1, Gi1/0/2," with the other ports on the next lines. */
const vlanBrief: ReadFn = (r) => {
  const [a, b] = range(r);
  const ports = (text: string) =>
    text
      .split(/[,\s]+/)
      .filter((p) => /^[A-Za-z]+\d/.test(p))
      .map(iface);
  let read = false;
  let current: DeviceState['vlans'][number] | null = null;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const m = /^\s*(\d{1,4})\s+(\S.*?)\s+(active|suspend(?:ed)?|inactive)(?:\s+(.*))?$/i.exec(line);
    if (m) {
      current = {
        id: Number(m[1]),
        name: m[2]!,
        status: m[3]!,
        ports: ports(m[4] ?? ''),
        src: at(i),
      };
      r.state.vlans.push(current);
      read = true;
    } else if (current && /^\s{8,}[A-Za-z]+\d/.test(line)) {
      current.ports.push(...ports(line));
      current.src = [[current.src[0]![0], i + 1]];
    } else if (line.trim() !== '') current = null;
  }
  return read;
};

/** "00:02:58:4f:6c:23   10   Gi1/0/1   config static   no-aging". */
const macTable: ReadFn = (r) => {
  const [a, b] = range(r);
  const row = new RegExp(
    String.raw`^\s*([0-9a-f]{2}(?:[:-][0-9a-f]{2}){5})\s+(\d+)\s+(${NAME})\s+(\S.*?)(?:\s{2,}\S+|\s+(?:no-aging|aging|\d+))?\s*$`,
    'i',
  );
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = row.exec(r.lines[i]!);
    if (!m) continue;
    const type: MacType = /dynamic/i.test(m[4]!)
      ? 'dynamic'
      : /static/i.test(m[4]!)
        ? 'static'
        : 'other';
    r.state.macs.push({
      mac: normalizeMac(m[1]!)!,
      vlan: Number(m[2]),
      type,
      port: iface(m[3]!),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** "Vlan1   192.168.0.1   00:11:22:33:44:55   STATIC". */
const arpTable: ReadFn = (r) => {
  const [a, b] = range(r);
  const row = new RegExp(
    String.raw`^\s*(${NAME})\s+(\d+\.\d+\.\d+\.\d+)\s+([0-9a-f]{2}(?:[:-][0-9a-f]{2}){5})\b`,
    'i',
  );
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = row.exec(r.lines[i]!);
    if (!m) continue;
    r.state.arp.push({
      ip: m[2]!,
      mac: normalizeMac(m[3]!)!,
      interface: iface(m[1]!),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/**
 * gigabitEthernet 1/0/1:
 * Neighbor index 1:
 *         Chassis ID:                00:0A:EB:13:18:2D
 *         System description:        JetStream 48-Port Gigabit Smart
 *                                    PoE Switch with 4 SFP Slots
 */
const lldpNeighbors: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let local = '';
  let start = -1;
  let last = '';
  let fields = new Map<string, string>();
  const flush = (end: number) => {
    const get = (key: string) => {
      const v = fields.get(key);
      return v && !/^n\/?a$/i.test(v) ? v : undefined;
    };
    const device = get('system name') ?? get('chassis id');
    if (start >= 0 && local && device) {
      const port = get('port id');
      const ip = get('management address');
      const description = get('system description');
      const capabilities = get('system capabilities enabled');
      const n: Neighbor = {
        protocol: 'lldp',
        local,
        device: get('system name') ? device.replace(/\.[a-z].*$/i, '') : device,
        ...(port ? { port } : {}),
        ...(ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip) ? { ip } : {}),
        ...(description ? { description } : {}),
        ...(capabilities ? { capabilities } : {}),
        src: [[start + 1, end]],
      };
      r.state.neighbors.push(n);
      read = true;
    }
    start = -1;
    last = '';
    fields = new Map();
  };
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const text = line.trim();
    const name = /^((?:[a-z]+-)?[a-z]*ethernet\s*\d+(?:\/\d+)+)\s*:$/i.exec(text);
    const field = /^([A-Z][A-Za-z ]*?)\s*:(?:\s+(\S.*))?$/.exec(text);
    if (name) {
      flush(i);
      local = iface(name[1]!);
    } else if (/^Neighbor index \d+\s*:/i.test(text)) {
      flush(i);
      start = i;
    } else if (start < 0) continue;
    else if (field) {
      last = field[1]!.toLowerCase();
      if (!fields.has(last)) fields.set(last, field[2] ?? '');
      else last = '';
    } else if (text && last)
      // The description of the neighbour goes on in the next line.
      fields.set(last, `${fields.get(last)!} ${text}`.trim());
  }
  flush(b + 1);
  return read;
};

/** "S       192.168.2.0/24 [1/0] via 192.168.0.2, Vlan1", with "*" on the default route. */
const ipRoute: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m =
      /^\s*([CSROB])\*?\s+(\d+\.\d+\.\d+\.\d+\/\d+)\s+(?:is directly connected,\s*(\S+)|\[(\d+)\/(\d+)\]\s+via\s+(\d+\.\d+\.\d+\.\d+)(?:,\s*(\S+?))?,?(?:\s+\S+)?)\s*$/.exec(
        r.lines[i]!,
      );
    if (!m) continue;
    const name = m[3] ?? m[7];
    r.state.routes.push({
      code: m[1]!,
      prefix: m[2]!,
      ...(m[4] ? { distance: Number(m[4]), metric: Number(m[5]) } : {}),
      ...(m[6] ? { gateway: m[6] } : {}),
      ...(name ? { interface: iface(name) } : {}),
      selected: true,
      src: at(i),
    });
    read = true;
  }
  return read;
};

/**
 * Interface  Power(w)  Current(mA)  Voltage(v)  PD-Class  Power-Status
 *  Gi1/0/5   1.3       26           53.5        Class 2   ON
 */
const powerInformation: ReadFn = (r) => {
  const [a, b] = range(r);
  const row = new RegExp(
    String.raw`^\s*(${NAME})\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\S.*?)\s+(\S+)\s*$`,
  );
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = row.exec(r.lines[i]!);
    if (!m) continue;
    const cls = /^Class\s*(\d)$/i.exec(m[5]!)?.[1];
    r.state.poe.push({
      port: iface(m[1]!),
      oper: m[6]!.toLowerCase(),
      watts: Number(m[2]),
      ...(cls ? { class: cls } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** The commands only a JetStream has. */
const OWN: Partial<Record<ShowCommandId, ReadFn>> = {
  'show system-info': systemInfo,
  'show lldp neighbor-information': lldpNeighbors,
  'show power inline information': powerInformation,
};

/** The commands others have too, with the line that tells the format of a JetStream. */
const SHAPES: Partial<Record<ShowCommandId, [RegExp, ReadFn]>> = {
  'show interfaces status': [/^\s*Port\s+Status\s+Speed\s+Duplex\s+FlowCtrl/i, interfaceStatus],
  'show vlan': [/^\s*1\s+System-VLAN\s/i, vlanBrief],
  'show vlan brief': [/^\s*1\s+System-VLAN\s/i, vlanBrief],
  'show mac address-table': [/^\s*MAC(?: Address)?\s+VLAN\s+Port\s+Type\s+Aging/i, macTable],
  'show arp': [/^\s*Interface\s+Address\s+Hardware Addr\s+Type/i, arpTable],
  'show ip route': [/^\s*Codes: C - connected, S - static/, ipRoute],
};

/** The reader of an output of a JetStream, or undefined when it is of another system. */
export function jetstreamReader(lines: string[], out: ShowOutput): ReadFn | undefined {
  if (!out.id) return undefined;
  if (out.vendor === 'juniper' || out.vendor === 'ubiquiti') return undefined;
  const own = OWN[out.id];
  if (own) return own;
  const shape = SHAPES[out.id];
  if (!shape) return undefined;
  for (let i = out.from - 1; i < Math.min(out.to, out.from + 12); i++)
    if (shape[0].test(lines[i] ?? '')) return shape[1];
  return undefined;
}
