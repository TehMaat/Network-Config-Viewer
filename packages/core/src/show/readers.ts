// One reader for every command and format. Readers are tolerant: a line they do not
// recognise is skipped, never guessed. Values keep the lines of the show they come from.

import { junosModel, NEXUS_CHASSIS, nexusModel } from '../detect/show';
import { isIpv4 } from '../model/ip';
import { normalizeInterfaceName, normalizeMac } from '../model/names';
import { aoscxReader } from './aoscx';
import { arubaosReader } from './arubaos';
import { COMWARE_READERS } from './comware';
import { INSTANT_READERS, instantReader } from './instant';
import { edgeswitchReader } from './edgeswitch';
import { jetstreamReader } from './jetstream';
import { apiCallId, readFortigateApi } from './fortiapi';
import { readUdapiState } from './udapi';
import { readCentralApi } from './centralapi';
import { readMerakiApi } from './merakiapi';
import { readOmadaApi } from './omadaapi';
import { readUnifiApi } from './unifiapi';
import type {
  DeviceState,
  MacType,
  Neighbor,
  PairState,
  PoeState,
  PortStatus,
  ShowCommandId,
  ShowOutput,
  StackUnit,
  TunnelState,
} from './types';

export interface Reader {
  lines: string[];
  out: ShowOutput;
  state: DeviceState;
}

export type ReadFn = (r: Reader) => boolean;

const iface = (name: string) => normalizeInterfaceName(name);
const at = (i: number) => [[i + 1, i + 1] as const];
const span = (a: number, b: number) => [[a + 1, b + 1] as const];

/** 0-based indexes of the output lines. */
export function range(r: Reader): [number, number] {
  return [r.out.from - 1, Math.min(r.out.to, r.lines.length) - 1];
}

export function unit(state: DeviceState, member: number): StackUnit {
  let u = state.units.find((x) => x.member === member);
  if (!u) {
    u = { member, src: [] };
    state.units.push(u);
    state.units.sort((a, b) => a.member - b.member);
  }
  return u;
}

// ---- Cisco ---------------------------------------------------------------------------

const ciscoVersion: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let currentMember = 0;
  let inTable = false;
  let boardId: string | undefined;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    let m: RegExpExecArray | null;
    // Stack table: "*    1 52    WS-C2960X-48FPD-L   15.2(7)E10   C2960X-UNIVERSALK9-M [INSTALL]"
    if (/^Switch\s+Ports\s+Model/.test(line)) {
      inTable = true;
      continue;
    }
    if (inTable) {
      if (/^-+\s/.test(line)) continue;
      m = /^(\*?)\s+(\d+)\s+\d+\s+(\S+)\s+(\S+)\s+\S+/.exec(line);
      if (m) {
        const u = unit(r.state, Number(m[2]));
        u.model = m[3]!;
        u.version = m[4]!;
        u.src = at(i);
        read = true;
        continue;
      }
      inTable = false;
    }
    if ((m = /^Kernel uptime is (.+)$/.exec(line))) {
      // Nexus (#77): the name of the switch is on its own line, "Device name: SW-DC-NX1".
      r.state.uptime ??= m[1]!.trim();
      read = true;
    } else if ((m = /^\s+(?:NXOS|system):\s+version\s+(\S+)/.exec(line))) {
      r.state.version ??= m[1]!;
      read = true;
    } else if ((m = /^\s+Device name:\s+(\S+)/.exec(line))) {
      r.state.hostname ??= m[1]!;
      read = true;
    } else if ((m = NEXUS_CHASSIS.exec(line))) {
      r.state.model ??= nexusModel(m[1]!, m[2]);
      read = true;
    } else if ((m = /^\s+Processor Board ID\s+(\S+)/.exec(line))) {
      if (!r.state.serials.includes(m[1]!)) r.state.serials.push(m[1]!);
      read = true;
    } else if ((m = /^(\S+) uptime is (.+)$/.exec(line))) {
      r.state.hostname ??= m[1]!;
      r.state.uptime ??= m[2]!.trim();
      read = true;
    } else if ((m = /^Cisco Adaptive Security Appliance Software Version\s+(\S+)/.exec(line))) {
      r.state.version ??= m[1]!;
      read = true;
    } else if ((m = /^(\S+) up (\d+ (?:days?|hours?|mins?|secs?).*)$/.exec(line))) {
      // ASA: "FW-BR4 up 41 days 3 hours".
      r.state.hostname ??= m[1]!;
      r.state.uptime ??= m[2]!.trim();
      read = true;
    } else if ((m = /^Hardware:\s+([^,\s]+),/.exec(line))) {
      r.state.model ??= m[1]!;
      read = true;
    } else if ((m = /^Serial Number:\s*(\S+)/.exec(line))) {
      if (!r.state.serials.includes(m[1]!)) r.state.serials.push(m[1]!);
      read = true;
    } else if ((m = /^Cisco IOS XE Software, Version\s+(\S+)/.exec(line))) {
      r.state.version ??= m[1]!;
      read = true;
    } else if ((m = /^Cisco IOS Software\b.*?Version\s+([^,\s]+)/.exec(line))) {
      r.state.version ??= m[1]!;
      read = true;
    } else if ((m = /^\s*(?:SW version|Version:)\s+(\d+(?:\.\d+)+)/.exec(line))) {
      // Small Business: "Version: 3.4.1.03" under "Active-image", or "SW version 2.5.9.54".
      r.state.version ??= m[1]!;
      read = true;
    } else if ((m = /^Switch 0?(\d+)\s*$/.exec(line))) {
      currentMember = Number(m[1]);
    } else if ((m = /^System Serial Number\s*:\s*(\S+)/.exec(line))) {
      unit(r.state, currentMember || 1).serial = m[1]!;
      if (!r.state.serials.includes(m[1]!)) r.state.serials.push(m[1]!);
      read = true;
    } else if ((m = /^Processor board ID\s+(\S+)/.exec(line))) {
      boardId = m[1]!;
      if (!r.state.serials.includes(m[1]!)) r.state.serials.push(m[1]!);
      read = true;
    } else if ((m = /^Model [Nn]umber\s*:\s*(\S+)/.exec(line))) {
      unit(r.state, currentMember || 1).model ??= m[1]!;
      r.state.model ??= m[1]!;
      read = true;
    }
  }
  // On the classic Catalysts the first member's serial is the "Processor board ID".
  if (boardId && r.state.units.length > 0) {
    const first = r.state.units.find((u) => u.member === 1);
    if (first && !first.serial) first.serial = boardId;
  }
  r.state.model ??= r.state.units[0]?.model;
  return read;
};

const ciscoInventory: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const name = /^NAME:\s*"([^"]*)"/.exec(r.lines[i]!);
    if (!name) continue;
    const pidLine = r.lines[i + 1] ?? '';
    const pid = /PID:\s*([^,\s]+)/.exec(pidLine);
    // Nexus writes the serial number on a third line in some versions (#77).
    const sn =
      /SN:\s*([^,\s]+)/.exec(pidLine) ??
      (/^NAME:/.test(r.lines[i + 2] ?? '') ? null : /^\s*SN:\s*(\S+)/.exec(r.lines[i + 2] ?? ''));
    if (/^Chassis$/i.test(name[1]!.trim()) && /^N\d/.test(pid?.[1] ?? '')) {
      // The part number of a Nexus is whole here, and shorter in "show version".
      r.state.model = pid![1]!;
      if (sn && !r.state.serials.includes(sn[1]!)) r.state.serials.push(sn[1]!);
      read = true;
      continue;
    }
    const member = /^(?:Switch\s+)?(\d+)$/.exec(name[1]!.trim());
    if (member && pid) {
      const u = unit(r.state, Number(member[1]));
      u.model = pid[1]!;
      if (sn) u.serial = sn[1]!;
      u.src = span(i, i + 1);
      read = true;
    }
    if (sn && !r.state.serials.includes(sn[1]!) && member) r.state.serials.push(sn[1]!);
  }
  return read;
};

/** The states a Nexus writes in nine characters (#77). */
const NXOS_STATUS: Record<string, PortStatus> = {
  notconnec: 'notconnect',
  errDisabl: 'err-disabled',
  'err-disab': 'err-disabled',
  suspended: 'suspended',
  suspndByV: 'suspended',
  suspnd: 'suspended',
  sfpAbsent: 'notconnect',
  xcvrAbsen: 'notconnect',
  xcvrInval: 'other',
  noOperMem: 'down',
  channelDo: 'down',
  linkFlapE: 'err-disabled',
  bpduGuard: 'err-disabled',
  parentDow: 'down',
  down: 'down',
};

const IOS_STATUS =
  /^(\S+)\s+(.*?)\s*\b(connected|notconnect|notconnec|disabled|err-disabled|err-disab|errDisabl|inactive|monitoring|suspended|suspndByV|suspnd|sfpAbsent|xcvrAbsen|xcvrInval|noOperMem|channelDo|linkFlapE|bpduGuard|parentDow|faulty|down)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/;

const ciscoInterfacesStatus: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  const sb = r.lines.slice(a, b + 1).some((l) => /^Port\s+Type\s+Duplex\s+Speed\s+Neg/.test(l));
  // A Nexus writes "--" for what is not there, and lines around the header (#77).
  const nxos = r.lines.slice(a, b + 1).some((l) => /^(?:-{60,}|mgmt0\s|Eth\d)/.test(l));
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    if (sb) {
      // gi1/0/1  1G-Copper    Full    1000  Enabled  Off  Up          Disabled On
      // Po1      1G      Full    1000   Enabled  Off      Up
      const m =
        /^((?:gi|te|fa|Po|po|tw|xe)\S*)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(Up|Down|Not Present)\b/.exec(
          line,
        );
      if (!m) continue;
      const state = m[7]!;
      const status: PortStatus = state === 'Up' ? 'up' : state === 'Down' ? 'down' : 'not-present';
      r.state.ports.push({
        name: iface(m[1]!),
        status,
        statusText: state,
        type: m[2]!,
        ...(m[3] !== '--' ? { duplex: m[3]! } : {}),
        ...(m[4] !== '--' ? { speed: m[4]! } : {}),
        src: at(i),
      });
      read = true;
      continue;
    }
    const m = IOS_STATUS.exec(line);
    if (!m || /^Port\b/.test(line)) continue;
    const text = m[3]!;
    const known: PortStatus[] = [
      'connected',
      'notconnect',
      'disabled',
      'err-disabled',
      'inactive',
      'monitoring',
      'suspended',
    ];
    r.state.ports.push({
      name: iface(m[1]!),
      status: (known as string[]).includes(text)
        ? (text as PortStatus)
        : ((nxos ? NXOS_STATUS[text] : undefined) ?? 'other'),
      statusText: text,
      vlan: m[4]!,
      duplex: m[5]!,
      speed: m[6]!,
      ...(written(m[7]!) ? { type: m[7]!.trim() } : {}),
      ...(written(m[2]!) ? { description: m[2]!.trim() } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** A value of a table, not the "--" of a Nexus where there is none. */
const written = (text: string) => text.trim() !== '' && text.trim() !== '--';

const ciscoVlanBrief: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let current: DeviceState['vlans'][number] | null = null;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const m =
      /^(\d+)\s+(\S+)\s+(active|act\/lshut|sus\/lshut|act\/ishut|suspended|act\/unsup)\s*(.*)$/.exec(
        line,
      );
    if (m) {
      current = {
        id: Number(m[1]),
        name: m[2]!,
        status: m[3]!,
        ports: splitPorts(m[4]!),
        src: at(i),
      };
      r.state.vlans.push(current);
      read = true;
    } else if (current && /^\s{20,}\S/.test(line)) {
      current.ports.push(...splitPorts(line));
      current.src = [[current.src[0]![0], i + 1]];
    } else if (!/^\s*$/.test(line)) {
      current = null;
    }
  }
  return read;
};

/** Small Business "show vlan": ID and name; the port columns use ranges. */
const sbVlan: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = /^\s*(\d{1,4})\s+(\S+)\s+(.*?)\s+([DSGRV]+)\s*$/.exec(r.lines[i]!);
    if (!m) continue;
    r.state.vlans.push({ id: Number(m[1]), name: m[2]!, ports: [], src: at(i) });
    read = true;
  }
  return read;
};

function splitPorts(text: string): string[] {
  return text
    .split(/[,\s]+/)
    .map((p) => p.trim())
    .filter((p) => /^[A-Za-z]/.test(p))
    .map(iface);
}

const ciscoEtherchannel: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let current: DeviceState['etherchannels'][number] | null = null;
  const member = /([A-Za-z]+[\d/]+)\(([A-Za-z]+)\)/g;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    // Nexus: "10    Po10(SU)    Eth      LACP      Eth1/1(P)", with the type before (#77).
    const m = /^(\d+)\s+(Po\d+)\(([A-Za-z]+)\)\s+(?:Eth\s+)?(\S+)?\s*(.*)$/.exec(line);
    if (m) {
      current = {
        group: Number(m[1]),
        name: iface(m[2]!),
        flags: m[3]!,
        ...(m[4] && !/^(-|NONE)$/.test(m[4]) ? { protocol: m[4] } : {}),
        members: [...(m[5] ?? '').matchAll(member)].map((x) => ({
          name: iface(x[1]!),
          flags: x[2]!,
        })),
        src: at(i),
      };
      r.state.etherchannels.push(current);
      read = true;
    } else if (current && /^\s+\S+\(/.test(line)) {
      current.members.push(
        ...[...line.matchAll(member)].map((x) => ({ name: iface(x[1]!), flags: x[2]! })),
      );
      current.src = [[current.src[0]![0], i + 1]];
    } else {
      current = null;
    }
  }
  return read;
};

const ciscoCdp: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let start = -1;
  const flush = (end: number) => {
    if (start < 0) return;
    const block = r.lines.slice(start, end);
    const device = /^Device ID:\s*(.+)$/.exec(block[0]!)?.[1]?.trim();
    const intf = block
      .map((l) => /^Interface:\s*([^,]+),\s*Port ID \(outgoing port\):\s*(.+)$/.exec(l))
      .find(Boolean);
    if (device && intf) {
      const ip = block.map((l) => /^\s*IP(?:v4)? address:\s*(\S+)/i.exec(l)).find(Boolean)?.[1];
      const platform = block
        .map((l) => /^Platform:\s*([^,]+)/.exec(l))
        .find(Boolean)?.[1]
        ?.trim();
      r.state.neighbors.push({
        protocol: 'cdp',
        local: iface(intf[1]!.trim()),
        device: device.replace(/\..*$/, (d) => (isIpv4(device) ? d : '')),
        port: intf[2]!.trim(),
        ...(ip ? { ip } : {}),
        ...(platform ? { platform: platform.replace(/^cisco\s+/i, '') } : {}),
        src: span(start, end - 1),
      });
      read = true;
    }
    start = -1;
  };
  for (let i = a; i <= b; i++) {
    if (/^Device ID:/.test(r.lines[i]!)) {
      flush(i);
      start = i;
    }
  }
  flush(b + 1);
  return read;
};

const ciscoLldpDetail: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let start = -1;
  const flush = (end: number) => {
    if (start < 0) return;
    const block = r.lines.slice(start, end);
    const get = (re: RegExp) =>
      block
        .map((l) => re.exec(l))
        .find(Boolean)?.[1]
        ?.trim();
    const local = get(/^Local Intf:\s*(\S+)/) ?? get(/^Local Port id:\s*(\S+)/);
    const device = get(/^System Name:\s*(.+)$/) ?? get(/^Chassis id:\s*(\S+)/);
    if (local && device) {
      const descIndex = block.findIndex((l) => /^System Description:/.test(l));
      // Nexus: the description on the same line, the address in "Management Address" (#77).
      const description =
        descIndex >= 0
          ? /^System Description:\s*(\S.*)$/.exec(block[descIndex]!)?.[1]?.trim() ||
            block[descIndex + 1]?.trim()
          : undefined;
      const ip =
        get(/^\s+IP:\s*(\S+)/) ?? get(/^(?:IPv4 )?Management Address:\s*(\d+\.\d+\.\d+\.\d+)/);
      const port = get(/^Port id:\s*(\S+)/);
      const caps = get(/^Enabled Capabilities:\s*(.+)$/);
      r.state.neighbors.push({
        protocol: 'lldp',
        local: iface(local),
        device: device.replace(/\.[a-z].*$/i, ''),
        ...(port ? { port } : {}),
        ...(ip ? { ip } : {}),
        ...(description ? { description } : {}),
        ...(caps ? { capabilities: caps } : {}),
        src: span(start, end - 1),
      });
      read = true;
    }
    start = -1;
  };
  // Nexus: the neighbour begins with its chassis, and "Local Port id" follows (#77).
  const nxos = r.lines.slice(a, b + 1).some((l) => /^Local Port id:/.test(l));
  const first = nxos ? /^Chassis id:/ : /^Local Intf:/;
  for (let i = a; i <= b; i++) {
    if (first.test(r.lines[i]!)) {
      flush(i);
      start = i;
    } else if (/^Total entries displayed/.test(r.lines[i]!)) {
      flush(i);
    }
  }
  flush(b + 1);
  return read;
};

/** Small Business "show lldp neighbors": one line per neighbour. */
const sbLldp: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = /^((?:gi|te|fa|Po)\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.*?)\s+(\d+)\s*$/.exec(r.lines[i]!);
    if (!m) continue;
    r.state.neighbors.push({
      protocol: 'lldp',
      local: iface(m[1]!),
      device: m[4]!,
      port: m[3]!,
      capabilities: m[5]!.trim(),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/**
 * Nexus (#77): "*  100     0000.5e00.5301   dynamic  0         F      F    Po10". The addresses
 * the other switch of a vPC pair learned are on the peer-link, "vPC Peer-Link" or its port.
 */
const NXOS_MAC =
  /^\s*[*+GC~(][\w)*+~]*\s+(\d+|-)\s+([0-9a-fA-F]{4}\.[0-9a-fA-F]{4}\.[0-9a-fA-F]{4})\s+(\S+)\s+(\S+)\s+[TF]\s+[TF]\s+(\S.*?)\s*$/;

const ciscoMacTable: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const nx = NXOS_MAC.exec(line);
    if (nx) {
      const mac = normalizeMac(nx[2]!);
      // Its own addresses are on "sup-eth1(R)" or without a VLAN.
      if (mac && nx[1] !== '-' && /^(?:Eth|Po|Ethernet|port-channel)\d/i.test(nx[5]!)) {
        r.state.macs.push({
          mac,
          vlan: Number(nx[1]),
          type: nx[3] === 'dynamic' || nx[3] === 'static' || nx[3] === 'secure' ? nx[3] : 'other',
          port: iface(nx[5]!),
          src: at(i),
        });
      }
      read = true;
      continue;
    }
    // IOS:  "  10    0000.5e00.5301    DYNAMIC     Gi1/0/30"
    // SB:   "     10        00:00:5e:00:53:20    gi1/0/5    dynamic"
    let m =
      /^\s*(\d+)\s+([0-9a-fA-F.:-]{12,17})\s+(DYNAMIC|STATIC|SECURE\w*|dynamic|static|secure|self|management|\S+)\s+(\S+)\s*$/.exec(
        line,
      );
    let vlan: string, mac: string, type: string, port: string;
    if (m && /\./.test(m[2]!)) {
      [, vlan, mac, type, port] = m as unknown as [string, string, string, string, string];
    } else {
      m = /^\s*(\d+)\s+([0-9a-fA-F:]{17})\s+(\S+)\s+(\S+)\s*$/.exec(line);
      if (!m) continue;
      [, vlan, mac, port, type] = m as unknown as [string, string, string, string, string];
    }
    const normalized = normalizeMac(mac);
    if (!normalized || /^(CPU|self|0)$/i.test(port) || /^(self|management)$/i.test(type)) continue;
    const t = type.toLowerCase();
    const macType: MacType = t.startsWith('dyn')
      ? 'dynamic'
      : t.startsWith('stat')
        ? 'static'
        : t.startsWith('secure')
          ? 'secure'
          : 'other';
    r.state.macs.push({
      mac: normalized,
      vlan: Number(vlan),
      type: macType,
      port: iface(port),
      src: at(i),
    });
    read = true;
  }
  return read;
};

const ciscoArp: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    // IOS: "Internet  10.10.99.250           12   0000.5e00.53f1  ARPA   Vlan99"
    let m = /^Internet\s+(\S+)\s+(\S+)\s+(\S+)\s+ARPA\s+(\S+)/.exec(line);
    if (m) {
      const mac = normalizeMac(m[3]!);
      r.state.arp.push({
        ip: m[1]!,
        ...(mac ? { mac } : {}),
        age: m[2]!,
        interface: iface(m[4]!),
        src: at(i),
      });
      read = true;
      continue;
    }
    // Nexus: "10.40.200.21    00:12:05  0000.5e00.5321  Vlan200" (#77).
    m =
      /^(\d+\.\d+\.\d+\.\d+)\s+(\S+)\s+([0-9a-fA-F]{4}\.[0-9a-fA-F]{4}\.[0-9a-fA-F]{4})\s+([A-Za-z]\S*)/.exec(
        line,
      );
    if (m) {
      r.state.arp.push({
        ip: m[1]!,
        mac: normalizeMac(m[3]!)!,
        ...(m[2] !== '-' ? { age: m[2]! } : {}),
        interface: iface(m[4]!),
        src: at(i),
      });
      read = true;
      continue;
    }
    // SB: "vlan 99    gi1/0/48     10.23.99.1        00:00:5e:00:53:f2   dynamic"
    m = /^\s*(vlan \d+)\s+(\S+)\s+(\d+\.\d+\.\d+\.\d+)\s+([0-9a-fA-F:]{17})\s+(\S+)/.exec(line);
    if (m) {
      r.state.arp.push({
        ip: m[3]!,
        mac: normalizeMac(m[4]!)!,
        interface: iface(m[1]!.replace(' ', '')),
        src: at(i),
      });
      read = true;
    }
  }
  return read;
};

const ciscoPower: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    // IOS: "Gi1/0/1   auto   on         6.1     IP Phone 8845       2     30.0"
    let m =
      /^((?:Gi|Te|Fa|Tw|Mu)\S+)\s+(auto|static|off|never|consumption)\s+(on|off|faulty|power-deny|err-disable)\s+([\d.]+)\s+(.*?)\s+(\S+)\s+([\d.]+)\s*$/.exec(
        line,
      );
    if (m) {
      const device = m[5]!.trim();
      r.state.poe.push({
        port: iface(m[1]!),
        admin: m[2]!,
        oper: m[3]!,
        watts: Number(m[4]),
        ...(device && device !== 'n/a' ? { device } : {}),
        ...(m[6] !== 'n/a' ? { class: m[6]! } : {}),
        maxWatts: Number(m[7]),
        src: at(i),
      });
      read = true;
      continue;
    }
    // SB: "gi1/0/1        IP Phone              Auto           On          low       class2"
    m =
      /^((?:gi|te|fa)\S+)\s+(.*?)\s*(Auto|Never)\s+(On|Off|Searching|Fault|Test|Delivering Power|Disabled)\s+(\S+)\s+(\S+)\s*$/.exec(
        line,
      );
    if (m) {
      const device = m[2]!.trim();
      r.state.poe.push({
        port: iface(m[1]!),
        admin: m[3]!.toLowerCase(),
        oper: m[4]!.toLowerCase(),
        ...(device ? { device } : {}),
        class: m[6]!,
        src: at(i),
      });
      read = true;
    }
  }
  return read;
};

/** "show vpc" of a Nexus (#77): the pair, its peer-link and every vPC. */
const nexusVpc: ReadFn = (r) => {
  const [a, b] = range(r);
  const pair: PairState = { kind: 'vpc', lags: [], src: span(a, b) };
  let read = false;
  let table: 'peer-link' | 'lags' | undefined;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    let m: RegExpExecArray | null;
    if ((m = /^(\S.*?)\s+:\s*(.*?)\s*$/.exec(line))) {
      const [, label, value] = m as unknown as [string, string, string];
      if (label === 'vPC domain id') pair.domain = value;
      else if (label === 'vPC role') pair.role = value;
      else if (label === 'Peer status') {
        pair.peerText = value;
        pair.peerUp = /formed ok|alive/i.test(value) && !/not/i.test(value);
      } else if (label === 'vPC keep-alive status') {
        pair.keepaliveText = value;
        pair.keepaliveUp = /peer is alive/i.test(value);
      } else if (label === 'Configuration consistency status') {
        pair.consistencyText = value;
        pair.consistent = /^success/i.test(value);
      } else continue;
      read = true;
    } else if (/^vPC Peer-link status/i.test(line)) table = 'peer-link';
    else if (/^vPC status/i.test(line)) table = 'lags';
    else if (table === 'peer-link' && (m = /^\d+\s+(Po\d+)\s+(\S+)/.exec(line)))
      pair.peerLink = { port: iface(m[1]!), up: m[2] === 'up' };
    else if (
      table === 'lags' &&
      (m = /^(\d+)\s+(Po\d+|Eth[\d/]+)\s+(up|down\*?)\s*(\S+)?\s*(.*)$/.exec(line))
    ) {
      const consistency = m[4] ?? '';
      // The VLANs end the line; the reason may be cut and go on in the next one.
      const reason = m[5]!.replace(/\s+(?:-|[\d,-]+)\s*$/, '').trim();
      pair.lags.push({
        id: m[1]!,
        port: iface(m[2]!),
        up: m[3] === 'up',
        statusText: m[3]!,
        ...(/^(success|failed)/i.test(consistency)
          ? { consistent: /^success/i.test(consistency) }
          : {}),
        ...(reason ? { reason } : {}),
        src: at(i),
      });
    }
  }
  if (read) r.state.pair ??= pair;
  return read;
};

// ---- FortiOS ---------------------------------------------------------------------------

const fortiStatus: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    let m: RegExpExecArray | null;
    if ((m = /^Version:\s+(\S+)\s+v(\d+\.\d+\.\d+)/.exec(line))) {
      // "FortiSwitch-124F-FPOE" as the configuration has it: "FortiSwitch 124F-FPOE" (#41).
      r.state.model ??= m[1]!.replace(/^FortiSwitch-/, 'FortiSwitch ');
      r.state.version ??= m[2]!;
      read = true;
    } else if ((m = /^Serial-Number:\s+(\S+)/.exec(line))) {
      if (!r.state.serials.includes(m[1]!)) r.state.serials.push(m[1]!);
      read = true;
    } else if ((m = /^Hostname:\s+(\S+)/.exec(line))) {
      r.state.hostname ??= m[1]!;
      read = true;
    } else if ((m = /^(?:Cluster )?[Uu]ptime:\s+(.+)$/.exec(line))) {
      r.state.uptime ??= m[1]!.trim();
    } else if (
      (m = /^System time:\s+\w{3}\s+(\w{3})\s+(\d{1,2})\s+([\d:]{8})\s+(\d{4})/.exec(line))
    ) {
      // "System time: Fri Dec 18 14:17:52 2026": the clock the hit counters are read against.
      const month = MONTHS.indexOf(m[1]!.toLowerCase()) + 1;
      if (month > 0)
        r.state.time ??= `${m[4]}-${String(month).padStart(2, '0')}-${m[2]!.padStart(2, '0')} ${m[3]}`;
    }
  }
  return read;
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** A date a FortiGate writes before its clock is set: 2000-01-01, the clock of a new boot. */
const CLOCK_UNSET = /^(19\d\d|2000)-/;

/** "pkts:81725296 (298905 490078 ...)": the total and the values in brackets. */
function counterLine(line: string): { key: string; total: number; values: number[] } | null {
  const m = /^([a-z_ ]+):\s*(\d+)\s*(?:\(([\d\s]*)\))?\s*$/.exec(line.trim());
  if (!m) return null;
  return {
    key: m[1]!.trim(),
    total: Number(m[2]),
    values: (m[3] ?? '').trim().split(/\s+/).filter(Boolean).map(Number),
  };
}

/**
 * "diagnose firewall iprope show 100004 1 19 27" (#44): one block per policy, from "idx:1" to
 * the next. A policy that saw no traffic has no "hit count" line. Only the group of the
 * forward policies (100004) is read: the other groups are local-in and multicast rules.
 */
const fortiIprope: ReadFn = (r) => {
  const group = r.out.command.trim().split(/\s+/)[4];
  if (group !== '100004') return false;
  const [a, b] = range(r);
  let read = false;
  let i = a;
  while (i <= b) {
    const head = /^idx:\s*(\d+)\s*$/.exec(r.lines[i]!.trim());
    if (!head) {
      i++;
      continue;
    }
    let end = i + 1;
    while (end <= b && !/^idx:\s*\d+\s*$/.test(r.lines[end]!.trim())) end++;
    let hits = 0;
    let packets = 0;
    let bytes = 0;
    let daily: number[] | undefined;
    let firstHit: string | undefined;
    let lastHit: string | undefined;
    let clockUnset = false;
    for (let j = i + 1; j < end; j++) {
      const line = r.lines[j]!;
      const dates = /first hit:\s*(\S+ \S+)\s+last hit:\s*(\S+ \S+)/.exec(line);
      if (dates) {
        for (const [k, d] of [
          [0, dates[1]!],
          [1, dates[2]!],
        ] as const) {
          if (CLOCK_UNSET.test(d)) clockUnset = true;
          else if (k === 0) firstHit = d;
          else lastHit = d;
        }
        continue;
      }
      const c = counterLine(line);
      if (!c) continue;
      if (c.key === 'hit count') {
        hits = c.total;
        if (c.values.length > 0) daily = c.values;
      } else if (/^(?:asic_|nturbo_)?pkts$/.test(c.key)) packets += c.total;
      else if (/^(?:asic_|nturbo_)?bytes$/.test(c.key)) bytes += c.total;
    }
    r.state.policyHits.push({
      policy: Number(head[1]),
      hits,
      packets,
      bytes,
      ...(firstHit ? { firstHit } : {}),
      ...(lastHit ? { lastHit } : {}),
      ...(clockUnset ? { clockUnset: true } : {}),
      ...(daily ? { daily } : {}),
      ...(r.out.context ? { context: r.out.context } : {}),
      src: span(i, end - 1),
    });
    read = true;
    i = end;
  }
  return read;
};

/**
 * "show ip access-lists" of Cisco IOS and IOS-XE (#44): the entries of every access list, with
 * "(N matches)" at the end of those that matched something. The access lists IOS-XE makes by
 * itself are read too: they are not in the configuration, so they never meet a rule.
 */
const ciscoAccessLists: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let acl: string | null = null;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const head = /^(?:Standard|Extended|Reflexive) IP access list (\S+)/.exec(line);
    if (head) {
      acl = head[1]!;
      continue;
    }
    // IPv6, MAC and role-based lists have another shape: their entries are not read.
    if (/^\S/.test(line)) {
      acl = null;
      continue;
    }
    if (!acl) continue;
    const m = /^\s+(\d+)\s+(?:permit|deny)\b.*?(?:\((\d+) match(?:es)?\))?\s*$/.exec(line);
    if (!m) continue;
    r.state.aclHits.push({
      acl,
      seq: Number(m[1]),
      matches: m[2] ? Number(m[2]) : 0,
      src: at(i),
    });
    read = true;
  }
  return read;
};

const fortiInterfacePhysical: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let name: string | null = null;
  let start = -1;
  let status = '';
  let speed = '';
  const flush = (end: number) => {
    if (name && status) {
      r.state.ports.push({
        name,
        status: status === 'up' ? 'up' : 'down',
        statusText: status,
        ...(speed && speed !== 'n/a' ? { speed } : {}),
        src: span(start, end - 1),
      });
      read = true;
    }
    name = null;
    status = '';
    speed = '';
  };
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const head = /^\s+==\[(.+)\]\s*$/.exec(line);
    if (head) {
      flush(i);
      name = head[1]!;
      start = i;
      continue;
    }
    const s = /^\s+status:\s*(\S+)/.exec(line);
    if (s) status = s[1]!;
    const sp = /^\s+speed:\s*(\S+)/.exec(line);
    if (sp) speed = sp[1]!;
  }
  flush(b + 1);
  return read;
};

const fortiTunnelSummary: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m =
      /^'([^']+)'\s+(\S+?):\d+\s+selectors\(total,up\):\s*(\d+)\/(\d+)\s+rx\(pkt,err\):\s*(\d+)\/\d+\s+tx\(pkt,err\):\s*(\d+)/.exec(
        r.lines[i]!,
      );
    if (!m) continue;
    r.state.tunnels.push({
      name: m[1]!.replace(/_\d+$/, ''),
      instance: m[1]!,
      remote: m[2]!,
      selectorsTotal: Number(m[3]),
      selectorsUp: Number(m[4]),
      rxPackets: Number(m[5]),
      txPackets: Number(m[6]),
      ...(r.out.context ? { context: r.out.context } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

const fortiIkeGateways: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let start = -1;
  let name = '';
  let version: number | undefined;
  let established: boolean | undefined;
  let remote: string | undefined;
  let vdom: string | undefined;
  const flush = (end: number) => {
    if (name) {
      const existing = r.state.tunnels.find((t) => t.instance === name);
      if (existing) {
        if (version !== undefined) existing.ikeVersion = version;
        if (established !== undefined) existing.ikeEstablished = established;
      } else {
        r.state.tunnels.push({
          name: name.replace(/_\d+$/, ''),
          instance: name,
          ...(remote ? { remote } : {}),
          selectorsTotal: 0,
          selectorsUp: 0,
          ...(version !== undefined ? { ikeVersion: version } : {}),
          ...(established !== undefined ? { ikeEstablished: established } : {}),
          ...((vdom ?? r.out.context) ? { context: vdom ?? r.out.context } : {}),
          src: span(start, end - 1),
        });
      }
      read = true;
    }
    name = '';
    version = undefined;
    established = undefined;
    remote = undefined;
  };
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    let m: RegExpExecArray | null;
    if ((m = /^vd:\s*([^/\s]+)/.exec(line))) {
      flush(i);
      vdom = m[1]!;
      start = i;
    } else if ((m = /^name:\s*(\S+)/.exec(line))) {
      if (name) flush(i);
      if (start < 0 || start < i - 2) start = i;
      name = m[1]!;
    } else if ((m = /^version:\s*(\d)/.exec(line))) version = Number(m[1]);
    else if ((m = /^addr:\s*\S+\s*->\s*(\S+?):\d+/.exec(line))) remote = m[1]!;
    else if ((m = /^IKE SA:.*established\s+(\d+)\/(\d+)/.exec(line)))
      established = Number(m[1]) > 0;
  }
  flush(b + 1);
  return read;
};

const fortiRoutes: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let last: { code: string; prefix: string } | null = null;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    // "S*      0.0.0.0/0 [10/0] via 203.0.113.1, wan1, [1/0]"
    // "C       10.10.10.0/24 is directly connected, VL10-DATA"
    // "S       10.40.0.0/16 [10/0] is directly connected, VPN-DC, [1/0]"
    // "                  [20/0] via 198.51.100.9, wan2, [1/0]"  (another path)
    let m = /^([A-Z][A-Z0-9 ]{0,4}?)\*?\s+(\d+\.\d+\.\d+\.\d+\/\d+)\s+(.*)$/.exec(line);
    let code: string;
    let prefix: string;
    let rest: string;
    if (m && !/^Codes/.test(line)) {
      code = m[1]!.trim();
      prefix = m[2]!;
      rest = m[3]!;
      last = { code, prefix };
    } else if (last && (m = /^\s{8,}(\[.*)$/.exec(line))) {
      ({ code, prefix } = last);
      rest = m[1]!;
    } else {
      continue;
    }
    const metric = /\[(\d+)\/(\d+)\]/.exec(rest);
    // "via 10.255.1.21 (recursive is directly connected, ADVPN-WAN1), 2d03h, [1/0]":
    // the interface of a recursive route is inside the parentheses.
    const recursive = /\(recursive (?:is directly connected|via \S+),\s*([^)]+)\)/.exec(rest);
    const via = /via\s+(\d+\.\d+\.\d+\.\d+)(?:\s+\([^)]*\))?(?:,\s*([A-Za-z][^,\s]*))?/.exec(rest);
    // A static route to an interface: "[10/0] is directly connected, VPN-DC, [1/0]".
    const direct = /^(?:\[\d+\/\d+\]\s+)?is directly connected,\s*([^,\s]+)/.exec(rest);
    const age = /,\s*(\d+[dhms][\w:]*)/.exec(rest);
    r.state.routes.push({
      code,
      prefix,
      ...(metric ? { distance: Number(metric[1]), metric: Number(metric[2]) } : {}),
      ...(via ? { gateway: via[1]! } : {}),
      ...(recursive
        ? { interface: recursive[1]!.trim() }
        : via?.[2] && !/^\d+[dhms]/.test(via[2])
          ? { interface: via[2] }
          : direct
            ? { interface: direct[1]! }
            : {}),
      ...(age ? { age: age[1]! } : {}),
      selected: true,
      ...(r.out.context ? { context: r.out.context } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

const fortiBgpSummary: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    // "10.255.1.21     4      65000      5432      5440        11    0    0 2d03h12m        1"
    const m =
      /^(\d+\.\d+\.\d+\.\d+)\s+4\s+(\d+)\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+(\S+)\s+(\S+)\s*$/.exec(
        r.lines[i]!,
      );
    if (!m) continue;
    const established = /^\d+$/.test(m[4]!);
    r.state.bgp.push({
      neighbor: m[1]!,
      remoteAs: m[2]!,
      upDown: m[3]!,
      state: established ? 'Established' : m[4]!,
      ...(established ? { prefixes: Number(m[4]) } : {}),
      ...(r.out.context ? { context: r.out.context } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

const fortiHealthCheck: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let check = '';
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const head = /^Health Check\((.+)\):\s*$/.exec(line);
    if (head) {
      check = head[1]!;
      continue;
    }
    const m = /^Seq\((\d+)\s+([^)]+)\):\s*state\((\w+)\)(.*)$/.exec(line);
    if (!m || !check) continue;
    const rest = m[4]!;
    const num = (re: RegExp) => {
      const x = re.exec(rest);
      return x ? Number(x[1]) : undefined;
    };
    const loss = num(/packet-loss\(([\d.]+)%\)/);
    const latency = num(/latency\(([\d.]+)\)/);
    const jitter = num(/jitter\(([\d.]+)\)/);
    const map = /sla_map=0x([0-9a-f]+)/i.exec(rest);
    r.state.sla.push({
      healthCheck: check,
      seq: Number(m[1]),
      member: m[2]!.trim(),
      alive: m[3] === 'alive',
      ...(loss !== undefined ? { packetLoss: loss } : {}),
      ...(latency !== undefined ? { latency } : {}),
      ...(jitter !== undefined ? { jitter } : {}),
      ...(map ? { slaMap: parseInt(map[1]!, 16) } : {}),
      ...(r.out.context ? { context: r.out.context } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

const fortiSdwanService: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let current: DeviceState['sdwanServices'][number] | null = null;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const head = /^Service\((\d+)\):/.exec(line);
    if (head) {
      current = {
        id: Number(head[1]),
        members: [],
        ...(r.out.context ? { context: r.out.context } : {}),
        src: at(i),
      };
      r.state.sdwanServices.push(current);
      read = true;
      continue;
    }
    const m = /^\s+\d+:\s*Seq_num\((\d+)\s+(\S+)[^)]*\),\s*(alive|dead)(.*)$/.exec(line);
    if (m && current) {
      const sla = /sla\(0x([0-9a-f]+)\)/i.exec(m[4]!);
      current.members.push({
        seq: Number(m[1]),
        interface: m[2]!,
        alive: m[3] === 'alive',
        selected: /\bselected\b/.test(m[4]!),
        ...(sla ? { sla: parseInt(sla[1]!, 16) } : {}),
      });
      current.src = [[current.src[0]![0], i + 1]];
    }
  }
  return read;
};

/**
 * The FortiSwitches managed by the FortiGate (#15, part 4): one row per switch, from the serial
 * number to the name. The format is to be confirmed with a real output.
 */
const fortiSwitchStatus: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m =
      /^(S[0-9A-Z]{10,})\s+(v\S+(?:\s+\(\d+\))?)\s+(\S+)\s+(?:(\S+)\s+)?(\d+\.\d+\.\d+\.\d+)\s+(.*?)\s+(\S+)\s*$/.exec(
        r.lines[i]!,
      );
    if (!m) continue;
    const text = m[3]!;
    r.state.managedSwitches.push({
      serial: m[1]!,
      version: m[2]!,
      statusText: text,
      status: /\/up$/i.test(text) ? 'up' : 'down',
      address: m[5]!,
      name: m[7]!,
      src: at(i),
    });
    read = true;
  }
  return read;
};

/**
 * MAC addresses on the ports of the managed FortiSwitches: a block for every switch, under its
 * serial number. The format is to be confirmed with a real output.
 */
const fortiSwitchMacs: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let current: string | null = null;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const head = /^(S[0-9A-Z]{10,})\s*:\s*$/.exec(line.trim());
    if (head) {
      current = head[1]!;
      continue;
    }
    const m = /^\s*([0-9a-f]{2}(?::[0-9a-f]{2}){5})\s+(\S+)\s+(\d+)(?:\s+(\S+))?/i.exec(line);
    if (!m || !current) continue;
    const type = (m[4] ?? 'dynamic').toLowerCase();
    r.state.switchMacs.push({
      switch: current,
      mac: m[1]!.toLowerCase(),
      port: m[2]!,
      vlan: Number(m[3]),
      type: type === 'dynamic' || type === 'static' ? type : 'other',
      src: at(i),
    });
    read = true;
  }
  return read;
};

// ---- FortiSwitchOS (#41) -----------------------------------------------------------------
// Written on synthetic outputs of FortiSwitchOS 7.6: the formats are to be confirmed with real
// outputs. The same readers serve the outputs of the FortiGate for its FortiSwitches, which
// are the outputs of the switches, one block for every switch under its serial number.

const MAC = /([0-9a-f]{2}(?::[0-9a-f]{2}){5})/i;

/** "diagnose switch mac-address list": a MAC on a port or on a trunk, with its VLAN. */
const fswMacs: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const mac = new RegExp(`^\\s*MAC:\\s*${MAC.source}`, 'i').exec(line);
    if (!mac) continue;
    const vlan = /\bVLAN:\s*(\d+)/i.exec(line)?.[1];
    const trunk = /\bTrunk:\s*(\S+)/i.exec(line)?.[1];
    const port = /\bPort:\s*([\w./-]+)/i.exec(line)?.[1];
    // A MAC learnt on a trunk belongs to the trunk, as on a port-channel.
    const where = trunk && trunk.toUpperCase() !== 'NONE' ? trunk : port;
    if (!where) continue;
    const flags = r.lines[i + 1] && /^\s+Flags/i.test(r.lines[i + 1]!) ? r.lines[i + 1]! : '';
    r.state.macs.push({
      mac: normalizeMac(mac[1]!) ?? mac[1]!.toLowerCase(),
      ...(vlan ? { vlan: Number(vlan) } : {}),
      type: /static/i.test(flags) ? 'static' : 'dynamic',
      port: where,
      src: flags ? span(i, i + 1) : at(i),
    });
    read = true;
  }
  return read;
};

/** The rows of "get switch lldp neighbors-summary", between two lines. */
function lldpSummaryRows(lines: string[], a: number, b: number): Neighbor[] {
  const out: Neighbor[] = [];
  for (let i = a; i <= b; i++) {
    const m = /^\s*(\S+)\s+(Up|Down)\s+(\S+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+?)\s*$/i.exec(lines[i]!);
    if (!m || m[3] === '-') continue;
    out.push({
      protocol: 'lldp',
      local: m[1]!,
      device: m[3]!,
      ...(m[7] !== '-' ? { port: m[7]! } : {}),
      ...(m[5] !== '-' ? { capabilities: m[5]! } : {}),
      src: at(i),
    });
  }
  return out;
}

/** The blocks of "get switch lldp neighbors-detail", one for every neighbour. */
function lldpDetailBlocks(lines: string[], a: number, b: number): Neighbor[] {
  const out: Neighbor[] = [];
  const starts: number[] = [];
  for (let i = a; i <= b; i++) {
    if (/^\s*Neighbor learned on port \S+/i.test(lines[i]!)) starts.push(i);
  }
  starts.forEach((start, n) => {
    const end = (starts[n + 1] ?? b + 1) - 1;
    const block = lines.slice(start, end + 1);
    const get = (re: RegExp) =>
      block
        .map((l) => re.exec(l))
        .find(Boolean)?.[1]
        ?.trim();
    const local = /Neighbor learned on port (\S+)/i.exec(lines[start]!)![1]!;
    const device = get(/^\s*System Name:\s*(.+)$/) ?? get(/^\s*Chassis ID:\s*(\S+)/);
    if (!device) return;
    const descIndex = block.findIndex((l) => /^\s*System Description:/i.test(l));
    const inline =
      descIndex >= 0 ? /System Description:\s*(.+)$/i.exec(block[descIndex]!)?.[1] : undefined;
    const description =
      inline?.trim() || (descIndex >= 0 ? block[descIndex + 1]?.trim() : undefined);
    const port = get(/^\s*Port ID:\s*(\S+)/);
    const ip = get(/^\s*Management Address:\s*(\d+\.\d+\.\d+\.\d+)/);
    const caps = get(/^\s*Enabled Capabilities:\s*(.+)$/);
    out.push({
      protocol: 'lldp',
      local,
      device,
      ...(port ? { port } : {}),
      ...(ip ? { ip } : {}),
      ...(description ? { description } : {}),
      ...(caps ? { capabilities: caps } : {}),
      src: span(start, end),
    });
  });
  return out;
}

/** The rows of "get switch poe inline-status": state, power used and class of every port. */
function poeRows(lines: string[], a: number, b: number): PoeState[] {
  const out: PoeState[] = [];
  for (let i = a; i <= b; i++) {
    const m =
      /^\s*(port\d+)\s+(Enabled|Disabled)\s+(.+?)\s+([\d.]+)\s+([\d.]+)\s+(\S+)\s+(\d+|-)(?:\s+(.*?))?\s*$/i.exec(
        lines[i]!,
      );
    if (!m) continue;
    out.push({
      port: m[1]!,
      admin: m[2]!.toLowerCase(),
      oper: m[3]!.trim(),
      watts: Number(m[5]),
      maxWatts: Number(m[4]),
      ...(m[7] !== '-' ? { class: m[7]! } : {}),
      src: at(i),
    });
  }
  return out;
}

const fswLldpSummary: ReadFn = (r) => {
  const [a, b] = range(r);
  const found = lldpSummaryRows(r.lines, a, b);
  r.state.neighbors.push(...found);
  return found.length > 0;
};

const fswLldpDetail: ReadFn = (r) => {
  const [a, b] = range(r);
  const found = lldpDetailBlocks(r.lines, a, b);
  r.state.neighbors.push(...found);
  return found.length > 0;
};

const fswPoe: ReadFn = (r) => {
  const [a, b] = range(r);
  const found = poeRows(r.lines, a, b);
  r.state.poe.push(...found);
  return found.length > 0;
};

/** "diagnose switch physical-ports summary": the link of every port, its VLAN and speed. */
const fswPorts: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = /^\s*(\S+)\s+(up|down)\s+([0-9a-f]{4})\s+(\d+)\s+(full|half|-)\s+(\S+)/i.exec(
      r.lines[i]!,
    );
    if (!m) continue;
    const up = m[2]!.toLowerCase() === 'up';
    r.state.ports.push({
      name: m[1]!,
      status: up ? 'up' : 'down',
      statusText: m[2]!,
      vlan: m[4]!,
      ...(m[5] !== '-' ? { duplex: m[5]! } : {}),
      ...(m[6] !== '-' ? { speed: m[6]! } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/**
 * The blocks of an output of the FortiGate for its FortiSwitches: every block starts with the
 * serial number of its switch ("S248EPTF20000001 :", "Managed Switch : S248EPTF20000001 0").
 */
function switchBlocks(lines: string[], a: number, b: number) {
  const heads: { serial: string; index: number }[] = [];
  for (let i = a; i <= b; i++) {
    const m =
      /^\s*(?:Managed[- ]Switch\s*:?\s*|Switch\s*:\s*)?(S\d{3}[0-9A-Z]{8,})(?:\s+\d+)?\s*:?\s*$/.exec(
        lines[i]!,
      );
    if (m) heads.push({ serial: m[1]!, index: i });
  }
  return heads.map((h, n) => ({
    serial: h.serial,
    a: h.index + 1,
    b: (heads[n + 1]?.index ?? b + 1) - 1,
  }));
}

const fortiSwitchLldp: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (const block of switchBlocks(r.lines, a, b)) {
    const found = [
      ...lldpSummaryRows(r.lines, block.a, block.b),
      ...lldpDetailBlocks(r.lines, block.a, block.b),
    ];
    r.state.switchNeighbors.push(...found.map((n) => ({ ...n, switch: block.serial })));
    read ||= found.length > 0;
  }
  return read;
};

const fortiSwitchPoe: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (const block of switchBlocks(r.lines, a, b)) {
    const found = poeRows(r.lines, block.a, block.b);
    r.state.switchPoe.push(...found.map((p) => ({ ...p, switch: block.serial })));
    read ||= found.length > 0;
  }
  return read;
};

// ---- Cisco ASA (#45, part 1) ----------------------------------------------------------

/** "show interface ip brief" (ASA) and "show ip interface brief" (IOS): status of the ports. */
const ipInterfaceBrief: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m =
      /^(\S+)\s+(\S+)\s+(?:YES|NO)\s+\S+\s+(up|down|administratively down|deleted)\s+(up|down)\s*$/.exec(
        r.lines[i]!,
      );
    if (!m || m[1] === 'Interface') continue;
    const admin = m[3]!;
    const status: PortStatus =
      admin === 'administratively down' || admin === 'deleted'
        ? 'disabled'
        : admin === 'up' && m[4] === 'up'
          ? 'up'
          : 'down';
    r.state.ports.push({
      name: iface(m[1]!),
      status,
      statusText: `${admin}/${m[4]}`,
      src: at(i),
    });
    read = true;
  }
  return read;
};

/**
 * "show route" of the ASA: networks with their mask, the interface by its logical name
 * ("outside"), which the routing resolves to the port.
 */
const asaRoutes: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    const m =
      /^([A-Z][A-Za-z0-9]*\*?(?: [A-Z0-9]{1,2})?)\s+(\d+\.\d+\.\d+\.\d+) (\d+\.\d+\.\d+\.\d+)\s+(?:\[(\d+)\/(\d+)\] via (\S+?),\s*(?:\S+,\s*)?(\S+)|is directly connected,\s*(\S+))\s*$/.exec(
        line,
      );
    if (!m) continue;
    const len = m[3]!
      .split('.')
      .reduce((n, o) => n + (Number(o) >>> 0).toString(2).replace(/0/g, '').length, 0);
    const code = m[1]!.replace('*', '').trim();
    r.state.routes.push({
      code,
      prefix: `${m[2]}/${len}`,
      ...(m[4] ? { distance: Number(m[4]), metric: Number(m[5]) } : {}),
      ...(m[6] ? { gateway: m[6] } : {}),
      interface: m[7] ?? m[8]!,
      selected: true,
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** "show crypto ipsec sa": the security associations of every crypto map entry and peer. */
const asaIpsecSa: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let current: { map: string; seq: string; start: number } | null = null;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    let m: RegExpExecArray | null;
    if ((m = /^\s*Crypto map tag:\s*([^,\s]+),\s*seq num:\s*(\d+)/.exec(line))) {
      current = { map: m[1]!, seq: m[2]!, start: i };
      continue;
    }
    if (current && (m = /^\s*current_peer:\s*(\S+)/.exec(line))) {
      const name = `${current.map} ${current.seq}`;
      let end = i;
      let tx: number | undefined;
      let rx: number | undefined;
      for (let j = i + 1; j <= b && j <= i + 12; j++) {
        const t = /#pkts encaps:\s*(\d+)/.exec(r.lines[j]!);
        const d = /#pkts decaps:\s*(\d+)/.exec(r.lines[j]!);
        if (t) tx = Number(t[1]);
        if (d) {
          rx = Number(d[1]);
          end = j;
        }
      }
      const existing = r.state.tunnels.find((t) => t.instance === name);
      if (existing) {
        existing.selectorsTotal++;
        existing.selectorsUp++;
        existing.src = [...existing.src, ...span(current.start, end)];
      } else {
        r.state.tunnels.push({
          name,
          instance: name,
          remote: m[1]!,
          selectorsTotal: 1,
          selectorsUp: 1,
          ...(rx !== undefined ? { rxPackets: rx } : {}),
          ...(tx !== undefined ? { txPackets: tx } : {}),
          src: span(current.start, end),
        });
      }
      read = true;
    }
  }
  return read;
};

// ---- Juniper Junos -------------------------------------------------------------------

/** "Hostname: FW-BR7", "Model: srx340", "Junos: 22.4R3-S2.11". */
const junosVersion: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    let m: RegExpExecArray | null;
    if ((m = /^Hostname:\s+(\S+)/.exec(line))) {
      r.state.hostname ??= m[1]!;
      read = true;
    } else if ((m = /^Model:\s+(\S+)/.exec(line))) {
      r.state.model ??= junosModel(m[1]!);
      read = true;
    } else if ((m = /^Junos:\s+(\S+)/.exec(line))) {
      r.state.version ??= m[1]!;
      read = true;
    }
  }
  return read;
};

/** "Chassis      CV0000AA0001      SRX340": the serial number and the model of the chassis. */
const junosChassis: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = /^Chassis\s+(?:REV \S+\s+)?(?:\d{3}-\d{6}\s+)?(\S+)\s+(\S.*?)\s*$/.exec(r.lines[i]!);
    if (!m) continue;
    if (!r.state.serials.includes(m[1]!)) r.state.serials.push(m[1]!);
    r.state.model ??= junosModel(m[2]!);
    unit(r.state, 1).serial ??= m[1]!;
    read = true;
  }
  return read;
};

/** The interfaces of the device, not the internal ones of the forwarding engine (gr-, lsq-...). */
const JUNOS_PORT = /^(?:ge|xe|et|fe|mge|ae|reth|fab|fxp|em|me|st|lo|irb|vlan)\d*[-\d/.]*$/;

/** "ge-0/0/0.0     up    up   inet     192.0.2.98/29": admin and link state. */
const junosInterfacesTerse: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = /^(\S+)\s+(up|down)\s+(up|down)\b/.exec(r.lines[i]!);
    // Units 32767 and 16383 are internal, never in the configuration.
    if (!m || !JUNOS_PORT.test(m[1]!) || /\.(?:32767|16383)$/.test(m[1]!)) continue;
    const [, name, admin, link] = m;
    r.state.ports.push({
      name: name!,
      status: admin === 'down' ? 'disabled' : link === 'up' ? 'up' : 'down',
      statusText: `${admin}/${link}`,
      src: at(i),
    });
    read = true;
  }
  return read;
};

const JUNOS_ROUTE_CODES: Record<string, string> = {
  Direct: 'C',
  Local: 'L',
  Static: 'S',
  BGP: 'B',
  OSPF: 'O',
  OSPF3: 'O',
  Aggregate: 'A',
  Access: 'S',
  'Access-internal': 'S',
};

/**
 * "show route": the table inet.0 only (the routing instances are VRFs). A route is a line
 * with the prefix and "[Static/5]", then a line for each next hop; ">" marks the one in use.
 */
const junosRoutes: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let table = '';
  let current: {
    code: string;
    prefix: string;
    distance: number;
    active: boolean;
    age?: string;
  } | null = null;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    let m: RegExpExecArray | null;
    if ((m = /^(\S+?):\s+\d+ destinations/.exec(line))) {
      table = m[1]!;
      current = null;
      continue;
    }
    if (table !== 'inet.0') continue;
    if ((m = /^(\d+\.\d+\.\d+\.\d+\/\d+)\s+([*+\- ]?)\[([\w-]+)\/(\d+)\]\s*(.*)$/.exec(line))) {
      const age = m[5]!.trim().split(/,\s*/)[0];
      current = {
        code: JUNOS_ROUTE_CODES[m[3]!] ?? m[3]!,
        prefix: m[1]!,
        distance: Number(m[4]),
        active: m[2] === '*' || m[2] === '+',
        ...(age ? { age } : {}),
      };
      continue;
    }
    if (!current) continue;
    // Another protocol for the same prefix: "                    [OSPF/10] ...".
    if ((m = /^\s+([*+\- ]?)\[([\w-]+)\/(\d+)\]\s*(.*)$/.exec(line))) {
      current = {
        code: JUNOS_ROUTE_CODES[m[2]!] ?? m[2]!,
        prefix: current.prefix,
        distance: Number(m[3]),
        active: m[1] === '*' || m[1] === '+',
      };
      continue;
    }
    // ">  to 192.0.2.97 via ge-0/0/0.0", ">  via st0.0", "   Local via ge-0/0/1.0", "> Discard".
    m = /^\s+(>?)\s*(?:to\s+(\d+\.\d+\.\d+\.\d+)\s+)?(?:Local\s+)?via\s+(\S+)/.exec(line);
    const discard = /^\s+>?\s*(Discard|Reject)\s*$/.exec(line);
    if (!m && !discard) continue;
    const selected = current.active && (discard ? true : m![1] === '>' || current.code === 'L');
    r.state.routes.push({
      code: current.code,
      prefix: current.prefix,
      distance: current.distance,
      ...(m?.[2] ? { gateway: m[2] } : {}),
      interface: discard ? discard[1]!.toLowerCase() : m![3]!,
      ...(current.age ? { age: current.age } : {}),
      selected,
      src: at(i),
    });
    read = true;
  }
  return read;
};

/**
 * "show security ipsec security-associations detail": a block for each tunnel, with the name
 * of its VPN and the remote gateway. The SAs listed are the established ones.
 */
const junosIpsecSa: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let current: { name: string; start: number; remote?: string } | null = null;
  const close = (end: number) => {
    if (!current) return;
    const { name, start, remote } = current;
    const existing = r.state.tunnels.find((t) => t.instance === name);
    if (existing) {
      existing.selectorsTotal++;
      existing.selectorsUp++;
      existing.src = [...existing.src, ...span(start, end)];
    } else {
      r.state.tunnels.push({
        name,
        instance: name,
        ...(remote ? { remote } : {}),
        selectorsTotal: 1,
        selectorsUp: 1,
        src: span(start, end),
      });
    }
    read = true;
    current = null;
  };
  let last = a;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    let m: RegExpExecArray | null;
    if ((m = /^\s*ID:\s*\d+\s+Virtual-system:\s*\S+,\s*VPN Name:\s*(\S+)/.exec(line))) {
      close(last);
      current = { name: m[1]!, start: i };
      last = i;
      continue;
    }
    if (!current) continue;
    if (line.trim() !== '') last = i;
    if ((m = /Remote Gateway:\s*(\d+\.\d+\.\d+\.\d+)/.exec(line))) current.remote = m[1]!;
  }
  close(last);
  return read;
};

/** "10.255.7.1   65000   1234   1240   0   0   2d 3:12:44 Establ", then "  inet.0: 3/3/3/0". */
const junosBgpSummary: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m =
      /^(\d+\.\d+\.\d+\.\d+)\s+(\d+)\s+\d+\s+\d+\s+\d+\s+\d+\s+(.+?)\s+(Establ|Active|Connect|Idle|OpenSent|OpenConfirm|\d+\/\d+\/\d+\/\d+)\s*$/.exec(
        r.lines[i]!,
      );
    if (!m) continue;
    const counts = /^(\d+)\//.exec(m[4]!) ?? /^\s+inet\.0:\s*(\d+)\//.exec(r.lines[i + 1] ?? '');
    const established = m[4] === 'Establ' || /^\d/.test(m[4]!);
    r.state.bgp.push({
      neighbor: m[1]!,
      remoteAs: m[2]!,
      upDown: m[3]!.trim(),
      state: established ? 'Established' : m[4]!,
      ...(established && counts ? { prefixes: Number(counts[1]) } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** "ge-0/0/1   -   00:00:5e:00:53:71   Gi1/0/48   SW-BR7-ACC". */
const junosLldp: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = /^(\S+)\s+(\S+)\s+(\S+)\s+(\S+(?: \S+)*)\s{2,}(\S+)\s*$/.exec(r.lines[i]!);
    if (!m || m[1] === 'Local' || !JUNOS_PORT.test(m[1]!)) continue;
    r.state.neighbors.push({
      protocol: 'lldp',
      local: m[1]!,
      device: m[5]!,
      port: m[4]!,
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** "00:00:5e:00:53:01 192.0.2.97   ge-0/0/0.0   none", with a column of names without "no-resolve". */
const junosArp: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m =
      /^([0-9a-f]{2}(?::[0-9a-f]{2}){5})\s+(\d+\.\d+\.\d+\.\d+)\s+(?:\S+\s+)?(\S+)\s+\S+\s*$/i.exec(
        r.lines[i]!,
      );
    if (!m) continue;
    const mac = normalizeMac(m[1]!);
    r.state.arp.push({
      ip: m[2]!,
      ...(mac ? { mac } : {}),
      interface: m[3]!,
      src: at(i),
    });
    read = true;
  }
  return read;
};

// ---- pfSense and OPNsense (FreeBSD shell) ----------------------------------------------

/** "2.7.2-RELEASE" (pfSense) or "OPNsense 25.1.5_5 (amd64)". */
const pfVersion: ReadFn = (r) => {
  const [a, b] = range(r);
  for (let i = a; i <= b; i++) {
    const m =
      /^OPNsense\s+(\d[\w.-]*)/.exec(r.lines[i]!) ??
      /^(\d+\.\d+(?:\.\d+)?(?:-p\d+)?)-RELEASE\b/.exec(r.lines[i]!);
    if (!m) continue;
    r.state.version ??= m[1]!;
    return true;
  }
  return false;
};

/** Pseudo-interfaces of the system, never in the configuration. */
const PF_SYSTEM_PORT = /^(?:lo|enc|pflog|pfsync|ipfw|plip)\d+$/;

/**
 * "igb0: flags=8863<UP,BROADCAST,RUNNING,...> metric 0 mtu 1500", then indented lines:
 * "description: WAN", "media: Ethernet autoselect (1000baseT <full-duplex>)", "status: active".
 */
const pfIfconfig: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let current: {
    name: string;
    up: boolean;
    start: number;
    end: number;
    description?: string;
    speed?: string;
    duplex?: string;
    status?: string;
  } | null = null;
  const close = () => {
    if (!current) return;
    const { name, up, start, end, description, speed, duplex, status } = current;
    current = null;
    if (PF_SYSTEM_PORT.test(name)) return;
    r.state.ports.push({
      name,
      status: !up ? 'disabled' : status === 'active' || status === undefined ? 'up' : 'down',
      statusText: [up ? 'UP' : 'DOWN', ...(status ? [status] : [])].join('/'),
      ...(description ? { description } : {}),
      ...(speed ? { speed } : {}),
      ...(duplex ? { duplex } : {}),
      src: span(start, end),
    });
    read = true;
  };
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    let m = /^([a-z][\w.]*): flags=[0-9a-f]+<([^>]*)>/.exec(line);
    if (m) {
      close();
      current = { name: m[1]!, up: m[2]!.split(',').includes('UP'), start: i, end: i };
      continue;
    }
    if (!current || !/^\s/.test(line)) continue;
    current.end = i;
    if ((m = /^\s+description:\s*(.+?)\s*$/.exec(line))) current.description = m[1]!;
    else if ((m = /^\s+status:\s*(.+?)\s*$/.exec(line))) current.status = m[1]!;
    else if ((m = /^\s+media:.*\((\d+\w*base\S*?)(?:\s+<([^>]*)>)?\)/.exec(line))) {
      current.speed = m[1]!;
      if (m[2]) current.duplex = m[2].replace(/-duplex.*$/, '');
    }
  }
  close();
  return read;
};

/** "default   192.0.2.113   UGS   igb0", in the "Internet:" table. */
const pfRoutes: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let inet = false;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    if (/^Internet:\s*$/.test(line)) {
      inet = true;
      continue;
    }
    if (/^Internet6:\s*$/.test(line)) {
      inet = false;
      continue;
    }
    if (!inet) continue;
    const m = /^(default|\d+\.\d+\.\d+\.\d+(?:\/\d+)?)\s+(\S+)\s+([A-Za-z0-9]+)\s+(\S+)/.exec(line);
    if (!m) continue;
    const [, dest, gateway, flags, netif] = m;
    const prefix = dest === 'default' ? '0.0.0.0/0' : dest!.includes('/') ? dest! : `${dest}/32`;
    const host = flags!.includes('H');
    const code = flags!.includes('B')
      ? 'S'
      : flags!.includes('G')
        ? flags!.includes('S')
          ? 'S'
          : 'D'
        : host && netif!.startsWith('lo')
          ? 'L'
          : 'C';
    // The addresses of the firewall itself, through the loopback, are local routes.
    if (code === 'L' && !flags!.includes('S')) continue;
    r.state.routes.push({
      code,
      prefix,
      ...(isIpv4(gateway!) ? { gateway: gateway! } : {}),
      interface: flags!.includes('B') ? 'blackhole' : netif!,
      selected: true,
      src: at(i),
    });
    read = true;
  }
  return read;
};

/**
 * strongSwan: an IKE SA ("con1: #3, ESTABLISHED, IKEv2, ..."), then its child SAs, indented
 * ("con1_1: #12, reqid 1, INSTALLED, TUNNEL, ..."), with their packets in and out.
 */
const pfSwanctlSas: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let current: TunnelState | null = null;
  let start = a;
  let last = a;
  const close = () => {
    if (!current) return;
    current.src = span(start, last);
    const existing = r.state.tunnels.find((t) => t.instance === current!.instance);
    if (existing) {
      existing.selectorsTotal += current.selectorsTotal;
      existing.selectorsUp += current.selectorsUp;
      existing.src = [...existing.src, ...current.src];
    } else r.state.tunnels.push(current);
    read = true;
    current = null;
  };
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    let m = /^(\S+): #\d+, (\w+), IKEv(\d)\b/.exec(line);
    if (m) {
      close();
      current = {
        name: m[1]!,
        instance: m[1]!,
        selectorsTotal: 0,
        selectorsUp: 0,
        ikeVersion: Number(m[3]),
        ikeEstablished: m[2] === 'ESTABLISHED',
        src: [],
      };
      start = i;
      last = i;
      continue;
    }
    if (!current || line.trim() === '') continue;
    if (!/^\s/.test(line)) {
      close();
      continue;
    }
    last = i;
    if ((m = /^\s+remote\s+'[^']*'\s+@\s+(\d+\.\d+\.\d+\.\d+)/.exec(line))) current.remote = m[1]!;
    else if ((m = /^\s+\S+: #\d+, reqid \d+, (\w+)/.exec(line))) {
      current.selectorsTotal++;
      if (m[1] === 'INSTALLED') current.selectorsUp++;
    } else if ((m = /^\s+(in|out)\s+\S+,\s+\d+ bytes,\s+(\d+) packets/.exec(line))) {
      const key = m[1] === 'in' ? 'rxPackets' : 'txPackets';
      current[key] = (current[key] ?? 0) + Number(m[2]);
    }
  }
  close();
  return read;
};

/** "? (10.28.10.20) at 00:00:5e:00:53:20 on igb1 expires in 1185 seconds [ethernet]". */
const pfArp: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m =
      /^\S+ \((\d+\.\d+\.\d+\.\d+)\) at ([0-9a-f]{1,2}(?::[0-9a-f]{1,2}){5}) on (\S+)(?: expires in (\d+) seconds)?/i.exec(
        r.lines[i]!,
      );
    if (!m) continue;
    const mac = normalizeMac(m[2]!);
    r.state.arp.push({
      ip: m[1]!,
      ...(mac ? { mac } : {}),
      interface: m[3]!,
      ...(m[4] ? { age: `${m[4]}s` } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

// ---- Ubiquiti EdgeOS ------------------------------------------------------------------

/** "Version:      v2.0.9-hotfix.7", "HW model:     EdgeRouter 4", "HW S/N:       ...". */
const edgeosVersion: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    let m: RegExpExecArray | null;
    if ((m = /^Version:\s+v(\S+?)(?:\.\d{7}\.\d{6}\.\d{4})?\s*$/.exec(line))) {
      r.state.version ??= m[1]!;
      read = true;
    } else if ((m = /^HW model:\s+(\S.*?)\s*$/.exec(line))) {
      r.state.model ??= m[1]!;
      unit(r.state, 1).model ??= m[1]!;
      read = true;
    } else if ((m = /^HW S\/N:\s+(\S+)/.exec(line))) {
      if (!r.state.serials.includes(m[1]!)) r.state.serials.push(m[1]!);
      unit(r.state, 1).serial ??= m[1]!;
      read = true;
    } else if ((m = /^Uptime:\s+\S+\s+up\s+(.+?),\s+\d+ users?,/.exec(line))) {
      r.state.uptime ??= m[1]!.replace(/\s+/g, ' ');
      read = true;
    }
  }
  return read;
};

/**
 * "eth0   192.0.2.146/29   u/u  Internet": state (u up, D down, A admin down) and link. An
 * interface with more addresses goes on with indented lines.
 */
const edgeosInterfaces: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m = /^([a-z][\w.@-]*)\s+(\S+)\s+([uDA])\/([uD])(?:\s+(\S.*?))?\s*$/.exec(r.lines[i]!);
    if (!m || m[1] === 'Interface') continue;
    const [, name, , admin, link, description] = m;
    r.state.ports.push({
      name: name!,
      status: admin === 'A' ? 'disabled' : link === 'u' ? 'up' : 'down',
      statusText: `${admin}/${link}`,
      ...(description ? { description } : {}),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/**
 * "S    *> 0.0.0.0/0 [1/0] via 192.0.2.145, eth0" (EdgeOS 2) or "S>* 0.0.0.0/0 [1/0] via
 * 192.0.2.145, eth0" (EdgeOS 1, Quagga); "C    *> 10.31.10.0/24 is directly connected, switch0".
 */
const edgeosRoutes: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m =
      /^([KCSRBO](?:\s?(?:IA|N1|N2|E1|E2))?)\s*([*>]*)\s+(\d+\.\d+\.\d+\.\d+\/\d+)\s+(?:\[(\d+)\/(\d+)\]\s+)?(?:via\s+(\d+\.\d+\.\d+\.\d+),?\s*(\S+?)?|is directly connected,\s*(\S+?)|is a summary, (\S+?)),?(?:\s+(\S+))?\s*$/.exec(
        r.lines[i]!,
      );
    if (!m) continue;
    const [, code, flags, prefix, distance, metric, gateway, viaIf, connectedIf, summaryIf, age] =
      m;
    const name = viaIf ?? connectedIf ?? summaryIf;
    r.state.routes.push({
      code: code!.replace(/\s+/, ' '),
      prefix: prefix!,
      ...(distance !== undefined ? { distance: Number(distance) } : {}),
      ...(metric !== undefined ? { metric: Number(metric) } : {}),
      ...(gateway ? { gateway } : {}),
      ...(name ? { interface: name } : {}),
      ...(age ? { age } : {}),
      selected: flags!.includes('>'),
      src: at(i),
    });
    read = true;
  }
  return read;
};

/**
 * "show vpn ipsec sa": a block for each peer ("203.0.113.2   192.0.2.146"), then a row for each
 * tunnel ("vti   up   1.2M/3.4M   aes256   sha256 ..."). The tunnels are named as the driver
 * names them: "peer-203.0.113.2-tunnel-vti", "peer-203.0.113.2-tunnel-1".
 */
const edgeosIpsecSa: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  let peer: { address: string; line: number } | null = null;
  for (let i = a; i <= b; i++) {
    const line = r.lines[i]!;
    let m: RegExpExecArray | null;
    if ((m = /^(\d+\.\d+\.\d+\.\d+|%any|\S+\.\S+)\s+(\S+)\s*$/.exec(line))) {
      peer = { address: m[1]!, line: i };
      continue;
    }
    if (!peer) continue;
    m = /^\s+(vti|\d+)\s+(up|down|init|connecting)\s+(\S+)\/(\S+)\s/.exec(line);
    if (!m) continue;
    const name = `peer-${peer.address}-tunnel-${m[1]}`;
    r.state.tunnels.push({
      name,
      instance: name,
      ...(isIpv4(peer.address) ? { remote: peer.address } : {}),
      selectorsTotal: 1,
      selectorsUp: m[2] === 'up' ? 1 : 0,
      src: [...at(peer.line), ...at(i)],
    });
    read = true;
  }
  return read;
};

/** "10.31.10.20   ether   0x2   00:00:5e:00:53:31   *   switch0" (the ARP table of Linux). */
const edgeosArp: ReadFn = (r) => {
  const [a, b] = range(r);
  let read = false;
  for (let i = a; i <= b; i++) {
    const m =
      /^(\d+\.\d+\.\d+\.\d+)\s+\S+\s+0x\w+\s+([0-9a-f]{2}(?::[0-9a-f]{2}){5})\s+\S+\s+(\S+)\s*$/i.exec(
        r.lines[i]!,
      );
    if (!m) continue;
    const mac = normalizeMac(m[2]!);
    r.state.arp.push({
      ip: m[1]!,
      ...(mac ? { mac } : {}),
      interface: m[3]!,
      src: at(i),
    });
    read = true;
  }
  return read;
};

/** The readers of the commands that EdgeOS writes in its own format. */
const EDGEOS_READERS: Partial<Record<ShowCommandId, ReadFn>> = {
  'show version': edgeosVersion,
  'show interfaces': edgeosInterfaces,
  'show ip route': edgeosRoutes,
  'show vpn ipsec sa': edgeosIpsecSa,
  'show arp': edgeosArp,
};

/** The readers of the commands that Junos writes in its own format. */
const JUNOS_READERS: Partial<Record<ShowCommandId, ReadFn>> = {
  'show version': junosVersion,
  'show route': junosRoutes,
  'show lldp neighbors': junosLldp,
  'show arp': junosArp,
};

const READERS: Partial<Record<ShowCommandId, ReadFn>> = {
  'show interface ip brief': ipInterfaceBrief,
  'show route': asaRoutes,
  'show crypto ipsec sa': asaIpsecSa,
  'show version': ciscoVersion,
  'show inventory': ciscoInventory,
  'show interfaces status': ciscoInterfacesStatus,
  'show vlan brief': ciscoVlanBrief,
  'show vlan': sbVlan,
  'show etherchannel summary': ciscoEtherchannel,
  'show cdp neighbors detail': ciscoCdp,
  'show lldp neighbors detail': ciscoLldpDetail,
  'show lldp neighbors': sbLldp,
  'show mac address-table': ciscoMacTable,
  'show ip arp': ciscoArp,
  'show arp': ciscoArp,
  'show power inline': ciscoPower,
  ...COMWARE_READERS,
  ...INSTANT_READERS,
  'show port-channel summary': ciscoEtherchannel,
  'show vpc': nexusVpc,
  'get system status': fortiStatus,
  'get system interface physical': fortiInterfacePhysical,
  'get vpn ipsec tunnel summary': fortiTunnelSummary,
  'diagnose vpn ike gateway list': fortiIkeGateways,
  'get router info routing-table all': fortiRoutes,
  'get router info bgp summary': fortiBgpSummary,
  'diagnose sys sdwan health-check': fortiHealthCheck,
  'diagnose sys sdwan service': fortiSdwanService,
  'execute switch-controller get-conn-status': fortiSwitchStatus,
  'diagnose switch-controller switch-info mac-table': fortiSwitchMacs,
  'diagnose switch-controller switch-info lldp': fortiSwitchLldp,
  'diagnose switch-controller switch-info poe': fortiSwitchPoe,
  'diagnose switch mac-address list': fswMacs,
  'get switch lldp neighbors-summary': fswLldpSummary,
  'get switch lldp neighbors-detail': fswLldpDetail,
  'get switch poe inline-status': fswPoe,
  'diagnose switch physical-ports summary': fswPorts,
  'diagnose firewall iprope show': fortiIprope,
  'show ip access-lists': ciscoAccessLists,
  'show chassis hardware': junosChassis,
  'show interfaces terse': junosInterfacesTerse,
  'show security ipsec security-associations': junosIpsecSa,
  'show bgp summary': junosBgpSummary,
  'cat /etc/version': pfVersion,
  'opnsense-version': pfVersion,
  'netstat -rn': pfRoutes,
  ifconfig: pfIfconfig,
  'swanctl --list-sas': pfSwanctlSas,
  'arp -an': pfArp,
  'GET stat/device': (r) => readUnifiApi(r.lines, r.out, r.state),
  'GET stat/sta': (r) => readUnifiApi(r.lines, r.out, r.state),
  'GET devices': (r) => readOmadaApi(r.lines, r.out, r.state),
  'GET switches/ports/overview': (r) => readOmadaApi(r.lines, r.out, r.state),
  'GET gateways/wan-status': (r) => readOmadaApi(r.lines, r.out, r.state),
  'GET lldp-neighbors': (r) => readOmadaApi(r.lines, r.out, r.state),
  'GET aps/radios': (r) => readOmadaApi(r.lines, r.out, r.state),
  'GET clients': (r) => readOmadaApi(r.lines, r.out, r.state),
  'GET devices/availabilities': (r) => readMerakiApi(r.lines, r.out, r.state),
  'GET appliance/uplink/statuses': (r) => readMerakiApi(r.lines, r.out, r.state),
  'GET appliance/vpn/statuses': (r) => readMerakiApi(r.lines, r.out, r.state),
  'GET devices/switch/ports/statuses': (r) => readMerakiApi(r.lines, r.out, r.state),
  'GET devices/lldpCdp': (r) => readMerakiApi(r.lines, r.out, r.state),
  'GET wireless/ssids/statuses/byDevice': (r) => readMerakiApi(r.lines, r.out, r.state),
  'GET networks/clients': (r) => readMerakiApi(r.lines, r.out, r.state),
  'GET site/aps': (r) => readCentralApi(r.lines, r.out, r.state),
  'GET site/clients': (r) => readCentralApi(r.lines, r.out, r.state),
  'cat ubios-udapi-server.state': (r) => {
    const [a, b] = range(r);
    return readUdapiState(r.lines, a, b + 1, r.state);
  },
};

/** Reads one output into the state; returns whether anything was read. */
export function readOutput(lines: string[], out: ShowOutput, state: DeviceState): boolean {
  const api: ReadFn | undefined = apiCallId(out.command)
    ? (r) => readFortigateApi(r.lines, r.out, r.state)
    : undefined;
  const own =
    out.vendor === 'juniper'
      ? JUNOS_READERS
      : out.vendor === 'ubiquiti'
        ? EDGEOS_READERS
        : undefined;
  const reader = out.id
    ? (api ??
      instantReader(lines, out) ??
      edgeswitchReader(lines, out) ??
      jetstreamReader(lines, out) ??
      arubaosReader(lines, out) ??
      aoscxReader(lines, out) ??
      own?.[out.id] ??
      READERS[out.id])
    : undefined;
  if (!reader) return false;
  const read = reader({ lines, out, state });
  if (read && out.id) {
    state.commands.push({
      id: out.id,
      line: out.line,
      ...(out.context ? { context: out.context } : {}),
    });
  }
  return read;
}
