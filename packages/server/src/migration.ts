// The choices of the conversions to FortiGate of a client (#69), in migration.json next to
// client.json: for every device (by its key) the context, the target model, version and name,
// the port of every interface and the rules and objects not to carry. It is checked field by
// field before it is written, like map.json and rack.json: what is not expected, or is too
// long, too many or not a value of the right kind, is refused. The original files of the client
// are never touched.
//
// The conversions of the switches (#96) are next to them: the models of the new switch, the other
// switches that go on it and where every port goes.
//
// The same shapes are described for the app by MigrationPlan in packages/core/src/convert/types.ts
// and by SwitchPlan in packages/core/src/convert-switch/types.ts.

import { checker } from './validate.js';

export const MIGRATION_FORMAT = 'ncv-migration';
/** Largest migration.json accepted: far more than the choices of a large client. */
export const MAX_MIGRATION_BYTES = 2 * 1024 * 1024;
/** The FortiOS versions the conversion writes. */
export const FORTIOS_VERSIONS = ['7.0', '7.2', '7.4', '7.6', '8.0'] as const;

/** The systems the switches are converted to, and the releases of each. */
export const SWITCH_VERSIONS = {
  'ios-xe': ['17.9', '17.12', '17.15'],
  'aos-cx': ['10.10', '10.13', '10.16'],
  // The Dashboard chooses the release (#124).
  meraki: [],
  fortiswitchos: ['7.6'],
  // A FortiSwitch managed by a FortiGate: the release of the FortiGate (#137).
  fortilink: ['7.4', '7.6'],
} as const satisfies Record<string, readonly string[]>;

/** The ports proposed from the sockets of the patch panels (#98). */
const CABLING = ['number', 'column', 'vlan'] as const;

export interface MigrationInterface {
  port?: string;
  name?: string;
  skip?: true;
}

export interface Migration {
  context?: string;
  target: {
    model?: string;
    ports?: string[];
    version: (typeof FORTIOS_VERSIONS)[number];
    hostname?: string;
  };
  interfaces: Record<string, MigrationInterface>;
  skip: { policies: string[]; objects: string[] };
  /** Central NAT on the FortiGate (#71). */
  options?: { centralNat?: boolean };
}

export interface SwitchPort {
  port?: string;
  skip?: true;
}

export interface SwitchMigration {
  target: {
    os: keyof typeof SWITCH_VERSIONS;
    version?: string;
    members: { model: string; module?: string; rack?: string; unit?: number }[];
    hostname?: string;
    /** A FortiSwitch managed by a FortiGate (#137): its key, the serial number, the gateways. */
    fortigate?: string;
    serial?: string;
    gateways?: true;
  };
  with?: string[];
  /** How the ports are proposed (#98); absent: the same number. */
  cabling?: (typeof CABLING)[number];
  /** When the racks of the client got the new switch (#100). */
  done?: string;
  ports: Record<string, Record<string, SwitchPort>>;
}

export interface MigrationFile {
  format: typeof MIGRATION_FORMAT;
  version: 1;
  updatedAt?: string;
  migrations?: Record<string, Migration>;
  switches?: Record<string, SwitchMigration>;
}

const LIMITS = {
  devices: 2000,
  interfaces: 4000,
  ports: 512,
  skipped: 20000,
  members: 16,
  others: 16,
};

const { fail, object, text, optional, record, list } = checker('invalid-migration');

const PORT = /^[A-Za-z0-9_.:/-]{1,35}$/;
const NAME = /^[A-Za-z0-9_-]{1,15}$/;

function port(value: unknown): string {
  const p = text(value, 35);
  if (!PORT.test(p)) fail();
  return p;
}

function mapping(value: unknown): MigrationInterface {
  const m = object(value, ['port', 'name', 'skip']);
  const out: MigrationInterface = {};
  if (m.skip !== undefined) {
    if (m.skip !== true || m.port !== undefined || m.name !== undefined) fail();
    out.skip = true;
    return out;
  }
  const p = optional(m.port, port);
  const name = optional(m.name, (v) => {
    const n = text(v, 15);
    if (!NAME.test(n)) fail();
    return n;
  });
  if (p) out.port = p;
  if (name) out.name = name;
  return out;
}

function migration(value: unknown): Migration {
  const m = object(value, ['context', 'target', 'interfaces', 'skip', 'options']);
  const t = object(m.target, ['model', 'ports', 'version', 'hostname']);
  if (!(FORTIOS_VERSIONS as readonly unknown[]).includes(t.version)) fail();
  const target: Migration['target'] = { version: t.version as Migration['target']['version'] };
  const model = optional(t.model, (v) => text(v, 40));
  const ports = optional(t.ports, (v) => list(v, LIMITS.ports, port));
  const hostname = optional(t.hostname, (v) => text(v, 35));
  if (model) target.model = model;
  if (ports) {
    if (new Set(ports).size !== ports.length) fail();
    target.ports = ports;
  }
  if (hostname) target.hostname = hostname;
  const s = object(m.skip ?? {}, ['policies', 'objects']);
  const out: Migration = {
    target,
    interfaces:
      m.interfaces === undefined
        ? {}
        : record(m.interfaces, LIMITS.interfaces, (k) => text(k, 200), mapping),
    skip: {
      policies:
        s.policies === undefined ? [] : list(s.policies, LIMITS.skipped, (v) => text(v, 300)),
      objects: s.objects === undefined ? [] : list(s.objects, LIMITS.skipped, (v) => text(v, 300)),
    },
  };
  const context = optional(m.context, (v) => text(v, 100));
  if (context) out.context = context;
  if (m.options !== undefined) {
    const o = object(m.options, ['centralNat']);
    if (o.centralNat !== undefined && typeof o.centralNat !== 'boolean') fail();
    if (o.centralNat) out.options = { centralNat: true };
  }
  return out;
}

function switchPort(value: unknown): SwitchPort {
  const p = object(value, ['port', 'skip']);
  if (p.skip !== undefined) {
    if (p.skip !== true || p.port !== undefined) fail();
    return { skip: true };
  }
  return { port: port(p.port) };
}

function switchMigration(value: unknown): SwitchMigration {
  const m = object(value, ['target', 'with', 'cabling', 'done', 'ports']);
  const t = object(m.target, [
    'os',
    'version',
    'members',
    'hostname',
    'fortigate',
    'serial',
    'gateways',
  ]);
  const os = t.os;
  if (
    os !== 'ios-xe' &&
    os !== 'aos-cx' &&
    os !== 'meraki' &&
    os !== 'fortiswitchos' &&
    os !== 'fortilink'
  )
    return fail();
  const target: SwitchMigration['target'] = {
    os,
    members: list(t.members, LIMITS.members, (v) => {
      const own = object(v, ['model', 'module', 'rack', 'unit']);
      const module = optional(own.module, (x) => text(x, 40));
      // Its place in a rack: both or none.
      const rack = optional(own.rack, (x) => text(x, 40));
      const unit = own.unit;
      if ((rack === undefined) !== (unit === undefined)) fail();
      if (
        unit !== undefined &&
        !(Number.isInteger(unit) && Number(unit) >= 1 && Number(unit) <= 60)
      )
        fail();
      return {
        model: text(own.model, 40),
        ...(module ? { module } : {}),
        ...(rack ? { rack, unit: Number(unit) } : {}),
      };
    }),
  };
  const version = optional(t.version, (v) => text(v, 10));
  if (version) {
    if (!(SWITCH_VERSIONS[os] as readonly string[]).includes(version)) fail();
    target.version = version;
  }
  const hostname = optional(t.hostname, (v) => text(v, 35));
  if (hostname) target.hostname = hostname;
  // Only where a FortiGate manages the new switch.
  if (os !== 'fortilink' && [t.fortigate, t.serial, t.gateways].some((v) => v !== undefined))
    fail();
  const fortigate = optional(t.fortigate, (v) => text(v, 300));
  if (fortigate) target.fortigate = fortigate;
  const serial = optional(t.serial, (v) => text(v, 20));
  if (serial) {
    if (!/^[A-Z0-9]+$/.test(serial)) fail();
    target.serial = serial;
  }
  if (t.gateways !== undefined) {
    if (t.gateways !== true) fail();
    target.gateways = true;
  }
  const others = optional(m.with, (v) => list(v, LIMITS.others, (k) => text(k, 300)));
  if (others && new Set(others).size !== others.length) fail();
  const cabling = CABLING.find((c) => c === m.cabling);
  if (m.cabling !== undefined && !cabling) fail();
  const done = optional(m.done, (v) => text(v, 30));
  if (done && Number.isNaN(Date.parse(done))) fail();
  return {
    target,
    ...(others?.length ? { with: others } : {}),
    ...(cabling ? { cabling } : {}),
    ...(done ? { done } : {}),
    ports:
      m.ports === undefined
        ? {}
        : record(
            m.ports,
            LIMITS.others + 1,
            (k) => text(k, 300),
            (v) => record(v, LIMITS.interfaces, (k) => text(k, 200), switchPort),
          ),
  };
}

/** The choices of the conversions as the app sends them, checked and cleaned. */
export function cleanMigration(value: unknown): MigrationFile {
  const f = object(value, ['format', 'version', 'updatedAt', 'migrations', 'switches']);
  if (f.format !== MIGRATION_FORMAT || f.version !== 1) fail();
  const out: MigrationFile = { format: MIGRATION_FORMAT, version: 1 };
  if (f.migrations !== undefined) {
    out.migrations = record(f.migrations, LIMITS.devices, (k) => text(k, 300), migration);
  }
  if (f.switches !== undefined) {
    out.switches = record(f.switches, LIMITS.devices, (k) => text(k, 300), switchMigration);
  }
  return out;
}

export const EMPTY_MIGRATION: MigrationFile = { format: MIGRATION_FORMAT, version: 1 };
