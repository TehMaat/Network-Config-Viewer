// Two people on the same client (#106).

import { describe, expect, it } from 'vitest';
import {
  mergeMaps,
  mergeMigrationFiles,
  mergeRackFiles,
  type MapEdits,
  type MigrationFile,
  type RackFile,
  type RackItem,
} from '../src';

const map: MapEdits = {
  sites: { 'Sede A': 'Milano' },
  externals: [
    { id: 'nas', label: 'NAS' },
    { id: 'pbx', label: 'Centralino' },
  ],
  links: [
    {
      id: 'l1',
      kind: 'cable',
      a: { device: 'sw-1', interface: 'Gi1/0/1' },
      b: { external: 'nas' },
    },
  ],
  positions: { devices: { 'sw-1': { x: 10, y: 20 }, 'sw-2': { x: 30, y: 40 } } },
};

describe('the map changed by two people', () => {
  it('keeps the changes of both when they are about different things', () => {
    const mine: MapEdits = {
      ...map,
      sites: { ...map.sites, 'Sede B': 'Torino' },
      externals: [...map.externals!, { id: 'cam', label: 'Telecamere' }],
      positions: { devices: { ...map.positions!.devices, 'sw-1': { x: 99, y: 20 } } },
    };
    const theirs: MapEdits = {
      ...map,
      externals: [{ id: 'nas', label: 'NAS nuovo' }],
      positions: { devices: { ...map.positions!.devices, 'sw-2': { x: 77, y: 40 } } },
    };
    const { doc, conflicts } = mergeMaps(map, mine, theirs);
    expect(conflicts).toEqual([]);
    expect(doc.sites).toEqual({ 'Sede A': 'Milano', 'Sede B': 'Torino' });
    expect(doc.externals).toEqual([
      { id: 'nas', label: 'NAS nuovo' },
      { id: 'cam', label: 'Telecamere' },
    ]);
    expect(doc.positions?.devices).toEqual({ 'sw-1': { x: 99, y: 20 }, 'sw-2': { x: 77, y: 40 } });
  });

  it('asks about what both changed, and keeps the side chosen', () => {
    const moved = (x: number, label: string): MapEdits => ({
      ...map,
      externals: [{ id: 'nas', label }, map.externals![1]!],
      positions: { devices: { ...map.positions!.devices, 'sw-1': { x, y: 20 } } },
    });
    const theirs = mergeMaps(map, moved(1, 'Mio'), moved(2, 'Suo'));
    expect(theirs.conflicts).toEqual([
      { section: 'externals', name: 'Mio' },
      { section: 'positions', name: 'sw-1' },
    ]);
    expect(theirs.doc.externals?.[0]?.label).toBe('Suo');
    const mine = mergeMaps(map, moved(1, 'Mio'), moved(2, 'Suo'), 'mine');
    expect(mine.doc.externals?.[0]?.label).toBe('Mio');
    expect(mine.doc.positions?.devices?.['sw-1']).toEqual({ x: 1, y: 20 });
  });

  it('asks when one deletes what the other changed', () => {
    const mine: MapEdits = { ...map, links: [] };
    const theirs: MapEdits = { ...map, links: [{ ...map.links![0]!, note: 'cavo rosso' }] };
    const { conflicts } = mergeMaps(map, mine, theirs);
    expect(conflicts).toEqual([{ section: 'links', name: 'sw-1 – nas' }]);
    // The same deletion by both is no conflict.
    expect(mergeMaps(map, mine, mine)).toEqual({
      doc: expect.not.objectContaining({ links: expect.anything() }) as MapEdits,
      conflicts: [],
    });
  });

  it('takes no rounding of the server for a change', () => {
    const mine: MapEdits = { positions: { devices: { 'sw-1': { x: 10.04, y: 20 } } } };
    const base: MapEdits = { positions: { devices: { 'sw-1': { x: 10, y: 20 } } } };
    const theirs: MapEdits = { positions: { devices: { 'sw-1': { x: 50, y: 20 } } } };
    const { doc, conflicts } = mergeMaps(base, mine, theirs);
    expect(conflicts).toEqual([]);
    expect(doc.positions?.devices?.['sw-1']?.x).toBe(50);
  });

  it('starts from nothing', () => {
    const { doc, conflicts } = mergeMaps({}, { sites: { a: 'A' } }, { sites: { b: 'B' } });
    expect(conflicts).toEqual([]);
    expect(doc.sites).toEqual({ a: 'A', b: 'B' });
  });
});

const item = (id: string, unit: number, extra: Partial<RackItem> = {}): RackItem => ({
  id,
  kind: 'shelf',
  unit,
  height: 1,
  label: id,
  ...extra,
});
const panel = item('pp', 10, {
  kind: 'patch-panel',
  ports: 24,
  sockets: [
    { n: 1, label: 'P1' },
    { n: 2, label: 'P2' },
  ],
});
const racks = (...lists: RackItem[][]): RackFile => ({
  racks: lists.map((items, i) => ({
    id: `r${i + 1}`,
    site: 'Milano',
    name: `Rack ${i + 1}`,
    units: 42,
    items,
  })),
});

describe('the racks changed by two people', () => {
  const base = racks([panel, item('a', 1), item('b', 2)], []);

  it('keeps an item moved to another rack and the sockets of the other', () => {
    const mine = racks([panel, item('b', 2)], [item('a', 5)]);
    const theirs = racks(
      [
        {
          ...panel,
          sockets: [
            { n: 1, label: 'P1' },
            { n: 2, device: 'sw-1', port: 'Gi1/0/2' },
            { n: 12, free: true },
          ],
        },
        item('a', 1, { note: 'da etichettare' }),
        item('b', 2),
      ],
      [],
    );
    const { doc, conflicts } = mergeRackFiles(base, mine, theirs);
    expect(conflicts).toEqual([]);
    expect(doc.racks?.[0]?.items.map((i) => i.id)).toEqual(['pp', 'b']);
    expect(doc.racks?.[0]?.items[0]?.sockets).toHaveLength(3);
    expect(doc.racks?.[1]?.items).toEqual([item('a', 5, { note: 'da etichettare' })]);
  });

  it('asks when both moved the same item, or put two in the same units', () => {
    const both = mergeRackFiles(
      base,
      racks([panel, item('a', 20), item('b', 2)], []),
      racks([panel, item('b', 2)], [item('a', 1)]),
    );
    expect(both.conflicts).toEqual([{ section: 'items', name: 'a' }]);
    const same = mergeRackFiles(
      base,
      racks([panel, item('a', 1), item('b', 2), item('mio', 30)], []),
      racks([panel, item('a', 1), item('b', 2), item('suo', 30)], []),
    );
    expect(same.conflicts).toEqual([{ section: 'items', name: 'mio' }]);
    // The place goes to who is preferred: never two in the same units.
    expect(same.doc.racks?.[0]?.items.map((i) => i.id)).toEqual(['pp', 'a', 'b', 'suo']);
  });

  it('brings back a rack deleted while the other was filling it', () => {
    const mine: RackFile = { racks: [base.racks![0]!] };
    const theirs = racks([panel, item('a', 1), item('b', 2)], [item('nuovo', 3)]);
    const { doc, conflicts } = mergeRackFiles(base, mine, theirs);
    expect(conflicts).toEqual([]);
    expect(doc.racks?.[1]).toMatchObject({ id: 'r2', items: [{ id: 'nuovo' }] });
  });
});

describe('the conversions changed by two people', () => {
  const plan = (port: string, policies: string[]): MigrationFile => ({
    format: 'ncv-migration',
    version: 1,
    migrations: {
      'fw-1': {
        target: { version: '7.4' },
        interfaces: { outside: { port } },
        skip: { policies, objects: [] },
      },
    },
  });

  it('puts together ports and rules left out', () => {
    const base = plan('port1', ['1', '2']);
    const mine = plan('port1', ['1', '2', '3']);
    const theirs = plan('port9', ['2']);
    const { doc, conflicts } = mergeMigrationFiles(base, mine, theirs);
    expect(conflicts).toEqual([]);
    expect(doc.migrations?.['fw-1']?.interfaces.outside?.port).toBe('port9');
    expect([...doc.migrations!['fw-1']!.skip.policies].sort()).toEqual(['2', '3']);
  });

  it('asks about the same port', () => {
    const { conflicts } = mergeMigrationFiles(
      plan('port1', []),
      plan('port2', []),
      plan('port3', []),
    );
    expect(conflicts).toEqual([{ section: 'migrations', name: 'fw-1' }]);
  });
});
