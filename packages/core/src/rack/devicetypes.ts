// The device types of the NetBox devicetype-library (#43): for the models the app reads, the
// height, the depth, the console ports and the network ports with their medium (copper, SFP,
// QSFP), PoE and management. The library is CC0-1.0; its data is extracted by hand with
// scripts/devicetypes.py into devicetypes.json, because the app makes no request to other
// sites. It does not say where a port is on the front: the drawing follows the usual layout.

import { parsePortNumbers, speedClass } from '../model/names';
import type { DeviceModel, Interface } from '../model/types';
import data from './devicetypes.json' with { type: 'json' };

export type PortMedium = 'copper' | 'sfp' | 'qsfp';

export interface HardwarePort {
  name: string;
  medium: PortMedium;
  poe: boolean;
  /** Management port: drawn apart, never a port of the front for the sockets. */
  mgmt: boolean;
}

export interface HardwareType {
  /** Part number in the library: "FG-100F", "C9300-48P". */
  key: string;
  /** Vendor and model: "Fortinet FortiGate 100F". */
  name: string;
  /** Units, when the library gives one (a desktop model may have none). */
  height?: number;
  fullDepth: boolean;
  consoles: number;
  /** It has bays for network modules: ports of the configuration on slot 1 or more are there. */
  modules: boolean;
  ports: HardwarePort[];
}

interface Raw {
  name: string;
  u: number;
  full?: boolean;
  con?: number;
  modules?: boolean;
  ports: string[][];
}

const RAW = data.types as Record<string, Raw>;

/** Where the data comes from, for the docs and the about box. */
export const DEVICE_TYPES_SOURCE = {
  url: data.source,
  commit: data.commit,
  license: data.license,
  models: Object.keys(RAW).length,
};

const MEDIUM: Record<string, PortMedium> = { t: 'copper', s: 'sfp', q: 'qsfp' };

function expand(key: string, raw: Raw): HardwareType {
  const ports: HardwarePort[] = [];
  for (const [pattern, medium, flags = ''] of raw.ports) {
    const run = /^(.*)\{(\d+)-(\d+)\}$/.exec(pattern!);
    const names = run
      ? Array.from(
          { length: Number(run[3]) - Number(run[2]) + 1 },
          (_, i) => `${run[1]}${Number(run[2]) + i}`,
        )
      : [pattern!];
    for (const name of names) {
      ports.push({
        name,
        medium: MEDIUM[medium!] ?? 'copper',
        poe: flags.includes('p'),
        mgmt: flags.includes('m'),
      });
    }
  }
  const height = Math.ceil(Number(raw.u));
  return {
    key,
    name: raw.name,
    ...(height >= 1 ? { height } : {}),
    fullDepth: raw.full ?? false,
    consoles: raw.con ?? 0,
    modules: raw.modules ?? false,
    ports,
  };
}

/** The part numbers a model as the app reads it may have in the library, most likely first. */
export function deviceTypeKeys(model: string): string[] {
  let m = model.trim().toUpperCase().replace(/\s+/g, ' ');
  m = m
    .replace(/^FORTIGATE[- ]?/, 'FG-')
    .replace(/^FGT-?(?=\d)/, 'FG-')
    .replace(/^FG(?=\d)/, 'FG-')
    .replace(/^FORTIWIFI[- ]?/, 'FWF-')
    .replace(/^FWF(?=\d)/, 'FWF-')
    .replace(/^FORTISWITCH[- ]?/, 'FS-')
    .replace(/^FSW-?(?=\d)/, 'FS-')
    .replace(/^FS(?=\d)/, 'FS-')
    .replace(/^CATALYST ?(?=\d)/, 'C')
    .replace(/ /g, '-');
  const bases = [m];
  if (/^C(2960|3560|3650|3750|3850)/.test(m)) bases.push(`WS-${m}`);
  // ASA: show version writes "ASA5508", the library has the model "ASA5508-X".
  if (/^ASA55\d\d$/.test(m)) bases.push(`${m}-X`);
  // Firepower: "FPR-1010" or "FPR1010" is the FPR1010-NGFW-K9.
  const fpr = /^FPR-?(\d{4})$/.exec(m);
  if (fpr) bases.push(`FPR${fpr[1]}-NGFW-K9`);
  // Aruba CX (#79) and ArubaOS-Switch (#81): the last letter is the revision, "JL727B" is drawn as the JL727A.
  const aruba = /^(J[LH]\d{3}|J\d{4}|[RS]\w{4})[A-Z]$/.exec(m);
  if (aruba) return [m, ...['A', 'B', 'C'].map((r) => aruba[1]! + r).filter((k) => k !== m)];
  const keys: string[] = [];
  for (const b of bases) {
    keys.push(b);
    if (/-K9$/.test(b)) keys.push(b.slice(0, -3));
    else keys.push(`${b}-K9`);
    // Catalyst 9000 licence suffixes: "C9300-48P-A" is the C9300-48P.
    if (/^C9\d{3}.*-[AE]$/.test(b)) keys.push(b.slice(0, -2));
    // Nexus 3000: the library writes the speed of the ports too, "N3K-C3172PQ-10GE" (#77).
    if (/^N3K-/.test(b)) for (const s of ['10GE', '10GT', '1GE', '40GE']) keys.push(`${b}-${s}`);
  }
  return [...new Set(keys)];
}

const cache = new Map<string, HardwareType | null>();

/** The device type of a model, or undefined when the library does not have it. */
export function deviceType(model: string | undefined): HardwareType | undefined {
  const m = model?.trim();
  if (!m) return undefined;
  if (!cache.has(m)) {
    const key = deviceTypeKeys(m).find((k) => RAW[k]);
    cache.set(m, key ? expand(key, RAW[key]!) : null);
  }
  return cache.get(m) ?? undefined;
}

/** A port of the device type with the port of the configuration behind it, if there is one. */
export interface TypedPort {
  type: HardwarePort;
  /** The name of the port on this member: the one of the configuration when there is one. */
  name: string;
  interface?: Interface;
}

const named = new WeakMap<DeviceModel, DeviceModel>();

/**
 * The model of a device whose configuration does not say the hardware it runs on, with the one
 * its shows say (#77): a Nexus has it only in "show version" and "show inventory".
 */
export function withHardware(model: DeviceModel, hardware: string | undefined): DeviceModel {
  if (model.model || !hardware) return model;
  const known = named.get(model);
  if (known?.model === hardware) return known;
  const out = {
    ...model,
    model: hardware,
    stack: model.stack.map((s) => (s.member === 1 && !s.kind ? { ...s, model: hardware } : s)),
  };
  named.set(model, out);
  return out;
}

/**
 * The member of the front a port is on: the modules of a chassis are on its only front, and a
 * fabric extender is another device, not on it (#77).
 */
export function frontMember(model: DeviceModel, port: Interface): number | undefined {
  const at = port.position?.member ?? 1;
  const kind = model.stack.find((s) => s.member === at)?.kind;
  return kind === 'fex' ? undefined : kind === 'module' ? 1 : at;
}

/** The physical ports of the configuration on a member of the device. */
function configPorts(model: DeviceModel, member: number): Interface[] {
  const physical = model.interfaces.filter((i) => i.kind === 'physical' || i.kind === 'management');
  if (physical.some((i) => i.position)) {
    return physical.filter((i) => !i.position || frontMember(model, i) === member);
  }
  return physical;
}

/**
 * "GigabitEthernet1/0/5" on member 2 is "GigabitEthernet2/0/5"; "1/1/5" is "2/1/5" (#79). On
 * ArubaOS-Switch "5" stays so on a switch alone and is "2/5" on a member of a stack (#81).
 */
function onMember(name: string, member: number, model: DeviceModel): string {
  if (model.os === 'arubaos-switch') {
    const port = name.replace(/^\d+\//, '');
    return model.stack.length > 1 ? `${member}/${port}` : port;
  }
  return name.replace(
    /^([A-Za-z-]*)(\d+)(\/\d+\/\d+)$/,
    (_, p: string, _m: string, rest: string) => `${p}${member}${rest}`,
  );
}

/**
 * The ports of the device type matched to those of the configuration: first by name (on the
 * member), then by speed, slot and number, so "GigabitEthernet5" of a Small Business is
 * "GigabitEthernet1/0/5" of its configuration. The ports of the configuration left over are
 * returned apart: on a device with network modules those on slot 1 or more are module ports.
 */
export function typedPorts(
  type: HardwareType,
  model: DeviceModel,
  member = 1,
): { ports: TypedPort[]; left: Interface[] } {
  const config = configPorts(model, member);
  const free = new Set(config);
  const byName = new Map(config.map((i) => [i.name.toLowerCase(), i]));
  const take = (i: Interface | undefined) => {
    if (!i || !free.has(i)) return undefined;
    free.delete(i);
    return i;
  };
  const ports = type.ports.map((p): TypedPort => {
    const name = p.mgmt ? p.name : onMember(p.name, member, model);
    let iface = take(byName.get(name.toLowerCase()));
    // The library calls it "Management" or "oobm", the configuration of ArubaOS-Switch "oobm".
    if (!iface && p.mgmt && model.os === 'arubaos-switch') iface = take(byName.get('oobm'));
    if (!iface) {
      const at = parsePortNumbers(p.name) ?? plainNumber(p.name);
      if (at && !p.mgmt) {
        iface = take(
          config.find(
            (i) =>
              free.has(i) &&
              i.position?.slot === at.slot &&
              i.position.port === at.port &&
              speedClass(i.name) === speedClass(p.name),
          ),
        );
      }
    }
    return { type: p, name: iface?.name ?? name, ...(iface ? { interface: iface } : {}) };
  });
  return { ports, left: config.filter((i) => free.has(i)) };
}

/** "GigabitEthernet5": slot 0, port 5; only for names with a word before the number. */
function plainNumber(name: string): { slot: number; port: number } | null {
  const m = /^[A-Za-z][A-Za-z-]*?(\d+)$/.exec(name);
  return m && speedClass(name) > 0 ? { slot: 0, port: Number(m[1]) } : null;
}

/** The FortiGate and FortiWiFi models of the library, by part number: the targets of #69. */
export function fortigateTypes(): { key: string; name: string }[] {
  const number = (k: string) => Number(/(\d+)/.exec(k)?.[1] ?? 0);
  return Object.entries(RAW)
    .filter(([k]) => /^(FG|FWF)-/.test(k))
    .map(([key, r]) => ({ key, name: r.name }))
    .sort((a, b) => number(a.key) - number(b.key) || a.key.localeCompare(b.key));
}
