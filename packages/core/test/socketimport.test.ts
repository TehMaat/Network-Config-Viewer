import { describe, expect, it } from 'vitest';
import {
  applySocketImport,
  decodeBytes,
  findPort,
  importedRows,
  parseCsv,
  planSocketImport,
  readSocketTables,
  socketOf,
  socketTemplate,
  type ImportContext,
  type ImportTable,
  type PanelSocket,
  type RackFile,
} from '../src';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSample, sampleModel, SAMPLES_DIR } from './helpers';

// The sockets of the patch panels from a CSV, an Excel or the export of NetBox (#94).

const table = (text: string, file = 'prese.csv'): ImportTable => ({ file, rows: parseCsv(text) });

const ports = (count: number, prefix = 'GigabitEthernet1/0/') =>
  Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);

const racks = (sockets: PanelSocket[] = [], other: PanelSocket[] = []): RackFile => ({
  racks: [
    {
      id: 'r1',
      site: 'Sede',
      name: 'CED',
      units: 12,
      items: [
        { id: 'i1', kind: 'patch-panel', unit: 12, height: 1, ports: 24, label: 'PP-A', sockets },
        { id: 'i2', kind: 'patch-panel', unit: 11, height: 1, ports: 24, sockets: other },
        { id: 'i3', kind: 'device', unit: 10, height: 1, device: 'SW-01' },
      ],
    },
    {
      id: 'r2',
      site: 'Filiale',
      name: 'CED',
      units: 12,
      items: [{ id: 'i4', kind: 'patch-panel', unit: 12, height: 1, ports: 24, label: 'PP-A' }],
    },
  ],
});

const context = (file: RackFile = racks()): ImportContext => ({
  racks: file,
  devices: [
    { hostname: 'SW-01', ports: ports(48) },
    { hostname: 'SW-02', ports: ports(48, '1/1/') },
  ],
});

const HEAD = 'Sito;Rack;Patch panel;Presa;Nome;Apparato;Porta;Libera;Nota\n';
const plan = (rows: string, file?: RackFile, overwrite?: boolean) =>
  planSocketImport([table(HEAD + rows)], context(file), overwrite);
const kinds = (p: ReturnType<typeof plan>) =>
  p.rows.map((r) => [r.status, ...r.problems.map((x) => x.kind)].join(' '));

describe('CSV files (#94)', () => {
  it('reads commas, semicolons and tabs, quotes and new lines in a cell', () => {
    const cells = (text: string) => parseCsv(text).map((r) => r.cells);
    expect(cells('a,b\n1,2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(cells('\uFEFFa;"b, c"\r\n"x ""y"""; 2 \r\n')).toEqual([
      ['a', 'b, c'],
      ['x "y"', ' 2 '],
    ]);
    expect(cells('a\tb\n1\t2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(cells('sep=;\na;b')).toEqual([['a', 'b']]);
    expect(cells('')).toEqual([]);
  });

  it('keeps the number of the line, past the empty ones and the cells on two lines', () => {
    expect(parseCsv('a,b\n\n"1\n2",3\n4,5\n').map((r) => r.line)).toEqual([1, 3, 5]);
    expect(parseCsv('sep=;\na;b\n1;2').map((r) => r.line)).toEqual([2, 3]);
  });
});

describe('The rows of the template (#94)', () => {
  it('fills the sockets, with the short names of the ports', () => {
    const p = plan(
      'Sede;CED;PP-A;1;PDL-1;sw-01.example.org;Gi1/0/5;;Vicino alla finestra\nSede;CED;PP-A;2;;;;sì;\nSede;CED;PP-A;3;;;;;\n',
    );
    expect(kinds(p)).toEqual(['new', 'new', 'empty']);
    const item = applySocketImport(racks(), p).racks![0]!.items[0]!;
    expect(item.sockets).toEqual([
      {
        n: 1,
        label: 'PDL-1',
        device: 'SW-01',
        port: 'GigabitEthernet1/0/5',
        note: 'Vicino alla finestra',
      },
      { n: 2, free: true },
    ]);
  });

  it('finds the columns in any order, in English, under a title', () => {
    const text =
      'Survey of the ground floor,,,\n\nPort,Switch,Socket,Panel,Cabinet,Site\n1/1/7,SW-02,Port 04,pp a,ced,FILIALE\n';
    const p = planSocketImport([table(text)], context());
    expect(p.sources).toEqual([{ file: 'prese.csv', kind: 'sockets', rows: 1, missing: [] }]);
    expect(p.rows[0]).toMatchObject({ status: 'new', n: 4, item: { id: 'i4' } });
    expect(p.rows[0]!.after).toEqual({ n: 4, device: 'SW-02', port: '1/1/7' });
  });

  it('says where a row cannot go', () => {
    const p = plan(
      [
        'Sede;Piano 1;PP-A;1;x;;;;',
        'Sede;CED;PP-Z;1;x;;;;',
        ';;PP-A;1;x;;;;',
        'Sede;CED;PP-A;25;x;;;;',
        'Sede;CED;PP-A;A1x;x;;;;',
        'Sede;CED;PP-A;7;x;;;;',
        'Sede;CED;PP-A;7;y;;;;',
      ].join('\n'),
    );
    expect(kinds(p)).toEqual([
      'skipped unknown-rack',
      'skipped unknown-panel',
      'skipped ambiguous-panel',
      'skipped bad-socket',
      'skipped bad-socket',
      'skipped socket-twice',
      'skipped socket-twice',
    ]);
    expect(p.rows[5]!.problems[0]!.detail).toBe('8');
    expect(importedRows(p)).toEqual([]);
    expect(applySocketImport(racks(), p)).toEqual(racks());
  });

  it('keeps the name when the port does not add up', () => {
    const p = plan(
      [
        'Sede;CED;PP-A;1;A;SW-09;Gi1/0/1;;',
        'Sede;CED;PP-A;2;B;SW-01;Gi1/0/60;;',
        'Sede;CED;PP-A;3;C;SW-01;;;',
        'Sede;CED;PP-A;4;D;SW-01;Gi1/0/4;x;',
        'Sede;CED;PP-A;5;E;SW-02;2001-01-02;;',
        `Sede;CED;PP-A;6;${'F'.repeat(101)};SW-01;Gi1/0/6;;`,
      ].join('\n'),
    );
    expect(kinds(p)).toEqual([
      'new unknown-device',
      'new unknown-port',
      'new half-port',
      'new port-and-free',
      'new port-date',
      'new long-label',
    ]);
    expect(p.rows[1]!.after).toEqual({ n: 2, label: 'B' });
    expect(p.rows[5]!.after).toEqual({ n: 6, device: 'SW-01', port: 'GigabitEthernet1/0/6' });
  });

  it('names a panel without a label by its unit', () => {
    const p = plan('Sede;CED;U11;1;x;;;;');
    expect(p.rows[0]!.item!.id).toBe('i2');
  });
});

describe('Sockets that already have something (#94)', () => {
  const known: PanelSocket[] = [
    { n: 1, label: 'PDL-1', device: 'SW-01', port: 'GigabitEthernet1/0/1' },
    { n: 2, label: 'PDL-2', free: true },
    { n: 3, label: 'PDL-3' },
  ];

  it('shows what changes, and clears nothing with an empty cell', () => {
    const p = plan(
      [
        'Sede;CED;PP-A;1;;SW-01;Gi1/0/9;;',
        'Sede;CED;PP-A;2;PDL-2;SW-01;Gi1/0/2;;',
        'Sede;CED;PP-A;3;PDL-3;SW-01;Gi1/0/3;;',
      ].join('\n'),
      racks(known),
    );
    expect(kinds(p)).toEqual(['changed', 'changed', 'new']);
    expect(p.rows[0]).toMatchObject({ before: known[0] });
    expect(p.rows[0]!.after).toEqual({ ...known[0], port: 'GigabitEthernet1/0/9' });
    expect(p.rows[1]!.after).toEqual({
      n: 2,
      label: 'PDL-2',
      device: 'SW-01',
      port: 'GigabitEthernet1/0/2',
    });
  });

  it('can leave them alone, and add only what is missing', () => {
    const p = plan(
      'Sede;CED;PP-A;1;ALTRO;SW-01;Gi1/0/9;;\nSede;CED;PP-A;3;ALTRO;SW-01;Gi1/0/3;;',
      racks(known),
      false,
    );
    expect(kinds(p)).toEqual(['kept', 'new']);
    expect(p.rows[1]!.after).toEqual({
      n: 3,
      label: 'PDL-3',
      device: 'SW-01',
      port: 'GigabitEthernet1/0/3',
    });
  });

  it('never puts a port on two sockets', () => {
    // Twice in the file; on another socket of the racks; the same port confirmed.
    const p = plan(
      [
        'Sede;CED;PP-A;4;;SW-01;Gi1/0/8;;',
        'Sede;CED;PP-A;5;;SW-01;Gi1/0/8;;',
        'Sede;CED;PP-A;6;F;SW-01;Gi1/0/1;;',
        'Sede;CED;PP-A;1;PDL-1;SW-01;Gi1/0/1;;',
      ].join('\n'),
      racks(known),
    );
    expect(kinds(p)).toEqual(['same port-twice', 'same port-twice', 'new port-taken', 'same']);
    expect(p.rows[2]!.after).toEqual({ n: 6, label: 'F' });
    expect(p.rows[2]!.problems[0]!.detail).toContain('CED · PP-A · 1');
  });

  it('swaps two ports, but not when one of the two stays', () => {
    const two: PanelSocket[] = [
      { n: 1, device: 'SW-01', port: 'GigabitEthernet1/0/1' },
      { n: 2, device: 'SW-01', port: 'GigabitEthernet1/0/2' },
      { n: 3, device: 'SW-01', port: 'GigabitEthernet1/0/3' },
    ];
    const swap = 'Sede;CED;PP-A;1;;SW-01;Gi1/0/2;;\nSede;CED;PP-A;2;;SW-01;Gi1/0/1;;';
    expect(kinds(plan(swap, racks(two)))).toEqual(['changed', 'changed']);
    // The second goes on a port that is taken, so it stays, and the first cannot move either.
    const blocked = 'Sede;CED;PP-A;1;;SW-01;Gi1/0/2;;\nSede;CED;PP-A;2;;SW-01;Gi1/0/3;;';
    const p = plan(blocked, racks(two));
    expect(kinds(p)).toEqual(['same port-taken', 'same port-taken']);
    expect(applySocketImport(racks(two), p)).toEqual(racks(two));
  });
});

describe('The template (#94)', () => {
  it('has every socket of the racks, and comes back as it is', () => {
    const file = racks([{ n: 2, label: 'PDL-2', free: true, note: 'x' }]);
    const rows = socketTemplate(file.racks!);
    expect(rows).toHaveLength(72);
    expect(rows[1]).toEqual({
      site: 'Sede',
      rack: 'CED',
      panel: 'PP-A',
      socket: 2,
      label: 'PDL-2',
      free: true,
      note: 'x',
    });
    expect(rows[24]).toMatchObject({ panel: 'U11', socket: 1 });
    const text = rows
      .map((r) =>
        [r.site, r.rack, r.panel, r.socket, r.label, r.device, r.port, r.free && 'sì', r.note]
          .map((c) => c ?? '')
          .join(';'),
      )
      .join('\n');
    const p = plan(text, file);
    expect(new Set(p.rows.map((r) => r.status))).toEqual(new Set(['same', 'empty']));
    expect(p.rows.filter((r) => r.status === 'same')).toHaveLength(1);
  });
});

describe('The export of NetBox (#94)', () => {
  const FRONT = 'Name,Device,Label,Type,Color,Rear Port,Position,Description,Link Peers\n';
  const REAR = 'Name,Device,Label,Type,Color,Description,Positions,Link Peers\n';
  const CABLES = 'ID,Label,Termination A,Termination B,Device A,Device B\n';
  const file = racks();
  const one: RackFile = { racks: [file.racks![0]!] };
  const read = (...tables: ImportTable[]) => planSocketImport(tables, context(one));

  it('takes the port from the front port, and the name from the rear one', () => {
    const p = read(
      table(
        `${FRONT}Front 03,PP-A (A-7),,8P8C,,Rear 03,1,Portineria,SW-01 (A-1) > Gi1/0/3 (uplink)\n`,
      ),
      table(`${REAR}Rear 03,PP-A (A-7),PDL-3,8P8C,,,1,Outlet > 1\n`),
    );
    expect(p.sources.map((s) => s.kind)).toEqual(['front-ports', 'rear-ports']);
    expect(p.rows).toHaveLength(1);
    expect(p.rows[0]!.after).toEqual({
      n: 3,
      label: 'PDL-3',
      device: 'SW-01',
      port: 'GigabitEthernet1/0/3',
      note: 'Portineria',
    });
  });

  it('reads the older and the newer versions, and the Italian headers', () => {
    // 3.4: the device and the port of "Link Peers" on two lines.
    const old = read(table(`${FRONT}1,PP-A,,8P8C,,1,1,,"\n\n  SW-01\n    \n  \n  Gi1/0/1\n\n"\n`));
    expect(old.rows[0]!.after).toMatchObject({ device: 'SW-01', port: 'GigabitEthernet1/0/1' });
    // 4.5: "Mappings" in both, told by the name of the file.
    const HEAD_45 = 'Name,Device,Label,Positions,Mappings,Link Peers\n';
    const recent = read(
      table(`${HEAD_45}1,PP-A,,1,1:1,SW-01 > Gi1/0/1\n`, 'netbox_front ports.csv'),
      table(`${HEAD_45}1,PP-A,PDL-1,1,1:1,\n`, 'netbox_rear ports.csv'),
    );
    expect(recent.sources.map((s) => s.kind)).toEqual(['front-ports', 'rear-ports']);
    expect(recent.rows[0]!.after).toMatchObject({ label: 'PDL-1', device: 'SW-01' });
    const italian = read(
      table(
        'Nome,Dispositivo,Etichetta,Porta posteriore,Collegamento tra colleghi\n1,PP-A,PDL-1,1,SW-01 > Gi1/0/1\n',
      ),
    );
    expect(italian.rows[0]!.after).toMatchObject({ label: 'PDL-1', device: 'SW-01' });
  });

  it('does not give the name of a trunk cable to the sockets', () => {
    const p = read(
      table(`${FRONT}1,PP-A,,LC,,R1,1,,\n2,PP-A,,LC,,R1,2,,\n`),
      table(`${REAR}R1,PP-A,DORSALE,MPO,,,12,\n`),
    );
    expect(p.rows.map((r) => r.status)).toEqual(['empty', 'empty']);
  });

  it('reads the cables alone, and lists those that are not of a panel', () => {
    const p = read(
      table(
        `${CABLES}1,,5,Gi1/0/5,PP-A,SW-01\n2,,Gi1/0/6 (x),06,SW-01 (A-1),PP-A\n3,,eth0,Gi1/0/9,SRV-1,SW-01\n4,,"7,8","Gi1/0/7,Gi1/0/8","PP-A,PP-A","SW-01,SW-01"\n`,
      ),
    );
    expect(p.rows.map((r) => [r.n, r.after!.port])).toEqual([
      [5, 'GigabitEthernet1/0/5'],
      [6, 'GigabitEthernet1/0/6'],
      [7, 'GigabitEthernet1/0/7'],
      [8, 'GigabitEthernet1/0/8'],
    ]);
    expect(p.others).toEqual([{ source: 0, line: 4, text: 'SRV-1 eth0 – SW-01 Gi1/0/9' }]);
  });

  it('does not choose between two switches', () => {
    const p = read(table(`${CABLES}1,,5,Gi1/0/5,PP-A,SW-01\n2,,1/1/5,5,SW-02,PP-A\n`));
    expect(p.rows[0]!.problems).toEqual([
      { kind: 'ambiguous-port', detail: 'SW-01 Gi1/0/5, SW-02 1/1/5' },
    ]);
  });

  it('says which columns are missing, and which files it does not know', () => {
    const { sources } = readSocketTables(
      [
        table('ID,Termination A,Termination B\n1,5,Gi1/0/5\n'),
        table('Pannello;Nome\nPP-A;x\n'),
        table('Name,Label,Rear Port\n1,x,1\n'),
        table('Prodotto,Prezzo\nCavo,3\n'),
        table(''),
      ],
      context(),
    );
    expect(sources.map((s) => [s.kind, s.missing])).toEqual([
      ['cables', ['Device A', 'Device B']],
      ['sockets', ['socket']],
      ['front-ports', ['Device']],
      ['unknown', []],
      ['unknown', []],
    ]);
  });
});

describe('The names of the ports (#94)', () => {
  it('finds a port by its short name, on every system', () => {
    expect(findPort(['Ten-GigabitEthernet1/0/49'], 'XGE1/0/49')).toBe('Ten-GigabitEthernet1/0/49');
    expect(findPort(['GigabitEthernet1/0/1'], 'gi 1/0/1')).toBe('GigabitEthernet1/0/1');
    expect(findPort(['Ethernet1/1'], 'Eth1/1')).toBe('Ethernet1/1');
    expect(findPort(['port1', 'port10'], 'PORT1')).toBe('port1');
    expect(findPort(['0/1'], '0/2')).toBeUndefined();
  });
});

describe('The example files (#94)', () => {
  const file = JSON.parse(readFileSync(join(SAMPLES_DIR, 'rack-esempio.json'), 'utf8')) as RackFile;
  const example: ImportContext = {
    racks: file,
    devices: [
      ['SW-BR1-ACC', 'cisco-ios/sw-br1-acc-c2960x-ios-15.2-stack.txt'],
      ['SW-HQ-ACC1', 'cisco-ios/sw-hq-acc1-c3850-iosxe-16.12-stack.txt'],
      ['SW-HQ-CORE', 'cisco-ios/sw-hq-core-c9300-iosxe-17.12-stack.txt'],
    ].map(([hostname, rel]) => ({
      hostname: hostname!,
      ports: sampleModel(rel!)
        .interfaces.filter((i) => i.kind === 'physical')
        .map((i) => i.name),
    })),
  };
  const sample = (name: string): ImportTable => {
    const decoded = decodeBytes(readSample(`prese/${name}`));
    if (!decoded.ok) throw new Error(name);
    return table(decoded.value.text, name);
  };
  const count = (p: ReturnType<typeof plan>) => {
    const out: Record<string, number> = {};
    for (const r of p.rows) out[r.status] = (out[r.status] ?? 0) + 1;
    return out;
  };

  it('reads the sheet of the installer', () => {
    const p = planSocketImport([sample('prese-filiale-1.csv')], example);
    expect(count(p)).toEqual({ new: 14, changed: 1, same: 6, skipped: 2 });
    expect(p.rows.flatMap((r) => r.problems.map((x) => `${r.entry.line} ${x.kind}`))).toEqual([
      '12 unknown-port',
      '14 port-taken',
      '16 unknown-device',
      '20 port-twice',
      '21 port-twice',
      '25 unknown-panel',
      '26 bad-socket',
    ]);
    const panel = applySocketImport(file, p).racks![2]!.items[0]!;
    expect(socketOf(panel, 9)).toEqual({
      n: 9,
      label: 'PDL-009',
      free: true,
      note: "Presa dietro l'armadio, mai usata",
    });
    expect(socketOf(panel, 24)!.note).toBe('Sala riunioni; vicino alla porta');
  });

  it('reads the three files of NetBox together, and the cables alone', () => {
    const cables = sample('netbox_cables.csv');
    const all = planSocketImport(
      [sample('netbox_front ports.csv'), sample('netbox_rear ports.csv'), cables],
      example,
    );
    expect(count(all)).toEqual({ new: 24 });
    expect(all.rows[4]!.after).toEqual({
      n: 5,
      label: 'PDL-005',
      device: 'SW-HQ-ACC1',
      port: 'GigabitEthernet1/0/5',
      note: 'Sala stampa',
    });
    expect(all.rows.filter((r) => r.problems.length > 0).map((r) => r.n)).toEqual([22]);
    // The uplink of the switch, and the cable to the switch that is not in the client.
    expect(all.others).toHaveLength(2);
    expect(count(planSocketImport([cables], example))).toEqual({ new: 21 });
  });
});
