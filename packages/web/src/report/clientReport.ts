// The report of a client (#135): one page of HTML to hand over, or to print as a PDF from the
// browser. The tables are those of the Excel files, the drawings are SVG; there is no script and
// nothing comes from other sites. It is made of the views and not of the text of the
// configurations: no password, key or community is in it.

import {
  externalSite,
  hostKey,
  socketStatus,
  type DeviceModel,
  type DeviceState,
  type InfraDevice,
  type Infrastructure,
  type Link,
  type MapEdits,
  type Rack,
  type RackFile,
  type RackItem,
} from '@ncv/core';
import type { TFunction } from 'i18next';
import { deviceSheets } from '../export/device';
import type { Cell, Sheet } from '../export/xlsx';
import { endLabel, kindLabel, linkRows, linkTitle, side } from '../map/details';
import { escapeHtml, type ReportMeta } from '../migration/report';
import { itemName } from '../rack/itemName';
import { NO_SITE, panelName, socketLooks, socketTools } from '../rack/Sockets';
import type { SocketLook } from '../rack/Front';
import { hardwareRows } from '../site/hardwareRows';
import { problemsSummary, problemText } from '../views/problems';
import { vlanText } from '../views/values';
import { mapSvg } from './mapDrawing';
import { sortedSites, type ReportSection } from './sections';
import { REPORT_CSS } from './style';

export interface ReportInput {
  client: string;
  infra: Infrastructure;
  edits: MapEdits;
  racks: RackFile;
  modelOf(key: string): DeviceModel | null;
  stateOf(key: string): DeviceState | null;
  /** The date of the configuration of a device, as it is written on the page. */
  dateOf(key: string): string | undefined;
  /** The front of a rack as HTML: made with React, apart from the words. */
  drawRack(rack: Rack, look: RackLook): string;
}

export interface RackLook {
  nameOf(item: RackItem): { name: string; detail: string };
  deviceOf(item: RackItem): InfraDevice | undefined;
  looksOf(item: RackItem): SocketLook[];
}

export interface ReportOptions {
  sections: ReadonlySet<ReportSection>;
  /** The sites in the report, by id. */
  sites: ReadonlySet<string>;
}

const text = (cell: Cell) => (cell === null || cell === undefined ? '' : String(cell));

/** The longest word a cell can have without being broken: a serial, a MAC, a network. */
const WORD = 20;

/**
 * A table without its empty columns: on paper the room is little. A number or a name is never
 * broken in two; only the cells with a very long word are. Empty when the table has no row.
 */
function table(columns: readonly string[], rows: readonly (readonly Cell[])[]): string {
  if (rows.length === 0) return '';
  const used = columns.map((_, i) => i).filter((i) => rows.some((r) => text(r[i]) !== ''));
  const cell = (value: string) => {
    const long = value.split(/\s+/).some((word) => word.length > WORD);
    return `<td${long ? ' class="long"' : ''}>${escapeHtml(value)}</td>`;
  };
  const head = used.map((i) => `<th>${escapeHtml(columns[i]!)}</th>`).join('');
  const body = rows.map((r) => `<tr>${used.map((i) => cell(text(r[i]))).join('')}</tr>`);
  return `<table><thead><tr>${head}</tr></thead><tbody>\n${body.join('\n')}\n</tbody></table>`;
}

/** The chapters of the page, with the entries of its index. */
class Page {
  private readonly parts: string[] = [];
  private readonly index: string[] = [];
  private n = 0;

  chapter(title: string, sections: readonly { title: string; html: string }[], cls = '') {
    const full = sections.filter((s) => s.html);
    if (full.length === 0) return;
    const id = `c${++this.n}`;
    const entries = full.flatMap((s, i) =>
      s.title ? [`<li><a href="#${id}-${i}">${escapeHtml(s.title)}</a></li>`] : [],
    );
    this.index.push(
      `<li><a href="#${id}">${escapeHtml(title)}</a>${entries.length > 0 ? `<ul>${entries.join('')}</ul>` : ''}</li>`,
    );
    this.parts.push(
      `<section class="chapter ${cls}" id="${id}">\n<h2>${escapeHtml(title)}</h2>\n${full
        .map(
          (s, i) =>
            `<section class="part" id="${id}-${i}">${s.title ? `<h3>${escapeHtml(s.title)}</h3>` : ''}\n${s.html}\n</section>`,
        )
        .join('\n')}\n</section>`,
    );
  }

  /** The index, then the chapters. */
  html(indexTitle: string): string {
    return `<nav><h2>${escapeHtml(indexTitle)}</h2><ul>${this.index.join('')}</ul></nav>\n${this.parts.join('\n')}`;
  }
}

/** The whole report. */
export function clientReport(
  input: ReportInput,
  { sections, sites: chosen }: ReportOptions,
  t: TFunction,
  meta: ReportMeta,
): string {
  const { infra, edits, racks, modelOf, stateOf } = input;
  const live = sections.has('live');
  const sites = sortedSites(infra.sites).filter((s) => chosen.has(s.id));
  const siteName = (name: string) => name || t('map.noSite');
  const devices = sites
    .flatMap((s) => infra.devices.filter((d) => d.site === s.id))
    .sort((a, b) => ORDER[a.type] - ORDER[b.type]);
  const siteOfNode = new Map<string, string>(infra.devices.map((d) => [d.key, d.site]));
  for (const e of infra.externals) {
    const site = externalSite(e);
    if (site) siteOfNode.set(e.id, site);
  }
  const here = (l: Link) =>
    chosen.has(siteOfNode.get(l.a.node) ?? '') || chosen.has(siteOfNode.get(l.b.node) ?? '');
  const links = infra.links.filter(here);
  const page = new Page();

  if (sections.has('map')) {
    const hidden = infra.sites.filter((s) => !chosen.has(s.id)).map((s) => s.id);
    const figure = (svg: string | null) => (svg ? `<figure>${svg}</figure>` : '');
    page.chapter(t('report.section.map'), [
      // With one site only, the drawing of the site already says it all.
      ...(infra.sites.length > 1 && sites.length > 1
        ? [
            {
              title: t('report.wholeMap'),
              html: figure(mapSvg(infra, { hidden }, edits, t, { live })),
            },
          ]
        : []),
      ...sites.map((s) => ({
        title: siteName(s.name),
        html: figure(mapSvg(infra, { site: s.id }, edits, t, { labels: true, live })),
      })),
    ]);
  }

  if (sections.has('sites')) {
    page.chapter(
      t('report.section.sites'),
      sites.map((s) => ({
        title: siteName(s.name),
        html: table(
          ['name', 'type', 'model', 'system', 'managedBy', 'rack', 'note'].map((c) =>
            t(`site.hw.col.${c}`),
          ),
          hardwareRows(infra, s, racks, modelOf, t).map((r) => [
            r.name,
            r.type,
            r.model,
            r.system,
            r.managedBy,
            r.rack,
            r.note,
          ]),
        ),
      })),
    );
  }

  if (sections.has('links')) {
    const end = (l: Link, which: 'a' | 'b') => {
      const s = side(infra, l[which], modelOf);
      return [s.name, endLabel(s.end)].filter(Boolean).join(' · ');
    };
    const vpn = links.filter((l) => l.kind === 'ipsec');
    page.chapter(t('report.section.links'), [
      {
        title: t('report.links'),
        html: table(
          [t('map.col.kind'), t('map.col.a'), t('map.col.b')],
          links
            .filter((l) => l.kind !== 'ipsec')
            .map((l) => [kindLabel(l.kind, t), end(l, 'a'), end(l, 'b')]),
        ),
      },
      ...vpn.map((l) => ({
        title: `VPN · ${linkTitle(l, infra, modelOf)}`,
        html: table(
          ['', side(infra, l.a, modelOf).name, side(infra, l.b, modelOf).name],
          linkRows(l, infra, modelOf, t)
            .filter((r) => r.key !== 'state' || live)
            .map((r) => [r.label, r.a, r.b]),
        ),
      })),
    ]);
  }

  if (sections.has('racks')) {
    const byKey = new Map(infra.devices.map((d) => [d.key, d]));
    const deviceOf = (item: RackItem) =>
      item.device ? byKey.get(hostKey(item.device)) : undefined;
    const names = new Set(sites.map((s) => s.name || NO_SITE));
    const list = (racks.racks ?? []).filter((r) => names.has(r.site));
    page.chapter(
      t('report.section.racks'),
      list.map((rack) => {
        const tools = socketTools({ infra, modelOf, stateOf }, racks, rack);
        const drawing = input.drawRack(rack, {
          nameOf: (item) => itemName(t, item, deviceOf(item), modelOf),
          deviceOf,
          looksOf: (item) => socketLooks(t, tools, item, new Map()),
        });
        return {
          title: `${rack.name} · ${rack.site === NO_SITE ? t('map.noSite') : rack.site}`,
          html: `<figure>${drawing}</figure>${socketTable(rack, byKey, modelOf, t)}`,
        };
      }),
      'racks',
    );
  }

  const deviceParts = (['devices', 'rules', 'live'] as const).filter((s) => sections.has(s));
  if (deviceParts.length > 0) {
    const wanted = (s: Sheet) => sections.has(s.about ?? 'devices');
    page.chapter(
      t('report.section.devices'),
      devices.map((d) => {
        const model = modelOf(d.key);
        // What the shows say is in the sheets only when it is asked for.
        const state = live ? stateOf(d.key) : null;
        const sheets = model ? deviceSheets(model, state, t).filter(wanted) : [];
        const tables = sheets.flatMap((s) => {
          const html = table(s.columns, s.rows);
          return html ? [`<h4>${escapeHtml(s.name)}</h4>\n${html}`] : [];
        });
        return {
          title: d.hostname,
          html: tables.length > 0 ? `${deviceLine(d, input, t)}\n${tables.join('\n')}` : '',
        };
      }),
      'devices',
    );
  }

  if (sections.has('problems')) {
    const keys = new Set(devices.map((d) => d.key));
    const host = (key: string) => infra.devices.find((d) => d.key === key)?.hostname ?? key;
    const found = infra.problems.filter((p) => p.devices.some((k) => keys.has(k)));
    page.chapter(t('report.section.problems'), [
      {
        title: '',
        html:
          found.length === 0
            ? `<p>${escapeHtml(t('problems.none'))}</p>`
            : `<p>${escapeHtml(problemsSummary(found, t))}</p>` +
              table(
                ['severity', 'problem', 'devices', 'why', 'fix'].map((c) => t(`problems.col.${c}`)),
                found.map((p) => {
                  const words = problemText(p, t);
                  return [
                    t(`problems.severity.${p.severity}`),
                    words.title,
                    [...new Set(p.devices)].map(host).join(', '),
                    words.why,
                    words.fix,
                  ];
                }),
              ),
      },
    ]);
  }

  const title = t('report.title', { client: input.client });
  const intro =
    `<h1>${escapeHtml(title)}</h1>\n<p class="meta">${escapeHtml(t('report.generated', { date: meta.date, version: meta.version }))}</p>\n` +
    table(
      [
        t('report.site'),
        t('report.count.firewall'),
        t('report.count.switch'),
        t('report.count.wireless'),
      ],
      sites.map((s) => [
        siteName(s.name),
        ...(['firewall', 'switch', 'wireless'] as const).map(
          (type) => infra.devices.filter((d) => d.site === s.id && d.type === type).length || '',
        ),
      ]),
    );
  return `<!DOCTYPE html>
<html lang="${escapeHtml(meta.language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
${REPORT_CSS}
</style>
</head>
<body>
${intro}
${page.html(t('report.index'))}
</body>
</html>
`;
}

const ORDER: Record<InfraDevice['type'], number> = { firewall: 0, switch: 1, wireless: 2 };

/** What a device is, in a line under its name. */
function deviceLine(d: InfraDevice, input: ReportInput, t: TFunction): string {
  const manager = d.managedBy && input.infra.devices.find((x) => x.key === d.managedBy)?.hostname;
  const date = input.dateOf(d.key);
  const line = [
    d.model,
    [t(`os.${d.os}`), d.version].filter(Boolean).join(' '),
    d.serial,
    d.managementIp,
    manager && `${t('site.hw.col.managedBy')} ${manager}`,
    date && t('report.configOf', { date }),
  ];
  return `<p class="meta">${escapeHtml(line.filter(Boolean).join(' · '))}</p>`;
}

/** The sockets of the patch panels of a rack that somebody looked at. */
function socketTable(
  rack: Rack,
  byKey: ReadonlyMap<string, InfraDevice>,
  modelOf: ReportInput['modelOf'],
  t: TFunction,
): string {
  const rows = rack.items.flatMap((item) =>
    item.kind !== 'patch-panel'
      ? []
      : (item.sockets ?? [])
          .filter((s) => socketStatus(s) !== 'unknown' || s.label)
          .sort((a, b) => a.n - b.n)
          .map((s): Cell[] => {
            const device = s.device ? byKey.get(hostKey(s.device)) : undefined;
            const port = device && modelOf(device.key)?.interfaces.find((i) => i.name === s.port);
            return [
              panelName(t, item),
              s.n,
              s.label,
              s.free ? t('rack.socket.free') : (device?.hostname ?? s.device),
              s.port,
              port && vlanText(port, t),
              port?.description,
              s.note,
            ];
          }),
  );
  return table(
    ['panel', 'socket', 'label', 'device', 'port', 'vlan', 'description', 'note'].map((c) =>
      t(`report.socket.${c}`),
    ),
    rows,
  );
}
