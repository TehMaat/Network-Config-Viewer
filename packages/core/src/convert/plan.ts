// The choices of the conversions of a client, as migration.json keeps them (#69): one plan for
// every device, by the key of its hostname, those of the switches apart (#96). The server checks
// the same shape field by field (packages/server/src/migration.ts).

import { cleanSwitchPlan } from '../convert-switch/plan';
import type { SwitchPlan } from '../convert-switch/types';
import { DEFAULT_FORTIOS_VERSION, FORTIOS_VERSIONS, type MigrationPlan } from './types';

export const MIGRATION_FORMAT = 'ncv-migration';

export interface MigrationFile {
  format: typeof MIGRATION_FORMAT;
  version: 1;
  updatedAt?: string;
  migrations?: Record<string, MigrationPlan>;
  /** The conversions of the switches (#96). */
  switches?: Record<string, SwitchPlan>;
}

export const EMPTY_MIGRATIONS: MigrationFile = { format: MIGRATION_FORMAT, version: 1 };

export function isEmptyMigrations(file: MigrationFile): boolean {
  return (
    Object.keys(file.migrations ?? {}).length === 0 && Object.keys(file.switches ?? {}).length === 0
  );
}

/** The plan of a device, or a new one: a FortiGate to choose, FortiOS 7.4, everything carried. */
export function planOf(file: MigrationFile, key: string): MigrationPlan {
  const saved = file.migrations?.[key];
  if (!saved) {
    return {
      target: { version: DEFAULT_FORTIOS_VERSION },
      interfaces: {},
      skip: { policies: [], objects: [] },
    };
  }
  return {
    ...saved,
    target: {
      ...saved.target,
      version: FORTIOS_VERSIONS.includes(saved.target.version)
        ? saved.target.version
        : DEFAULT_FORTIOS_VERSION,
    },
    interfaces: saved.interfaces ?? {},
    skip: { policies: saved.skip?.policies ?? [], objects: saved.skip?.objects ?? [] },
  };
}

/** The plan as it is written: only what was chosen, without empty values. */
function cleanPlan(plan: MigrationPlan): MigrationPlan {
  const interfaces: MigrationPlan['interfaces'] = {};
  for (const [name, m] of Object.entries(plan.interfaces)) {
    if (m.skip) interfaces[name] = { skip: true };
    else {
      const out: MigrationPlan['interfaces'][string] = {};
      if (m.port) out.port = m.port;
      if (m.name?.trim()) out.name = m.name.trim();
      if (out.port || out.name) interfaces[name] = out;
    }
  }
  const target: MigrationPlan['target'] = { version: plan.target.version };
  if (plan.target.model) target.model = plan.target.model;
  else if (plan.target.ports?.length) target.ports = [...new Set(plan.target.ports)];
  if (plan.target.hostname?.trim()) target.hostname = plan.target.hostname.trim();
  return {
    ...(plan.context ? { context: plan.context } : {}),
    target,
    interfaces,
    skip: { policies: [...new Set(plan.skip.policies)], objects: [...new Set(plan.skip.objects)] },
    ...(plan.options?.centralNat ? { options: { centralNat: true } } : {}),
  };
}

/** The file with the plan of a device changed. */
export function withPlan(file: MigrationFile, key: string, plan: MigrationPlan): MigrationFile {
  return {
    ...file,
    format: MIGRATION_FORMAT,
    version: 1,
    migrations: { ...(file.migrations ?? {}), [key]: cleanPlan(plan) },
  };
}

/** The file as it is sent to the server. */
export function migrationFile(file: MigrationFile): MigrationFile {
  const migrations = Object.fromEntries(
    Object.entries(file.migrations ?? {}).map(([k, p]) => [k, cleanPlan(p)]),
  );
  const switches = Object.fromEntries(
    Object.entries(file.switches ?? {}).map(([k, p]) => [k, cleanSwitchPlan(p)]),
  );
  return {
    format: MIGRATION_FORMAT,
    version: 1,
    ...(Object.keys(migrations).length ? { migrations } : {}),
    ...(Object.keys(switches).length ? { switches } : {}),
  };
}

/** The plans made in a tab added to those of a client: those of the tab win. */
export function mergeMigrations(base: MigrationFile, tab: MigrationFile): MigrationFile {
  return migrationFile({
    format: MIGRATION_FORMAT,
    version: 1,
    migrations: { ...(base.migrations ?? {}), ...(tab.migrations ?? {}) },
    switches: { ...(base.switches ?? {}), ...(tab.switches ?? {}) },
  });
}
