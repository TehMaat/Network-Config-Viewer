// The choices of the conversions of the switches in migration.json (#96), next to those of the
// firewalls: one plan for every switch, by the key of its hostname. The server checks the same
// shape field by field (packages/server/src/migration.ts).

import { MIGRATION_FORMAT, type MigrationFile } from '../convert/plan';
import type { Link } from '../correlate/types';
import { emptySwitchPlan } from './convert';
import {
  CABLING_STRATEGIES,
  portId,
  SWITCH_TARGETS,
  SWITCH_VERSIONS,
  type NewMember,
  type PortChoice,
  type SwitchConversion,
  type SwitchPlan,
  type SwitchSource,
  type SwitchTarget,
} from './types';

/** The plan of a switch, or a new one: a model to choose, every port where it is proposed. */
export function switchPlanOf(file: MigrationFile, key: string): SwitchPlan {
  const saved = file.switches?.[key];
  if (!saved || !SWITCH_TARGETS.includes(saved.target.os)) return emptySwitchPlan();
  const { version, ...target } = saved.target;
  const { cabling, ...rest } = saved;
  return {
    ...rest,
    ...(cabling && CABLING_STRATEGIES.includes(cabling) ? { cabling } : {}),
    target: {
      ...target,
      // A release that this version of the app does not write any more: the default one.
      ...(version && SWITCH_VERSIONS[target.os].includes(version) ? { version } : {}),
      members: target.members ?? [],
    },
    ports: saved.ports ?? {},
  };
}

/** The plan as it is written: only what was chosen, without empty values. */
export function cleanSwitchPlan(plan: SwitchPlan): SwitchPlan {
  const { target } = plan;
  // As on the label, whatever was between its characters.
  const serial = target.serial
    ?.toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 20);
  const clean: SwitchTarget = {
    os: target.os,
    ...(target.version ? { version: target.version } : {}),
    members: target.members.map((m): NewMember => ({
      model: m.model,
      ...(m.module ? { module: m.module } : {}),
      ...(m.rack && m.unit ? { rack: m.rack, unit: m.unit } : {}),
    })),
    ...(target.hostname?.trim() ? { hostname: target.hostname.trim() } : {}),
    ...(target.fortigate ? { fortigate: target.fortigate } : {}),
    ...(serial ? { serial } : {}),
    ...(target.gateways ? { gateways: true } : {}),
  };
  const ports: SwitchPlan['ports'] = {};
  for (const [device, choices] of Object.entries(plan.ports)) {
    const own: Record<string, PortChoice> = {};
    for (const [port, c] of Object.entries(choices)) {
      if (c.skip) own[port] = { skip: true };
      else if (c.port) own[port] = { port: c.port };
    }
    if (Object.keys(own).length > 0) ports[device] = own;
  }
  const others = [...new Set(plan.with ?? [])];
  return {
    target: clean,
    ...(others.length > 0 ? { with: others } : {}),
    ...(plan.cabling && plan.cabling !== 'number' ? { cabling: plan.cabling } : {}),
    ...(plan.done ? { done: plan.done } : {}),
    ports,
  };
}

/**
 * The plan once the new switch is in the racks of the client (#100): every port and every place
 * stays where it is, because the sockets the proposals came from are now on the new ports.
 */
export function donePlan(plan: SwitchPlan, result: SwitchConversion, date: string): SwitchPlan {
  const ports: SwitchPlan['ports'] = {};
  for (const p of result.ports) {
    const choice = result.choices[portId(p.device, p.port)];
    if (choice?.port || choice?.skip) (ports[p.device] ??= {})[p.port] = choice;
  }
  const places = new Map(result.cabling?.places.map((p) => [p.member, p]));
  return {
    ...plan,
    target: {
      ...plan.target,
      members: plan.target.members.map((m, i) => {
        const place = places.get(i + 1);
        return place?.rack && place.unit ? { ...m, rack: place.rack, unit: place.unit } : m;
      }),
    },
    ports,
    done: date,
  };
}

/** The file with the plan of a switch changed. */
export function withSwitchPlan(file: MigrationFile, key: string, plan: SwitchPlan): MigrationFile {
  return {
    ...file,
    format: MIGRATION_FORMAT,
    version: 1,
    switches: { ...(file.switches ?? {}), [key]: cleanSwitchPlan(plan) },
  };
}

/** The ports with a cable between two of the sources, from the links of the client. */
export const internalPorts = (links: readonly Link[], sources: readonly SwitchSource[]): string[] =>
  cabledPorts(links, sources, new Set(sources.map((s) => s.key)));

/** The ports with a cable between a source and the FortiGate of the new switch (#137). */
export const uplinkPorts = (
  links: readonly Link[],
  sources: readonly SwitchSource[],
  fortigate: string,
): string[] => cabledPorts(links, sources, new Set([fortigate]));

function cabledPorts(
  links: readonly Link[],
  sources: readonly SwitchSource[],
  to: ReadonlySet<string>,
): string[] {
  const models = new Map(sources.map((s) => [s.key, s.model]));
  const out = new Set<string>();
  const add = (key: string, name: string | undefined) => {
    const i = name && models.get(key)?.interfaces.find((x) => x.name === name);
    if (!i) return;
    if (i.kind === 'physical') out.add(portId(key, i.name));
    for (const m of i.members ?? []) out.add(portId(key, m));
  };
  for (const l of links) {
    if (l.kind !== 'cable' && l.kind !== 'lag') continue;
    if (l.a.node === l.b.node) continue;
    if (to.has(l.b.node)) {
      add(l.a.node, l.a.interface);
      for (const c of l.cables ?? []) add(l.a.node, c.a);
    }
    if (to.has(l.a.node)) {
      add(l.b.node, l.b.interface);
      for (const c of l.cables ?? []) add(l.b.node, c.b);
    }
  }
  return [...out];
}
