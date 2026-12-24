import { describe, expect, it } from 'vitest';
import {
  correlate,
  defaultItemHeight,
  deviceFront,
  deviceHeight,
  deviceType,
  deviceTypeKeys,
  DEVICE_TYPES_SOURCE,
  fits,
  fortigatePortUse,
  freeUnit,
  frontPorts,
  mergeRacks,
  moveItem,
  newRackId,
  placementsOf,
  rackFile,
  rackProblems,
  hostKey,
  sequenceLabels,
  socketOf,
  socketProblems,
  socketProposals,
  socketStatus,
  withSocket,
  type Rack,
  type RackFile,
} from '../src';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SAMPLES_DIR, sampleClient } from './helpers';

// The racks of a client (#31): heights from the model, the front of every device and the
// changes, with items that never end up on top of each other.

const rack = (items: Rack['items'], units = 12): Rack => ({
  id: 'r1',
  site: 'Sede',
  name: 'CED',
  units,
  items,
});

describe('Heights of the devices', () => {
  it('knows the models of the examples and of the typical clients', () => {
    expect(deviceHeight('FortiGate-60F')).toBe(1);
    expect(deviceHeight('FortiGate-100F')).toBe(1);
    expect(deviceHeight('FortiGate-120G')).toBe(1);
    expect(deviceHeight('FortiGate-1800F')).toBe(2);
    expect(deviceHeight('FortiGate-3700F')).toBe(3);
    expect(deviceHeight('FortiSwitch 248E-POE')).toBe(1);
    expect(deviceHeight('WS-C2960X-48FPD-L')).toBe(1);
    expect(deviceHeight('WS-C3850-48P')).toBe(1);
    expect(deviceHeight('C9300-48P')).toBe(1);
    expect(deviceHeight('C9200-24P')).toBe(1);
    expect(deviceHeight('Catalyst 1200/1300')).toBe(1);
    expect(deviceHeight('CBS250/CBS350')).toBe(1);
    expect(deviceHeight('Sx250/Sx350/Sx550X')).toBe(1);
  });

  it('asks by hand for the others', () => {
    expect(deviceHeight('PowerEdge R750')).toBeUndefined();
    expect(deviceHeight(undefined)).toBeUndefined();
  });

  it('gives the generic items a height to start from', () => {
    expect(defaultItemHeight('patch-panel', 24)).toBe(1);
    expect(defaultItemHeight('patch-panel', 48)).toBe(2);
    expect(defaultItemHeight('ups')).toBe(2);
    expect(defaultItemHeight('cable-manager')).toBe(1);
  });
});

describe('Front of the devices', () => {
  const inputs = sampleClient();
  const model = (hostname: string) => inputs.find((i) => i.hostname === hostname)!.model;

  it('draws every member of a stack with its own ports, the uplinks apart', () => {
    const core = model('SW-HQ-CORE');
    const second = frontPorts(core, 2);
    // The management port of the model is on every member; the configuration has it on one.
    expect(second.filter((p) => !p.mgmt).every((p) => p.interface!.position!.member === 2)).toBe(
      true,
    );
    expect(second.filter((p) => !p.uplink)).toHaveLength(48);
    expect(second.some((p) => p.uplink)).toBe(true);
    expect(second[0]).toMatchObject({ label: '1', uplink: false });
  });

  it('draws the physical ports of a FortiGate, also those only named in an aggregate', () => {
    const hq = model('FGT-HQ');
    const ports = frontPorts(hq);
    const names = ports.map((p) => p.name);
    expect(names).toContain('wan1');
    expect(names).toContain('x1');
    expect(ports.find((p) => p.name === 'x1')!.uplink).toBe(true);
    expect(ports.find((p) => p.name === 'port10')).toMatchObject({ label: '10', uplink: false });
    expect(ports.find((p) => p.name === 'wan1')?.label).toBe('W1');
    expect(ports.find((p) => p.name === 'x1')).toMatchObject({ label: 'X1', uplink: true });
    // Ports in natural order: port2 before port10.
    expect(names.indexOf('wan1')).toBeLessThan(names.indexOf('wan2'));
  });

  it('says how a port of a FortiGate is used: VLANs, address, aggregate', () => {
    const hq = model('FGT-HQ');
    const lagMember = frontPorts(hq).find((p) => fortigatePortUse(hq, p.name).lag);
    expect(lagMember).toBeDefined();
    const use = fortigatePortUse(hq, lagMember!.name);
    expect(use.vlans.length).toBeGreaterThan(0);
    expect(fortigatePortUse(hq, 'wan1').l3).toBe(true);
  });
});

describe('Fronts from the NetBox devicetype-library (#43)', () => {
  const inputs = sampleClient();
  const model = (hostname: string) => inputs.find((i) => i.hostname === hostname)!.model;

  it('keeps the source of the data, CC0, at a fixed commit', () => {
    expect(DEVICE_TYPES_SOURCE.license).toBe('CC0-1.0');
    expect(DEVICE_TYPES_SOURCE.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(DEVICE_TYPES_SOURCE.models).toBeGreaterThan(100);
  });

  it('finds the part number from the model as the app reads it', () => {
    expect(deviceTypeKeys('FortiGate-100F')[0]).toBe('FG-100F');
    expect(deviceTypeKeys('FGT60F')[0]).toBe('FG-60F');
    expect(deviceTypeKeys('FortiSwitch 248E-POE')[0]).toBe('FS-248E-POE');
    expect(deviceTypeKeys('FortiWiFi 40F')[0]).toBe('FWF-40F');
    expect(deviceTypeKeys('C3850-48P')).toContain('WS-C3850-48P');
    expect(deviceTypeKeys('SG350-28P')).toContain('SG350-28P-K9');
    expect(deviceTypeKeys('C9300-48P-A')).toContain('C9300-48P');
    expect(deviceType('Catalyst 9300-48P')?.key).toBe('C9300-48P');
    expect(deviceType('ASA5508')?.key).toBe('ASA5508-X');
    expect(deviceType('FPR-1010')?.key).toBe('FPR1010-NGFW-K9');
  });

  it('draws the ports of an ASA on the model of the library', () => {
    const front = deviceFront(model('FW-BR4'));
    expect(front.type?.key).toBe('ASA5508-X');
    expect(front.notInType).toEqual([]);
    expect(front.ports.find((p) => p.name === 'GigabitEthernet1/1')?.interface?.name).toBe(
      'GigabitEthernet1/1',
    );
    expect(front.ports.find((p) => p.name === 'Management1/1')).toMatchObject({ mgmt: true });
  });

  it('has the models of the examples; the families of the Small Business stay generic', () => {
    for (const { hostname, model: m } of inputs) {
      // A Gaia configuration, an Entities.xml, a Junos "display set", a config.xml and the
      // commands of an EdgeRouter do not say the model, nor does a Nexus or a fixed Aruba CX; the
      // UniFi and Omada gateways are not in the library.
      if (
        [
          'gaia',
          'sfos',
          'junos',
          'pfsense',
          'opnsense',
          'edgeos',
          'unifi',
          'omada',
          'nx-os',
          'comware',
          'aruba-instant',
          // Never in a rack by itself, like a site of Aruba Central, which is not a device.
          'fortimanager',
          'aruba-central',
        ].includes(m.os)
      )
        continue;
      if (m.os === 'aos-cx' && !m.model) continue;
      const generic = /\//.test(m.model ?? '');
      expect(!!deviceType(m.model), `${hostname} ${m.model}`).toBe(!generic);
    }
    expect(deviceType('PowerEdge R750')).toBeUndefined();
    expect(deviceType(undefined)).toBeUndefined();
  });

  it('takes the height from the library first', () => {
    expect(deviceType('FortiWiFi 40F')?.height).toBe(1);
    expect(deviceHeight('FortiWiFi 40F')).toBe(1);
    expect(deviceHeight('FortiSwitch 1048E')).toBe(1);
  });

  it('draws every port of a FortiGate model, also those the configuration does not have', () => {
    const front = deviceFront(model('FGT-HQ'));
    expect(front.type?.key).toBe('FG-100F');
    expect(front.consoles).toBe(1);
    const names = front.ports.map((p) => p.name);
    for (const n of ['port13', 'port20', 'x2', 'ha2', 'mgmt']) expect(names).toContain(n);
    expect(front.ports.find((p) => p.name === 'x1')).toMatchObject({ medium: 'sfp', uplink: true });
    expect(front.ports.find((p) => p.name === 'port13')).toMatchObject({
      medium: 'sfp',
      uplink: true,
    });
    expect(front.ports.find((p) => p.name === 'port5')).toMatchObject({
      medium: 'copper',
      uplink: false,
      label: '5',
    });
    expect(front.ports.find((p) => p.name === 'mgmt')).toMatchObject({ mgmt: true, uplink: true });
    expect(front.notInType).toEqual([]);
  });

  it('matches the ports of a Small Business by number when the names differ', () => {
    const sb = model('SW-BR2-ACC');
    const front = deviceFront({ ...sb, model: 'SG350-28P' });
    expect(front.type?.key).toBe('SG350-28P-K9');
    expect(front.ports.filter((p) => !p.uplink)).toHaveLength(24);
    expect(front.ports.find((p) => p.name === 'GigabitEthernet1/0/5')?.interface?.name).toBe(
      'GigabitEthernet1/0/5',
    );
    expect(front.ports.find((p) => p.name === 'GigabitEthernet1/0/25')).toMatchObject({
      medium: 'sfp',
      uplink: true,
    });
    expect(front.notInType).toEqual([]);
  });

  it('keeps the ports of the network modules, apart and without a problem', () => {
    const front = deviceFront(model('SW-HQ-CORE'), 1);
    expect(front.type?.modules).toBe(true);
    const module = front.ports.filter((p) => p.name.startsWith('TenGigabitEthernet1/1/'));
    expect(module.length).toBeGreaterThan(0);
    expect(module.every((p) => p.uplink && p.interface)).toBe(true);
    expect(front.notInType).toEqual([]);
  });

  it('reports the ports of the configuration that the model does not have', () => {
    // The configuration of the campus FortiGate names wan1 and wan2, which a 200F does not have.
    const campus = model('FGT-CAMPUS');
    const front = deviceFront(campus);
    expect(front.notInType).toEqual(['wan1', 'wan2']);
    expect(front.ports.find((p) => p.name === 'wan1')?.uplink).toBe(true);
    const r = rack([{ id: 'i1', kind: 'device', device: 'FGT-CAMPUS', unit: 1, height: 1 }]);
    expect(rackProblems(r, ['FGT-CAMPUS'], () => front.notInType)).toEqual([
      { kind: 'not-in-type', items: ['i1'], ports: ['wan1', 'wan2'] },
    ]);
    expect(rackProblems(r, ['FGT-CAMPUS'])).toEqual([]);
  });

  it('draws a model without the library from the configuration, as before', () => {
    const front = deviceFront(model('SW-HQ-ACC3'), 1);
    expect(front.type).toBeUndefined();
    expect(front.consoles).toBe(0);
    expect(front.ports.every((p) => p.interface && p.medium === undefined)).toBe(true);
  });
});

describe('Changes to the racks', () => {
  const items: Rack['items'] = [
    { id: 'i1', kind: 'device', device: 'FGT-HQ', unit: 10, height: 1 },
    { id: 'i2', kind: 'ups', unit: 1, height: 2 },
  ];

  it('places an item only on free units inside the rack', () => {
    const r = rack(items);
    expect(fits(r, 10, 1)).toBe(false);
    expect(fits(r, 9, 2)).toBe(false);
    expect(fits(r, 11, 2)).toBe(true);
    expect(fits(r, 12, 2)).toBe(false);
    expect(fits(r, 0, 1)).toBe(false);
    expect(fits(r, 10, 1, 'i1')).toBe(true);
    expect(freeUnit(r, 2)).toBe(11);
    expect(freeUnit(rack(items, 3), 2)).toBeNull();
  });

  it('moves an item only where it fits', () => {
    const file: RackFile = { racks: [rack(items)] };
    expect(moveItem(file, 'r1', 'i1', 5).racks![0]!.items[0]!.unit).toBe(5);
    expect(moveItem(file, 'r1', 'i1', 2).racks![0]!.items[0]!.unit).toBe(10);
  });

  it('finds what does not add up: outside, on top of each other, devices no longer there', () => {
    const r = rack([
      ...items,
      { id: 'i3', kind: 'blank', unit: 10, height: 1 },
      { id: 'i4', kind: 'shelf', unit: 12, height: 2 },
    ]);
    expect(rackProblems(r, ['fgt-hq'])).toEqual([
      { kind: 'outside', items: ['i4'] },
      { kind: 'overlap', items: ['i1', 'i3'] },
    ]);
    expect(rackProblems(r, [])).toContainEqual({ kind: 'missing-device', items: ['i1'] });
  });

  it('finds the places of a device in every rack, whatever the case of its hostname', () => {
    const file: RackFile = { racks: [rack(items)] };
    expect(placementsOf(file, 'fgt-hq').map((p) => p.item.id)).toEqual(['i1']);
  });

  it('writes only what is there, and adds the racks of the tab to those of the client', () => {
    expect(rackFile({ racks: [] })).toEqual({ format: 'ncv-rack', version: 1 });
    const base: RackFile = { racks: [rack(items), { ...rack([]), id: 'r2' }] };
    const merged = mergeRacks(base, { racks: [{ ...rack([]), name: 'Nuovo' }] });
    expect(merged.racks!.map((r) => `${r.id} ${r.name}`)).toEqual(['r2 CED', 'r1 Nuovo']);
    expect(newRackId('r', ['r1', 'r2'])).toBe('r3');
  });

  it('has the racks of the example client inside, without overlaps, on the devices there', () => {
    const file = JSON.parse(
      readFileSync(join(SAMPLES_DIR, 'rack-esempio.json'), 'utf8'),
    ) as RackFile;
    const infra = correlate(sampleClient());
    const hostnames = infra.devices.map((d) => d.hostname);
    const problems = file.racks!.flatMap((r) => rackProblems(r, hostnames));
    // Only the switch of the old warehouse, no longer in the client: a problem on purpose.
    expect(problems).toEqual([{ kind: 'missing-device', items: ['i20'] }]);
    for (const r of file.racks!) {
      expect(
        infra.sites.some((s) => s.name === r.site),
        r.site,
      ).toBe(true);
      for (const i of r.items.filter((x) => x.kind === 'device' && x.device !== 'SW-HQ-MAG')) {
        const device = infra.devices.find((d) => d.hostname === i.device)!;
        expect(i.height, i.device).toBe(deviceHeight(device.model));
      }
    }
    expect(placementsOf(file, 'SW-HQ-CORE').map((p) => p.item.member)).toEqual([1, 2, 3]);
  });
});

describe('Sockets of the patch panels (#32)', () => {
  const example = () =>
    JSON.parse(readFileSync(join(SAMPLES_DIR, 'rack-esempio.json'), 'utf8')) as RackFile;
  const inputs = sampleClient();
  const infra = correlate(inputs);
  const sede = infra.sites.find((s) => s.name === 'Sede')!;
  const devices = inputs
    .filter((i) => sede.devices.includes(hostKey(i.hostname!)))
    .map((i) => ({ hostname: i.hostname!, model: i.model }));
  const panel = (file: RackFile, label: string) => {
    for (const r of file.racks!) {
      const item = r.items.find((i) => i.label === label);
      if (item) return { rack: r, item };
    }
    throw new Error(label);
  };

  it('keeps what is known of every socket, and nothing for a socket with nothing', () => {
    const file: RackFile = {
      racks: [rack([{ id: 'p', kind: 'patch-panel', unit: 1, height: 1, ports: 24 }])],
    };
    let next = withSocket(file, 'r1', 'p', 3, (s) => ({ ...s, label: ' PDL-3 ' }));
    next = withSocket(next, 'r1', 'p', 1, (s) => ({ ...s, device: 'SW-A', port: 'Gi1/0/1' }));
    next = withSocket(next, 'r1', 'p', 2, (s) => ({ ...s, free: true }));
    next = withSocket(next, 'r1', 'p', 30, (s) => ({ ...s, free: true }));
    const item = next.racks![0]!.items[0]!;
    expect(item.sockets).toEqual([
      { n: 1, device: 'SW-A', port: 'Gi1/0/1' },
      { n: 2, free: true },
      { n: 3, label: 'PDL-3' },
    ]);
    expect([1, 2, 3, 4].map((n) => socketStatus(socketOf(item, n)))).toEqual([
      'linked',
      'free',
      'unknown',
      'unknown',
    ]);
    // Linked again, the socket is no longer free; emptied, it leaves the file.
    next = withSocket(next, 'r1', 'p', 2, (s) => ({
      ...s,
      free: undefined,
      device: 'SW-A',
      port: 'Gi1/0/2',
    }));
    expect(socketOf(next.racks![0]!.items[0]!, 2)).toEqual({
      n: 2,
      device: 'SW-A',
      port: 'Gi1/0/2',
    });
    for (const n of [1, 2, 3]) next = withSocket(next, 'r1', 'p', n, () => ({ n }));
    expect(next.racks![0]!.items[0]!.sockets).toBeUndefined();
  });

  it('writes labels in sequence', () => {
    expect(sequenceLabels(3, 'PDL-', 101)).toEqual([
      { n: 1, label: 'PDL-101' },
      { n: 2, label: 'PDL-102' },
      { n: 3, label: 'PDL-103' },
    ]);
    expect(sequenceLabels(2, 'P', 1, 2).map((s) => s.label)).toEqual(['P01', 'P02']);
  });

  it('proposes the ports whose description has the label of the socket, the strongest first', () => {
    const file = example();
    const { rack: r, item } = panel(file, 'PP-1C');
    const proposals = socketProposals(file, r, item, devices);
    expect(proposals.get(11)![0]).toMatchObject({
      device: 'SW-HQ-ACC3',
      port: 'GigabitEthernet2/0/11',
      reason: 'label',
      description: 'PDL-211',
    });
    // AP-220 has the number of PDL-220.
    expect(proposals.get(20)![0]).toMatchObject({
      port: 'GigabitEthernet2/0/20',
      reason: 'number',
    });
    // The same port also in order, below the stack member: proposed once.
    expect(
      proposals
        .get(11)!
        .filter((p) => p.device === 'SW-HQ-ACC3' && p.port === 'GigabitEthernet2/0/11'),
    ).toHaveLength(1);
    // Weaker: a port of the core switch whose description ends with the same number (SRV-211).
    expect(proposals.get(11)![1]).toMatchObject({ device: 'SW-HQ-CORE', reason: 'number' });
  });

  it('proposes in order the ports of the switch below the panels, from the top panel', () => {
    const file = example();
    const a = panel(file, 'PP-1A');
    const b = panel(file, 'PP-1B');
    expect(socketProposals(file, a.rack, a.item, devices).get(1)).toEqual([
      { device: 'SW-HQ-ACC1', port: 'GigabitEthernet1/0/1', reason: 'order' },
    ]);
    expect(socketProposals(file, b.rack, b.item, devices).get(1)).toEqual([
      { device: 'SW-HQ-ACC1', port: 'GigabitEthernet1/0/25', reason: 'order' },
    ]);
  });

  it('never proposes a port that is behind another socket', () => {
    const file = example();
    const a = panel(file, 'PP-1A');
    const taken = withSocket(file, a.rack.id, a.item.id, 5, (s) => ({
      ...s,
      device: 'SW-HQ-ACC3',
      port: 'GigabitEthernet2/0/11',
    }));
    const c = panel(taken, 'PP-1C');
    const ports = (socketProposals(taken, c.rack, c.item, devices).get(11) ?? []).map(
      (p) => p.port,
    );
    expect(ports).not.toContain('SW-HQ-ACC3 GigabitEthernet2/0/11');
  });

  it('reads the label of the panel and the number of the socket in a description', () => {
    const acc3 = devices.find((d) => d.hostname === 'SW-HQ-ACC3')!;
    const model = structuredClone(acc3.model);
    model.interfaces.find((i) => i.name === 'GigabitEthernet1/0/3')!.description =
      'pp-x/05 sala riunioni';
    const file: RackFile = {
      racks: [
        rack([{ id: 'p', kind: 'patch-panel', unit: 12, height: 1, ports: 24, label: 'PP-X' }]),
      ],
    };
    const proposals = socketProposals(file, file.racks![0]!, file.racks![0]!.items[0]!, [
      { hostname: 'SW-HQ-ACC3', model },
    ]);
    expect(proposals.get(5)).toEqual([
      {
        device: 'SW-HQ-ACC3',
        port: 'GigabitEthernet1/0/3',
        reason: 'panel',
        description: 'pp-x/05 sala riunioni',
      },
    ]);
    expect(proposals.get(50)).toBeUndefined();
  });

  it('says when two sockets have the same port, or a port that is not there', () => {
    const file = example();
    expect(
      socketProblems(
        file,
        (h) => inputs.find((i) => i.hostname === h)?.model.interfaces.map((i) => i.name) ?? null,
      ),
    ).toEqual([]);
    const a = panel(file, 'PP-1A');
    let wrong = withSocket(file, a.rack.id, a.item.id, 1, (s) => ({
      ...s,
      device: 'SW-HQ-ACC3',
      port: 'GigabitEthernet2/0/1',
    }));
    wrong = withSocket(wrong, a.rack.id, a.item.id, 2, (s) => ({
      ...s,
      device: 'SW-HQ-ACC3',
      port: 'Gi9/9/9',
    }));
    wrong = withSocket(wrong, a.rack.id, a.item.id, 3, (s) => ({
      ...s,
      device: 'SW-OLD',
      port: 'Gi1/0/1',
    }));
    const ports = frontPorts(devices.find((d) => d.hostname === 'SW-HQ-ACC3')!.model, 2).map(
      (p) => p.name,
    );
    const problems = socketProblems(wrong, (h) =>
      h === 'SW-HQ-ACC3'
        ? ports
        : (inputs.find((i) => i.hostname === h)?.model.interfaces.map((i) => i.name) ?? null),
    );
    expect(problems.map((p) => `${p.kind} ${p.item} ${p.n}`).sort()).toEqual([
      'missing-device i12 3',
      'port-twice i12 1',
      'port-twice i29 1',
      'unknown-port i12 2',
    ]);
  });
});
