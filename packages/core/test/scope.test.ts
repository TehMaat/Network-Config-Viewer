import { describe, expect, it } from 'vitest';
import {
  correlate,
  devicesInOtherSites,
  isWholeMap,
  rackProblems,
  scopeMap,
  siteLinks,
  siteProblems,
  siteSummaryId,
  type RackFile,
} from '../src';
import { sampleClient } from './helpers';

// The map of the client of the samples by sites (#56).
describe('map by sites', () => {
  const infra = correlate(sampleClient());
  const id = (name: string) => infra.sites.find((s) => s.name === name)!.id;

  it('draws the whole map as it is without hidden or closed sites', () => {
    expect(isWholeMap({})).toBe(true);
    expect(isWholeMap({ hidden: [] })).toBe(true);
    expect(isWholeMap({ closed: [id('Sede')] })).toBe(false);
    const scoped = scopeMap(infra, { hidden: [], closed: ['not-a-site'] });
    expect(scoped.infra).toBe(infra);
    expect(scoped.summaries.size).toBe(0);
  });

  it('hides a site with its devices and nodes, and counts the links towards it', () => {
    const scoped = scopeMap(infra, { hidden: [id('Sede')] });
    const keys = scoped.infra.devices.map((d) => d.key);
    expect(keys).not.toContain('fgt-hq');
    expect(keys).not.toContain('sw-hq-core');
    expect(keys).toContain('fgt-br1');
    expect(scoped.infra.sites.map((s) => s.name)).not.toContain('Sede');
    // The segment of the shared subnet of the Sede goes with it.
    expect(scoped.infra.externals.map((e) => e.id)).not.toContain('net:10.10.99.0/24');
    expect(scoped.infra.links.some((l) => l.a.node === 'fgt-hq' || l.b.node === 'fgt-hq')).toBe(
      false,
    );
    // The tunnels and sessions between the Sede and the branches are hidden, not lost.
    const sede = new Set(infra.sites.find((x) => x.name === 'Sede')!.devices);
    expect(scoped.hiddenLinks.some((l) => l.kind === 'ipsec')).toBe(true);
    for (const l of scoped.hiddenLinks) {
      expect(sede.has(l.a.node) !== sede.has(l.b.node)).toBe(true);
    }
    // No problem points to a device that is not drawn.
    const drawn = new Set([
      ...scoped.infra.devices.map((d) => d.key),
      ...scoped.infra.externals.map((e) => e.id),
    ]);
    for (const p of scoped.infra.problems) for (const d of p.devices) expect(drawn).toContain(d);
  });

  it('closes a site into one node, with the links between the sites on it', () => {
    const sede = id('Sede');
    const node = siteSummaryId(sede);
    const scoped = scopeMap(infra, { closed: [sede] });
    const summary = scoped.summaries.get(node)!;
    expect(summary.site.name).toBe('Sede');
    expect(summary.devices).toBe(5);
    expect(scoped.infra.externals.find((e) => e.id === node)).toMatchObject({
      kind: 'site',
      label: 'Sede',
    });
    expect(scoped.infra.devices.some((d) => d.site === sede)).toBe(false);
    // The cables inside the Sede are part of it; the tunnels to the branches start from it.
    const onNode = scoped.infra.links.filter((l) => l.a.node === node || l.b.node === node);
    expect(onNode.some((l) => l.kind === 'cable' || l.kind === 'lag')).toBe(false);
    expect(onNode.some((l) => l.kind === 'ipsec')).toBe(true);
    // A link keeps its id and its interfaces: its detail is the one of the whole map.
    const tunnel = onNode.find((l) => l.kind === 'ipsec')!;
    const original = infra.links.find((l) => l.id === tunnel.id)!;
    const side = original.a.node === 'fgt-hq' ? 'a' : 'b';
    expect(tunnel[side].node).toBe(node);
    expect(tunnel[side].tunnel).toBe(original[side].tunnel);
    // The problems of its devices are on its node.
    expect(summary.problems.length).toBeGreaterThan(0);
    expect(scoped.infra.problems.some((p) => p.devices.includes(node))).toBe(true);
  });

  it('closes every site: the sites and the links between them', () => {
    const scoped = scopeMap(infra, { closed: infra.sites.map((s) => s.id) });
    expect(scoped.infra.devices).toEqual([]);
    expect(scoped.summaries.size).toBe(infra.sites.length);
    expect(
      scoped.infra.links.every((l) => l.a.node !== l.b.node || !l.a.node.startsWith('site:')),
    ).toBe(true);
    expect(scoped.infra.links.length).toBeGreaterThan(0);
  });

  it('shows a single site, with one node for every site it talks to', () => {
    const br1 = id('Filiale 1');
    const scoped = scopeMap(infra, { site: br1, hidden: [br1] });
    expect(scoped.infra.devices.map((d) => d.key).sort()).toEqual(['fgt-br1', 'sw-br1-acc']);
    expect(scoped.infra.sites.map((s) => s.name)).toEqual(['Filiale 1']);
    const others = [...scoped.summaries.values()].map((s) => s.site.name);
    expect(others).toContain('Sede');
    // Only the sites it talks to, not the others.
    expect(others).not.toContain('Filiale 3');
    // Every link drawn touches the site.
    for (const l of scoped.infra.links) {
      expect(['fgt-br1', 'sw-br1-acc'].some((k) => k === l.a.node || k === l.b.node)).toBe(true);
    }
    // The Internet only when the site goes out to it.
    const internet = scoped.infra.links.some((l) => l.kind === 'internet');
    expect(scoped.infra.externals.some((e) => e.id === 'internet')).toBe(internet);
  });

  it('gives the links and the problems that touch a site', () => {
    const sede = id('Sede');
    const links = siteLinks(infra, sede);
    expect(links.some((l) => l.kind === 'lag')).toBe(true);
    const problems = siteProblems(infra, sede);
    expect(problems.length).toBeGreaterThan(0);
    expect(siteProblems(infra, 'not-a-site')).toEqual([]);
  });
});

describe('racks and sites', () => {
  const file: RackFile = {
    racks: [
      {
        id: 'r1',
        site: 'Sede',
        name: 'CED',
        units: 12,
        items: [
          { id: 'i1', kind: 'device', unit: 10, height: 1, device: 'FGT-HQ' },
          { id: 'i2', kind: 'device', unit: 8, height: 1, device: 'SW-BR1-ACC' },
          { id: 'i3', kind: 'ups', unit: 1, height: 2 },
          { id: 'i4', kind: 'device', unit: 6, height: 1, device: 'SW-OLD' },
        ],
      },
    ],
  };
  const sites: Record<string, string> = {
    'fgt-hq': 'Sede',
    'sw-br1-acc': 'Filiale 1',
  };
  const siteOf = (host: string) => sites[host.toLowerCase()];

  it('finds the devices still in the rack of a site they are not in any more', () => {
    expect(devicesInOtherSites(file, siteOf).map((x) => [x.item.id, x.site])).toEqual([
      ['i2', 'Filiale 1'],
    ]);
    const problems = rackProblems(file.racks![0]!, undefined, undefined, siteOf);
    expect(problems).toEqual([{ kind: 'other-site', items: ['i2'], site: 'Filiale 1' }]);
  });
});
