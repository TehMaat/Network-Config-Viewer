// The cleanup report of a device (#20, part 2): rules that no flow reaches (shadowed) or that
// can go without changing anything (redundant), rules partly covered by earlier ones with
// another action, objects that nothing uses, duplicated objects, empty groups. It serves
// above all before a migration. A rule that holds something that cannot be known offline
// (FQDN, Internet Service, users, schedules) is never said to cover another one.

import type { Severity } from '../correlate/types';
import { tokenize } from '../drivers/fortios';
import { builtinServices } from '../drivers/fortios-builtins';
import {
  isFirewall,
  type Acl,
  type AclEntry,
  type DeviceModel,
  type FirewallPolicy,
  type LogicalContext,
  type ModelWarning,
  type ModelWarningCode,
  type ObjectGroup,
  type Src,
} from '../model/types';
import { serviceText } from '../query/policies';
import { detectWrapWidth, logicalEnd, logicalLine } from '../syntax/wrap';
import {
  aclAddresses,
  aclServices,
  addressCovers,
  addressMayOverlap,
  addressOverlaps,
  addressUnion,
  ALL_IPS,
  ALL_PORTS,
  ANY_SERVICE,
  EMPTY_ADDRESSES,
  EMPTY_SERVICES,
  fortiosAddresses,
  fortiosInterfaces,
  fortiosServiceSet,
  interfaceCovers,
  interfaceOverlaps,
  interfaceUnion,
  serviceCovers,
  serviceMayOverlap,
  serviceOverlaps,
  serviceUnion,
  type AddressSet,
  type InterfaceSet,
  type ServiceSet,
} from './sets';

export type CleanupCode =
  | 'policy-shadowed'
  | 'policy-redundant'
  | 'policy-partly-covered'
  | 'policy-unknown-object'
  | 'policy-disabled'
  | 'policy-no-log'
  | 'policy-any-any'
  | 'policy-all-management'
  | 'acl-entry-shadowed'
  | 'acl-entry-partly-covered'
  | 'acl-unused'
  | 'object-unused'
  | 'object-duplicate'
  | 'group-empty'
  | 'group-missing-member'
  // From the hit counters of the shows (#44).
  | 'policy-no-traffic'
  | 'policy-shadowed-traffic'
  | 'acl-entry-no-traffic'
  | 'acl-entry-shadowed-traffic'
  | 'acl-no-counters';

export type CleanupKind =
  | 'policy'
  | 'acl'
  | 'acl-entry'
  | 'address'
  | 'address-group'
  | 'service'
  | 'service-group'
  | 'vip'
  | 'ippool'
  | 'object-group';

/** A rule or an object of the configuration, with the lines it comes from. */
export interface CleanupRef {
  kind: CleanupKind;
  name: string;
  /** Policy ID, or number of an ACL entry. */
  id?: string;
  /** The number of a policy as its device writes it, when it is not the ID (#49): "6.1". */
  label?: string;
  /** The ACL of an entry. */
  acl?: string;
  /** The text of an ACL entry, or the value of an object. */
  text?: string;
  src: Src;
}

export interface CleanupFinding {
  code: CleanupCode;
  severity: Severity;
  /** VDOM of a FortiGate. */
  context?: string;
  subject: CleanupRef;
  /** The rules that cover the subject, the duplicates, the group of a missing member... */
  related: CleanupRef[];
  /** Names the finding is about: missing members, unknown objects. */
  names?: string[];
  /** Shadowed: the rules that cover it have the same action. */
  sameAction?: boolean;
  /** What the hit counters of the shows say about the rule (#44). */
  hits?: FindingHits;
}

export interface FindingHits {
  /** Hits of the policy, matches of the entry. */
  count: number;
  lastHit?: string;
  /** Days since the last hit. */
  idle?: number;
  /** Days the counters cover: since the oldest first hit (FortiOS), the uptime (Cisco). */
  period?: number;
  /** The counters cover less than the days that make a rule "without traffic". */
  weak?: boolean;
}

export interface CleanupReport {
  findings: CleanupFinding[];
  /**
   * Rules not judged as covered or covering because they hold something that cannot be known
   * offline: the report says how many, so that "no finding" is never read as "all clean".
   */
  notJudged: number;
}

// ---- Rules as sets -------------------------------------------------------------------

interface Shape {
  srcintf: InterfaceSet;
  dstintf: InterfaceSet;
  src: AddressSet;
  dst: AddressSet;
  service: ServiceSet;
  /** Users and groups: empty means everybody. */
  users: string[];
  /** "always", or the name of a schedule. */
  schedule: string;
  /** Conditions that make the rule match only sometimes (options of ACL entries...). */
  partial: boolean;
  /** The states of the connection the rule matches (EdgeOS, #63): missing means all of them. */
  state?: readonly string[];
}

/**
 * The flows a rule can match, as the lookup knows them: new connections and their answers. A
 * rule only for "invalid" packets matches neither: it never covers nor is covered.
 */
const statesOf = (s: Shape): readonly string[] =>
  s.state
    ? [
        ...(s.state.includes('new') ? ['new'] : []),
        ...(s.state.includes('established') || s.state.includes('related') ? ['established'] : []),
      ]
    : ['new', 'established'];
const stateCovers = (a: Shape, b: Shape) =>
  statesOf(b).length > 0 && statesOf(b).every((x) => statesOf(a).includes(x));
const stateOverlaps = (a: Shape, b: Shape) => statesOf(b).some((x) => statesOf(a).includes(x));
/** A rule only for the answers of open connections (EdgeOS "state established"). */
const answersOnly = (s: Shape) => s.state !== undefined && !s.state.includes('new');

const usersCover = (a: string[], b: string[]) =>
  a.length === 0 || (b.length > 0 && b.every((u) => a.includes(u)));

/** Whether every flow of b also matches a. */
function shapeCovers(a: Shape, b: Shape): boolean {
  return (
    !a.partial &&
    (a.schedule === 'always' || a.schedule === b.schedule) &&
    usersCover(a.users, b.users) &&
    stateCovers(a, b) &&
    interfaceCovers(a.srcintf, b.srcintf) &&
    interfaceCovers(a.dstintf, b.dstintf) &&
    addressCovers(a.src, b.src) &&
    addressCovers(a.dst, b.dst) &&
    serviceCovers(a.service, b.service)
  );
}

/** Whether some flow surely matches both. */
function shapeOverlaps(a: Shape, b: Shape): boolean {
  return (
    !a.partial &&
    !b.partial &&
    a.schedule === 'always' &&
    b.schedule === 'always' &&
    a.users.length === 0 &&
    b.users.length === 0 &&
    stateOverlaps(a, b) &&
    interfaceOverlaps(a.srcintf, b.srcintf) &&
    interfaceOverlaps(a.dstintf, b.dstintf) &&
    addressOverlaps(a.src, b.src) &&
    addressOverlaps(a.dst, b.dst) &&
    serviceOverlaps(a.service, b.service)
  );
}

/** Whether some flow could match both, if what cannot be known allowed it. */
function shapeMayOverlap(a: Shape, b: Shape): boolean {
  return (
    stateOverlaps(a, b) &&
    interfaceOverlaps(a.srcintf, b.srcintf) &&
    interfaceOverlaps(a.dstintf, b.dstintf) &&
    addressMayOverlap(a.src, b.src) &&
    addressMayOverlap(a.dst, b.dst) &&
    serviceMayOverlap(a.service, b.service)
  );
}

/** Whether a shape holds something that cannot be known offline. */
const uncertain = (s: Shape) =>
  s.partial ||
  s.schedule !== 'always' ||
  s.users.length > 0 ||
  s.src.opaque ||
  s.dst.opaque ||
  s.service.opaque ||
  s.src.unknown.length > 0 ||
  s.dst.unknown.length > 0 ||
  s.service.unknown.length > 0;

type Dimension = 'srcintf' | 'dstintf' | 'src' | 'dst' | 'service';
const DIMENSIONS: Dimension[] = ['src', 'dst', 'service', 'srcintf', 'dstintf'];

function coversExcept(a: Shape, b: Shape, d: Dimension): boolean {
  return shapeCovers({ ...a, [d]: b[d] } as Shape, b) && dimensionOverlaps(a, b, d);
}

function dimensionOverlaps(a: Shape, b: Shape, d: Dimension): boolean {
  switch (d) {
    case 'srcintf':
    case 'dstintf':
      return interfaceOverlaps(a[d], b[d]);
    case 'src':
    case 'dst':
      return addressOverlaps(a[d], b[d]);
    case 'service':
      return serviceOverlaps(a.service, b.service);
  }
}

function dimensionUnionCovers(list: Shape[], b: Shape, d: Dimension): boolean {
  switch (d) {
    case 'srcintf':
    case 'dstintf': {
      const u = list.reduce<InterfaceSet>((acc, s) => interfaceUnion(acc, s[d]), new Set());
      return interfaceCovers(u, b[d]);
    }
    case 'src':
    case 'dst':
      return addressCovers(
        list.reduce((acc, s) => addressUnion(acc, s[d]), EMPTY_ADDRESSES),
        b[d],
      );
    case 'service':
      return serviceCovers(
        list.reduce((acc, s) => serviceUnion(acc, s.service), EMPTY_SERVICES),
        b.service,
      );
  }
}

interface Rule<T> {
  item: T;
  shape: Shape;
  action: string;
  enabled: boolean;
}

/**
 * The earlier rules that, alone or together, cover a rule: one rule that holds it, or rules
 * that hold it in every condition but one and, together, also in that one.
 */
function coverers<T>(rule: Rule<T>, earlier: Rule<T>[]): Rule<T>[] | null {
  const one = earlier.find((e) => shapeCovers(e.shape, rule.shape));
  if (one) return [one];
  for (const d of DIMENSIONS) {
    const parts = earlier.filter((e) => coversExcept(e.shape, rule.shape, d));
    if (
      parts.length > 1 &&
      dimensionUnionCovers(
        parts.map((p) => p.shape),
        rule.shape,
        d,
      )
    )
      return parts;
  }
  return null;
}

// ---- FortiGate -----------------------------------------------------------------------

const normalAction = (action: string) => (action === 'deny' ? 'deny' : 'accept');

function policyShape(policy: FirewallPolicy, ctx: LogicalContext, model: DeviceModel): Shape {
  let service = EMPTY_SERVICES;
  for (const name of policy.service) {
    const s = ctx.services.find((x) => x.name === name);
    const g = ctx.serviceGroups.find((x) => x.name === name);
    service = serviceUnion(
      service,
      s
        ? fortiosServiceSet(s)
        : g
          ? servicesOfGroup(name, ctx, new Set())
          : { ...EMPTY_SERVICES, unknown: [name] },
    );
  }
  if (policy.serviceNegate) service = { ...EMPTY_SERVICES, opaque: true };
  if (policy.service.length === 0) service = { ...EMPTY_SERVICES, opaque: true };
  const dst =
    policy.internetService.length > 0
      ? { ...EMPTY_ADDRESSES, unknown: policy.internetService.map((n) => `isdb:${n}`) }
      : fortiosAddresses(policy.dstaddr, policy.dstaddrNegate, ctx, model);
  return {
    srcintf: fortiosInterfaces(policy.srcintf, ctx),
    dstintf: fortiosInterfaces(policy.dstintf, ctx),
    src:
      policy.srcaddr.length === 0
        ? { ...EMPTY_ADDRESSES, opaque: true }
        : fortiosAddresses(policy.srcaddr, policy.srcaddrNegate, ctx, model),
    dst,
    service,
    users: [...policy.users, ...policy.groups],
    schedule: policy.schedule ?? 'always',
    // A rule only for the flows a NAT rule translated (EdgeOS port forward), or only in some places.
    partial: policy.natRule !== undefined || policy.appliedTo !== undefined,
    ...(policy.state ? { state: policy.state } : {}),
  };
}

function servicesOfGroup(name: string, ctx: LogicalContext, seen: Set<string>): ServiceSet {
  if (seen.has(name)) return EMPTY_SERVICES;
  seen.add(name);
  const group = ctx.serviceGroups.find((g) => g.name === name);
  if (!group) return EMPTY_SERVICES;
  let set = EMPTY_SERVICES;
  for (const m of group.members) {
    const s = ctx.services.find((x) => x.name === m);
    set = serviceUnion(
      set,
      s
        ? fortiosServiceSet(s)
        : ctx.serviceGroups.some((g) => g.name === m)
          ? servicesOfGroup(m, ctx, seen)
          : { ...EMPTY_SERVICES, unknown: [m] },
    );
  }
  return set;
}

const policyRef = (p: FirewallPolicy): CleanupRef => ({
  kind: 'policy',
  name: p.name ?? '',
  id: String(p.id),
  ...(p.label ? { label: p.label } : {}),
  src: p.src,
});

/** Same effect on the traffic: action, NAT, profiles, log. */
function sameEffect(a: FirewallPolicy, b: FirewallPolicy): boolean {
  return (
    normalAction(a.action) === normalAction(b.action) &&
    a.nat === b.nat &&
    a.ippool === b.ippool &&
    a.poolname.join() === b.poolname.join() &&
    a.logtraffic === b.logtraffic &&
    JSON.stringify(a.profiles) === JSON.stringify(b.profiles)
  );
}

function policyFindings(ctx: LogicalContext, model: DeviceModel, out: CleanupFinding[]): number {
  // The rules of the way in, those of the way out (ASA) and those for the device itself
  // (EdgeOS) never shadow each other.
  const inbound = ctx.policies.filter((p) => p.stage !== 'out' && p.stage !== 'local');
  const outbound = ctx.policies.filter((p) => p.stage === 'out');
  const local = ctx.policies.filter((p) => p.stage === 'local');
  let notJudged = 0;
  if (ctx.layers && ctx.layers.length > 0) {
    // Check Point: every layer is a rulebase of its own; rules of different layers never
    // shadow each other.
    for (const layer of ctx.layers)
      notJudged += stageFindings(
        inbound.filter((p) => p.ruleset === layer.name),
        ctx,
        model,
        out,
      );
  } else notJudged += stageFindings(inbound, ctx, model, out);
  if (outbound.length > 0) notJudged += stageFindings(outbound, ctx, model, out);
  if (local.length > 0) notJudged += stageFindings(local, ctx, model, out);
  // Names a policy uses that the VDOM does not define.
  for (const p of ctx.policies) {
    const known = (n: string) =>
      ctx.addresses.some((a) => a.name === n) ||
      ctx.addressGroups.some((g) => g.name === n) ||
      ctx.vips.some((v) => v.name === n);
    const knownService = (n: string) =>
      ctx.services.some((s) => s.name === n) || ctx.serviceGroups.some((g) => g.name === n);
    const missing = [
      ...[...p.srcaddr, ...p.dstaddr].filter((n) => !known(n)),
      ...p.service.filter((n) => !knownService(n)),
      ...p.poolname.filter((n) => !ctx.ippools.some((x) => x.name === n)),
    ];
    if (missing.length > 0) {
      out.push({
        code: 'policy-unknown-object',
        severity: 'warning',
        context: ctx.name,
        subject: policyRef(p),
        related: [],
        names: [...new Set(missing)],
      });
    }
  }
  return notJudged;
}

function stageFindings(
  policies: FirewallPolicy[],
  ctx: LogicalContext,
  model: DeviceModel,
  out: CleanupFinding[],
): number {
  const rules: Rule<FirewallPolicy>[] = [...policies]
    .sort((a, b) => a.order - b.order)
    .map((p) => ({
      item: p,
      shape: policyShape(p, ctx, model),
      action: normalAction(p.action),
      enabled: p.enabled,
    }));
  const active = rules.filter((r) => r.enabled);
  let notJudged = 0;
  active.forEach((rule, index) => {
    if (uncertain(rule.shape)) notJudged++;
    const earlier = active.slice(0, index);
    const covering = coverers(rule, earlier);
    if (covering) {
      const same = covering.every((c) => c.action === rule.action);
      out.push({
        code: 'policy-shadowed',
        severity: same ? 'warning' : 'error',
        context: ctx.name,
        subject: policyRef(rule.item),
        related: covering.map((c) => policyRef(c.item)),
        sameAction: same,
      });
      return;
    }
    // A later rule with the same effect covers it, and nothing in between could change the
    // answer: the rule can go.
    const later = active.slice(index + 1);
    for (let j = 0; j < later.length; j++) {
      const r = later[j]!;
      if (!sameEffect(r.item, rule.item) || !shapeCovers(r.shape, rule.shape)) continue;
      const between = later.slice(0, j);
      if (between.some((m) => m.action !== rule.action && shapeMayOverlap(m.shape, rule.shape)))
        continue;
      out.push({
        code: 'policy-redundant',
        severity: 'warning',
        context: ctx.name,
        subject: policyRef(rule.item),
        related: [policyRef(r.item)],
      });
      return;
    }
    const partly = earlier.filter(
      // An earlier, narrower rule with another action is an exception on purpose: only the
      // rules that cross each other are worth a look.
      (e) =>
        e.action !== rule.action &&
        !answersOnly(e.shape) &&
        shapeOverlaps(e.shape, rule.shape) &&
        !shapeCovers(rule.shape, e.shape),
    );
    if (partly.length > 0) {
      out.push({
        code: 'policy-partly-covered',
        severity: 'info',
        context: ctx.name,
        subject: policyRef(rule.item),
        related: partly.slice(0, 5).map((p) => policyRef(p.item)),
      });
    }
  });
  return notJudged;
}

const WARNING_SEVERITY: Record<ModelWarningCode, Severity | null> = {
  'policy-disabled': 'info',
  'policy-no-log': 'warning',
  'policy-any-any': 'warning',
  'policy-all-management': 'warning',
  'vtp-vlans-not-in-config': null,
  'unverified-defaults': null,
  'junos-braces': null,
  'fmg-template-variable': null,
  'fmg-device-value': null,
};

/** The policy a warning is about: by its ID, or by the first line of its definition. */
export const isAbout = (w: ModelWarning, p: FirewallPolicy): boolean =>
  w.policy !== undefined ? w.policy === p.id : p.src[0]?.[0] === w.line;

/** The warnings of the policies the driver already gives, in the report. */
function warningFindings(model: DeviceModel, out: CleanupFinding[]) {
  for (const w of model.warnings) {
    const severity = WARNING_SEVERITY[w.code];
    if (!severity || w.line === undefined) continue;
    const ctx = model.contexts.find((c) => c.name === w.context) ?? model.contexts[0]!;
    const policy = ctx.policies.find((p) => isAbout(w, p));
    if (!policy) continue;
    out.push({
      code: w.code as CleanupCode,
      severity,
      context: ctx.name,
      subject: policyRef(policy),
      related: [],
    });
  }
}

/** Objects FortiOS creates by itself: never reported as unused. */
const FORTIOS_DEFAULTS = new Set([
  'all',
  'none',
  'FABRIC_DEVICE',
  'FIREWALL_AUTH_PORTAL_ADDRESS',
  'SSLVPN_TUNNEL_ADDR1',
  'login.microsoftonline.com',
  'login.microsoft.com',
  'login.windows.net',
  'gmail.com',
  'wildcard.google.com',
  'wildcard.dropbox.com',
  'EMS_ALL_UNKNOWN_CLIENTS',
  'EMS_ALL_UNMANAGEABLE_CLIENTS',
  'FCTEMS_ALL_FORTICLOUD_SERVERS',
  'RFC1918-10',
  'RFC1918-172',
  'RFC1918-192',
  'RFC1918',
  'G Suite',
  'Microsoft Office 365',
  'Email Access',
  'Web Access',
  'Windows AD',
  'Exchange Server',
  ...builtinServices().map((s) => s.name),
  ...[
    'AFS3',
    'AOL',
    'CVSPSERVER',
    'DCE-RPC',
    'DHCP6',
    'FINGER',
    'FTP_GET',
    'FTP_PUT',
    'GOPHER',
    'H323',
    'INFO_ADDRESS',
    'INFO_REQUEST',
    'Internet-Locator-Service',
    'IRC',
    'L2TP',
    'MGCP',
    'MMS',
    'NetMeeting',
    'NFS',
    'NNTP',
    'NONE',
    'ONC-RPC',
    'OSPF',
    'PC-Anywhere',
    'PING6',
    'PPTP',
    'QUAKE',
    'RADIUS-OLD',
    'RAUDIO',
    'REXEC',
    'RIP',
    'RLOGIN',
    'RSH',
    'RTSP',
    'SCCP',
    'SIP-MSNmessenger',
    'SOCKS',
    'SQUID',
    'TALK',
    'TFTP',
    'TIMESTAMP',
    'UUCP',
    'VDOLIVE',
    'WAIS',
    'WINFRAME',
    'WINS',
    'X-WINDOWS',
    'webproxy',
  ],
]);

/**
 * Where each name appears in "set" lines: the lines of the uses, outside the definitions. In a
 * file copied from a terminal, a "set" line goes on in the lines that continue it (#50).
 */
function setLineUses(lines: readonly string[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  const width = detectWrapWidth(lines);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!/^\s*set\s/.test(line)) continue;
    const last = logicalEnd(lines, i, width);
    const tokens = tokenize(last > i ? logicalLine(lines, i + 1, width).text : line);
    for (const t of tokens.slice(2)) {
      const list = out.get(t.value);
      if (list) list.push(i + 1);
      else out.set(t.value, [i + 1]);
    }
    i = last;
  }
  return out;
}

const inside = (line: number, src: Src) => src.some(([a, b]) => line >= a && line <= b);

function fortiosObjects(
  ctx: LogicalContext,
  uses: Map<string, number[]> | null,
  out: CleanupFinding[],
  fortios = true,
) {
  const defaults = fortios ? FORTIOS_DEFAULTS : new Set<string>();
  const add = (
    code: CleanupCode,
    severity: Severity,
    subject: CleanupRef,
    rest: Partial<CleanupFinding> = {},
  ) => out.push({ code, severity, context: ctx.name, subject, related: [], ...rest });
  const objects: CleanupRef[] = [
    ...ctx.addresses
      .filter((a) => !a.builtin)
      .map((a) => ({ kind: 'address' as const, name: a.name, src: a.src })),
    ...ctx.addressGroups
      .filter((g) => !g.builtin)
      .map((g) => ({ kind: 'address-group' as const, name: g.name, src: g.src })),
    ...ctx.services
      .filter((s) => !s.builtin)
      .map((s) => ({ kind: 'service' as const, name: s.name, src: s.src })),
    ...ctx.serviceGroups.map((g) => ({ kind: 'service-group' as const, name: g.name, src: g.src })),
    ...ctx.vips.map((v) => ({ kind: 'vip' as const, name: v.name, src: v.src })),
    ...ctx.ippools.map((p) => ({ kind: 'ippool' as const, name: p.name, src: p.src })),
  ];
  // Without the lines, the uses the model knows: policies, groups, zones, SD-WAN rules.
  const modelUses = new Set<string>();
  if (!uses) {
    for (const p of ctx.policies) {
      for (const n of [...p.srcaddr, ...p.dstaddr, ...p.service, ...p.poolname]) modelUses.add(n);
      // A rule written as a line also names what the model folds into inline objects.
      for (const word of p.text?.split(/\s+/) ?? []) modelUses.add(word);
    }
    for (const g of ctx.addressGroups)
      for (const m of [...g.members, ...g.exclude]) modelUses.add(m);
    for (const g of ctx.serviceGroups) for (const m of g.members) modelUses.add(m);
    for (const r of ctx.sdwan?.rules ?? [])
      for (const m of [...r.srcaddr, ...r.dstaddr]) modelUses.add(m);
    for (const r of ctx.routing.policyRoutes)
      for (const m of [...r.srcaddr, ...r.dstaddr]) modelUses.add(m);
    // NAT rules, and the access lists that are not rules (crypto maps, route-maps).
    for (const r of ctx.natRules ?? []) {
      for (const side of [
        r.originalSource,
        r.translatedSource,
        r.originalDestination,
        r.translatedDestination,
      ])
        for (const m of side?.names ?? []) modelUses.add(m);
      for (const m of [r.originalService, r.translatedService]) if (m) modelUses.add(m);
    }
    for (const acl of ctx.acls)
      for (const e of acl.entries) for (const word of e.text.split(/\s+/)) modelUses.add(word);
  }
  for (const o of objects) {
    if (o.src.length === 0 || defaults.has(o.name)) continue;
    const used = uses
      ? (uses.get(o.name) ?? []).some((line) => !inside(line, o.src))
      : modelUses.has(o.name);
    if (!used) add('object-unused', 'info', o);
  }

  // Duplicates: the same value under different names.
  const byValue = new Map<string, CleanupRef[]>();
  const value = (key: string, ref: CleanupRef) => {
    const list = byValue.get(key);
    if (list) list.push(ref);
    else byValue.set(key, [ref]);
  };
  for (const a of ctx.addresses) {
    if (a.inline) continue;
    const key = a.subnet
      ? `s:${a.subnet.ip}/${a.subnet.prefix}`
      : a.range
        ? `r:${a.range.start}-${a.range.end}`
        : a.fqdn
          ? `f:${a.fqdn.toLowerCase()}`
          : a.country
            ? `g:${a.country}`
            : null;
    if (key)
      value(`address|${key}`, { kind: 'address', name: a.name, text: key.slice(2), src: a.src });
  }
  for (const s of ctx.services) {
    if (s.inline) continue;
    const text = serviceText(s).join(' ');
    if (text) value(`service|${text}`, { kind: 'service', name: s.name, text, src: s.src });
  }
  for (const g of ctx.addressGroups) {
    if (g.members.length === 0) continue;
    const text =
      [...g.members].sort().join(', ') +
      (g.exclude.length ? ` - ${[...g.exclude].sort().join(', ')}` : '');
    value(`address-group|${text}`, { kind: 'address-group', name: g.name, text, src: g.src });
  }
  for (const g of ctx.serviceGroups) {
    if (g.members.length === 0) continue;
    const text = [...g.members].sort().join(', ');
    value(`service-group|${text}`, { kind: 'service-group', name: g.name, text, src: g.src });
  }
  for (const refs of byValue.values()) {
    if (refs.length < 2) continue;
    const own = refs.filter((r) => r.src.length > 0 && !defaults.has(r.name));
    if (own.length === 0) continue;
    const [first, ...rest] = own;
    add('object-duplicate', 'info', first!, {
      related: [...rest, ...refs.filter((r) => !own.includes(r))],
    });
  }

  // Groups without members, or with members that do not exist.
  const addressExists = (n: string) =>
    ctx.addresses.some((a) => a.name === n) ||
    ctx.addressGroups.some((g) => g.name === n) ||
    ctx.vips.some((v) => v.name === n);
  for (const g of ctx.addressGroups) {
    const ref: CleanupRef = { kind: 'address-group', name: g.name, src: g.src };
    const missing = [...g.members, ...g.exclude].filter((m) => !addressExists(m));
    if (g.members.length === 0 || g.members.every((m) => !addressExists(m)))
      add('group-empty', 'warning', ref, missing.length ? { names: missing } : {});
    else if (missing.length > 0) add('group-missing-member', 'warning', ref, { names: missing });
  }
  const serviceExists = (n: string) =>
    ctx.services.some((s) => s.name === n) || ctx.serviceGroups.some((g) => g.name === n);
  for (const g of ctx.serviceGroups) {
    const ref: CleanupRef = { kind: 'service-group', name: g.name, src: g.src };
    const missing = g.members.filter((m) => !serviceExists(m));
    if (g.members.length === 0 || missing.length === g.members.length)
      add('group-empty', 'warning', ref, missing.length ? { names: missing } : {});
    else if (missing.length > 0) add('group-missing-member', 'warning', ref, { names: missing });
  }
}

// ---- Switches ------------------------------------------------------------------------

/** Options that do not change which packets an entry matches. */
const HARMLESS = new Set(['log', 'log-input', 'disable-port', 'shutdown']);

const MANAGEMENT_SERVICES: Record<string, [number, number]> = {
  telnet: [6, 23],
  ssh: [6, 22],
  http: [6, 80],
  https: [6, 443],
  snmp: [17, 161],
};

function entryShape(entry: AclEntry, acl: Acl, groups: readonly ObjectGroup[]): Shape {
  const base = {
    srcintf: null,
    dstintf: null,
    users: [],
    schedule: 'always',
  };
  const src = aclAddresses(entry.source, groups);
  if (acl.type === 'management') {
    const services = entry.services ?? [];
    let service: ServiceSet = ANY_SERVICE;
    if (services.length > 0 && !services.includes('all')) {
      service = EMPTY_SERVICES;
      for (const s of services) {
        const known = MANAGEMENT_SERVICES[s.toLowerCase()];
        service = serviceUnion(
          service,
          known
            ? {
                ...EMPTY_SERVICES,
                tuples: [{ protocol: known[0], src: ALL_PORTS, dst: [[known[1], known[1]]] }],
              }
            : { ...EMPTY_SERVICES, unknown: [s] },
        );
      }
    }
    return { ...base, src, dst: { ...EMPTY_ADDRESSES, ranges: ALL_IPS }, service, partial: false };
  }
  if (acl.type === 'standard') {
    return {
      ...base,
      src,
      dst: { ...EMPTY_ADDRESSES, ranges: ALL_IPS },
      service: ANY_SERVICE,
      partial: false,
    };
  }
  let service = aclServices(entry.protocol, entry.sourcePort, entry.destinationPort, groups);
  const options = entry.options.filter((o) => !HARMLESS.has(o));
  // An ICMP type after the addresses: "permit icmp any any echo" matches only that type.
  if (entry.protocol?.toLowerCase() === 'icmp' && options.length > 0) {
    service = { ...EMPTY_SERVICES, unknown: [`icmp ${options.join(' ')}`] };
    options.length = 0;
  }
  return {
    ...base,
    src,
    dst: aclAddresses(entry.destination, groups),
    service,
    partial: options.length > 0,
  };
}

const entryRef = (entry: AclEntry, acl: Acl): CleanupRef => ({
  kind: 'acl-entry',
  name: acl.name,
  acl: acl.name,
  ...(entry.seq !== undefined ? { id: String(entry.seq) } : {}),
  text: entry.text.trim(),
  src: entry.src,
});

function aclFindings(acl: Acl, groups: readonly ObjectGroup[], out: CleanupFinding[]): number {
  if (acl.type === 'mac' || acl.type === 'ipv6') return 0;
  const rules: Rule<AclEntry>[] = acl.entries
    .filter((e) => e.action !== 'remark')
    .map((e) => ({ item: e, shape: entryShape(e, acl, groups), action: e.action, enabled: true }));
  let notJudged = 0;
  rules.forEach((rule, index) => {
    if (uncertain(rule.shape)) notJudged++;
    const earlier = rules.slice(0, index);
    const covering = coverers(rule, earlier);
    if (covering) {
      const same = covering.every((c) => c.action === rule.action);
      out.push({
        code: 'acl-entry-shadowed',
        severity: same ? 'warning' : 'error',
        subject: entryRef(rule.item, acl),
        related: covering.map((c) => entryRef(c.item, acl)),
        sameAction: same,
      });
      return;
    }
    const partly = earlier.filter(
      // An earlier, narrower rule with another action is an exception on purpose: only the
      // rules that cross each other are worth a look.
      (e) =>
        e.action !== rule.action &&
        !answersOnly(e.shape) &&
        shapeOverlaps(e.shape, rule.shape) &&
        !shapeCovers(rule.shape, e.shape),
    );
    if (partly.length > 0) {
      out.push({
        code: 'acl-entry-partly-covered',
        severity: 'info',
        subject: entryRef(rule.item, acl),
        related: partly.slice(0, 5).map((p) => entryRef(p.item, acl)),
      });
    }
  });
  return notJudged;
}

/** Whether a name appears as a word in a line outside its own definition. */
function usedInText(name: string, src: Src, lines: readonly string[]): boolean {
  const word = new RegExp(`(^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`);
  return lines.some((line, i) => !inside(i + 1, src) && word.test(line));
}

function ciscoObjects(ctx: LogicalContext, lines: readonly string[] | null, out: CleanupFinding[]) {
  for (const acl of ctx.acls) {
    if (acl.bindings.length > 0) continue;
    if (lines && usedInText(acl.name, acl.src, lines)) continue;
    out.push({
      code: 'acl-unused',
      severity: 'warning',
      subject: { kind: 'acl', name: acl.name, src: acl.src },
      related: [],
    });
  }
  for (const g of ctx.objectGroups) {
    const ref: CleanupRef = { kind: 'object-group', name: g.name, src: g.src };
    const used = lines
      ? usedInText(g.name, g.src, lines)
      : ctx.acls.some((a) =>
          a.entries.some(
            (e) =>
              (e.source?.kind === 'object-group' && e.source.name === g.name) ||
              (e.destination?.kind === 'object-group' && e.destination.name === g.name) ||
              e.protocol === `object-group:${g.name}`,
          ),
        ) ||
        ctx.objectGroups.some((o) =>
          o.entries.some((e) => e.kind === 'group' && e.name === g.name),
        );
    if (!used) out.push({ code: 'object-unused', severity: 'info', subject: ref, related: [] });
    const missing = g.entries
      .filter((e) => e.kind === 'group' && !ctx.objectGroups.some((o) => o.name === e.name))
      .map((e) => (e as { name: string }).name);
    if (g.entries.length === 0 || (missing.length > 0 && missing.length === g.entries.length))
      out.push({
        code: 'group-empty',
        severity: 'warning',
        subject: ref,
        related: [],
        ...(missing.length ? { names: missing } : {}),
      });
    else if (missing.length > 0)
      out.push({
        code: 'group-missing-member',
        severity: 'warning',
        subject: ref,
        related: [],
        names: missing,
      });
  }
  // Network object groups with the same addresses.
  const byValue = new Map<string, CleanupRef[]>();
  for (const g of ctx.objectGroups) {
    if (g.type !== 'network' || g.entries.length === 0) continue;
    const set = aclAddresses({ kind: 'object-group', name: g.name }, ctx.objectGroups);
    if (set.unknown.length > 0) continue;
    const key = set.ranges.map(([a, b]) => `${a}-${b}`).join(',');
    const ref: CleanupRef = { kind: 'object-group', name: g.name, src: g.src };
    byValue.set(key, [...(byValue.get(key) ?? []), ref]);
  }
  for (const refs of byValue.values()) {
    if (refs.length < 2) continue;
    const [first, ...rest] = refs;
    out.push({ code: 'object-duplicate', severity: 'info', subject: first!, related: rest });
  }
}

// ---- The report ----------------------------------------------------------------------

const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

/** The cleanup report of a device; with the lines of the config, uses are found in all of it. */
export function cleanupReport(model: DeviceModel, lines?: readonly string[]): CleanupReport {
  const findings: CleanupFinding[] = [];
  let notJudged = 0;
  if (model.manager) {
    // Every package has the same objects: they are judged once, with the uses of all of them.
    const perPackage = model.contexts.map((ctx) => {
      const own: CleanupFinding[] = [];
      notJudged += policyFindings(ctx, model, findings);
      fortiosObjects(ctx, null, own);
      return own;
    });
    const key = (f: CleanupFinding) => `${f.code}|${f.subject.kind}|${f.subject.name}`;
    const [first, ...others] = perPackage;
    for (const { context: _, ...f } of first ?? []) {
      if (others.every((o) => o.some((x) => key(x) === key(f)))) findings.push(f);
    }
    warningFindings(model, findings);
  } else if (isFirewall(model)) {
    // FortiOS: the uses are in the "set" lines; the others: the uses the model knows.
    const fortios = model.os === 'fortios';
    const uses = lines && fortios ? setLineUses(lines) : null;
    for (const ctx of model.contexts) {
      notJudged += policyFindings(ctx, model, findings);
      fortiosObjects(ctx, uses, findings, fortios);
    }
    warningFindings(model, findings);
  } else {
    for (const ctx of model.contexts) {
      for (const acl of ctx.acls) notJudged += aclFindings(acl, ctx.objectGroups, findings);
      ciscoObjects(ctx, lines ?? null, findings);
    }
  }
  return { findings: sortFindings(findings), notJudged };
}

/** Errors first, then warnings, then the rest; in the order of the configuration. */
export function sortFindings(findings: CleanupFinding[]): CleanupFinding[] {
  const firstLine = (f: CleanupFinding) => f.subject.src[0]?.[0] ?? Infinity;
  return findings.sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || firstLine(a) - firstLine(b),
  );
}

/** The findings about the policies of a VDOM, by policy ID: for the marks in the views. */
export function findingsByPolicy(
  report: CleanupReport | null | undefined,
  context: string,
): Map<string, CleanupFinding[]> {
  const out = new Map<string, CleanupFinding[]>();
  for (const f of report?.findings ?? []) {
    if (f.subject.kind !== 'policy' || f.context !== context || !f.subject.id) continue;
    out.set(f.subject.id, [...(out.get(f.subject.id) ?? []), f]);
  }
  return out;
}
