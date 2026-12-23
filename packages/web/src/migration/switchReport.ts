// The texts and the reports of the conversion of a switch (#96), from the same rows as its tables.

import {
  portId,
  SWITCH_ITEM_STATUSES,
  type SwitchConversion,
  type SwitchItem,
  type SwitchItemStatus,
  type SwitchReason,
  type SwitchVerification,
} from '@ncv/core';
import type { TFunction } from 'i18next';
import type { Sheet } from '../export/xlsx';
import { escapeHtml, htmlPage, htmlTable, type ReportMeta } from './report';

/** Codes whose text puts the names in itself; the others are followed by them. */
const NAMES_IN_TEXT = new Set(['renamed', 'renumbered', 'mclag-number', 'acl-name']);

export function switchReasonText(r: SwitchReason, t: TFunction): string {
  let names = r.names?.filter(Boolean) ?? [];
  if (r.code === 'medium') names = names.map((n) => t(`switchMigration.medium.${n}`));
  const list = names.join(', ');
  const text = t(`switchMigration.reason.${r.code}`, { names: list });
  return list && !NAMES_IN_TEXT.has(r.code) ? `${text}: ${list}` : text;
}

export const switchReasonsText = (item: SwitchItem, t: TFunction) =>
  item.reasons.map((r) => switchReasonText(r, t)).join(' · ');

export function switchCounts(result: SwitchConversion): Record<SwitchItemStatus, number> {
  const out = Object.fromEntries(SWITCH_ITEM_STATUSES.map((s) => [s, 0])) as Record<
    SwitchItemStatus,
    number
  >;
  for (const i of result.items) out[i.status]++;
  return out;
}

export function switchVerifyText(v: SwitchVerification, t: TFunction): string {
  const wrong = v.checks.filter((c) => !c.same).length;
  return t('switchMigration.verify.summary', {
    ports: v.summary.ports,
    same: v.summary.same,
    expected: v.summary.expected,
    different: v.summary.different - wrong,
    checks: v.checks.length,
    wrong,
  });
}

/** What changes on a port, field by field. */
export const portDifferencesText = (check: SwitchVerification['ports'][number], t: TFunction) =>
  check.differences
    .map(
      (d) =>
        `${t(`switchMigration.verify.field.${d.field}`)}: ${d.source || '—'} → ${d.target || '—'}`,
    )
    .join(' · ');

interface Part {
  name: string;
  columns: string[];
  rows: string[][];
  /** Columns that Excel must keep as text: it takes the port "1/1/2" for a day. */
  text?: number[];
  /** The state of a row, for its colour. */
  classOf?(row: number): string;
}

function parts(result: SwitchConversion, v: SwitchVerification, t: TFunction): Part[] {
  const names = new Map(result.sources.map((s) => [s.key, s.hostname]));
  const nameOf = (key: string) => names.get(key) ?? key;
  const counts = switchCounts(result);
  const status = (s: SwitchItemStatus) => t(`migration.status.${s}`);
  const ports = new Map(result.ports.map((p) => [portId(p.device, p.port), p]));
  const portItems = result.items.filter((i) => i.kind === 'port');
  const others = result.items.filter((i) => i.kind !== 'port');
  const { target } = result;
  return [
    {
      name: t('migration.report.summary'),
      columns: ['', ''],
      rows: [
        ...result.sources.map((s) => [
          t('migration.report.sourceDevice'),
          `${s.hostname} (${[s.model, t(`os.${s.os}`)].filter(Boolean).join(', ')})`,
        ]),
        [
          t('migration.report.targetDevice'),
          `${target.hostname} · ${t(`switchMigration.osName.${target.os}`)} ${target.version}`,
        ],
        ...target.members.map((m) => [
          t('switchMigration.member', { n: m.member }),
          [m.name, m.module].filter(Boolean).join(' + '),
        ]),
        ...result.issues.map((i) => [
          '',
          t(`switchMigration.issue.${i.code}`, { names: i.names.join(', ') }),
        ]),
        ...SWITCH_ITEM_STATUSES.map((s) => [status(s), String(counts[s])]),
        [t('migration.report.verification'), switchVerifyText(v, t)],
      ],
    },
    {
      name: t('switchMigration.report.ports'),
      columns: [
        t('switchMigration.port.device'),
        t('switchMigration.port.source'),
        t('switchMigration.port.description'),
        t('switchMigration.port.target'),
        t('migration.item.status'),
        t('migration.item.reasons'),
      ],
      rows: portItems.map((i) => [
        nameOf(i.device),
        i.source,
        ports.get(portId(i.device, i.source))?.description ?? '',
        i.target ?? '',
        status(i.status),
        switchReasonsText(i, t),
      ]),
      text: [1, 3],
      classOf: (n) => portItems[n]!.status,
    },
    {
      name: t('migration.report.items'),
      columns: [
        t('switchMigration.device'),
        t('migration.item.kind'),
        t('migration.item.source'),
        t('switchMigration.target'),
        t('migration.item.status'),
        t('migration.item.reasons'),
      ],
      rows: others.map((i) => [
        nameOf(i.device),
        t(`switchMigration.kind.${i.kind}`),
        i.source,
        i.target ?? '',
        status(i.status),
        switchReasonsText(i, t),
      ]),
      text: [2, 3],
      classOf: (n) => others[n]!.status,
    },
    {
      name: t('migration.report.verification'),
      columns: [
        t('switchMigration.port.device'),
        t('switchMigration.port.source'),
        t('switchMigration.port.target'),
        t('migration.item.status'),
        t('migration.verify.differs'),
      ],
      rows: v.ports.map((p) => [
        nameOf(p.device),
        p.port,
        p.target,
        t(`migration.verify.outcome.${p.outcome}`),
        portDifferencesText(p, t),
      ]),
      text: [1, 2],
      classOf: (n) => v.ports[n]!.outcome,
    },
    {
      name: t('switchMigration.verify.checks'),
      columns: [
        t('migration.item.kind'),
        t('switchMigration.verify.item'),
        t('switchMigration.verify.meant'),
        t('switchMigration.verify.read'),
        t('migration.item.status'),
      ],
      rows: v.checks.map((c) => [
        t(`switchMigration.kind.${c.kind}`),
        c.name,
        c.meant,
        c.read,
        t(`migration.verify.outcome.${c.same ? 'same' : 'different'}`),
      ]),
      text: [1, 2, 3],
      classOf: (n) => (v.checks[n]!.same ? 'same' : 'different'),
    },
  ];
}

/** The Excel file: summary, ports, elements, and the verification of the two. */
export const switchReportSheets = (
  result: SwitchConversion,
  v: SwitchVerification,
  t: TFunction,
): Sheet[] =>
  parts(result, v, t).map(({ name, columns, rows, text }) => ({
    name,
    columns,
    rows,
    ...(text ? { text } : {}),
  }));

export function switchReportHtml(
  result: SwitchConversion,
  v: SwitchVerification,
  t: TFunction,
  meta: ReportMeta,
): string {
  const title = t('migration.report.title', {
    source: result.sources.map((s) => s.hostname).join(' + '),
    target: result.target.hostname,
  });
  const sections = parts(result, v, t).flatMap((p) => [
    `<h2>${escapeHtml(p.name)}</h2>`,
    htmlTable(p.columns, p.rows, p.classOf?.bind(p)),
  ]);
  return htmlPage(title, sections, meta, t);
}
