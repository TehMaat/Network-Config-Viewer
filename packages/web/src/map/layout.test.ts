import {
  scopeMap,
  siteSummaryId,
  type InfraDevice,
  type Infrastructure,
  type Link,
} from '@ncv/core';
import { describe, expect, it } from 'vitest';
import {
  computeLayout,
  DEFAULT_LAYERS,
  deviceNodeId,
  externalNodeId,
  SITE_NODE_SIZE,
  type Box,
} from './layout';

// The layout of a map by sites (#56), on a synthetic client with many branches.

const device = (key: string, site: string, type: InfraDevice['type']): InfraDevice => ({
  key,
  hostname: key.toUpperCase(),
  file: key,
  type,
  vendor: 'fortinet',
  os: 'fortios',
  site,
  ha: false,
  contexts: [],
});

const link = (id: string, kind: Link['kind'], a: string, b: string): Link => ({
  id,
  kind,
  a: { node: a },
  b: { node: b },
  sources: [],
  verified: false,
});

const branches = Array.from({ length: 12 }, (_, i) => `br${i + 1}`);
const infra: Infrastructure = {
  devices: [
    device('fgt-hq', 'hq', 'firewall'),
    device('sw-hq', 'hq', 'switch'),
    ...branches.flatMap((b) => [device(`fgt-${b}`, b, 'firewall'), device(`sw-${b}`, b, 'switch')]),
  ],
  pairs: [],
  sites: [
    { id: 'hq', name: 'HQ', source: 'snmp', devices: ['fgt-hq', 'sw-hq'] },
    ...branches.map((b) => ({
      id: b,
      name: b.toUpperCase(),
      source: 'snmp' as const,
      devices: [`fgt-${b}`, `sw-${b}`],
    })),
  ],
  externals: [{ id: 'internet', kind: 'internet', label: 'Internet' }],
  links: [
    link('c-hq', 'cable', 'fgt-hq', 'sw-hq'),
    link('i-hq', 'internet', 'fgt-hq', 'internet'),
    ...branches.flatMap((b) => [
      link(`c-${b}`, 'cable', `fgt-${b}`, `sw-${b}`),
      link(`v-${b}`, 'ipsec', `fgt-${b}`, 'fgt-hq'),
    ]),
  ],
  problems: [],
  advpn: { hubs: [], spokes: [], pairs: [] },
  discarded: [],
};

const touch = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

describe('layout by sites', () => {
  const layers = new Set(DEFAULT_LAYERS);

  it('puts the closed sites around the Internet, without any two of them touching', () => {
    const scoped = scopeMap(infra, { closed: infra.sites.map((s) => s.id) });
    const layout = computeLayout(scoped.infra, layers, new Map(), infra);
    const boxes = infra.sites.map((s) => layout.nodes.get(externalNodeId(siteSummaryId(s.id)))!);
    for (const b of boxes) expect(b).toMatchObject(SITE_NODE_SIZE);
    const all = [...boxes, layout.nodes.get(externalNodeId('internet'))!];
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) expect(touch(all[i]!, all[j]!)).toBe(false);
    }
    expect(layout.sites.size).toBe(0);
  });

  it('lays out a single site as on the whole map', () => {
    const whole = computeLayout(infra, layers);
    const scoped = scopeMap(infra, { site: 'br3' });
    const one = computeLayout(scoped.infra, layers, new Map(), infra);
    const at = (layout: typeof whole, key: string) => {
      const box = layout.nodes.get(deviceNodeId(key))!;
      const site = layout.sites.get('br3')!;
      return { x: box.x - site.x, y: box.y - site.y };
    };
    expect(at(one, 'fgt-br3')).toEqual(at(whole, 'fgt-br3'));
    expect(at(one, 'sw-br3')).toEqual(at(whole, 'sw-br3'));
    // The firewall above its switch, as on the whole map.
    expect(at(one, 'fgt-br3').y).toBeLessThan(at(one, 'sw-br3').y);
  });
});
