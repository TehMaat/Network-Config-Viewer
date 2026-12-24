// Show commands of an Aruba Instant cluster (#85), taken on the access point that leads it. Its
// tables have a title, a row of names and a row of dashes: every cell starts where the dashes of
// its column start. The columns change with the release, so they are found by name.

import { instantModel } from '../detect/show';
import { isIpv4, maskToPrefix } from '../model/ip';
import { normalizeMac } from '../model/names';
import { range, type ReadFn } from './readers';
import type { ShowCommandId, ShowOutput } from './types';

const at = (i: number) => [[i + 1, i + 1] as const];

interface Row {
  line: number;
  /** The cell of the first column with one of these names. */
  cell(...names: string[]): string;
}

/** The rows of the tables of an output, with the cells by the name of their column. */
function tableRows(lines: string[], from: number, to: number): Row[] {
  const rows: Row[] = [];
  let columns: { name: string; from: number; to: number }[] | null = null;
  for (let i = from; i <= to; i++) {
    const line = lines[i]!;
    if (/^-+(?:\s+-+)+\s*$/.test(line)) {
      const starts = [...line.matchAll(/-+/g)].map((m) => m.index);
      const header = lines[i - 1] ?? '';
      columns = starts.map((s, n) => ({
        name: header
          .slice(s, starts[n + 1])
          .trim()
          .toLowerCase(),
        from: s,
        to: starts[n + 1] ?? Infinity,
      }));
      continue;
    }
    if (line.trim() === '') {
      columns = null;
      continue;
    }
    // The header of a second table, or a note under the first one.
    if (!columns || /^-+(?:\s+-+)+\s*$/.test(lines[i + 1] ?? '')) continue;
    const cells = columns.map((c) => ({ name: c.name, text: line.slice(c.from, c.to).trim() }));
    rows.push({
      line: i,
      cell: (...names) => {
        for (const n of names) {
          const c = cells.find((x) => x.name === n);
          if (c) return c.text === '--' ? '' : c.text;
        }
        return '';
      },
    });
  }
  return rows;
}

const instantVersion: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    let m = /^ArubaOS \(MODEL: ([^)]+)\), Version (\S+)/.exec(line);
    if (m) {
      r.state.model ??= instantModel(m[1]!);
      r.state.version ??= m[2]!;
      read = true;
    } else if ((m = /^AP uptime is (.+?)\s*$/.exec(line))) {
      r.state.uptime ??= m[1]!;
      read = true;
    }
  }
  return read;
};

/** "AP-BR5-01  10.25.99.21*  access  disable  12  515(indoor)  ..."; "*" marks the leader. */
const instantAps: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (const row of tableRows(r.lines, a, b)) {
    const address = /^(\d+\.\d+\.\d+\.\d+)(\*?)/.exec(row.cell('ip address'));
    const name = row.cell('name');
    if (!name || !address || !isIpv4(address[1]!)) continue;
    const model = row.cell('type').replace(/\((?:indoor|outdoor)\)$/i, '');
    const serial = row.cell('serial #', 'serial');
    const channels = [
      'radio0 channel',
      'radio1 channel',
      'radio2 channel',
      '2.4 channel',
      '5.0 channel',
    ]
      .map((c) => row.cell(c))
      .filter((c) => /^\d/.test(c));
    const clients = row.cell('clients');
    const zone = row.cell('zone');
    r.state.accessPoints.push({
      name,
      ip: address[1]!,
      ...(address[2] ? { leader: true } : {}),
      ...(row.cell('mode') ? { mode: row.cell('mode') } : {}),
      ...(/^\d+$/.test(clients) ? { clients: Number(clients) } : {}),
      ...(model ? { model: instantModel(model) } : {}),
      ...(serial ? { serial } : {}),
      ...(zone ? { zone } : {}),
      channels,
      src: at(row.line),
    });
    // The serial numbers of the cluster also tell whose shows these are.
    if (serial && !r.state.serials.includes(serial)) r.state.serials.push(serial);
    read = true;
  }
  return read;
};

const instantClients: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (const row of tableRows(r.lines, a, b)) {
    const mac = normalizeMac(row.cell('mac address'));
    if (!mac) continue;
    const ip = row.cell('ip address');
    const optional = {
      name: row.cell('name'),
      system: row.cell('os'),
      network: row.cell('essid', 'network'),
      accessPoint: row.cell('access point'),
      channel: row.cell('channel'),
      role: row.cell('role'),
      signal: row.cell('signal'),
    };
    r.state.wifiClients.push({
      mac,
      ...(isIpv4(ip) && ip !== '0.0.0.0' ? { ip } : {}),
      ...Object.fromEntries(Object.entries(optional).filter(([, v]) => v !== '')),
      src: at(row.line),
    });
    read = true;
  }
  // A cluster without clients still answers.
  return read || r.lines.slice(a, b + 1).some((l) => /^Number of Clients\s*:/.test(l));
};

/** "eth0  2.5GE  up  up": the ports of the access point the command was typed on. */
const instantPorts: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  const rows = tableRows(r.lines, a, b);
  for (const row of rows) {
    let name = row.cell('port');
    const admin = row.cell('admin-state');
    const oper = row.cell('oper-state');
    if (!name || !oper) continue;
    // The uplink of the models with two ports is "bond0", the pair of them.
    if (name === 'bond0') {
      if (rows.some((x) => x.cell('port') === 'eth0')) continue;
      name = 'eth0';
    }
    const type = row.cell('type');
    r.state.ports.push({
      name,
      status: admin === 'down' && oper !== 'up' ? 'disabled' : oper === 'up' ? 'up' : 'down',
      statusText: oper,
      ...(type ? { type } : {}),
      src: at(row.line),
    });
    read = true;
  }
  return read;
};

/** "0.0.0.0   10.25.99.1   0.0.0.0   UG   0 0   0 br0": the table of the Linux kernel. */
const instantRoutes: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m =
      /^(\d+\.\d+\.\d+\.\d+)\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+\.\d+\.\d+\.\d+)\s+([A-Z]+)\s+(?:\d+\s+)+(\S+)\s*$/.exec(
        r.lines[i]!,
      );
    const prefix = m ? maskToPrefix(m[3]!) : null;
    if (!m || prefix === null) continue;
    const gateway = m[2] !== '0.0.0.0';
    r.state.routes.push({
      code: gateway ? 'S' : 'C',
      prefix: `${m[1]}/${prefix}`,
      ...(gateway ? { gateway: m[2]! } : {}),
      interface: m[5]!,
      selected: true,
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** "IP address  HW type  Flags  HW address  Mask  Device": the ARP table of Linux. */
const instantArp: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m =
      /^(\d+\.\d+\.\d+\.\d+)\s+0x\w+\s+0x\w+\s+([0-9a-f]{2}(?::[0-9a-f]{2}){5})\s+\S+\s+(\S+)\s*$/i.exec(
        r.lines[i]!,
      );
    if (!m) continue;
    const mac = normalizeMac(m[2]!);
    r.state.arp.push({ ip: m[1]!, ...(mac ? { mac } : {}), interface: m[3]!, src: at(i) });
    read = true;
  }
  return read;
};

/** The commands of Instant that others have too, told by what their output looks like. */
const SHAPES: Partial<Record<ShowCommandId, [RegExp, ReadFn]>> = {
  'show version': [/^Aruba Operating System Software|^ArubaOS \(MODEL: /, instantVersion],
  // EdgeOS has the same header, with "ether" as the type.
  'show arp': [/^\d+(?:\.\d+){3}\s+0x\w+\s+0x\w+\s/, instantArp],
  'show ip route': [/^Kernel IP routing table/, instantRoutes],
};

export const INSTANT_READERS: Partial<Record<ShowCommandId, ReadFn>> = {
  'show aps': instantAps,
  'show clients': instantClients,
  'show port status': instantPorts,
};

/** The reader of a command of an Aruba Instant access point, when the output is one of its own. */
export function instantReader(lines: string[], out: ShowOutput): ReadFn | undefined {
  const shape = out.id ? SHAPES[out.id] : undefined;
  if (!shape) return undefined;
  // Read with Aruba Central (#120), the command and the time are above the output.
  for (let i = out.from - 1; i < Math.min(out.to, out.from + 11); i++)
    if (shape[0].test(lines[i] ?? '')) return shape[1];
  return undefined;
}
