// The patch list (#100) in its three forms, all from the same rows: a PDF to print, a sheet of
// Excel for every rack, and a page for the phone. The page is one file with nothing of other
// sites: its ticks stay in the browser that opens it.

import { shortInterfaceName, type PatchGroup, type PatchRow } from '@ncv/core';
import type { TFunction } from 'i18next';
import { checklistPdf, type PdfColumn } from '../export/pdf';
import type { Sheet } from '../export/xlsx';
import { metres, socketName } from './cabling';
import { escapeHtml, type ReportMeta } from './report';

export const groupName = (g: PatchGroup, t: TFunction) =>
  g.rack ? `${g.rack.site} · ${g.rack.name}` : t('switchMigration.patch.noRack');

/** "PP-7A · 1", or where the cable goes when it has no socket. */
export const patchWhat = (r: PatchRow, t: TFunction) =>
  r.n !== undefined
    ? socketName({ n: r.n, ...(r.panel ? { panel: r.panel } : {}) }, t)
    : (r.peer ?? r.description ?? '');

/** The description, unless it is already the name of the row. */
export const patchNote = (r: PatchRow, t: TFunction) => {
  const what = patchWhat(r, t);
  return [r.description, r.peer].filter((x) => x && x !== what).join(' · ');
};

const from = (r: PatchRow) => `${r.device} ${shortInterfaceName(r.port)}`;
const to = (r: PatchRow, t: TFunction) =>
  r.target ? shortInterfaceName(r.target) : t('switchMigration.patch.remove');
const cable = (r: PatchRow, language: string) =>
  r.length === undefined ? '' : metres(r.length, language);

/** The rows with a heading before every kind, when there is more than one. */
function withHeadings<T>(rows: readonly PatchRow[], t: TFunction, row: (r: PatchRow) => T) {
  const kinds = new Set(rows.map((r) => r.kind));
  const out: (T | string)[] = [];
  rows.forEach((r, i) => {
    if (kinds.size > 1 && r.kind !== rows[i - 1]?.kind)
      out.push(t(`switchMigration.patch.kind.${r.kind}`));
    out.push(row(r));
  });
  return out;
}

export const patchListSheets = (
  groups: readonly PatchGroup[],
  t: TFunction,
  language: string,
): Sheet[] =>
  groups.map((g) => ({
    name: g.rack?.name ?? t('switchMigration.patch.noRack'),
    columns: [
      t('switchMigration.patch.done'),
      t('switchMigration.patch.kindTitle'),
      t('switchMigration.patch.what'),
      t('switchMigration.cabling.label'),
      t('switchMigration.port.device'),
      t('switchMigration.patch.from'),
      t('switchMigration.patch.to'),
      t('switchMigration.cabling.cable'),
      t('switchMigration.patch.vlan'),
      t('switchMigration.patch.note'),
    ],
    rows: g.rows.map((r) => [
      '',
      t(`switchMigration.patch.kindOne.${r.kind}`),
      patchWhat(r, t),
      r.label ?? '',
      r.device,
      r.port,
      r.target ?? '',
      cable(r, language),
      r.vlan ?? '',
      patchNote(r, t),
    ]),
    text: [2, 3, 5, 6],
  }));

export function patchListPdf(
  groups: readonly PatchGroup[],
  title: string,
  t: TFunction,
  meta: ReportMeta,
): Blob {
  const columns: PdfColumn[] = [
    { header: t('switchMigration.patch.what'), width: 21, bold: true },
    { header: t('switchMigration.patch.from'), width: 24 },
    { header: t('switchMigration.patch.to'), width: 13, bold: true },
    { header: t('switchMigration.cabling.cable'), width: 9 },
    { header: t('switchMigration.patch.vlan'), width: 8 },
    { header: t('switchMigration.patch.note'), width: 25 },
  ];
  return checklistPdf(
    title,
    t('migration.report.generated', { date: meta.date, version: meta.version }),
    columns,
    groups.map((g) => ({
      title: groupName(g, t),
      rows: withHeadings(g.rows, t, (r) => [
        [patchWhat(r, t), r.label].filter(Boolean).join(' · '),
        from(r),
        to(r, t),
        cable(r, meta.language),
        r.vlan === undefined ? '' : String(r.vlan),
        patchNote(r, t),
      ]),
    })),
    (page, pages) => t('switchMigration.patch.page', { page, pages }),
  );
}

/**
 * The script of the page for the phone. A tick is kept by the cable and the port it goes to: a
 * list made again has the ticks of the cables that did not change.
 */
const SCRIPT = `(function () {
  var root = document.body, store = null, done = {};
  var key = 'ncv-patch:' + root.dataset.list;
  try {
    store = window.localStorage;
    store.setItem(key + ':test', '1');
    store.removeItem(key + ':test');
    done = JSON.parse(store.getItem(key) || '{}') || {};
  } catch (e) { store = null; }
  document.getElementById('unsaved').hidden = !!store;
  var boxes = Array.prototype.slice.call(document.querySelectorAll('input[data-id]'));
  var count = document.getElementById('count'), bar = document.getElementById('bar');
  var hide = document.getElementById('hide');
  function show() {
    var n = boxes.filter(function (b) { return b.checked; }).length;
    count.textContent = n + ' / ' + boxes.length;
    bar.style.width = (boxes.length ? (100 * n) / boxes.length : 0) + '%';
    root.classList.toggle('hide', hide.checked);
  }
  boxes.forEach(function (b) {
    b.checked = !!done[b.dataset.id];
    b.addEventListener('change', function () {
      if (b.checked) done[b.dataset.id] = 1; else delete done[b.dataset.id];
      try { if (store) store.setItem(key, JSON.stringify(done)); } catch (e) {
        document.getElementById('unsaved').hidden = false;
      }
      show();
    });
  });
  hide.addEventListener('change', show);
  document.getElementById('tools').hidden = false;
  show();
})();`;

export function patchListPage(
  groups: readonly PatchGroup[],
  title: string,
  /** What tells this list from the ones of other switches in the same browser. */
  list: string,
  t: TFunction,
  meta: ReportMeta,
): string {
  const e = escapeHtml;
  const row = (r: PatchRow) => {
    const small = [
      cable(r, meta.language),
      r.vlan === undefined ? '' : `VLAN ${r.vlan}`,
      patchNote(r, t),
    ]
      .filter(Boolean)
      .join(' · ');
    return `<label class="row"><input type="checkbox" data-id="${e(`${r.id}>${r.target ?? ''}`)}"><span class="text"><b>${e(patchWhat(r, t))}</b>${r.label ? ` <span class="tag">${e(r.label)}</span>` : ''}<span class="move">${e(from(r))} <i>→</i> <strong>${e(to(r, t))}</strong></span>${small ? `<small>${e(small)}</small>` : ''}</span></label>`;
  };
  return `<!DOCTYPE html>
<html lang="${e(meta.language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${e(title)}</title>
<style>
:root { --fg: #1c1e21; --bg: #fff; --soft: #f1f3f5; --line: #d5d9de; --dim: #5b636b; --on: #0b7285; }
@media (prefers-color-scheme: dark) {
  :root { --fg: #e6e8ea; --bg: #17191c; --soft: #24272b; --line: #3a3f45; --dim: #a2aab2; --on: #3bc9db; }
}
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 720px; font: 16px/1.4 system-ui, sans-serif; color: var(--fg); background: var(--bg); }
header, footer, .note { padding: 12px 16px; }
h1 { margin: 0 0 4px; font-size: 1.2em; } h2 { margin: 0; padding: 20px 16px 6px; font-size: 1.05em; }
h3 { margin: 0; padding: 12px 16px 4px; font-size: .85em; color: var(--dim); }
p { margin: 0; color: var(--dim); font-size: .85em; }
#tools { position: sticky; top: 0; z-index: 1; padding: 8px 16px; background: var(--soft); border-bottom: 1px solid var(--line); }
#tools div { display: flex; justify-content: space-between; align-items: center; }
#tools label { display: flex; align-items: center; gap: 8px; min-height: 32px; }
#track { height: 6px; margin-top: 6px; border-radius: 3px; background: var(--line); overflow: hidden; }
#bar { display: block; height: 100%; width: 0; background: var(--on); }
.note { color: #7a4b00; background: #fff3d6; }
.row { display: flex; gap: 14px; align-items: flex-start; padding: 12px 16px; border-bottom: 1px solid var(--line); cursor: pointer; }
input { accent-color: var(--on); }
.row input { flex: none; width: 26px; height: 26px; margin: 2px 0 0; }
.text { min-width: 0; overflow-wrap: anywhere; }
.tag { padding: 1px 6px; border-radius: 4px; background: var(--soft); font-size: .85em; }
.move, small { display: block; } .move i { font-style: normal; color: var(--dim); } small { color: var(--dim); }
.row:has(input:checked) { background: var(--soft); } .row:has(input:checked) .text { opacity: .55; }
.hide .row:has(input:checked) { display: none; }
[hidden] { display: none !important; }
</style>
</head>
<body data-list="${e(list)}">
<header>
<h1>${e(title)}</h1>
<p>${e(t('migration.report.generated', { date: meta.date, version: meta.version }))}</p>
</header>
<div id="tools" hidden><div><strong id="count"></strong><label><input type="checkbox" id="hide">${e(t('switchMigration.patch.hideDone'))}</label></div><div id="track"><span id="bar"></span></div></div>
<div class="note" id="unsaved">${e(t('switchMigration.patch.unsaved'))}</div>
${groups
  .map(
    (g) =>
      `<section>\n<h2>${e(groupName(g, t))}</h2>\n${withHeadings(g.rows, t, (r) => ({
        html: row(r),
      }))
        .map((x) => (typeof x === 'string' ? `<h3>${e(x)}</h3>` : x.html))
        .join('\n')}\n</section>`,
  )
  .join('\n')}
<footer><p>${e(t('switchMigration.patch.kept'))}</p></footer>
<script>
${SCRIPT}
</script>
</body>
</html>
`;
}
