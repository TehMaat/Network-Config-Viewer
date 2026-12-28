// The device types of the NetBox devicetype-library (#43): for the models the app reads, the
// height, the depth, the console ports and the network ports with their medium (copper, SFP,
// QSFP), PoE and management. The library is CC0-1.0; its data is extracted by hand with
// scripts/devicetypes.py into devicetypes.json, because the app makes no request to other
// sites. It does not say where a port is on the front: the drawing follows the usual layout.

import { comwareInterfaceName, parsePortNumbers, speedClass } from '../model/names';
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

/**
 * The name of a Comware switch without what the switch and the library write in another way:
 * "5130 48G PoE+ 4SFP+ (370W) EI Switch" and "HPE FlexNetwork 5130-48G-PoE+-4SFP+ EI".
 */
function comwareKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/\(\d+w\)|-?\d+w\b|(?:with )?\b\d[- ](?:interface )?slots?\b/g, '')
    .replace(
      /\b(?:hpe?|h3c|aruba|ff|fn|oc|switch|flexnetwork|flexfabric|officeconnect|procurve|j[a-z]\d{3}a)\b/g,
      '',
    )
    .replace(/poep/g, 'poe+')
    .replace(/[^a-z0-9+]/g, '')
    .replace(/^[asv](?=\d)/, '');
}

let comwareIndex: Map<string, string> | undefined;
function comwareTypes(): Map<string, string> {
  if (!comwareIndex) {
    comwareIndex = new Map();
    for (const [key, raw] of Object.entries(RAW))
      if (/^HPE (?:Flex|OfficeConnect|HPE? 5|[AS]5|ProCurve[- ](?:1910|A5))/.test(raw.name)) {
        const name = comwareKey(raw.name);
        if (!comwareIndex.has(name)) comwareIndex.set(name, key);
      }
  }
  return comwareIndex;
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
  // HPE Comware (#83): "display version" writes the name, not the part number.
  const comware = comwareTypes().get(comwareKey(model));
  if (comware) return [comware];
  // Aruba CX (#79), ArubaOS-Switch (#81) and Comware: the last letter is the revision, "JL727B" is drawn as the JL727A.
  const aruba = /^(J[A-Z]\d{3}|J\d{4}|[RS]\w{4})[A-Z]$/.exec(m);
  if (aruba) return [m, ...['A', 'B', 'C'].map((r) => aruba[1]! + r).filter((k) => k !== m)];
  // TP-Link (#89): "SG3428X" and "TL-SG3428X" are the same switch.
  const tplink = /^(?:TL-)?(S[GXL]\d{4}.*)$/.exec(m);
  // The library has it by the older of its two names.
  if (tplink?.[1] === 'SL2428P') return ['T1500-28PCT'];
  if (tplink) return [m, `TL-${tplink[1]}`, tplink[1]!].filter((k, n, all) => all.indexOf(k) === n);
  // Ubiquiti (#91): the model of the EdgeSwitch is the key.
  if (/^ES-\d/.test(m)) return [m];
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
 * its shows say (#77): a Nexus has it only in "show version" and "show inventory". The members of
 * an IRF stack have the model of their own unit, or the one of the first when no show says it (#83).
 */
export function withHardware(
  model: DeviceModel,
  hardware: string | undefined,
  units: readonly { member: number; model?: string }[] = [],
): DeviceModel {
  if (model.model || !hardware) return model;
  const known = named.get(model);
  const unitModel = (member: number) =>
    units.find((u) => u.member === member)?.model ??
    (member === 1 || model.os === 'comware' ? hardware : undefined);
  const stack = model.stack.map((s) => {
    const own = s.kind ? undefined : (s.model ?? unitModel(s.member));
    return own ? { ...s, model: own } : s;
  });
  if (known?.model === hardware && known.stack.every((s, i) => s.model === stack[i]!.model))
    return known;
  const out = {
    ...model,
    model: hardware,
    stack,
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
  // Meraki (#118): "Port 5" of a switch in a stack is "Port 2/5".
  if (model.os === 'meraki-switch' && model.stack.length > 1)
    return name.replace(/^Port (\d+)$/, `Port ${member}/$1`);
  // The library writes some of them short, "XGE1/0/1", or only with the number (#83).
  if (model.os === 'comware')
    name = /^\d+$/.test(name) ? `GigabitEthernet1/0/${name}` : comwareInterfaceName(name);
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
    if (!iface && p.mgmt && model.os === 'comware')
      iface = take(config.find((i) => free.has(i) && i.kind === 'management'));
    if (!iface) {
      const at = parsePortNumbers(p.name) ?? plainNumber(p.name);
      if (at && !p.mgmt) {
        iface = take(
          config.find(
            (i) =>
              free.has(i) &&
              i.position?.slot === at.slot &&
              i.position.port === at.port &&
              // The library has some SFP of the JetStreams with another speed (#89).
              (model.os === 'jetstream' || speedClass(i.name) === speedClass(p.name)),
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

/**
 * The switches a configuration can be converted to (#96): Catalyst 9200 and 9300, Aruba CX,
 * Meraki MS (#124; the MS220 is not sold any more), FortiSwitch (#136).
 */
export function switchTargetTypes(
  os: 'ios-xe' | 'aos-cx' | 'meraki' | 'fortiswitchos' | 'fortilink',
): { key: string; name: string }[] {
  return Object.entries(RAW)
    .filter(([k, r]) =>
      os === 'ios-xe'
        ? /^C9[23]00/.test(k)
        : os === 'meraki'
          ? /^MS(?!220)\d{3}-/.test(k)
          : os === 'fortiswitchos' || os === 'fortilink'
            ? /^FS-/.test(k)
            : /^HPE Aruba (?:6\d|8\d|9\d|10)\d{2,}/.test(r.name) &&
              r.ports.some(([p]) => p!.startsWith('1/1/')),
    )
    .map(([key, r]) => ({ key, name: r.name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
}
