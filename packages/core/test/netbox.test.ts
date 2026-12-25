// The racks and the sockets from the API of NetBox (#129): what its answers become, in the
// example client and in small racks made here.

import { describe, expect, it } from 'vitest';
import {
  applyNetboxImport,
  itemTop,
  netboxChanges,
  planNetboxImport,
  proposedSites,
  readNetbox,
  rackProblems,
  socketOf,
  type NetboxAnswers,
  type NetboxContext,
  type NetboxOptions,
  type NetboxPlan,
  type RackFile,
} from '../src';
import { readSampleText, sampleModel } from './helpers';

type Answers = Record<string, unknown[]>;
const SAMPLE = JSON.parse(readSampleText('prese/netbox_api.json')) as Answers;
const ofApi = (all: Answers): NetboxAnswers => ({
  racks: all.racks,
  devices: all.devices,
  types: all['device-types'],
  front: all['front-ports'],
  rear: all['rear-ports'],
});
const RACKS = JSON.parse(readSampleText('rack-esempio.json')) as RackFile;

const SITES: Record<string, string> = {
  'SW-HQ-ACC1': 'Sede',
  'SW-HQ-ACC2': 'Sede',
  'SW-HQ-ACC3': 'Sede',
  'SW-BR4-ACC': 'Filiale 4',
  'SW-BR4-MAG': 'Filiale 4',
  'FW-BR4': 'Filiale 4',
};
const FILES: Record<string, string> = {
  'SW-HQ-ACC1': 'cisco-ios/sw-hq-acc1-c3850-iosxe-16.12-stack.txt',
  'SW-HQ-ACC2': 'cisco-ios/sw-hq-acc2-c9200-iosxe-17.9.txt',
  'SW-BR4-ACC': 'aruba-switch/sw-br4-acc-2930f-arubaos-16.11-vsf.txt',
  'SW-BR4-MAG': 'aruba-switch/sw-br4-mag-2540-arubaos-16.11.txt',
  'FW-BR4': 'cisco-asa/fw-br4-asa5508-9.16.txt',
};
const example = (racks: RackFile = RACKS): NetboxContext => ({
  racks,
  devices: Object.keys(SITES).map((hostname) => {
    const model = FILES[hostname] ? sampleModel(FILES[hostname]) : null;
    return {
      hostname,
      stacked: (model?.stack.length ?? 0) > 1,
      ports: model
        ? model.interfaces.filter((i) => i.kind === 'physical').map((i) => i.name)
        : Array.from({ length: 48 }, (_, i) => `GigabitEthernet1/0/${i + 1}`),
    };
  }),
  siteOf: (hostname) => SITES[hostname],
});

const ALL: NetboxOptions = { overwrite: true, others: true };
const CHOICE = new Map([
  [1, 'Sede'],
  [2, 'Filiale 4'],
]);
const sampled = (racks?: RackFile, options = ALL, answers = SAMPLE) =>
  planNetboxImport(readNetbox(ofApi(answers)), CHOICE, example(racks), options);
const rackOf = (file: RackFile, name: string) => file.racks!.find((r) => r.name === name)!;
const drawn = (file: RackFile, name: string) =>
  rackOf(file, name)
    .items.toSorted((a, b) => b.unit - a.unit)
    .map((i) =>
      [
        i.height === 1 ? `U${i.unit}` : `U${i.unit}-${itemTop(i)}`,
        i.kind,
        i.device ?? i.label ?? '',
        i.member ?? '',
      ]
        .join(' ')
        .trim(),
    );
const problems = (plan: NetboxPlan) =>
  plan.items.flatMap((i) => i.problems.map((p) => `${i.name}: ${p.kind} ${p.detail}`));

describe('the sites of NetBox (#129)', () => {
  it('are those with the same name, or with the devices of the client', () => {
    const sites = readNetbox(ofApi(SAMPLE));
    expect(sites.map((s) => s.name)).toEqual(['Magazzino Est', 'Sede', 'Uffici Altra Azienda']);
    const proposed = proposedSites(sites, example(), ['Sede', 'Filiale 4', 'Filiale 7']);
    expect(Object.fromEntries(proposed)).toEqual({ 1: 'Sede', 2: 'Filiale 4', 3: null });
  });
});

describe('the example of NetBox (#129)', () => {
  it('makes the racks that are missing, with everything in its unit', () => {
    const plan = sampled();
    expect(plan.racks.map((r) => `${r.site} · ${r.name}: ${r.status}`)).toEqual([
      'Filiale 4 · Magazzino: new',
      'Sede · Piano 1: same',
      'Sede · Piano 2: new',
    ]);
    const file = applyNetboxImport(plan);
    // Numbered from the top in NetBox.
    expect(drawn(file, 'Magazzino')).toEqual([
      'U24 patch-panel PP-M1',
      'U23 cable-manager PC-M1',
      'U22 device SW-BR4-ACC 1',
      'U21 device SW-BR4-ACC 2',
      'U20 device SW-BR4-MAG',
      'U19 device FW-BR4',
      'U16-17 shelf Mensola',
      'U1-2 ups UPS 1500 VA',
    ]);
    expect(drawn(file, 'Piano 2')).toEqual([
      'U11-12 patch-panel PP-2A',
      'U10 cable-manager',
      'U4-5 device NAS-HQ-01',
      'U1-2 ups UPS 750 VA',
    ]);
    expect(rackOf(file, 'Piano 2').items[0]).toMatchObject({ ports: 48 });
    for (const rack of file.racks!) expect(rackProblems(rack)).toEqual([]);
  });

  it('leaves what is only in the app, and moves what is elsewhere', () => {
    const plan = sampled();
    const before = rackOf(RACKS, 'Piano 1');
    const after = rackOf(applyNetboxImport(plan), 'Piano 1');
    const ids = (items: readonly { id: string }[]) => items.map((i) => i.id).sort();
    expect(ids(after.items)).toEqual(ids(before.items));
    const ups = plan.items.find((i) => i.name === 'UPS 1000 VA')!;
    expect(ups).toMatchObject({ status: 'changed', before: { unit: 1 }, after: { unit: 2 } });
    // The cable manager without a name in the app is the one in the same unit.
    expect(after.items.find((i) => i.kind === 'cable-manager')).toMatchObject({
      id: 'i14',
      label: 'PC-1',
    });
    // Every other rack is as it was.
    const others = (f: RackFile) => f.racks!.filter((r) => /^r[134]$/.test(r.id));
    expect(others(applyNetboxImport(plan))).toEqual(others(RACKS));
  });

  it('says what does not add up', () => {
    expect(problems(sampled())).toEqual(['PDU-1: no-unit PDU-1', 'KVM-HQ-01: taken NAS-HQ-01']);
    expect(problems(sampled(undefined, { overwrite: true, others: false }))).toEqual([
      'PDU-1: no-unit PDU-1',
      'NAS-HQ-01: not-client NAS-HQ-01',
      'KVM-HQ-01: not-client KVM-HQ-01',
    ]);
    // The only port that the switch does not have.
    const { rows } = sampled().sockets;
    expect(rows.flatMap((r) => r.problems.map((p) => `${r.n} ${p.kind} ${p.detail}`))).toEqual([
      '15 unknown-port SW-BR4-MAG 99',
    ]);
  });

  it('gives the sockets their name, their note and the port at the other end', () => {
    const file = applyNetboxImport(sampled());
    const socket = (rack: string, label: string, n: number) =>
      socketOf(
        rackOf(file, rack).items.find((i) => i.label === label)!,
        n,
      );
    expect(socket('Piano 1', 'PP-1A', 5)).toEqual({
      n: 5,
      label: 'PDL-105',
      note: 'Sala riunioni',
      device: 'SW-HQ-ACC1',
      port: 'GigabitEthernet1/0/5',
    });
    // On the second member, that has no name in NetBox.
    expect(socket('Piano 1', 'PP-1A', 13)).toMatchObject({
      device: 'SW-HQ-ACC1',
      port: 'GigabitEthernet2/0/1',
    });
    expect(socket('Piano 1', 'PP-1A', 24)).toEqual({ n: 24, label: 'PDL-124' });
    expect(socket('Magazzino', 'PP-M1', 9)).toMatchObject({ device: 'SW-BR4-ACC', port: '2/1' });
    expect(socket('Piano 2', 'PP-2A', 48)).toEqual({ n: 48, label: 'PDL-348' });
  });

  it('has nothing to change the second time', () => {
    const file = applyNetboxImport(sampled());
    const again = sampled(file);
    expect(netboxChanges(again)).toEqual({ racks: 0, items: 0, sockets: 0 });
    expect(applyNetboxImport(again)).toEqual(file);
  });

  it('leaves what is already there, when it is asked to', () => {
    const racks: RackFile = {
      racks: RACKS.racks!.map((r) => (r.name === 'Piano 1' ? { ...r, units: 18 } : r)),
    };
    const plan = sampled(racks, { overwrite: false, others: true });
    expect(plan.racks[1]).toMatchObject({ status: 'kept', before: 18, after: 15 });
    expect(plan.items.find((i) => i.name === 'UPS 1000 VA')!.status).toBe('kept');
    const after = rackOf(applyNetboxImport(plan), 'Piano 1');
    expect(after.units).toBe(18);
    expect(after.items.find((i) => i.id === 'i21')!.unit).toBe(1);
  });

  it('reads the front ports as NetBox wrote them up to 4.4', () => {
    const names = new Map(
      (SAMPLE['rear-ports'] as { id: number; name: string }[]).map((p) => [p.id, p.name]),
    );
    const old = (SAMPLE['front-ports'] as { rear_ports: { rear_port: number }[] }[]).map(
      ({ rear_ports: [mapping], ...port }) => ({
        ...port,
        rear_port: { id: mapping!.rear_port, name: names.get(mapping!.rear_port) },
        rear_port_position: 1,
      }),
    );
    const file = applyNetboxImport(sampled(undefined, ALL, { ...SAMPLE, 'front-ports': old }));
    expect(file).toEqual(applyNetboxImport(sampled()));
  });
});

// Small racks.

interface Given {
  name?: string | null;
  at?: number | null;
  u?: number;
  role?: string;
  model?: string;
  rear?: boolean;
  rack?: number;
  vc?: [name: string, master: number | null, position: number];
  /** The names of its front ports, with the port of a device behind them. */
  front?: [name: string, peer?: [device: number, port: string], type?: string][];
}
type GivenRack = {
  name: string;
  site?: number;
  u?: number;
  start?: number;
  desc?: boolean;
  in?: string;
};

function netbox(given: Given[], racks: GivenRack[] = [{ name: 'A', u: 10 }]) {
  const named = (id: number) => ({ id: id + 1, name: given[id]!.name ?? null, display: `D${id}` });
  return readNetbox({
    racks: racks.map((r, i) => ({
      id: i + 1,
      name: r.name,
      site: { id: r.site ?? 1, name: `Site ${r.site ?? 1}` },
      location: r.in ? { name: r.in } : null,
      u_height: r.u ?? 10,
      starting_unit: r.start ?? 1,
      desc_units: r.desc ?? false,
    })),
    types: given.map((d, i) => ({ id: i + 1, u_height: d.u ?? 1 })),
    devices: given.map((d, i) => ({
      ...named(i),
      rack: { id: d.rack ?? 1 },
      position: d.at === undefined ? i + 1 : d.at,
      face: { value: d.rear ? 'rear' : 'front' },
      device_type: { id: i + 1, model: d.model ?? 'Model' },
      role: { name: d.role ?? 'Switch', slug: 'role' },
      virtual_chassis: d.vc
        ? { id: 1, name: d.vc[0], master: d.vc[1] === null ? null : named(d.vc[1]) }
        : null,
      vc_position: d.vc?.[2] ?? null,
    })),
    front: given.flatMap((d, i) =>
      (d.front ?? []).map(([name, peer, type], n) => ({
        id: i * 100 + n,
        device: named(i),
        name,
        link_peers: peer ? [{ device: named(peer[0]), name: peer[1] }] : [],
        link_peers_type: peer ? (type ?? 'dcim.interface') : null,
      })),
    ),
  });
}
const CLIENT: NetboxContext = {
  racks: {},
  devices: [
    { hostname: 'SW-1', ports: ['Gi1/0/1', 'Gi2/0/1'], stacked: true },
    { hostname: 'FW-1', ports: ['port1'] },
    { hostname: 'FW-2', ports: ['port1'] },
  ],
  siteOf: () => undefined,
};
const planned = (
  sites: ReturnType<typeof netbox>,
  racks: RackFile = {},
  options: Partial<NetboxOptions> = {},
) =>
  planNetboxImport(
    sites,
    new Map(sites.map((s) => [s.id, 'HQ'])),
    { ...CLIENT, racks },
    { ...ALL, ...options },
  );

describe('the units of NetBox (#129)', () => {
  const units = (rack: Partial<GivenRack>, ...given: Given[]) =>
    drawn(planned(netbox(given, [{ name: 'A', u: 10, ...rack }])).file, 'A');

  it('are counted from the bottom, whatever number they have', () => {
    const two = [
      { name: 'X', at: 1 },
      { name: 'Y', at: 3, u: 2 },
    ];
    expect(units({}, ...two)).toEqual(['U3-4 device Y', 'U1 device X']);
    expect(units({ desc: true }, ...two)).toEqual(['U10 device X', 'U7-8 device Y']);
    expect(units({ start: 3 }, { name: 'Y', at: 3, u: 2 })).toEqual(['U1-2 device Y']);
    expect(units({ start: 3, desc: true }, { name: 'Y', at: 3, u: 2 })).toEqual(['U9-10 device Y']);
  });

  it('are whole: half of one takes it all', () => {
    expect(units({}, { name: 'X', at: 2.5, u: 0.5 })).toEqual(['U2 device X']);
    expect(units({}, { name: 'X', at: 2.5, u: 1 })).toEqual(['U2-3 device X']);
    const plan = planned(
      netbox([
        { name: 'X', at: 2, u: 0.5 },
        { name: 'Y', at: 2.5, u: 0.5 },
      ]),
    );
    expect(problems(plan)).toEqual(['Y: taken X']);
  });

  it('never put two things in the same place, nor out of the rack', () => {
    const plan = planned(
      netbox(
        [
          { name: 'B', at: 1, rear: true },
          { name: 'A', at: 1 },
          { name: 'C', at: 65 },
        ],
        [{ name: 'A', u: 70 }],
      ),
    );
    expect(drawn(plan.file, 'A')).toEqual(['U1 device A']);
    expect(problems(plan)).toEqual(['C: outside 60', 'B: taken A']);
  });

  it('can be exchanged between two items, and not with one that does not move', () => {
    const now = (...items: [string, number][]): RackFile => ({
      racks: [
        {
          id: 'r1',
          site: 'HQ',
          name: 'a',
          units: 10,
          items: items.map(([label, unit]) => ({
            id: `i-${label.toLowerCase()}`,
            kind: 'patch-panel' as const,
            ports: 24 as const,
            unit,
            height: 1,
            label,
          })),
        },
      ],
    });
    const panel = (name: string, at: number): Given => ({ name, at, role: 'Patch panel' });
    const swap = planned(netbox([panel('P1', 2), panel('P2', 1)]), now(['P1', 1], ['P2', 2]));
    expect(drawn(swap.file, 'a')).toEqual(['U2 patch-panel P1', 'U1 patch-panel P2']);
    // P2 can not go where X is, and P1 can not go where P2 stays.
    const stuck = planned(
      netbox([panel('P1', 2), panel('P2', 3)]),
      now(['P1', 1], ['P2', 2], ['X', 3]),
    );
    expect(drawn(stuck.file, 'a')).toEqual(drawn(now(['P1', 1], ['P2', 2], ['X', 3]), 'a'));
    expect(stuck.items.map((i) => `${i.name} ${i.status} ${i.problems[0]?.detail}`)).toEqual([
      'P1 kept P2',
      'P2 kept X',
    ]);
  });
});

describe('what the devices of NetBox are (#129)', () => {
  const kinds = (...given: Given[]) => planned(netbox(given)).items.map((i) => i.kind);

  it('their role and their model say it, and the front ports', () => {
    expect(
      kinds(
        { name: 'a', role: 'Patch Panel' },
        { name: 'b', role: 'Infrastructure', front: [['1']] },
        { name: 'c', role: 'PDU' },
        { name: 'd', model: 'Smart-UPS 1500' },
        { name: 'e', role: 'Cable Management' },
        { name: 'f', model: '1U Shelf' },
        { name: 'g', model: 'Blanking panel 1U' },
        { name: 'h', role: 'Storage', model: 'Disk Shelf DS1' },
        { name: 'fw-1.example.org', role: 'UPS' },
      ),
    ).toEqual([
      'patch-panel',
      'patch-panel',
      'pdu',
      'ups',
      'cable-manager',
      'shelf',
      'blank',
      'device',
      'device',
    ]);
  });

  it('a virtual chassis is a stack, unless its members are in the client on their own', () => {
    const names = (...given: Given[]) => planned(netbox(given)).items.map((i) => i.name);
    // Numbered from 0.
    expect(names({ name: 'SW-1', vc: ['SW-1', 0, 0] }, { name: null, vc: ['SW-1', 0, 1] })).toEqual(
      ['SW-1 · 1', 'SW-1 · 2'],
    );
    expect(
      names({ name: 'SW-1-A', vc: ['SW-1', null, 1] }, { name: 'SW-1-B', vc: ['SW-1', null, 2] }),
    ).toEqual(['SW-1 · 1', 'SW-1 · 2']);
    expect(names({ name: 'FW-1', vc: ['HA', 0, 1] }, { name: 'FW-2', vc: ['HA', 0, 2] })).toEqual([
      'FW-1',
      'FW-2',
    ]);
    expect(names({ name: 'X', vc: ['X', 0, 1] }, { name: null, vc: ['X', 0, 2] })).toEqual([
      'X',
      'X:2',
    ]);
  });

  it('two racks with the same name in a site have also where they are', () => {
    const plan = planned(
      netbox([], [{ name: 'A', in: 'Floor 1' }, { name: 'a', site: 2 }, { name: 'B' }]),
    );
    expect(plan.racks.map((r) => r.name)).toEqual(['A · Floor 1', 'B', 'a · Site 2']);
  });

  it('a device of the client is only once, and things without a name are as many as they are', () => {
    const sites = netbox([
      { name: 'FW-1' },
      { name: 'fw-1.example.org' },
      { name: null, model: 'Server' },
      { name: null, model: 'Server' },
    ]);
    const plan = planned(sites);
    expect(plan.items.map((i) => i.status)).toEqual(['new', 'skipped', 'new', 'new']);
    expect(problems(plan)).toEqual(['FW-1: twice FW-1']);
    const again = planned(sites, plan.file);
    expect(again.items.map((i) => i.status)).toEqual(['same', 'skipped', 'same', 'same']);
  });
});

describe('the sockets of NetBox (#129)', () => {
  it('are numbered by their ports, or by their order when two have the same number', () => {
    const labels = (...names: string[]) =>
      planned(
        netbox([
          { name: 'SW-1' },
          { name: 'P', front: names.map((n, i) => [n, i === 0 ? [0, 'Gi1/0/1'] : undefined]) },
        ]),
      ).sockets.rows.map((r) => r.entry.socket);
    expect(labels('Port 03', 'Port 10')).toEqual(['3', '10']);
    expect(labels('1/1', '1/2', '2/1', '2/2')).toEqual(['1', '2', '3', '4']);
  });

  it('are at most those of a panel of the app', () => {
    const front = Array.from({ length: 96 }, (_, i): [string] => [String(i + 1)]);
    const plan = planned(netbox([{ name: 'P', front }]));
    expect(plan.file.racks![0]!.items[0]!.ports).toBe(48);
    expect(problems(plan)).toEqual(['P: many-sockets 96']);
    expect(plan.sockets.rows).toHaveLength(48);
  });

  it('have behind them only the port of a device', () => {
    const plan = planned(
      netbox([
        { name: 'SW-1' },
        {
          name: 'P',
          front: [
            ['1', [0, 'Gi2/0/1']],
            ['2', [2, '1'], 'dcim.frontport'],
          ],
        },
        { name: 'Q', front: [['1']] },
      ]),
    );
    expect(plan.sockets.rows.map((r) => [r.status, r.after?.port, r.problems.length])).toEqual([
      ['new', 'Gi2/0/1', 0],
      ['empty', undefined, 0],
      ['empty', undefined, 0],
    ]);
  });

  it('answers that are not as they should be are nothing', () => {
    expect(readNetbox({})).toEqual([]);
    expect(readNetbox({ racks: [null, 3, { id: 'x' }], devices: 'no', front: [{}] })).toEqual([]);
  });
});
