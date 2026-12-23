// Hit counters of the rules (#44): how much traffic every FortiOS policy and every entry of a
// Cisco access list has seen, read from the shows. They complete the cleanup report: a rule
// that sees no traffic for a long time is the first to remove, and a shadowed rule that does
// see traffic says that something does not add up.

import type { Severity } from '../correlate/types';
import type { Acl, AclEntry, DeviceModel, FirewallPolicy } from '../model/types';
import type { AclHits, DeviceState, PolicyHits } from '../show/types';
import { sortFindings, type CleanupFinding, type CleanupReport } from './cleanup';

/** Days without traffic after which a rule is "without traffic". */
export const NO_TRAFFIC_DAYS = 90;

/** At most so many policy IDs in one command: the CLI of FortiOS has a limit on the line. */
const IDS_PER_COMMAND = 50;

/** "2026-12-18 14:17:37" as a time in milliseconds (the device clock, as UTC). */
function time(text: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(text);
  if (!m) return undefined;
  return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!);
}

/** Whole days from one date to the other; undefined when one of them is not a date. */
export function daysBetween(from: string, to: string): number | undefined {
  const a = time(from);
  const b = time(to);
  if (a === undefined || b === undefined) return undefined;
  return Math.floor((b - a) / 86_400_000);
}

/**
 * The uptime of a device in days: "34 weeks, 6 days, 54 minutes" (Cisco), "138 days, 5
 * hours, 51 minutes" (FortiOS), "1 year, 2 weeks, 3 days".
 */
export function uptimeDays(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const unit = (re: RegExp) => Number(re.exec(text)?.[1] ?? 0);
  const years = unit(/(\d+)\s+years?/);
  const weeks = unit(/(\d+)\s+weeks?/);
  const days = unit(/(\d+)\s+days?/);
  if (!/\d+\s+(?:years?|weeks?|days?|hours?|minutes?)/.test(text)) return undefined;
  return years * 365 + weeks * 7 + days;
}

/**
 * The clock the counters are read against: the time of the device when the shows were taken,
 * or else the last hit of any rule, which on a firewall in use is a moment before.
 */
export function hitsNow(state: DeviceState): string | undefined {
  if (state.time) return state.time;
  let last: string | undefined;
  for (const h of state.policyHits) if (h.lastHit && (!last || h.lastHit > last)) last = h.lastHit;
  return last;
}

/** The counters of the policies of a VDOM, by policy ID. */
export function policyHitsOf(
  state: DeviceState | null | undefined,
  model: DeviceModel,
  context: string,
): Map<number, PolicyHits> {
  const out = new Map<number, PolicyHits>();
  if (!state) return out;
  const multi = model.contexts.length > 1;
  for (const h of state.policyHits) {
    // With VDOMs the IDs repeat: the counters go with the VDOM of their prompt.
    if (multi && h.context !== context) continue;
    out.set(h.policy, h);
  }
  return out;
}

/**
 * The counters of the entries of an access list. The entries go by sequence number; an entry
 * written without one has the number IOS gives it: 10, 20, 30... in order.
 */
export function aclHitsOf(state: DeviceState | null | undefined, acl: Acl): Map<AclEntry, AclHits> {
  const out = new Map<AclEntry, AclHits>();
  if (!state) return out;
  const bySeq = new Map<number, AclHits>();
  for (const h of state.aclHits) if (h.acl === acl.name) bySeq.set(h.seq, h);
  if (bySeq.size === 0) return out;
  let position = 0;
  for (const e of acl.entries) {
    if (e.action === 'remark') continue;
    position++;
    const h = bySeq.get(e.seq ?? position * 10);
    if (h) out.set(e, h);
  }
  return out;
}

/**
 * Since when the counters of a VDOM run: the first hit of its oldest policy, a date the clock
 * of the device really had.
 */
function countersSince(hits: Iterable<PolicyHits>): string | undefined {
  let first: string | undefined;
  for (const h of hits) if (h.firstHit && (!first || h.firstHit < first)) first = h.firstHit;
  return first;
}

/** The commands to paste in the CLI of a FortiGate to read the counters of all its policies. */
export function hitsCommands(model: DeviceModel): string {
  // The matches of the ACL entries are read in the format of Cisco IOS and IOS-XE only (#87).
  if (model.os === 'ios' || model.os === 'ios-xe')
    return model.contexts.some((c) => c.acls.length > 0)
      ? 'show version\nshow ip access-lists'
      : '';
  if (model.os !== 'fortios') return '';
  const lines: string[] = [];
  const multi = model.contexts.length > 1;
  if (multi) lines.push('config global', 'get system status', 'end');
  else lines.push('get system status');
  for (const ctx of model.contexts) {
    const ids = [...ctx.policies]
      .filter((p) => p.enabled && p.stage !== 'local')
      .sort((a, b) => a.order - b.order)
      .map((p) => p.id);
    if (ids.length === 0) continue;
    if (multi) lines.push('config vdom', `edit ${ctx.name}`);
    for (let i = 0; i < ids.length; i += IDS_PER_COMMAND)
      lines.push(
        `diagnose firewall iprope show 100004 ${ids.slice(i, i + IDS_PER_COMMAND).join(' ')}`,
      );
    if (multi) lines.push('end');
  }
  return lines.join('\n');
}

/** What the counters of a device say, for the head of the report. */
export interface HitsSummary {
  /** Rules with a counter. */
  rules: number;
  /** The clock of the device, or the last hit. */
  now?: string;
  /** Since when the counters run (FortiOS), and for how many days. */
  since?: string;
  days?: number;
  /** Some dates were written before the clock was set. */
  clockUnset?: boolean;
}

export function hitsSummary(
  model: DeviceModel,
  state: DeviceState | null | undefined,
): HitsSummary | null {
  if (!state) return null;
  if (model.os === 'fortios') {
    if (state.policyHits.length === 0) return null;
    const now = hitsNow(state);
    const since = countersSince(state.policyHits);
    const days = since && now ? daysBetween(since, now) : undefined;
    return {
      rules: state.policyHits.length,
      ...(now ? { now } : {}),
      ...(since ? { since } : {}),
      ...(days !== undefined ? { days } : {}),
      ...(state.policyHits.some((h) => h.clockUnset) ? { clockUnset: true } : {}),
    };
  }
  if (state.aclHits.length === 0) return null;
  const days = uptimeDays(state.uptime);
  return { rules: state.aclHits.length, ...(days !== undefined ? { days } : {}) };
}

const policyRef = (p: FirewallPolicy) => ({
  kind: 'policy' as const,
  name: p.name ?? '',
  id: String(p.id),
  ...(p.label ? { label: p.label } : {}),
  src: p.src,
});

/**
 * The report with what the counters add: rules without traffic, shadowed rules that see
 * traffic, access lists whose counters never move. Without counters the report is the same.
 */
export function withHits(
  report: CleanupReport | null,
  model: DeviceModel,
  state: DeviceState | null | undefined,
): CleanupReport | null {
  if (!report || !state) return report;
  const extra: CleanupFinding[] = [];
  if (model.os === 'fortios') policyFindings(report, model, state, extra);
  else if (!model.contexts.some((c) => c.policies.length > 0))
    aclFindings(report, model, state, extra);
  if (extra.length === 0) return report;
  return { ...report, findings: sortFindings([...report.findings, ...extra]) };
}

function policyFindings(
  report: CleanupReport,
  model: DeviceModel,
  state: DeviceState,
  out: CleanupFinding[],
) {
  const now = hitsNow(state);
  for (const ctx of model.contexts) {
    const hits = policyHitsOf(state, model, ctx.name);
    if (hits.size === 0) continue;
    const since = countersSince(hits.values());
    const period = since && now ? daysBetween(since, now) : undefined;
    const shadowed = new Set(
      report.findings
        .filter((f) => f.code === 'policy-shadowed' && f.context === ctx.name)
        .map((f) => f.subject.id),
    );
    for (const p of ctx.policies) {
      const h = hits.get(p.id);
      if (!h || !p.enabled) continue;
      const idle = h.lastHit && now ? daysBetween(h.lastHit, now) : undefined;
      const counters = {
        count: h.hits,
        ...(h.lastHit ? { lastHit: h.lastHit } : {}),
        ...(idle !== undefined ? { idle } : {}),
        ...(period !== undefined ? { period } : {}),
      };
      if (h.hits === 0 || (idle !== undefined && idle >= NO_TRAFFIC_DAYS)) {
        // Counters that run since a short time say little.
        const weak = h.hits === 0 && period !== undefined && period < NO_TRAFFIC_DAYS;
        out.push({
          code: 'policy-no-traffic',
          severity: 'info',
          context: ctx.name,
          subject: policyRef(p),
          related: [],
          hits: { ...counters, ...(weak ? { weak: true } : {}) },
        });
      } else if (shadowed.has(String(p.id))) {
        out.push({
          code: 'policy-shadowed-traffic',
          severity: 'warning' satisfies Severity,
          context: ctx.name,
          subject: policyRef(p),
          related: [],
          hits: counters,
        });
      }
    }
  }
}

function aclFindings(
  report: CleanupReport,
  model: DeviceModel,
  state: DeviceState,
  out: CleanupFinding[],
) {
  const uptime = uptimeDays(state.uptime);
  const weak = uptime !== undefined && uptime < NO_TRAFFIC_DAYS;
  for (const ctx of model.contexts) {
    for (const acl of ctx.acls) {
      // An access list not applied anywhere is already in the report: its zeros say nothing.
      if (acl.bindings.length === 0 || acl.type === 'mac' || acl.type === 'ipv6') continue;
      const hits = aclHitsOf(state, acl);
      if (hits.size === 0) continue;
      const ref = (e: AclEntry) => ({
        kind: 'acl-entry' as const,
        name: acl.name,
        acl: acl.name,
        ...(e.seq !== undefined ? { id: String(e.seq) } : { id: String(hits.get(e)!.seq) }),
        text: e.text.trim(),
        src: e.src,
      });
      const period = uptime !== undefined ? { period: uptime } : {};
      // No entry moved: counting may not work where the list is applied (in hardware).
      if ([...hits.values()].every((h) => h.matches === 0)) {
        out.push({
          code: 'acl-no-counters',
          severity: 'info',
          subject: { kind: 'acl', name: acl.name, src: acl.src },
          related: [],
          hits: { count: 0, ...period },
        });
        continue;
      }
      const shadowed = new Set(
        report.findings
          .filter((f) => f.code === 'acl-entry-shadowed' && f.subject.acl === acl.name)
          .map((f) => f.subject.src[0]?.[0]),
      );
      for (const [e, h] of hits) {
        if (h.matches === 0) {
          out.push({
            code: 'acl-entry-no-traffic',
            severity: 'info',
            subject: ref(e),
            related: [],
            hits: { count: 0, ...period, ...(weak ? { weak: true } : {}) },
          });
        } else if (shadowed.has(e.src[0]?.[0])) {
          out.push({
            code: 'acl-entry-shadowed-traffic',
            severity: 'warning',
            subject: ref(e),
            related: [],
            hits: { count: h.matches, ...period },
          });
        }
      }
    }
  }
}
