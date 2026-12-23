// The texts and the reports of a conversion to FortiGate (#69): the lines of the tables, the
// Excel file and a page of HTML to keep or send, all from the same rows.

import {
  ITEM_STATUSES,
  type ConversionItem,
  type ConversionResult,
  type Flow,
  type ItemReason,
  type ItemStatus,
  type Probe,
  type ProbeSide,
  type SourceInterface,
  type VerificationReport,
} from '@ncv/core';
import type { TFunction } from 'i18next';
import type { Sheet } from '../export/xlsx';

export const STATUS_COLOR: Record<ItemStatus, string> = {
  translated: 'teal',
  review: 'yellow',
  unsupported: 'red',
  skipped: 'gray',
};

/** Codes whose text puts the names in itself; the others are followed by them. */
const NAMES_IN_TEXT = new Set([
  'renamed',
  'allowaccess',
  'ospf-area',
  'ospf-interface',
  'sdwan-member',
  'vpn-selectors',
]);

export function reasonText(r: ItemReason, t: TFunction): string {
  const names = r.names?.filter(Boolean) ?? [];
  const text = t(`migration.reason.${r.code}`, { a: names[0] ?? '', b: names[1] ?? '' });
  return names.length > 0 && !NAMES_IN_TEXT.has(r.code) ? `${text}: ${names.join(', ')}` : text;
}

export const reasonsText = (item: ConversionItem, t: TFunction) =>
  item.reasons.map((r) => reasonText(r, t)).join(' · ');

const PROTOCOLS: Record<number, string> = { 1: 'ICMP', 6: 'TCP', 17: 'UDP', 132: 'SCTP' };

export function flowText(flow: Flow): string {
  const protocol = PROTOCOLS[flow.protocol] ?? `IP ${flow.protocol}`;
  const port = flow.port !== undefined ? `/${flow.port}` : '';
  return `${flow.source} → ${flow.destination} ${protocol}${port}`;
}

export function sideText(side: ProbeSide, t: TFunction): string {
  const parts = [t(`migration.verify.verdict.${side.verdict}`)];
  if (side.rule) parts.push(side.rule);
  else parts.push(side.decision);
  if (side.destination) parts.push(`→ ${side.destination}${side.port ? `:${side.port}` : ''}`);
  if (side.source) parts.push(`SNAT ${side.source}`);
  return parts.join(' · ');
}

export function outcomeOf(p: Probe): 'same' | 'different' | 'unknown' | 'expected' {
  if (p.outcome === 'same') return 'same';
  return p.expected ? 'expected' : p.outcome;
}

export function kindText(i: SourceInterface, t: TFunction): string {
  return t(`migration.kindOf.${i.kind}`, { id: i.vlanId ?? '' });
}

export function counts(result: ConversionResult): Record<ItemStatus, number> {
  const out = Object.fromEntries(ITEM_STATUSES.map((s) => [s, 0])) as Record<ItemStatus, number>;
  for (const i of result.items) out[i.status]++;
  return out;
}

function interfaceRows(result: ConversionResult, t: TFunction): string[][] {
  return result.interfaces.map((i) => {
    const choice = result.choices[i.name];
    const target = result.interfaceMap[i.l3] ?? result.interfaceMap[i.name] ?? '';
    return [
      i.aliases.join(', '),
      kindText(i, t),
      choice?.skip ? t('migration.interface.skip') : (choice?.port ?? ''),
      target,
    ];
  });
}

function itemRows(result: ConversionResult, t: TFunction): string[][] {
  return result.items.map((i) => [
    t(`migration.kind.${i.kind}`),
    i.label,
    i.target.join(', '),
    t(`migration.status.${i.status}`),
    reasonsText(i, t),
  ]);
}

function probeRows(report: VerificationReport, t: TFunction): string[][] {
  return report.probes.map((p) => [
    p.item,
    flowText(p.flow),
    sideText(p.source, t),
    sideText(p.target, t),
    t(`migration.verify.outcome.${outcomeOf(p)}`),
    p.differs.map((d) => t(`migration.verify.differ.${d}`)).join(', '),
  ]);
}

function summaryRows(
  result: ConversionResult,
  report: VerificationReport | null,
  t: TFunction,
): string[][] {
  const c = counts(result);
  const rows = [
    [
      t('migration.report.sourceDevice'),
      `${result.source.hostname} (${t(`os.${result.source.os}`)})`,
    ],
    [
      t('migration.report.targetDevice'),
      `${result.target.hostname} · ${result.target.modelName ?? result.target.model ?? ''} · FortiOS ${result.target.version}`,
    ],
    ...ITEM_STATUSES.map((s) => [t(`migration.status.${s}`), String(c[s])]),
  ];
  rows.push([
    t('migration.report.verification'),
    report ? t('migration.verify.summary', report.summary) : t('migration.report.notVerified'),
  ]);
  return rows;
}

/** The Excel file: summary, interfaces, elements and, when done, the verification. */
export function reportSheets(
  result: ConversionResult,
  report: VerificationReport | null,
  t: TFunction,
): Sheet[] {
  const sheets: Sheet[] = [
    {
      name: t('migration.report.summary'),
      columns: ['', ''],
      rows: summaryRows(result, report, t),
    },
    {
      name: t('migration.report.interfaces'),
      columns: [
        t('migration.interface.source'),
        t('migration.interface.kind'),
        t('migration.interface.port'),
        t('migration.interface.name'),
      ],
      rows: interfaceRows(result, t),
    },
    {
      name: t('migration.report.items'),
      columns: [
        t('migration.item.kind'),
        t('migration.item.source'),
        t('migration.item.target'),
        t('migration.item.status'),
        t('migration.item.reasons'),
      ],
      rows: itemRows(result, t),
    },
  ];
  if (report) {
    sheets.push({
      name: t('migration.report.verification'),
      columns: probeColumns(t),
      rows: probeRows(report, t),
    });
  }
  return sheets;
}

const probeColumns = (t: TFunction) => [
  t('migration.verify.item'),
  t('migration.verify.flow'),
  t('migration.verify.source'),
  t('migration.verify.target'),
  t('migration.item.status'),
  t('migration.verify.differs'),
];

/** Text for a page of HTML. */
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A table of HTML, with the class of each row. */
export function htmlTable(
  columns: string[],
  rows: string[][],
  classOf?: (row: number) => string,
): string {
  const head =
    columns.length && columns.some(Boolean)
      ? `<thead><tr>${columns.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead>`
      : '';
  const body = rows
    .map(
      (r, n) =>
        `<tr${classOf ? ` class="${classOf(n)}"` : ''}>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`,
    )
    .join('\n');
  return `<table>${head}<tbody>\n${body}\n</tbody></table>`;
}

/** A page of HTML on its own: no script, no file of other sites, readable printed. */
export function reportHtml(
  result: ConversionResult,
  report: VerificationReport | null,
  t: TFunction,
  meta: ReportMeta,
): string {
  const title = t('migration.report.title', {
    source: result.source.hostname,
    target: result.target.hostname,
  });
  const sections = [
    `<h2>${escapeHtml(t('migration.report.summary'))}</h2>`,
    htmlTable([], summaryRows(result, report, t)),
    `<h2>${escapeHtml(t('migration.report.interfaces'))}</h2>`,
    htmlTable(reportSheets(result, null, t)[1]!.columns, interfaceRows(result, t)),
    `<h2>${escapeHtml(t('migration.report.items'))}</h2>`,
    htmlTable(
      reportSheets(result, null, t)[2]!.columns,
      itemRows(result, t),
      (n) => result.items[n]!.status,
    ),
  ];
  if (report) {
    sections.push(
      `<h2>${escapeHtml(t('migration.report.verification'))}</h2>`,
      htmlTable(probeColumns(t), probeRows(report, t), (n) => outcomeOf(report.probes[n]!)),
    );
  }
  return htmlPage(title, sections, meta, t);
}

export interface ReportMeta {
  date: string;
  version: string;
  language: string;
}

/** The page around the sections of a report: no script, no file of other sites. */
export function htmlPage(
  title: string,
  sections: string[],
  meta: ReportMeta,
  t: TFunction,
): string {
  return `<!DOCTYPE html>
<html lang="${escapeHtml(meta.language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body { font: 14px/1.4 system-ui, sans-serif; margin: 2em; color: #222; }
h1 { font-size: 1.5em; } h2 { font-size: 1.15em; margin-top: 2em; }
table { border-collapse: collapse; width: 100%; }
th, td { border: 1px solid #ccc; padding: 4px 6px; text-align: left; vertical-align: top; }
th { background: #f2f2f2; }
tr.review td, tr.expected td { background: #fff8e1; }
tr.unsupported td, tr.different td { background: #fdecea; }
tr.skipped td { color: #777; }
</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(t('migration.report.generated', { date: meta.date, version: meta.version }))}</p>
${sections.join('\n')}
</body>
</html>
`;
}
