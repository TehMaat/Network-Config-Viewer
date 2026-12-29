// The switches a configuration can be written for (#96): the Catalyst 9200 and 9300, the Aruba CX
// the Meraki MS (#124) and the FortiSwitches (#136) of the device library, with the network modules of the Catalysts and of
// the MS390, which the library does not have (from the data sheets of the families).

import { fortiswitchDownlinks } from '../drivers/fortiswitch';
import { deviceType, switchTargetTypes } from '../rack/devicetypes';
import type { DeviceModel } from '../model/types';
import {
  DEFAULT_SWITCH_VERSION,
  SWITCH_VERSIONS,
  type SwitchIssue,
  type SwitchTarget,
  type SwitchTargetInfo,
  type SwitchTargetOs,
  type TargetSwitchPort,
} from './types';

interface UplinkModule {
  key: string;
  prefix: string;
  ports: number;
  medium: TargetSwitchPort['medium'];
}

const MODULES_9200: UplinkModule[] = [
  { key: 'C9200-NM-4X', prefix: 'TenGigabitEthernet', ports: 4, medium: 'sfp' },
  { key: 'C9200-NM-4G', prefix: 'GigabitEthernet', ports: 4, medium: 'sfp' },
  { key: 'C9200-NM-2Y', prefix: 'TwentyFiveGigE', ports: 2, medium: 'sfp' },
  { key: 'C9200-NM-2Q', prefix: 'FortyGigabitEthernet', ports: 2, medium: 'qsfp' },
];
const MODULES_9300: UplinkModule[] = [
  { key: 'C9300-NM-8X', prefix: 'TenGigabitEthernet', ports: 8, medium: 'sfp' },
  { key: 'C9300-NM-4G', prefix: 'GigabitEthernet', ports: 4, medium: 'sfp' },
  { key: 'C9300-NM-2Y', prefix: 'TwentyFiveGigE', ports: 2, medium: 'sfp' },
  { key: 'C9300-NM-2Q', prefix: 'FortyGigabitEthernet', ports: 2, medium: 'qsfp' },
];
const MODULES_9300X: UplinkModule[] = [
  { key: 'C9300X-NM-8Y', prefix: 'TwentyFiveGigE', ports: 8, medium: 'sfp' },
  { key: 'C9300X-NM-2C', prefix: 'HundredGigE', ports: 2, medium: 'qsfp' },
];

/** The ports of a module are "1_MA-MOD-8X10G_1" for the Dashboard API. */
const MODULES_MS390: UplinkModule[] = [
  { key: 'MA-MOD-8X10G', prefix: 'Port ', ports: 8, medium: 'sfp' },
  { key: 'MA-MOD-4X10G', prefix: 'Port ', ports: 4, medium: 'sfp' },
  { key: 'MA-MOD-2X40G', prefix: 'Port ', ports: 2, medium: 'qsfp' },
];

/** The network modules a model takes, the most common first; none: its uplinks are fixed. */
export function uplinkModules(model: string): string[] {
  return modulesOf(model).map((m) => m.key);
}

function modulesOf(model: string): UplinkModule[] {
  // The library has some of them with the ports of a module, under numbers they do not have.
  if (/^MS390-/.test(model)) return MODULES_MS390;
  if (!deviceType(model)?.modules) return [];
  if (/^C9200/.test(model)) return MODULES_9200;
  if (/^C9300X/.test(model)) return [...MODULES_9300X, ...MODULES_9300];
  if (/^C9300/.test(model)) return MODULES_9300;
  return [];
}

/** The models to choose from, for a system. */
export function switchTargets(os: SwitchTargetOs): { key: string; name: string }[] {
  return switchTargetTypes(os);
}

/** The series of a model: what can be in the same stack, and what makes a VSX pair. */
function series(model: string, name: string): string {
  const cisco = /^(C9[23]00(?:CX|LM|X|L)?)/.exec(model)?.[1];
  // A 9300X stacks with the 9300.
  if (cisco) return cisco === 'C9300X' ? 'C9300' : cisco;
  const meraki = /^(MS\d{3})-/.exec(model)?.[1];
  // The only two series that stack together.
  if (meraki) return /^MS2[12]/.test(meraki) ? 'MS210/MS225' : meraki;
  return /Aruba (\d+)/.exec(name)?.[1] ?? name;
}

const STACK_LIMIT: Record<string, number> = {
  C9200: 8,
  C9200L: 8,
  C9300: 8,
  C9300L: 8,
  C9300LM: 8,
  '6200': 8,
  '6300': 10,
  MS150: 8,
  'MS210/MS225': 8,
  MS250: 8,
  MS350: 8,
  MS390: 8,
  MS410: 8,
  MS425: 8,
};

/** The Meraki whose stack goes on ports of the front, to choose on the Dashboard. */
const FLEXIBLE_STACK = /^MS4/;

/** The front ports of an Aruba CX: those before the uplinks, as its reader draws them. */
const front = (last: number) =>
  [48, 32, 24, 16, 12].find((n) => last > n && last <= n * 1.34) ?? last;

function memberPorts(
  os: SwitchTargetOs,
  model: string,
  member: number,
  module: string | undefined,
  stacked: boolean,
): TargetSwitchPort[] {
  const type = deviceType(model);
  if (!type) return [];
  const out: TargetSwitchPort[] = [];
  const count = { front: 0, uplink: 0 };
  const fortiswitch = os === 'fortiswitchos' || os === 'fortilink';
  // Not a stack: a second one would have the same names again.
  if (fortiswitch && member > 1) return [];
  const top = fortiswitch
    ? fortiswitchDownlinks(type.name)
    : front(type.ports.filter((p) => !p.mgmt).length);
  const first = type.ports.find((p) => !p.mgmt)?.medium;
  let n = 0;
  const add = (
    name: string,
    uplink: boolean,
    p: Pick<TargetSwitchPort, 'medium' | 'poe' | 'mgmt'>,
  ) =>
    out.push({
      name,
      member,
      uplink,
      index: p.mgmt ? 0 : ++count[uplink ? 'uplink' : 'front'],
      ...p,
    });
  for (const p of type.ports) {
    const look = { medium: p.medium, poe: p.poe, mgmt: p.mgmt };
    if (os === 'meraki') {
      // Its management port is only for the local status page.
      if (p.mgmt) continue;
      n++;
      const uplink = n > top || p.medium !== first;
      if (uplink && modulesOf(model).length > 0) continue;
      add(merakiPortName(member, p.name.replace(/^Port /, ''), stacked), uplink, look);
      continue;
    }
    if (p.mgmt) {
      // Who manages it is the FortiGate, through the other ports.
      if (os === 'fortilink') continue;
      // One address for the whole stack: the management port of the first member.
      if (member === 1) add(p.name, false, look);
      continue;
    }
    n++;
    if (fortiswitch) add(p.name, n > top, look);
    else if (os === 'aos-cx') add(p.name.replace(/^\d+/, String(member)), n > top, look);
    else {
      // The library writes some of them long.
      const name = p.name
        .replace(/^TwentyFiveGigabitEthernet/, 'TwentyFiveGigE')
        .replace(/^([A-Za-z]+)\d+/, `$1${member}`);
      add(name, !/^[A-Za-z]+\d+\/0\//.test(name), look);
    }
  }
  const added = modulesOf(model).find((m) => m.key === module);
  if (added)
    for (let i = 1; i <= added.ports; i++)
      add(
        os === 'meraki'
          ? merakiPortName(member, `1_${added.key}_${i}`, stacked)
          : `${added.prefix}${member}/1/${i}`,
        true,
        { medium: added.medium, poe: false, mgmt: false },
      );
  return out;
}

/** "Port 5"; "Port 2/5" on a stack: the names the app gives them when it reads a network. */
const merakiPortName = (member: number, id: string, stacked: boolean) =>
  `Port ${stacked ? `${member}/` : ''}${id}`;

/** The number of a port for the Dashboard API, and the member it is on. */
export function merakiPort(name: string): { member: number; id: string } {
  const m = /^Port (?:(\d+)\/)?(.+)$/.exec(name)!;
  return { member: Number(m[1] ?? 1), id: m[2]! };
}

/**
 * What a Meraki routes, from the table of the documentation: OSPF from the MS250 up, static routes
 * and at most 16 interfaces and 16 routes below; of the smallest ones the table says nothing.
 */
export function merakiRouting(info: SwitchTargetInfo): 'ospf' | 'static' | 'unknown' {
  const model = info.members[0]?.model ?? '';
  if (/^MS(?:250|3|4)/.test(model)) return 'ospf';
  return /^MS(?:150|210|225)/.test(model) ? 'static' : 'unknown';
}
export const MERAKI_STATIC_LIMIT = 16;

/** What a FortiSwitch does, by its series: from the Feature Matrix of FortiSwitchOS 7.6.4. */
export function fortiswitchSeries(model: string): {
  /** Routing in the processor only, and no VRRP. */
  softwareRouting: boolean;
  vrf: boolean;
  /** The size of the frames is one for the whole switch. */
  oneFrameSize: boolean;
} {
  const entryLevel = /^FS-1\d{2}[A-Z]/.test(model);
  return {
    softwareRouting: entryLevel,
    vrf: /^FS-(?:[56]\d{2}[A-Z]|T?\d{4})/.test(model),
    oneFrameSize: /^FS-1(?:\d{2}[EF]|10G)/.test(model),
  };
}

/** The new switch: its members, its ports, and what does not add up in them. */
export function switchTargetInfo(
  target: SwitchTarget,
  first: DeviceModel,
  fallback: string,
): { info: SwitchTargetInfo; issues: SwitchIssue[] } {
  const members = target.members.flatMap((m, i) => {
    const type = deviceType(m.model);
    return type
      ? [
          {
            member: i + 1,
            model: m.model,
            name: type.name,
            ...(m.module ? { module: m.module } : {}),
          },
        ]
      : [];
  });
  const versions = SWITCH_VERSIONS[target.os];
  const info: SwitchTargetInfo = {
    os: target.os,
    version:
      target.version && versions.includes(target.version)
        ? target.version
        : DEFAULT_SWITCH_VERSION[target.os],
    hostname: (target.hostname ?? '').trim() || (first.hostname ?? fallback),
    members,
    ports: members.flatMap((m) =>
      memberPorts(target.os, m.model, m.member, m.module, members.length > 1),
    ),
  };
  const issues: SwitchIssue[] = [];
  const kinds = [...new Set(members.map((m) => series(m.model, m.name)))];
  if (members.length > 1) {
    if (kinds.length > 1) issues.push({ code: 'stack-mixed', names: kinds });
    const alone = members.filter((m) => !STACK_LIMIT[series(m.model, m.name)]);
    if (alone.length > 0)
      issues.push({ code: 'no-stack', names: [...new Set(alone.map((m) => m.name))] });
    else if (members.length > STACK_LIMIT[kinds[0]!]!)
      issues.push({ code: 'stack-size', names: [String(STACK_LIMIT[kinds[0]!]!)] });
    if (target.os === 'aos-cx' || members.every((m) => FLEXIBLE_STACK.test(m.model)))
      issues.push({ code: 'stack-links', names: [] });
  }
  for (const m of members)
    if (modulesOf(m.model).length > 0 && !m.module)
      issues.push({ code: 'no-module', names: [`${m.member} (${m.model})`] });
  return { info, issues };
}

/** VSX is of the 6400, 8000, 9300 and 10000 series; the others make a VSF stack, or nothing. */
export const makesVsx = (info: SwitchTargetInfo): boolean =>
  info.os === 'aos-cx' &&
  info.members.length === 1 &&
  /Aruba (?:6400|8\d{3}|9300|10000)/.test(info.members[0]!.name);

/** The letters of the firmware of a series: the reader takes from them what is the default. */
export function firmwarePrefix(info: SwitchTargetInfo): string {
  const name = info.members[0]?.name ?? '';
  if (/Aruba 6[01]00/.test(name)) return 'PL';
  if (/Aruba 6200/.test(name)) return 'ML';
  if (/Aruba 6[34]00/.test(name)) return 'FL';
  if (/Aruba 8320/.test(name)) return 'TL';
  if (/Aruba 8325/.test(name)) return 'GL';
  if (/Aruba 9300/.test(name)) return 'CL';
  if (/Aruba 10000/.test(name)) return 'DL';
  return 'LL';
}
