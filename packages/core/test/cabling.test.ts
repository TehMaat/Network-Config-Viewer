import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildModel,
  modelHints,
  splitLines,
  cableTotals,
  cleanSwitchPlan,
  convertSwitch,
  emptySwitchPlan,
  freePlaces,
  portSpots,
  racksAfter,
  socketProblems,
  socketSpot,
  switchPlanOf,
  verifySwitch,
  type CablingStrategy,
  type MigrationFile,
  type NewMember,
  type PanelSocket,
  type RackFile,
  type RackItem,
  type SwitchConversion,
  type SwitchPlan,
  type SwitchSource,
} from '../src';
import { cableLength } from '../src/convert-switch/cabling';
import { SAMPLES_DIR, sampleModel } from './helpers';

// The new switch in its rack and the cables of the sockets (#98).

/** A Catalyst of 48 ports with a VLAN on each one of the ports given. */
function catalyst(hostname: string, ports: Record<number, number>, member = 1): SwitchSource {
  const text = [
    'version 15.2',
    `hostname ${hostname}`,
    ...[...new Set(Object.values(ports))].flatMap((v) => [`vlan ${v}`, '!']),
    ...Array.from({ length: 48 }, (_, i) => i + 1).flatMap((n) => [
      `interface GigabitEthernet${member}/0/${n}`,
      ...(ports[n] ? [` switchport access vlan ${ports[n]}`, ' switchport mode access'] : []),
      '!',
    ]),
    'end',
  ].join('\n');
  const a = analyzeText(text);
  return {
    key: hostname.toLowerCase(),
    model: buildModel(splitLines(text), a.tree, modelHints(a.detection))!,
  };
}

const gi = (n: number) => `GigabitEthernet1/0/${n}`;
const panel = (
  id: string,
  unit: number,
  device: string,
  ports: (number | null)[],
  size: 24 | 48 = 24,
): RackItem => ({
  id,
  kind: 'patch-panel',
  unit,
  height: 1,
  ports: size,
  label: id.toUpperCase(),
  sockets: ports.flatMap((p, i): PanelSocket[] =>
    p ? [{ n: i + 1, device, port: gi(p) }] : [{ n: i + 1, free: true }],
  ),
});
const rack = (items: RackItem[], units = 12): RackFile => ({
  racks: [{ id: 'r1', site: 'Sede', name: 'Piano 1', units, items }],
});
const device = (id: string, unit: number, name: string, member?: number): RackItem => ({
  id,
  kind: 'device',
  unit,
  height: 1,
  device: name,
  ...(member ? { member } : {}),
});

const CX: NewMember = { model: 'JL661A' };
const convert = (
  sources: SwitchSource[],
  racks: RackFile | undefined,
  cabling: CablingStrategy,
  members: NewMember[] = [CX],
  ports: SwitchPlan['ports'] = {},
) =>
  convertSwitch({
    sources,
    plan: { ...emptySwitchPlan('aos-cx'), target: { os: 'aos-cx', members }, cabling, ports },
    ...(racks ? { racks } : {}),
  });
const targets = (r: SwitchConversion, item: string) =>
  r.cabling!.cables.filter((c) => c.item === item).map((c) => c.target);

const evens = Object.fromEntries(Array.from({ length: 48 }, (_, i) => [i + 1, i % 2 ? 20 : 10]));

describe('the places on the fronts', () => {
  it('puts the sockets of 24 in a row, those of 48 in two', () => {
    expect(socketSpot(24, 7)).toEqual({ x: 6.375, row: 0, rows: 1 });
    expect(socketSpot(48, 13)).toEqual({ x: 6.375, row: 0, rows: 2 });
    expect(socketSpot(48, 14)).toEqual({ x: 6.375, row: 1, rows: 2 });
  });

  it('puts the uplinks after the other ports, also when the numbers are repeated', () => {
    const spots = portSpots([
      { name: 'a1', index: 1, uplink: false },
      { name: 'a4', index: 4, uplink: false },
      { name: 'u1', index: 1, uplink: true },
    ]);
    expect(spots.get('a4')).toEqual({ x: 1, row: 1, rows: 2 });
    expect(spots.get('u1')!.x).toBeGreaterThan(2);
    const cards = portSpots([
      { name: '1/1', index: 1, uplink: false },
      { name: '2/1', index: 1, uplink: false },
    ]);
    expect(cards.get('2/1')).toEqual({ x: 0, row: 1, rows: 2 });
  });
});

describe('the cables proposed', () => {
  // Sockets 1 to 6 on scattered ports; the panel is above the switch.
  const scattered = [30, 2, 17, 8, 25, 5];

  it('puts every socket on the port of its column, on the upper row from above', () => {
    const racks = rack([panel('pp', 12, 'SW-1', scattered), device('i1', 10, 'SW-1')]);
    const r = convert([catalyst('SW-1', evens)], racks, 'column');
    expect(targets(r, 'pp')).toEqual(['1/1/1', '1/1/3', '1/1/5', '1/1/7', '1/1/9', '1/1/11']);
    expect(r.cabling!.crossings.before).toBeGreaterThan(5);
    expect(r.cabling!.crossings.after).toBe(0);
    // The configuration follows the socket: port 30 was in VLAN 20.
    expect(r.choices['sw-1|GigabitEthernet1/0/30']).toEqual({ port: '1/1/1' });
    expect(r.next.ports.find((p) => p.name === '1/1/1')!.l2?.untagged).toBe(20);
    // Every other port in use has a place too, and none is given twice.
    const used = Object.values(r.choices).flatMap((c) => (c.port ? [c.port] : []));
    expect(used).toHaveLength(48);
    expect(new Set(used).size).toBe(48);
  });

  it('uses the lower row for a panel under the switch', () => {
    const racks = rack([
      panel('up', 12, 'SW-1', [30, 2, 17]),
      device('i1', 10, 'SW-1'),
      panel('down', 8, 'SW-1', [8, 25, 5]),
    ]);
    const r = convert([catalyst('SW-1', evens)], racks, 'column');
    expect(targets(r, 'up')).toEqual(['1/1/1', '1/1/3', '1/1/5']);
    expect(targets(r, 'down')).toEqual(['1/1/2', '1/1/4', '1/1/6']);
  });

  it('keeps the order without crossings where the columns are not enough', () => {
    const racks = rack([
      panel(
        'pp',
        12,
        'SW-1',
        Array.from({ length: 24 }, (_, i) => 24 - i),
      ),
      device('i1', 10, 'SW-1'),
    ]);
    // A new switch of 24 ports has twelve columns.
    const r = convert([catalyst('SW-1', evens)], racks, 'column', [{ model: 'JL662A' }]);
    expect(r.target.ports.filter((p) => !p.uplink && !p.mgmt)).toHaveLength(24);
    expect(r.cabling!.crossings.before).toBeGreaterThan(200);
    expect(r.cabling!.crossings.after).toBe(0);
  });

  it('groups the ports by VLAN', () => {
    const racks = rack([panel('pp', 12, 'SW-1', [30, 1, 2, 3, 4]), device('i1', 10, 'SW-1')]);
    const r = convert([catalyst('SW-1', evens)], racks, 'vlan');
    // VLAN 10 on sockets 2 and 4, then VLAN 20.
    expect(targets(r, 'pp')).toEqual(['1/1/3', '1/1/1', '1/1/4', '1/1/2', '1/1/5']);
  });

  it('keeps the numbers as they are without a strategy, and says what the cables are', () => {
    const racks = rack([panel('pp', 12, 'SW-1', scattered), device('i1', 10, 'SW-1')]);
    const r = convert([catalyst('SW-1', evens)], racks, 'number');
    expect(targets(r, 'pp')).toEqual(scattered.map((n) => `1/1/${n}`));
    expect(r.cabling!.crossings.after).toBe(r.cabling!.crossings.before);
  });

  it('leaves the choices of the user as they are', () => {
    const racks = rack([panel('pp', 12, 'SW-1', scattered), device('i1', 10, 'SW-1')]);
    const r = convert([catalyst('SW-1', evens)], racks, 'column', [CX], {
      'sw-1': {
        [gi(30)]: { port: '1/1/40' },
        [gi(1)]: { port: '1/1/3' },
        [gi(17)]: { skip: true },
      },
    });
    // Socket 2 finds its port taken by one that has no socket, and goes under it.
    expect(targets(r, 'pp')).toEqual(['1/1/40', '1/1/4', undefined, '1/1/7', '1/1/9', '1/1/11']);
    const cable = r.cabling!.cables[2]!;
    expect(cable.before).toBeDefined();
    expect(cable.after).toBeUndefined();
  });

  it('gives a place to a port nobody configured, when a socket is on it', () => {
    const plain = catalyst('SW-1', { 1: 10 });
    const racks = rack([panel('pp', 12, 'SW-1', [48]), device('i1', 10, 'SW-1')]);
    // On 24 ports the number 48 has no place, unless there is a cable.
    const without = convert([plain], undefined, 'number', [{ model: 'JL662A' }]);
    expect(without.choices[`sw-1|${gi(48)}`]).toEqual({ skip: true });
    expect(without.cabling).toBeUndefined();
    const r = convert([plain], racks, 'number', [{ model: 'JL662A' }]);
    expect(r.choices[`sw-1|${gi(48)}`]!.port).toBeDefined();
  });

  it('proposes the ports also when the switch is in no rack, without the lengths', () => {
    const r = convert(
      [catalyst('SW-1', evens)],
      rack([panel('pp', 12, 'SW-1', scattered)]),
      'column',
    );
    expect(targets(r, 'pp')).toEqual(['1/1/1', '1/1/3', '1/1/5', '1/1/7', '1/1/9', '1/1/11']);
    expect(r.cabling!.places).toEqual([{ member: 1, model: 'JL661A', height: 1, chosen: false }]);
    expect(r.cabling!.cables.every((c) => !c.before && !c.after)).toBe(true);
  });

  it('leaves the sockets that are too many without a port, and says it', () => {
    const racks = rack([
      panel(
        'pp',
        12,
        'SW-1',
        Array.from({ length: 48 }, (_, i) => i + 1),
        48,
      ),
      device('i1', 10, 'SW-1'),
    ]);
    const r = convert([catalyst('SW-1', evens)], racks, 'column', [{ model: 'JL662A' }]);
    const left = r.cabling!.cables.filter((c) => !c.target);
    expect(left).toHaveLength(48 - 28);
    const item = r.items.find((i) => i.kind === 'port' && i.source === left[0]!.port)!;
    expect(item.status).toBe('unsupported');
  });
});

describe('the new switch in the rack', () => {
  const one = catalyst('SW-1', evens);
  const two = catalyst('SW-2', evens);

  it('takes the units of the old ones, then the nearest free one', () => {
    const racks = rack([
      device('i1', 10, 'SW-1'),
      device('i2', 7, 'SW-2'),
      device('i3', 6, 'FW-1'),
      { id: 'i4', kind: 'cable-manager', unit: 8, height: 1 },
    ]);
    const r = convert([one, two], racks, 'column', [CX, CX, CX]);
    expect(r.cabling!.places.map((p) => [p.member, p.rack, p.unit])).toEqual([
      [1, 'r1', 10],
      [2, 'r1', 7],
      [3, 'r1', 9],
    ]);
  });

  it('goes where the user says, and tells when the units are taken', () => {
    const racks = rack([device('i1', 10, 'SW-1'), device('i3', 6, 'FW-1')]);
    const at = (rack: string, unit: number) =>
      convert([one], racks, 'column', [{ ...CX, rack, unit }]).cabling!.places[0]!;
    expect(at('r1', 3)).toMatchObject({ rack: 'r1', unit: 3, chosen: true });
    expect(at('r1', 3).problem).toBeUndefined();
    // Its old place is free.
    expect(at('r1', 10).problem).toBeUndefined();
    expect(at('r1', 6).problem).toBe('taken');
    expect(at('r1', 40).problem).toBe('taken');
    expect(at('r9', 3)).toMatchObject({ problem: 'no-rack', chosen: true });
    expect(at('r9', 3).unit).toBeUndefined();
  });

  it('lists the units a member can go in', () => {
    const racks = rack(
      [device('i1', 4, 'SW-1'), device('i2', 3, 'SW-2'), device('i3', 2, 'FW-1')],
      5,
    );
    const { places } = convert([one, two], racks, 'column', [CX, CX]).cabling!;
    expect(freePlaces(racks, [one, two], places, 1)[0]!.units).toEqual([5, 4, 1]);
    expect(freePlaces(racks, [one, two], places, 2)[0]!.units).toEqual([5, 3, 1]);
  });

  it('has no length for a socket of another rack', () => {
    const racks: RackFile = {
      racks: [
        ...rack([device('i1', 10, 'SW-1')]).racks!,
        { ...rack([panel('pp', 12, 'SW-1', [5])]).racks![0]!, id: 'r2' },
      ],
    };
    const { cables, racks: shown } = convert([one], racks, 'column').cabling!;
    expect(cables[0]!.target).toBe('1/1/1');
    expect(cables[0]!.after).toMatchObject({ rack: 'r1', y: 10 });
    expect(cables[0]!.after!.length).toBeUndefined();
    expect(shown).toEqual(['r1', 'r2']);
  });

  it('gives the racks after the change, without touching those of the client', () => {
    const racks = rack([
      panel('pp', 12, 'SW-1', [30, 2, null]),
      device('i1', 10, 'SW-1'),
      device('i3', 6, 'FW-1'),
    ]);
    const before = JSON.stringify(racks);
    const r = convert([one], racks, 'column', [CX], { 'sw-1': { [gi(2)]: { skip: true } } });
    const after = racksAfter(racks, [one], { ...r.target, hostname: 'SW-NEW' }, r.cabling!);
    expect(JSON.stringify(racks)).toBe(before);
    const items = after.racks![0]!.items;
    expect(items.map((i) => i.device ?? i.kind)).toEqual(['patch-panel', 'FW-1', 'SW-NEW']);
    expect(items[2]).toEqual({
      id: 'i2',
      kind: 'device',
      unit: 10,
      height: 1,
      device: 'SW-NEW',
    });
    expect(items[0]!.sockets).toEqual([
      { n: 1, device: 'SW-NEW', port: '1/1/1' },
      { n: 2 },
      { n: 3, free: true },
    ]);
  });
});

describe('the length of the cables', () => {
  it('is the first one sold that is long enough', () => {
    expect(cableLength(1, 0)).toBe(0.5);
    expect(cableLength(-2, 3)).toBe(0.5);
    expect(cableLength(2, 20)).toBe(1);
    expect(cableLength(20, 0)).toBe(1.5);
    expect(cableLength(60, 24)).toBe(5);
  });
});

describe('the cabling in migration.json', () => {
  it('is kept only when there is something to keep', () => {
    const plan: SwitchPlan = {
      target: {
        os: 'aos-cx',
        members: [
          { ...CX, rack: 'r1', unit: 9 },
          { ...CX, rack: 'r1' },
        ],
      },
      cabling: 'column',
      ports: {},
    };
    expect(cleanSwitchPlan(plan)).toEqual({
      ...plan,
      target: { os: 'aos-cx', members: [{ ...CX, rack: 'r1', unit: 9 }, CX] },
    });
    expect(cleanSwitchPlan({ ...plan, cabling: 'number' })).not.toHaveProperty('cabling');
    const file = (a: SwitchPlan): MigrationFile => ({
      format: 'ncv-migration',
      version: 1,
      switches: { a },
    });
    const odd = { ...plan, cabling: 'spiral' as CablingStrategy };
    expect(switchPlanOf(file(odd), 'a')).not.toHaveProperty('cabling');
    expect(switchPlanOf(file(plan), 'a').cabling).toBe('column');
  });
});

describe('the rack of branch 7 in the example client', () => {
  const read = <T>(name: string) => JSON.parse(readFileSync(join(SAMPLES_DIR, name), 'utf8')) as T;
  const racks = read<RackFile>('rack-esempio.json');
  const plan = switchPlanOf(read<MigrationFile>('migrazione-esempio.json'), 'sw-br7-acc');
  const sources: SwitchSource[] = [
    { key: 'sw-br7-acc', model: sampleModel('tplink/sw-br7-acc-t2600g-52ts.txt') },
    { key: 'sw-br7-dmz', model: sampleModel('tplink/sw-br7-dmz-tl-sg3428xmp.txt') },
  ];
  const r = convertSwitch({ sources, plan, racks });

  it('has straight cables after the change, but for the port moved by hand', () => {
    const cabling = r.cabling!;
    expect(cabling.places.map((p) => [p.rack, p.unit])).toEqual([
      ['r4', 10],
      ['r4', 7],
    ]);
    expect(cabling.cables).toHaveLength(33);
    expect(cabling.crossings).toEqual({ before: 136, after: 3 });
    expect(cableTotals(cabling.cables, 'before')).toEqual([
      { length: 0.5, count: 17 },
      { length: 1, count: 16 },
    ]);
    expect(cableTotals(cabling.cables, 'after')).toEqual([
      { length: 0.5, count: 32 },
      { length: 1, count: 1 },
    ]);
    expect(cabling.cables.find((c) => c.port === gi(44))!.target).toBe('2/1/47');
  });

  it('carries the configuration with the sockets', () => {
    expect(verifySwitch(r, sources).summary.different).toBe(0);
  });

  it('leaves sockets that add up', () => {
    const after = racksAfter(racks, sources, r.target, r.cabling!);
    const names = r.target.ports.map((p) => p.name);
    const site = { racks: after.racks!.filter((x) => x.id === 'r4') };
    expect(socketProblems(site, (h) => (h === 'SW-BR7-CORE' ? names : null))).toEqual([]);
  });
});
