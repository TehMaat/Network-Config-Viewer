// FortiManager driver (#112): an ADOM read with the JSON-RPC API. Its policy packages and its
// objects are those of FortiOS, with the same names of the settings: here they are written as a
// FortiOS configuration, read by the driver of FortiOS, and then every element goes back to the
// JSON it comes from. Each package is a logical context, as a VDOM, with the objects of the ADOM.
//
// A FortiManager is not a firewall: no traffic goes through it, so it is not on the map and there
// is no lookup of a flow. The fields come from the public schemas, to be checked on real devices.

import { findPrompts, isBarePrompt } from '../detect/show';
import {
  emptyContext,
  type DeviceModel,
  type DeviceValue,
  type Element,
  type LogicalContext,
  type Manager,
  type ManagerScope,
  type ManagerTemplate,
  type ModelWarning,
  type Src,
} from '../model/types';
import { maskToPrefix } from '../model/ip';
import { parseFortios } from '../syntax/fortios';
import type { DriverInput } from './cisco';
import { DriverContext } from './context';
import { buildFortiosModel } from './fortios';
import { JsonError, parseJson, type JsonValue } from './json';

type Obj = { [key: string]: JsonValue };

const object = (v: JsonValue | undefined): Obj | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
const array = (v: JsonValue | undefined): Obj[] =>
  Array.isArray(v) ? v.flatMap((x) => (object(x) ? [x as Obj] : [])) : [];
const text = (v: JsonValue | undefined): string | undefined =>
  typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : undefined;
/** The simple values of a field: a name, a number, or a list of them. */
const values = (v: JsonValue | undefined): string[] =>
  (Array.isArray(v) ? v : [v]).flatMap((x) => {
    const value = text(x as JsonValue | undefined);
    return value === undefined ? [] : [value];
  });

/** The answer to a call: its lines, and the objects in it with their place. */
interface Call {
  url: string;
  /** 1-based lines, the one of the prompt included. */
  first: number;
  last: number;
  data: Obj[];
  /** An answer with one object and not a list. */
  one: Obj | null;
  at(value: object): Src;
}

/** The tables of the objects of an ADOM, and those of a package. */
const OBJECTS = [
  'firewall address',
  'firewall addrgrp',
  'firewall service custom',
  'firewall service group',
  'firewall vip',
  'firewall ippool',
] as const;
const RULES = ['firewall policy', 'firewall central-snat-map', 'firewall local-in-policy'] as const;
const pathOf = (table: string) => table.replaceAll(' ', '/').replace('/local/', '/local-');

export function buildFortimanagerModel(input: DriverInput): DeviceModel {
  return new FortimanagerReader(input).read();
}

class FortimanagerReader {
  private readonly ctx: DriverContext;
  private readonly calls: Call[];
  /** The configuration written for the driver of FortiOS, and where each line comes from. */
  private readonly lines: string[] = [];
  private readonly origin: (Src | null)[] = [];

  constructor(private readonly input: DriverInput) {
    this.ctx = new DriverContext(input.lines);
    this.calls = this.readCalls();
  }

  read(): DeviceModel {
    const adom = this.adom();
    const packages = this.packages(adom);
    // The objects once, in a context of their own that then belongs to every package.
    this.open('config vdom');
    this.open(edit(''));
    for (const table of OBJECTS) this.table(table, `/pm/config/adom/${adom}/obj/${pathOf(table)}`);
    this.open('next');
    packages.forEach((p, n) => {
      // The name of a package may have what a prompt or a line may not: by number.
      this.open(edit(`#${n}`));
      for (const table of RULES)
        this.table(table, `/pm/config/adom/${adom}/pkg/${p.name}/${pathOf(table)}`);
      this.open('next');
    });
    this.open('end');
    const built = buildFortiosModel({
      lines: this.lines,
      tree: parseFortios(this.lines),
      os: 'fortios',
    });
    const policyOf = new Map(
      built.contexts.flatMap((c) => c.policies.map((p) => [p.src[0]?.[0], p.id] as const)),
    );
    this.moveSources(built.contexts);

    const shared = built.contexts.find((c) => c.name === '') ?? emptyContext(adom);
    const contexts = packages.map((p, n): LogicalContext => {
      const own = built.contexts.find((c) => c.name === `#${n}`) ?? emptyContext(p.name);
      // What FortiOS has by itself, where the ADOM does not write it.
      const more = <T extends { name: string }>(all: T[], builtin: T[]): T[] => {
        const missing = builtin.filter((b) => !all.some((x) => x.name === b.name));
        return missing.length > 0 ? [...all, ...missing] : all;
      };
      return {
        ...own,
        name: p.name,
        addresses: more(shared.addresses, own.addresses),
        addressGroups: shared.addressGroups,
        services: more(shared.services, own.services),
        serviceGroups: shared.serviceGroups,
        vips: shared.vips,
        ippools: shared.ippools,
      };
    });
    if (contexts.length === 0) contexts.push({ ...shared, name: adom });

    const warnings = built.warnings.map((w): ModelWarning => {
      const from = w.line === undefined ? undefined : this.origin[w.line - 1]?.[0]?.[0];
      const context = /^#(\d+)$/.exec(w.context ?? '');
      const policy = policyOf.get(w.line ?? -1);
      return {
        code: w.code,
        ...(from !== undefined ? { line: from } : {}),
        ...(context ? { context: packages[Number(context[1])]!.name } : {}),
        ...(policy !== undefined ? { policy } : {}),
      };
    });
    const manager = this.manager(adom, packages);
    // One for every object, however many devices have a value of their own.
    const own = new Map(manager.values.map((v) => [`${v.kind} ${v.name}`, v.src[0]![0]]));
    for (const line of own.values()) warnings.push({ code: 'fmg-device-value', line });
    return {
      vendor: 'fortinet',
      os: 'fortimanager',
      ...(this.input.version ? { version: this.input.version } : {}),
      ...(this.input.model ? { model: this.input.model } : {}),
      ...(this.input.hostname ? { hostname: this.input.hostname } : {}),
      stack: [],
      interfaces: [],
      vlans: [],
      contexts,
      features: built.features.filter((f) => f !== 'vdom'),
      references: [],
      coverage: this.ctx.coverage((line) => this.section(line)),
      warnings,
      manager,
    };
  }

  // ---- the answers ----------------------------------------------------------------

  private readCalls(): Call[] {
    const { lines, file } = this.input;
    const prompts = findPrompts(lines);
    const starts = [0];
    for (const line of lines) starts.push(starts.at(-1)! + line.length + 1);
    return prompts.flatMap((prompt, n): Call[] => {
      const url = /^get (\/\S.*)$/.exec(prompt.command)?.[1];
      const from = prompt.index + 1;
      let to = prompts[n + 1]?.index ?? lines.length;
      while (to > from && (lines[to - 1]!.trim() === '' || isBarePrompt(lines[to - 1]!))) to--;
      if (!url || to <= from) return [];
      let doc;
      try {
        doc = parseJson(lines.slice(from, to).join('\n'));
      } catch (e) {
        // Cut in the middle: its lines stay unknown.
        if (e instanceof JsonError) return [];
        throw e;
      }
      const result = object(doc.value)?.['result'];
      const data = (Array.isArray(result) ? object(result[0]) : object(result))?.['data'];
      for (let line = from; line <= to; line++) this.ctx.understood(line);
      return [
        {
          url,
          first: prompt.index + 1,
          last: to,
          data: array(data),
          one: object(data),
          at: (value) => {
            const where = doc.positions.get(value);
            if (!where) return [[from + 1, to]];
            const [a, b] = [doc.lineOf(where[0]) + from, doc.lineOf(where[1] - 1) + from];
            // An answer is often on one line: the exact characters.
            const at = { from: starts[from]! + where[0], to: starts[from]! + where[1] };
            return [file ? [a, b, { file, ...at }] : [a, b]];
          },
        },
      ];
    });
  }

  private section(line: number): string {
    return this.calls.find((c) => line >= c.first && line <= c.last)?.url ?? 'other';
  }

  private call(url: string): Call | undefined {
    return this.calls.find((c) => c.url === url);
  }

  private adom(): string {
    for (const { url } of this.calls) {
      const name = /^\/(?:dvmdb|pm\/pkg|pm\/config)\/adom\/([^/]+)/.exec(url)?.[1];
      if (name) return name;
    }
    return 'root';
  }

  // ---- the configuration for the driver of FortiOS --------------------------------

  private open(line: string, src: Src | null = null) {
    this.lines.push(line);
    this.origin.push(src);
  }

  private table(table: string, url: string) {
    const call = this.call(url);
    if (!call || call.data.length === 0) return;
    this.open(`config ${table}`);
    for (const item of call.data) {
      const name = text(item['policyid']) ?? text(item['name']);
      if (name === undefined) continue;
      const src = call.at(item);
      this.open(edit(name), src);
      for (const [key, value] of Object.entries(item)) {
        if (!/^[a-z][\w-]*$/i.test(key)) continue;
        const list = values(value);
        if (list.length > 0) this.open(`set ${key} ${list.map(quote).join(' ')}`, src);
      }
      this.open('next', src);
    }
    this.open('end');
  }

  /** Every "src" of the model, from the lines written here to the JSON they come from. */
  private moveSources(value: unknown, seen = new Set<object>()) {
    if (typeof value !== 'object' || value === null || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) this.moveSources(item, seen);
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (key !== 'src') this.moveSources(child, seen);
      else (value as Element).src = (child as Src).flatMap(([line]) => this.origin[line - 1] ?? []);
    }
  }

  // ---- what only a FortiManager has -----------------------------------------------

  /** The packages, those in the folders included, with their path as the name. */
  private packages(adom: string): Manager['packages'] {
    const call = this.call(`/pm/pkg/adom/${adom}`);
    if (!call) return [];
    const walk = (list: Obj[], folder: string): Manager['packages'] =>
      list.flatMap((item) => {
        const name = text(item['name']);
        if (!name) return [];
        if (item['type'] === 'folder') return walk(array(item['subobj']), `${folder}${name}/`);
        const settings = object(item['package settings']);
        return [
          {
            name: folder + name,
            installedOn: scopes(item['scope member']),
            centralNat: settings?.['central-nat'] === 'enable',
            policyBased: settings?.['ngfw-mode'] === 'policy-based',
            src: call.at(item),
          },
        ];
      });
    return walk(call.data, '');
  }

  private manager(adom: string, packages: Manager['packages']): Manager {
    const objects = `/pm/config/adom/${adom}/obj`;
    const devices = this.call(`/dvmdb/adom/${adom}/device`);
    const interfaces = this.call(`${objects}/dynamic/interface`);
    return {
      adom,
      devices: (devices?.data ?? []).flatMap((d) => {
        const name = text(d['name']);
        if (!name) return [];
        const [major, minor, patch] = [text(d['os_ver']), text(d['mr']), text(d['patch'])];
        const connection = text(d['conn_status']);
        const own = {
          hostname: text(d['hostname']),
          serial: text(d['sn']),
          platform: text(d['platform_str']),
          ip: text(d['ip']),
          version:
            major && minor ? [parseInt(major), minor, patch].filter(Boolean).join('.') : undefined,
          configStatus: text(d['conf_status']),
        };
        return [
          {
            name,
            ...(Object.fromEntries(
              Object.entries(own).filter(([, v]) => v !== undefined),
            ) as Partial<Record<keyof typeof own, string>>),
            ...(connection === 'up' || connection === 'down'
              ? { connected: connection === 'up' }
              : {}),
            src: devices!.at(d),
          },
        ];
      }),
      packages,
      templates: [
        ...this.templates('cli', `${objects}/cli/template`),
        ...this.templates('cli-group', `${objects}/cli/template-group`),
        ...this.templates('system', `/pm/devprof/adom/${adom}`),
        ...this.templates('sdwan', `/pm/wanprof/adom/${adom}`),
      ],
      interfaces: (interfaces?.data ?? []).flatMap((i) => {
        const name = text(i['name']);
        if (!name) return [];
        const fallback = i['default-mapping'] === 'enable' ? text(i['defmap-intf']) : undefined;
        return [
          {
            name,
            ...(fallback ? { default: fallback } : {}),
            mappings: array(i['dynamic_mapping']).flatMap((m) =>
              scopes(m['_scope']).map((scope) => ({
                ...scope,
                interfaces: values(m['local-intf']),
              })),
            ),
            src: interfaces!.at(i),
          },
        ];
      }),
      values: this.values(objects),
    };
  }

  private templates(kind: ManagerTemplate['kind'], url: string): ManagerTemplate[] {
    const call = this.call(url);
    return (call?.data ?? []).flatMap((item): ManagerTemplate[] => {
      const name = text(item['name']);
      if (!name) return [];
      const script = text(item['script']);
      const description = text(item['description']);
      const members = values(item['member']);
      return [
        {
          kind,
          name,
          ...(description ? { description } : {}),
          ...(script ? { text: script } : {}),
          // Jinja, or a script with "$(name)".
          ...(item['type'] === 'jinja' ? { jinja: true } : {}),
          ...(members.length > 0 ? { members } : {}),
          installedOn: scopes(item['scope member']),
          src: call!.at(item),
        },
      ];
    });
  }

  /** The objects with another value on some devices: the policies are read with the common one. */
  private values(objects: string): DeviceValue[] {
    const out: DeviceValue[] = [];
    for (const [kind, table] of [
      ['address', 'firewall/address'],
      ['vip', 'firewall/vip'],
      ['ippool', 'firewall/ippool'],
    ] as const) {
      const call = this.call(`${objects}/${table}`);
      for (const item of call?.data ?? []) {
        const name = text(item['name']);
        if (!name) continue;
        for (const mapping of array(item['dynamic_mapping'])) {
          for (const scope of scopes(mapping['_scope']))
            out.push({ kind, name, ...scope, value: valueOf(mapping), src: call!.at(mapping) });
        }
      }
    }
    return out;
  }
}

/** Where something is installed: a device, or one of its VDOMs; a group has only a name. */
function scopes(v: JsonValue | undefined): ManagerScope[] {
  return array(v).flatMap((s) => {
    const device = text(s['name']);
    const vdom = text(s['vdom']);
    return device ? [{ device, ...(vdom ? { vdom } : {}) }] : [];
  });
}

function valueOf(mapping: Obj): string {
  const one = (key: string) => values(mapping[key]).join(' ');
  const [ip, mask] = values(mapping['subnet']);
  if (ip && mask) return `${ip}/${maskToPrefix(mask) ?? mask}`;
  for (const [from, to] of [
    ['start-ip', 'end-ip'],
    ['startip', 'endip'],
    ['extip', 'mappedip'],
  ] as const) {
    if (one(from))
      return [one(from), one(to)].filter(Boolean).join(to === 'mappedip' ? ' → ' : '-');
  }
  return one('fqdn');
}

const quote = (value: string) =>
  `"${value.replace(/["\\]/g, '\\$&').replace(/\s*[\r\n]+\s*/g, ' ')}"`;
const edit = (name: string) => `edit ${quote(name)}`;
