// The map of the client as a drawing of the report (#135): an SVG written here, with the nodes
// where the map has them, so that it needs neither the page of the map nor a picture of it. It
// is read on paper: the colours are those of the light theme, and the text is real text.

import {
  externalSite,
  scopeMap,
  type ExternalNode,
  type InfraDevice,
  type Infrastructure,
  type Link,
  type MapEdits,
  type MapScope,
} from '@ncv/core';
import type { TFunction } from 'i18next';
import { edgeLabel } from '../map/details';
import { DOWN, drawnBounds, LINK_LOOK } from '../map/exporting';
import {
  computeLayout,
  DEFAULT_LAYERS,
  deviceNodeId,
  endNodeId,
  externalNodeId,
  parallelOffsets,
  savedPositions,
  visibleExternals,
  visibleLinks,
  type Box,
} from '../map/layout';
import { escapeHtml } from '../migration/report';

const STROKE: Record<InfraDevice['type'], string> = {
  firewall: '#E03131',
  switch: '#4C6EF5',
  wireless: '#1098AD',
};

const round = (n: number) => Math.round(n * 10) / 10;
/** The letters of the page are about this wide: enough to cut what does not fit in a box. */
const cut = (text: string, width: number, size: number) => {
  const max = Math.max(4, Math.floor(width / (size * 0.56)));
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

function externalStyle(e: ExternalNode): { fill: string; stroke: string; dash?: string } {
  switch (e.kind) {
    case 'site':
      return { fill: '#F5F7FF', stroke: '#4C6EF5', dash: '6 4' };
    case 'internet':
      return { fill: '#F1F3F5', stroke: '#ADB5BD' };
    case 'missing':
      return { fill: '#FFFFFF', stroke: '#E8590C', dash: '4 3' };
    case 'manual':
      return { fill: '#FFFFFF', stroke: '#AE3EC9' };
    case 'neighbor':
    case 'peer':
      return { fill: '#FFFFFF', stroke: '#ADB5BD', dash: '4 3' };
    default:
      return { fill: '#FFFFFF', stroke: '#ADB5BD' };
  }
}

/** A box with its name and, under it, what it is. */
function node(box: Box, name: string, detail: string, look: ReturnType<typeof externalStyle>) {
  const x = round(box.x + box.width / 2);
  const middle = box.y + box.height / 2;
  const dash = look.dash ? ` stroke-dasharray="${look.dash}"` : '';
  const text = (y: number, size: number, more: string, value: string) =>
    `<text x="${x}" y="${round(y)}" font-size="${size}" text-anchor="middle" ${more}>${escapeHtml(cut(value, box.width - 12, size))}</text>`;
  return (
    `<g><title>${escapeHtml([name, detail].filter(Boolean).join(' · '))}</title>` +
    `<rect x="${round(box.x)}" y="${round(box.y)}" width="${box.width}" height="${box.height}" rx="8" fill="${look.fill}" stroke="${look.stroke}" stroke-width="1.5"${dash}/>` +
    text(detail ? middle - 3 : middle + 4, 13, 'font-weight="600" fill="#212529"', name) +
    (detail ? text(middle + 13, 10.5, 'fill="#6B7280"', detail) : '') +
    '</g>'
  );
}

function edge(
  link: Link,
  a: Box,
  b: Box,
  offset: number,
  live: boolean,
): { path: string; x: number; y: number } {
  const from = { x: a.x + a.width / 2, y: a.y + a.height / 2 };
  const to = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  // The same bend as on the map, so that two links between the same nodes do not overlap.
  const cx = (from.x + to.x) / 2 - (dy / length) * offset * 28;
  const cy = (from.y + to.y) / 2 + (dx / length) * offset * 28;
  const look = LINK_LOOK[link.kind];
  const down = live && [link.state?.a?.status, link.state?.b?.status].includes('down');
  return {
    path:
      `<path d="M ${round(from.x)},${round(from.y)} Q ${round(cx)},${round(cy)} ${round(to.x)},${round(to.y)}" fill="none" ` +
      `stroke="${down ? DOWN : look.color}" stroke-width="${look.width}"${look.dash ? ` stroke-dasharray="${look.dash}"` : ''}/>`,
    x: 0.25 * from.x + 0.5 * cx + 0.25 * to.x,
    y: 0.25 * from.y + 0.5 * cy + 0.25 * to.y,
  };
}

/** The map, or a part of it, as an SVG: null when there is nothing to draw. */
export function mapSvg(
  infra: Infrastructure,
  scope: MapScope,
  edits: MapEdits,
  t: TFunction,
  /**
   * The labels of the links are read on the map of a site: on the whole one they cover it. The
   * links that the shows see down are red only when what the shows say is in the report.
   */
  { labels = false, live = false }: { labels?: boolean; live?: boolean } = {},
): string | null {
  const { infra: view, summaries } = scopeMap(infra, scope);
  if (view.devices.length === 0) return null;
  const layers = new Set(DEFAULT_LAYERS);
  const layout = computeLayout(view, layers, savedPositions(view, edits.positions), infra);
  const links = visibleLinks(view.links, layers);
  const externals = visibleExternals(view, links);
  const offsets = parallelOffsets(view, links);

  const sites = view.sites.flatMap((site) => {
    const box = layout.sites.get(site.id);
    if (!box) return [];
    return [
      `<g><rect x="${round(box.x)}" y="${round(box.y)}" width="${round(box.width)}" height="${round(box.height)}" rx="12" fill="#F8F9FF" stroke="#9AA5C8" stroke-dasharray="6 4"/>` +
        `<text x="${round(box.x + 14)}" y="${round(box.y + 22)}" font-size="14" font-weight="600" fill="#495057">${escapeHtml(site.name || t('map.noSite'))}</text></g>`,
    ];
  });

  const paths: string[] = [];
  const words: string[] = [];
  for (const link of links) {
    const a = layout.nodes.get(endNodeId(view, link.a.node));
    const b = layout.nodes.get(endNodeId(view, link.b.node));
    if (!a || !b) continue;
    const drawn = edge(link, a, b, offsets.get(link.id) ?? 0, live);
    paths.push(drawn.path);
    const label = labels ? edgeLabel(link, t) : undefined;
    if (label) {
      // A white edge around the letters keeps them readable over the lines.
      words.push(
        `<text x="${round(drawn.x)}" y="${round(drawn.y + 3)}" font-size="10" text-anchor="middle" fill="#343A40" stroke="#FFFFFF" stroke-width="4" paint-order="stroke">${escapeHtml(label)}</text>`,
      );
    }
  }

  const nodes: string[] = [];
  for (const d of view.devices) {
    const box = layout.nodes.get(deviceNodeId(d.key));
    if (!box) continue;
    const detail = [d.model, d.ha ? 'HA' : ''].filter(Boolean).join(' · ');
    nodes.push(node(box, d.hostname, detail, { fill: '#FFFFFF', stroke: STROKE[d.type] }));
  }
  for (const e of externals) {
    const box = layout.nodes.get(externalNodeId(e.id));
    if (!box) continue;
    const summary = summaries.get(e.id);
    const detail = summary
      ? t('report.siteNode', { count: summary.devices })
      : (e.detail ?? (externalSite(e) ? '' : t(`map.external.${e.kind}`)));
    const label = e.label || t('map.noSite');
    nodes.push(node(box, label, detail === label ? '' : detail, externalStyle(e)));
  }

  const bounds = drawnBounds(layout, 16);
  const width = Math.ceil(bounds.width);
  const height = Math.ceil(bounds.height);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${round(bounds.x)} ${round(bounds.y)} ${width} ${height}" width="${width}" height="${height}" role="img" font-family="system-ui, sans-serif">` +
    [...sites, ...paths, ...words, ...nodes].join('') +
    '</svg>'
  );
}
