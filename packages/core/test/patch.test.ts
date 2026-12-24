import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkArrivals,
  convertSwitch,
  donePlan,
  emptySwitchPlan,
  mergeStates,
  patchList,
  racksAfter,
  readShowFile,
  showsAfter,
  socketProblems,
  splitLines,
  switchPlanOf,
  verifySwitch,
  type Arrival,
  type DeviceState,
  type MigrationFile,
  type RackFile,
  type SwitchPlan,
  type SwitchSource,
} from '../src';
import { SAMPLES_DIR, sampleModel } from './helpers';

// The patch list and the check after the change (#100), on the two switches of a branch of the
// samples that become one stack.

const text = (rel: string) => readFileSync(join(SAMPLES_DIR, rel), 'utf8');
const shows = (body: string) => readShowFile(splitLines(body));
const sources: SwitchSource[] = [
  'tplink/sw-br7-acc-t2600g-52ts.txt',
  'tplink/sw-br7-dmz-tl-sg3428xmp.txt',
].map((rel) => {
  const model = sampleModel(rel);
  return { key: model.hostname!.toLowerCase(), model };
});
const racks = JSON.parse(text('rack-esempio.json')) as RackFile;
const plan = switchPlanOf(
  JSON.parse(text('migrazione-esempio.json')) as MigrationFile,
  'sw-br7-acc',
);
const internal = ['sw-br7-acc|GigabitEthernet1/0/46', 'sw-br7-dmz|GigabitEthernet1/0/24'];
const convert = (p: SwitchPlan = plan, file: RackFile = racks) =>
  convertSwitch({ sources, plan: p, racks: file, internal });
const before = new Map<string, DeviceState>([
  ['sw-br7-acc', shows(text('show/sw-br7-acc_sessione.txt')).state],
  ['sw-br7-dmz', shows(text('show/sw-br7-dmz_sessione.txt')).state],
]);
const after = shows(text('dopo/sw-br7-core_dopo.txt'));
const gi = (n: number) => `GigabitEthernet1/0/${n}`;
const ofPort = (list: Arrival[], device: string, n: number) =>
  list.find((a) => a.id === `${device}|${gi(n)}`)!;

describe('patch list', () => {
  const groups = patchList(convert(), racks, before);

  it('has a row for every cable, by rack, from the top', () => {
    expect(groups.map((g) => g.rack)).toEqual([
      { id: 'r4', name: 'Rack filiale', site: 'Filiale 7' },
    ]);
    const rows = groups[0]!.rows;
    expect(rows.map((r) => r.kind)).toEqual([
      ...Array<string>(33).fill('socket'),
      ...Array<string>(7).fill('direct'),
      'remove',
    ]);
    expect(rows[0]).toEqual({
      id: `sw-br7-acc|${gi(13)}`,
      kind: 'socket',
      device: 'SW-BR7-ACC',
      port: gi(13),
      target: '1/1/1',
      member: 1,
      panel: 'PP-7A',
      n: 1,
      label: 'PDL-701',
      vlan: 10,
      length: 0.5,
    });
    expect(rows.slice(0, 33).map((r) => `${r.panel} ${r.n}`)).toEqual([
      ...Array.from({ length: 23 }, (_, i) => `PP-7A ${i + 1}`),
      ...Array.from({ length: 10 }, (_, i) => `PP-7B ${i + 1}`),
    ]);
  });

  it('has the cables without a socket, and once those between the old switches', () => {
    const rows = groups[0]!.rows;
    expect(rows.find((r) => r.port === gi(47))).toMatchObject({
      kind: 'direct',
      target: '1/1/47',
      peer: 'FW-BR7 ge-0/0/2',
    });
    const removed = rows.at(-1)!;
    expect(removed).toMatchObject({
      device: 'SW-BR7-ACC',
      port: gi(46),
      peer: 'SW-BR7-DMZ Gi1/0/24',
    });
    expect(removed.target).toBeUndefined();
  });

  it('takes away the cable of a port that is not carried', () => {
    const skip = { ...plan, ports: { 'sw-br7-acc': { [gi(13)]: { skip: true } } } };
    const row = patchList(convert(skip), racks)[0]!.rows.find((r) => r.port === gi(13))!;
    expect(row).toMatchObject({ kind: 'remove', label: 'PDL-701' });
    expect(row.target).toBeUndefined();
  });

  it('works without racks', () => {
    const [group, ...rest] = patchList(convertSwitch({ sources, plan, internal }), {});
    expect(rest).toEqual([]);
    expect(group!.rack).toBeUndefined();
    expect(group!.rows.every((r) => r.kind !== 'socket')).toBe(true);
  });
});

describe('check after the change', () => {
  const result = convert();

  it('recognises the shows of the new switch by its name', () => {
    const files = [
      { id: 'a', hostname: 'sw-br7-core', state: after.state },
      { id: 'b', hostname: 'SW-BR7-ACC', state: before.get('sw-br7-acc')! },
      { id: 'c', state: after.state },
    ];
    expect(showsAfter(result, files)).toEqual(['a']);
  });

  it('tells the two apart by their ports when the name is the same', () => {
    const same = convert({ ...plan, target: { ...plan.target, hostname: 'SW-BR7-ACC' } });
    const files = [
      { id: 'old', hostname: 'SW-BR7-ACC', state: before.get('sw-br7-acc')! },
      { id: 'new', hostname: 'SW-BR7-ACC', state: after.state },
    ];
    expect(showsAfter(same, files)).toEqual(['new']);
    // A TP-Link and a Catalyst both have GigabitEthernet1/0/1: the user has to say.
    const target: SwitchPlan = {
      ...emptySwitchPlan('ios-xe'),
      target: { os: 'ios-xe', members: [{ model: 'C9300-48P' }] },
    };
    const twins = convertSwitch({ sources: sources.slice(0, 1), plan: target });
    expect(showsAfter(twins, [files[0]!, { ...files[0]!, id: 'other' }])).toEqual([]);
  });

  it('gives every cable an outcome with its proof', () => {
    const report = checkArrivals(result, before, after.state);
    expect(report.summary).toEqual({
      confirmed: 11,
      elsewhere: 1,
      link: 4,
      absent: 1,
      quiet: 23,
      unknown: 0,
    });
    const at = (device: string, n: number) => ofPort(report.arrivals, device, n);
    expect(at('sw-br7-acc', 47)).toMatchObject({
      outcome: 'confirmed',
      proof: { kind: 'neighbor', value: 'FW-BR7 ge-0/0/2' },
    });
    expect(at('sw-br7-acc', 20).proof).toEqual({ kind: 'mac', value: '00:00:5e:00:53:81' });
    expect(at('sw-br7-acc', 12)).toMatchObject({
      target: '1/1/37',
      outcome: 'elsewhere',
      seenOn: '1/1/38',
      proof: { kind: 'mac', value: '00:00:5e:00:53:29' },
    });
    expect(at('sw-br7-acc', 2)).toEqual({
      id: `sw-br7-acc|${gi(2)}`,
      target: '1/1/27',
      outcome: 'link',
    });
    expect(at('sw-br7-dmz', 6).outcome).toBe('absent');
    expect(at('sw-br7-acc', 13).outcome).toBe('quiet');
    // The cable between the old switches is not looked for.
    expect(at('sw-br7-acc', 46)).toBeUndefined();
    // The links of the stack; not 1/1/38, already told with its cable.
    expect(report.extra).toEqual(
      ['1/1/49', '1/1/50', '2/1/49', '2/1/50'].map((port) => ({ port })),
    );
    expect(report.blind).toEqual([]);
  });

  it('knows the neighbour that went on another port', () => {
    const state = {
      ...after.state,
      neighbors: after.state.neighbors.map((n) =>
        n.local === '1/1/47' ? { ...n, local: '1/1/46' } : n,
      ),
    };
    expect(ofPort(checkArrivals(result, before, state).arrivals, 'sw-br7-acc', 47)).toMatchObject({
      outcome: 'elsewhere',
      seenOn: '1/1/46',
    });
  });

  it('finds the addresses of an aggregate on its ports, but not on one that is down', () => {
    const lagOnly = { ...after.state, neighbors: [] };
    expect(ofPort(checkArrivals(result, before, lagOnly).arrivals, 'sw-br7-dmz', 1)).toMatchObject({
      outcome: 'confirmed',
      proof: { kind: 'mac' },
    });
    const down = {
      ...lagOnly,
      ports: lagOnly.ports.map((p) =>
        p.name === '2/1/4' ? { ...p, status: 'notconnect' as const } : p,
      ),
    };
    expect(ofPort(checkArrivals(result, before, down).arrivals, 'sw-br7-dmz', 1).outcome).toBe(
      'absent',
    );
  });

  it('says only what it can without the shows of before, or of the ports', () => {
    const blind = checkArrivals(result, new Map(), after.state);
    expect(blind.blind).toEqual(['SW-BR7-ACC', 'SW-BR7-DMZ']);
    expect(blind.summary.confirmed).toBe(0);
    expect(ofPort(blind.arrivals, 'sw-br7-acc', 47).outcome).toBe('link');
    expect(ofPort(blind.arrivals, 'sw-br7-acc', 13).outcome).toBe('unknown');
    const empty = checkArrivals(result, before, mergeStates([]));
    expect(empty.summary.unknown).toBe(empty.arrivals.length);
  });
});

describe('the racks once the work is done', () => {
  const result = convert();
  const updated = racksAfter(racks, sources, result.target, result.cabling!);
  const done = donePlan(plan, result, '2026-12-23T18:00:00.000Z');
  const again = convert(done, updated);

  it('keeps ports, configuration and patch list as they were', () => {
    expect(again.config).toBe(result.config);
    const chosen = (r: typeof result) =>
      Object.fromEntries(
        Object.entries(r.choices).flatMap(([id, c]) => (c.port ? [[id, c.port]] : [])),
      );
    expect(chosen(again)).toEqual(chosen(result));
    expect(patchList(again, updated, before)).toEqual(patchList(result, racks, before));
    expect(verifySwitch(again, sources).summary.different).toBe(0);
    expect(checkArrivals(again, before, after.state)).toEqual(
      checkArrivals(result, before, after.state),
    );
  });

  it('keeps the places of the members and the cables', () => {
    const place = (r: typeof result) =>
      r.cabling!.places.map((p) => [p.member, p.rack, p.unit, p.height]);
    expect(place(again)).toEqual(place(result));
    const ends = (r: typeof result) => r.cabling!.cables.map((c) => [c.id, c.target, c.after]);
    expect(ends(again)).toEqual(ends(result));
    expect(again.cabling!.crossings.after).toBe(result.cabling!.crossings.after);
  });

  it('does not take the new ports for old ones when the names are the same', () => {
    // A TP-Link and a Catalyst with the same hostname and the same names of ports.
    const one = sources.slice(0, 1);
    const own: SwitchPlan = {
      target: { os: 'ios-xe', members: [{ model: 'C9300-48P' }] },
      cabling: 'column',
      ports: {},
    };
    const first = convertSwitch({ sources: one, plan: own, racks });
    const file = racksAfter(racks, one, first.target, first.cabling!);
    const fixed = donePlan(own, first, '2026-12-23T18:00:00.000Z');
    const second = convertSwitch({ sources: one, plan: fixed, racks: file });
    expect(second.config).toBe(first.config);
    expect(patchList(second, file)).toEqual(patchList(first, racks));
  });

  it('says once that the new switch has no configuration yet', () => {
    expect(socketProblems(updated, () => null).filter((p) => p.rack === 'r4')).toEqual([]);
  });
});
