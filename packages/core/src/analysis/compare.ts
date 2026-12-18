// What changed between two versions of the same device, in the meaning (#29): elements of the
// neutral model added, removed or modified, with the fields that change, the value before and
// after, and the lines in both files. Elements are paired by a key (name, policy uuid or id,
// route destination...), so a renamed element is removed and added: never guessed.

import { formatPrefix } from '../model/ip';
import type { DeviceModel, FirewallPolicy, LogicalContext, Src } from '../model/types';

export type CompareSection =
  | 'device'
  | 'context'
  | 'interface'
  | 'vlan'
  | 'zone'
  | 'address'
  | 'address-group'
  | 'service'
  | 'service-group'
  | 'policy'
  | 'vip'
  | 'ippool'
  | 'nat'
  | 'static-route'
  | 'policy-route'
  | 'bgp'
  | 'bgp-neighbor'
  | 'ospf'
  | 'ipsec'
  | 'sdwan'
  | 'sdwan-member'
  | 'sdwan-rule'
  | 'acl'
  | 'object-group'
  | 'managed-switch'
  | 'ssid'
  | 'access-point';

export type ChangeKind = 'added' | 'removed' | 'changed';

export interface FieldChange {
  field: string;
  before: string;
  after: string;
}

export interface ModelChange {
  section: CompareSection;
  /** VDOM of a FortiGate. */
  context?: string;
  /** The element: its name, the policy ID, the destination of a route... */
  key: string;
  kind: ChangeKind;
  /** The fields that change; for a policy, "position" when it moved among the others. */
  fields: FieldChange[];
  /** Lines in the first (older) and in the second (newer) file. */
  srcA?: Src;
  srcB?: Src;
}

export interface ModelComparison {
  changes: ModelChange[];
  added: number;
  removed: number;
  changed: number;
}

// ---- Flattening ----------------------------------------------------------------------

/** Fields that are not configuration: lines, defaults, identifiers that change by themselves. */
const SKIP = new Set(['src', 'defaults', 'unverified', 'uuid', 'order', 'references', 'coverage']);

function scalar(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  return null;
}

/** A small object as text: "10.0.0.1/24", "80-90", "permit 10.0.0.0/8"... */
function objectText(value: Record<string, unknown>): string {
  if (typeof value.ip === 'string' && typeof value.prefix === 'number')
    return `${value.ip}/${value.prefix}`;
  if (typeof value.low === 'number' && typeof value.high === 'number')
    return value.low === value.high ? String(value.low) : `${value.low}-${value.high}`;
  if (value.from !== undefined && value.to !== undefined) return `${value.from}-${value.to}`;
  const parts: string[] = [];
  for (const [k, v] of Object.entries(value)) {
    if (SKIP.has(k)) continue;
    const s = scalar(v);
    if (s !== null) parts.push(`${k}=${s}`);
    else if (Array.isArray(v)) parts.push(`${k}=${v.map((x) => scalar(x) ?? textOf(x)).join('+')}`);
    else if (v && typeof v === 'object')
      parts.push(`${k}=${objectText(v as Record<string, unknown>)}`);
  }
  return parts.join(' ');
}

const textOf = (v: unknown): string =>
  scalar(v) ?? (v && typeof v === 'object' ? objectText(v as Record<string, unknown>) : '');

/** The fields of an element as "path → text", nested objects with dotted paths. */
export function flatten(value: unknown, prefix = '', out = new Map<string, string>()) {
  const s = scalar(value);
  if (s !== null) {
    out.set(prefix, s);
    return out;
  }
  if (Array.isArray(value)) {
    if (value.length > 0) out.set(prefix, value.map(textOf).join(', '));
    return out;
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    // Address-like objects read better as one value.
    if (
      (typeof obj.ip === 'string' && typeof obj.prefix === 'number') ||
      (typeof obj.low === 'number' && typeof obj.high === 'number')
    ) {
      out.set(prefix, objectText(obj));
      return out;
    }
    for (const [k, v] of Object.entries(obj)) {
      if (SKIP.has(k)) continue;
      flatten(v, prefix ? `${prefix}.${k}` : k, out);
    }
  }
  return out;
}

function fieldChanges(a: unknown, b: unknown): FieldChange[] {
  const fa = flatten(a);
  const fb = flatten(b);
  const out: FieldChange[] = [];
  for (const field of new Set([...fa.keys(), ...fb.keys()])) {
    const before = fa.get(field) ?? '';
    const after = fb.get(field) ?? '';
    if (before !== after) out.push({ field, before, after });
  }
  return out.sort((x, y) => x.field.localeCompare(y.field));
}

// ---- Pairing -------------------------------------------------------------------------

interface Item {
  key: string;
  value: unknown;
  src?: Src;
}

function pair(section: CompareSection, a: Item[], b: Item[], out: ModelChange[], context?: string) {
  const byKey = new Map(b.map((i) => [i.key, i]));
  const seen = new Set<string>();
  const base = { section, ...(context ? { context } : {}) };
  for (const x of a) {
    const y = byKey.get(x.key);
    if (!y) {
      out.push({
        ...base,
        key: x.key,
        kind: 'removed',
        fields: [],
        ...(x.src ? { srcA: x.src } : {}),
      });
      continue;
    }
    seen.add(x.key);
    const fields = fieldChanges(x.value, y.value);
    if (fields.length > 0)
      out.push({
        ...base,
        key: x.key,
        kind: 'changed',
        fields,
        ...(x.src ? { srcA: x.src } : {}),
        ...(y.src ? { srcB: y.src } : {}),
      });
  }
  const inA = new Set(a.map((x) => x.key));
  for (const y of b) {
    if (seen.has(y.key) || inA.has(y.key)) continue;
    out.push({ ...base, key: y.key, kind: 'added', fields: [], ...(y.src ? { srcB: y.src } : {}) });
  }
}

const items = <T extends { src?: Src }>(list: readonly T[] | undefined, key: (x: T) => string) =>
  (list ?? []).map((x) => ({ key: key(x), value: x, src: x.src }));

/** A policy is the same policy when it keeps its uuid, or its ID when there is none. */
const policyKey = (p: FirewallPolicy) => (p.uuid ? `uuid:${p.uuid}` : `id:${p.id}`);
const policyLabel = (p: FirewallPolicy) =>
  p.label !== undefined
    ? `${p.ruleset ? `${p.ruleset} ` : ''}${p.label}${p.name ? ` · ${p.name}` : ''}`
    : p.ruleset && p.text
      ? `${p.ruleset}: ${p.text}`
      : p.name
        ? `${p.id} · ${p.name}`
        : String(p.id);

/**
 * Rules written as lines (ASA access lists) have no ID of their own: a rule is the same rule
 * when its access list and its text stay the same; the same line twice counts in order.
 */
function lineKeys(list: readonly FirewallPolicy[]): Map<FirewallPolicy, string> {
  const seen = new Map<string, number>();
  const out = new Map<FirewallPolicy, string>();
  for (const p of list) {
    const base = `rule:${p.ruleset}|${p.binding ?? ''}|${p.text}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    out.set(p, n > 1 ? `${base}#${n}` : base);
  }
  return out;
}

/** Longest common subsequence of two lists of keys: what kept its relative order. */
function keptOrder(a: string[], b: string[]): Set<string> {
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const kept = new Set<string>();
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      kept.add(a[i]!);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return kept;
}

function comparePolicies(a: LogicalContext, b: LogicalContext, out: ModelChange[]) {
  const pa = [...a.policies].sort((x, y) => x.order - y.order);
  const pb = [...b.policies].sort((x, y) => x.order - y.order);
  // Matched by uuid when both versions have it, by name where it is the identity of a rule
  // (Junos), otherwise by ID.
  const useUuid = pa.every((p) => p.uuid) && pb.every((p) => p.uuid);
  const byName =
    !useUuid &&
    a.policyIdentity === 'name' &&
    b.policyIdentity === 'name' &&
    [...pa, ...pb].every((p) => p.name);
  const byLine =
    !useUuid && !byName && [...pa, ...pb].every((p) => p.ruleset && p.text !== undefined);
  const lines = new Map([...lineKeys(pa), ...lineKeys(pb)]);
  const key = (p: FirewallPolicy) =>
    byLine
      ? lines.get(p)!
      : useUuid
        ? policyKey(p)
        : byName
          ? `name:${p.ruleset ?? ''}/${p.name}`
          : `id:${p.id}`;
  const inB = new Map(pb.map((p) => [key(p), p]));
  const inA = new Map(pa.map((p) => [key(p), p]));
  const common = pa.map(key).filter((k) => inB.has(k));
  const kept = keptOrder(
    common,
    pb.map(key).filter((k) => inA.has(k)),
  );
  const context = a.name;
  for (const p of pa) {
    const q = inB.get(key(p));
    if (!q) {
      out.push({
        section: 'policy',
        context,
        key: policyLabel(p),
        kind: 'removed',
        fields: [],
        srcA: p.src,
      });
      continue;
    }
    // A rule written as a line moves its ID with the lines before it: only its place counts.
    // Check Point rules are numbered by their place and their text is made from the fields.
    const positional =
      byLine || byName || (useUuid && a.policyIdentity === 'uuid' && b.policyIdentity === 'uuid');
    const fields = positional
      ? fieldChanges({ ...p, id: undefined }, { ...q, id: undefined })
      : p.label !== undefined || q.label !== undefined
        ? fieldChanges(
            { ...p, id: undefined, label: undefined, text: undefined },
            { ...q, id: undefined, label: undefined, text: undefined },
          )
        : fieldChanges(p, q);
    if (!kept.has(key(p))) {
      fields.unshift({ field: 'position', before: String(p.order), after: String(q.order) });
    }
    if (fields.length > 0)
      out.push({
        section: 'policy',
        context,
        key: policyLabel(q),
        kind: 'changed',
        fields,
        srcA: p.src,
        srcB: q.src,
      });
  }
  for (const q of pb) {
    if (inA.has(key(q))) continue;
    out.push({
      section: 'policy',
      context,
      key: policyLabel(q),
      kind: 'added',
      fields: [],
      srcB: q.src,
    });
  }
}

function compareContexts(a: LogicalContext, b: LogicalContext, out: ModelChange[]) {
  const c = a.name;
  pair(
    'zone',
    items(a.zones, (x) => x.name),
    items(b.zones, (x) => x.name),
    out,
    c,
  );
  pair(
    'address',
    items(
      a.addresses.filter((x) => !x.builtin && !x.inline),
      (x) => x.name,
    ),
    items(
      b.addresses.filter((x) => !x.builtin && !x.inline),
      (x) => x.name,
    ),
    out,
    c,
  );
  pair(
    'address-group',
    items(
      a.addressGroups.filter((x) => !x.builtin),
      (x) => x.name,
    ),
    items(
      b.addressGroups.filter((x) => !x.builtin),
      (x) => x.name,
    ),
    out,
    c,
  );
  pair(
    'service',
    items(
      a.services.filter((x) => !x.builtin && !x.inline),
      (x) => x.name,
    ),
    items(
      b.services.filter((x) => !x.builtin && !x.inline),
      (x) => x.name,
    ),
    out,
    c,
  );
  pair(
    'service-group',
    items(a.serviceGroups, (x) => x.name),
    items(b.serviceGroups, (x) => x.name),
    out,
    c,
  );
  comparePolicies(a, b, out);
  pair(
    'vip',
    items(a.vips, (x) => x.name),
    items(b.vips, (x) => x.name),
    out,
    c,
  );
  pair(
    'ippool',
    items(a.ippools, (x) => x.name),
    items(b.ippools, (x) => x.name),
    out,
    c,
  );
  // NAT rules (ASA) are their text; a change of place is a change of their order.
  pair(
    'nat',
    items(a.natRules, (x) => x.text),
    items(b.natRules, (x) => x.text),
    out,
    c,
  );
  const routeKey = (r: LogicalContext['routing']['statics'][number]) =>
    [
      formatPrefix(r.dst),
      r.gateway ?? '',
      r.device ?? '',
      r.vrf ? `vrf ${r.vrf}` : '',
      r.sdwanZones?.join('+') ?? '',
    ]
      .filter((x) => x)
      .join(' ');
  pair(
    'static-route',
    items(a.routing.statics, routeKey),
    items(b.routing.statics, routeKey),
    out,
    c,
  );
  const prKey = (r: LogicalContext['routing']['policyRoutes'][number]) =>
    r.id ?? `${r.routeMap ?? ''} ${r.interface ?? ''}`.trim();
  pair(
    'policy-route',
    items(a.routing.policyRoutes, prKey),
    items(b.routing.policyRoutes, prKey),
    out,
    c,
  );
  const bgp = (x: LogicalContext) =>
    x.routing.bgp
      ? [
          {
            key: `AS ${x.routing.bgp.asn}`,
            value: { ...x.routing.bgp, neighbors: undefined, groups: undefined },
            src: x.routing.bgp.src,
          },
        ]
      : [];
  // The AS of the device is its key: another AS is another BGP.
  pair('bgp', bgp(a), bgp(b), out, c);
  pair(
    'bgp-neighbor',
    items(
      [...(a.routing.bgp?.neighbors ?? []), ...(a.routing.bgp?.groups ?? [])],
      (n) => n.address,
    ),
    items(
      [...(b.routing.bgp?.neighbors ?? []), ...(b.routing.bgp?.groups ?? [])],
      (n) => n.address,
    ),
    out,
    c,
  );
  pair(
    'ospf',
    items(a.routing.ospf, (o) => o.process ?? 'OSPF'),
    items(b.routing.ospf, (o) => o.process ?? 'OSPF'),
    out,
    c,
  );
  pair(
    'ipsec',
    items(a.ipsec, (x) => x.name),
    items(b.ipsec, (x) => x.name),
    out,
    c,
  );
  const sdwan = (x: LogicalContext) =>
    x.sdwan
      ? [
          {
            key: 'SD-WAN',
            value: {
              enabled: x.sdwan.enabled,
              zones: x.sdwan.zones.map((z) => z.name),
              healthChecks: x.sdwan.healthChecks,
            },
            src: x.sdwan.src,
          },
        ]
      : [];
  pair('sdwan', sdwan(a), sdwan(b), out, c);
  pair(
    'sdwan-member',
    items(a.sdwan?.members, (m) => `${m.seq} ${m.interface}`),
    items(b.sdwan?.members, (m) => `${m.seq} ${m.interface}`),
    out,
    c,
  );
  pair(
    'sdwan-rule',
    items(a.sdwan?.rules, (r) => (r.name ? `${r.id} · ${r.name}` : String(r.id))),
    items(b.sdwan?.rules, (r) => (r.name ? `${r.id} · ${r.name}` : String(r.id))),
    out,
    c,
  );
  const acl = (x: LogicalContext) =>
    x.acls.map((l) => ({
      key: l.name,
      // Entries by number, or by position when the ACL has no numbers.
      value: {
        type: l.type,
        applied: l.bindings
          .map((bnd) => objectText(bnd as unknown as Record<string, unknown>))
          .join(', '),
        ...Object.fromEntries(
          l.entries.map((e, i) => [
            `entry ${e.seq ?? `#${i + 1}`}`,
            e.text.trim().replace(/^\d+\s+/, ''),
          ]),
        ),
      },
      src: l.src,
    }));
  pair('acl', acl(a), acl(b), out, c);
  pair(
    'object-group',
    items(a.objectGroups, (g) => g.name),
    items(b.objectGroups, (g) => g.name),
    out,
    c,
  );
}

const SECTION_ORDER: CompareSection[] = [
  'device',
  'context',
  'interface',
  'vlan',
  'zone',
  'policy',
  'address',
  'address-group',
  'service',
  'service-group',
  'vip',
  'ippool',
  'nat',
  'static-route',
  'policy-route',
  'bgp',
  'bgp-neighbor',
  'ospf',
  'ipsec',
  'sdwan',
  'sdwan-member',
  'sdwan-rule',
  'acl',
  'object-group',
  'managed-switch',
  'ssid',
  'access-point',
];

/** What changed from the first (older) to the second (newer) version of a device. */
export function compareModels(a: DeviceModel, b: DeviceModel): ModelComparison {
  const out: ModelChange[] = [];
  const device = (m: DeviceModel) => [
    {
      key: m.hostname ?? '',
      value: {
        hostname: m.hostname,
        model: m.model,
        version: m.version,
        stack: m.stack.map((s) => `${s.member} ${s.model ?? ''}`.trim()),
        management: m.management,
        location: m.location?.text,
        vtpMode: m.vtpMode,
      },
    },
  ];
  // The device is one: it changes, it is never added or removed.
  pair(
    'device',
    device(a),
    device(b).map((d) => ({ ...d, key: device(a)[0]!.key })),
    out,
  );
  pair(
    'interface',
    items(a.interfaces, (i) => i.name),
    items(b.interfaces, (i) => i.name),
    out,
  );
  pair(
    'vlan',
    items(
      a.vlans.filter((v) => !v.implicit),
      (v) => String(v.id),
    ),
    items(
      b.vlans.filter((v) => !v.implicit),
      (v) => String(v.id),
    ),
    out,
  );
  const ctxA = new Map(a.contexts.map((c) => [c.name, c]));
  const ctxB = new Map(b.contexts.map((c) => [c.name, c]));
  for (const [name, ca] of ctxA) {
    const cb = ctxB.get(name);
    if (cb) compareContexts(ca, cb, out);
    else out.push({ section: 'context', key: name, kind: 'removed', fields: [] });
  }
  for (const name of ctxB.keys()) {
    if (!ctxA.has(name)) out.push({ section: 'context', key: name, kind: 'added', fields: [] });
  }
  pair(
    'managed-switch',
    items(a.managedSwitches, (s) => s.name),
    items(b.managedSwitches, (s) => s.name),
    out,
  );
  pair(
    'ssid',
    items(a.wireless?.ssids, (s) => s.name),
    items(b.wireless?.ssids, (s) => s.name),
    out,
  );
  pair(
    'access-point',
    items(a.wireless?.accessPoints, (s) => s.name),
    items(b.wireless?.accessPoints, (s) => s.name),
    out,
  );
  const rank = (s: CompareSection) => SECTION_ORDER.indexOf(s);
  out.sort((x, y) => rank(x.section) - rank(y.section));
  return {
    changes: out,
    added: out.filter((c) => c.kind === 'added').length,
    removed: out.filter((c) => c.kind === 'removed').length,
    changed: out.filter((c) => c.kind === 'changed').length,
  };
}
