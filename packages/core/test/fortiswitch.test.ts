import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildModel,
  commandId,
  correlate,
  formatVlanSet,
  hasMacTable,
  withManagedSwitches,
  modelHints,
  readShowFile,
  splitLines,
} from '../src';
import { readSampleText, sampleClient, sampleModel } from './helpers';

// FortiSwitchOS read on the switch itself (#41): the ports with their VLANs as numbers, the
// trunks, the VLANs, the management interfaces and the routes.

const DC = 'fortiswitch/fsw-dc-01-124f-fortiswitchos-7.6.conf';

function read(text: string) {
  const analysis = analyzeText(text);
  return buildModel(splitLines(text), analysis.tree, modelHints(analysis.detection))!;
}

describe('FortiSwitchOS driver (#41)', () => {
  it('recognises a FortiSwitch from its header and reads it as a switch', () => {
    const m = sampleModel(DC);
    expect(m.os).toBe('fortiswitchos');
    expect(m.vendor).toBe('fortinet');
    expect(m.model).toBe('FortiSwitch 124F-FPOE');
    expect(m.version).toBe('7.6.2');
    expect(m.hostname).toBe('FSW-DC-01');
    expect(m.location?.text).toBe('Datacenter - rack R1');
    expect(m.management).toEqual({ ip: '10.40.100.2', interface: 'VL100-SERVER' });
    expect(m.discovery?.lldp).toBe(true);
  });

  it('reads the ports with their VLANs, PoE, state and position', () => {
    const m = sampleModel(DC);
    const port = (name: string) => m.interfaces.find((i) => i.name === name)!;
    expect(port('port1')).toMatchObject({
      kind: 'physical',
      description: 'SRV-DC-01',
      shutdown: false,
      switchport: { mode: 'access', accessVlan: 100 },
      poe: { mode: 'never' },
      position: { member: 1, slot: 0, port: 1, uplink: false },
    });
    expect(port('port9').switchport).toEqual({ mode: 'access', accessVlan: 110 });
    const hv = port('port11').switchport!;
    expect(hv.mode).toBe('trunk');
    expect(hv.nativeVlan).toBe(100);
    expect(formatVlanSet(hv.allowed!)).toBe('110,120');
    expect(port('port12').shutdown).toBe(true);
    expect(port('port21').poe).toEqual({ mode: 'auto' });
    expect(port('port28')).toMatchObject({ description: 'FGT-DC x1', speed: '10000full' });
    expect(port('port28').position?.uplink).toBe(true);
    expect(port('port1').discovery).toEqual({ lldpTransmit: true, lldpReceive: true });
  });

  it('reads the trunks, their members and the VLANs of the trunk', () => {
    const m = sampleModel(DC);
    const trunk = m.interfaces.find((i) => i.name === 'TRUNK-HV02')!;
    expect(trunk.kind).toBe('lag');
    expect(trunk.members).toEqual(['port25', 'port26']);
    expect(trunk.switchport?.mode).toBe('trunk');
    expect(formatVlanSet(trunk.switchport!.allowed!)).toBe('110-120');
    const member = m.interfaces.find((i) => i.name === 'port25')!;
    expect(member.lag).toEqual({ group: 'TRUNK-HV02', mode: 'active' });
    expect(member.switchport).toBeUndefined();
    expect(m.features).toEqual(['lag', 'poe']);
  });

  it('reads the VLANs, the interfaces of the system and the routes', () => {
    const m = sampleModel(DC);
    expect(m.vlans.map((v) => `${v.id} ${v.name ?? ''}${v.implicit ? ' (implicit)' : ''}`)).toEqual(
      ['1  (implicit)', '100 SERVER', '110 STORAGE', '120 VMOTION'],
    );
    const svi = m.interfaces.find((i) => i.name === 'VL100-SERVER')!;
    expect(svi).toMatchObject({
      kind: 'svi',
      vlanId: 100,
      parent: 'internal',
      ipv4: [{ ip: '10.40.100.2', prefix: 24 }],
    });
    expect(m.interfaces.find((i) => i.name === 'mgmt')).toMatchObject({
      kind: 'management',
      shutdown: true,
    });
    expect(m.contexts[0]!.routing.statics).toMatchObject([
      { dst: { ip: '0.0.0.0', prefix: 0 }, gateway: '10.40.100.1', device: 'VL100-SERVER' },
    ]);
    // The password of the administrator is ignored on purpose, never read.
    expect(m.coverage.ignored).toBeGreaterThan(0);
  });

  it('recognises a pasted configuration of a FortiSwitch from its ports', () => {
    const m = read(
      [
        'config system global',
        '    set hostname "FSW-TEST"',
        'end',
        'config switch physical-port',
        '    edit "port1"',
        '        set description "PC"',
        '    next',
        'end',
        'config switch interface',
        '    edit "port1"',
        '        set native-vlan 10',
        '        set allowed-vlans 20',
        '        set untagged-vlans 30',
        '    next',
        'end',
        '',
      ].join('\n'),
    );
    expect(m.os).toBe('fortiswitchos');
    const p = m.interfaces[0]!;
    expect(p.switchport?.mode).toBe('trunk');
    expect(formatVlanSet(p.switchport!.allowed!)).toBe('20');
    expect(formatVlanSet(p.switchport!.untagged!)).toBe('30');
  });
});

describe('the quarantine VLAN a FortiGate puts on the ports (#143)', () => {
  const port = (lines: string[], vlans: string[] = []) =>
    read(
      [
        'config system global',
        '    set hostname "FSW-TEST"',
        'end',
        ...vlans,
        'config switch physical-port',
        '    edit "port1"',
        '    next',
        'end',
        'config switch interface',
        '    edit "port1"',
        ...lines.map((l) => `        ${l}`),
        '    next',
        'end',
        '',
      ].join('\n'),
    ).interfaces[0]!.switchport!;
  const quarantine = ['set native-vlan 10', 'set allowed-vlans 4093', 'set untagged-vlans 4093'];

  it('leaves an access port an access port', () => {
    expect(port(quarantine)).toEqual({ mode: 'access', accessVlan: 10, quarantine: 4093 });
  });

  it('is a VLAN like the others when it has another name', () => {
    const vlans = [
      'config switch vlan',
      '    edit 4093',
      '        set description "OSPITI"',
      '    next',
      'end',
    ];
    const sp = port(quarantine, vlans);
    expect(sp.quarantine).toBeUndefined();
    expect(formatVlanSet(sp.untagged!)).toBe('4093');
  });
});

describe('commands of a FortiSwitch and of the FortiGate for its FortiSwitches (#41)', () => {
  const show = (rel: string) => {
    const text = readSampleText(rel);
    return { detection: analyzeText(text).detection, file: readShowFile(splitLines(text)) };
  };

  it('knows the commands, also with a serial number after them', () => {
    expect(commandId('diag switch mac-address list')).toBe('diagnose switch mac-address list');
    expect(commandId('get switch lldp neighbors-summary')).toBe(
      'get switch lldp neighbors-summary',
    );
    expect(commandId('diagnose switch-controller switch-info lldp neighbors-summary')).toBe(
      'diagnose switch-controller switch-info lldp',
    );
    expect(commandId('diagnose switch-controller switch-info poe summary S248EPTF20000001')).toBe(
      'diagnose switch-controller switch-info poe',
    );
    expect(commandId('diagnose switch-controller switch-info mac-table S248EPTF20000001')).toBe(
      'diagnose switch-controller switch-info mac-table',
    );
    expect(commandId('get system status now')).toBeUndefined();
  });

  it('reads the session of a FortiSwitch: status, ports, MACs, LLDP and PoE', () => {
    const { detection, file } = show('show/fsw-dc-01_sessione.txt');
    expect(detection.os?.value).toBe('fortiswitchos');
    expect(detection.model?.value).toBe('FortiSwitch 124F-FPOE');
    expect(file.outputs.every((o) => o.read)).toBe(true);
    const s = file.state;
    expect(s.hostname).toBe('FSW-DC-01');
    expect(s.serials).toEqual(['S124FFTF23000101']);
    expect(s.version).toBe('7.6.2');
    expect(s.model).toBe('FortiSwitch 124F-FPOE');
    expect(s.ports).toHaveLength(28);
    expect(s.ports[0]).toMatchObject({ name: 'port1', status: 'up', vlan: '100', speed: '1G' });
    expect(s.ports.find((p) => p.name === 'port12')?.status).toBe('down');
    // A MAC on a member of a trunk belongs to the trunk.
    expect(s.macs.filter((m) => m.port === 'TRUNK-HV02')).toHaveLength(3);
    expect(s.macs.find((m) => m.port === 'port1')).toMatchObject({
      mac: '00:00:5e:00:53:d1',
      vlan: 100,
      type: 'dynamic',
    });
    // It is the MAC table of the switch: the configured ports without MACs are said.
    expect(hasMacTable(s)).toBe(true);
    expect(s.neighbors.map((n) => `${n.local} ${n.device} ${n.port} ${n.ip ?? ''}`)).toEqual([
      'port28 FGT-DC x1 10.40.100.1',
      'port11 HV-DC-01 vmnic0 ',
      'port22 AP-SALA-R1 eth0 ',
    ]);
    expect(s.neighbors[0]!.description).toMatch(/^FortiGate-120G/);
    expect(s.poe.filter((p) => p.watts! > 0)).toMatchObject([
      { port: 'port21', oper: 'Delivering Power', watts: 5.9, class: '3', maxWatts: 30 },
      { port: 'port22', oper: 'Delivering Power', watts: 7.8, class: '4' },
    ]);
  });

  it('reads LLDP and PoE of the managed FortiSwitches from the FortiGate, switch by switch', () => {
    const { file } = show('show/fgt-campus_sessione.txt');
    const s = file.state;
    expect(s.switchNeighbors.map((n) => `${n.switch} ${n.local} ${n.device} ${n.port}`)).toEqual([
      'S248EPTF20000001 port47 FSW-CAMPUS-02 port47',
      'S248EPTF20000001 port48 FSW-CAMPUS-02 port48',
      'S248EPTF20000002 port47 FSW-CAMPUS-01 port47',
      'S248EPTF20000002 port48 FSW-CAMPUS-01 port48',
    ]);
    expect(s.switchPoe.filter((p) => p.switch === 'S248EPTF20000002').map((p) => p.port)).toEqual([
      'port1',
      'port10',
      'port12',
      'port24',
    ]);
    expect(s.managedSwitches[0]!.version).toBe('v7.6.2 (1103)');
  });

  it('reads the summary of the LLDP neighbours on the FortiSwitch', () => {
    const { file } = show('show/fsw-campus-02_sessione.txt');
    expect(file.state.serials).toEqual(['S248EPTF20000002']);
    expect(file.state.neighbors.map((n) => `${n.local} ${n.device}`)).toEqual([
      'port47 FSW-CAMPUS-01',
      'port48 FSW-CAMPUS-01',
    ]);
  });
});

describe('the same FortiSwitch from its FortiGate and from itself (#41)', () => {
  const client = sampleClient();
  const infra = correlate(client);
  const OWN = 'fortiswitch/fsw-campus-01-248e-fortiswitchos-7.6.conf';

  it('joins the own configuration of a managed switch to the switch of its FortiGate', () => {
    const inputs = withManagedSwitches(client);
    // One device for FSW-CAMPUS-01: the one of the FortiGate, with the own file beside.
    const campus1 = inputs.filter((i) => i.hostname === 'FSW-CAMPUS-01');
    expect(campus1).toHaveLength(1);
    const sw = campus1[0]!;
    expect(sw.managedBy).toBe('FGT-CAMPUS');
    expect(sw.file).toBe('fortigate/fgt-campus-200f-fortios-7.6.conf');
    expect(sw.own?.file).toBe(OWN);
    // The ports are the ones of the FortiGate: port5 in VLAN 20, as the FortiGate pushes it.
    expect(sw.model.interfaces.find((i) => i.name === 'port5')?.switchport).toEqual({
      mode: 'access',
      accessVlan: 20,
      quarantine: 4093,
    });
    // The switch adds what only it says, without lines: they are in another file.
    expect(sw.model.version).toBe('7.6.2');
    const mgmt = sw.model.interfaces.find((i) => i.name === 'mgmt');
    expect(mgmt).toMatchObject({ kind: 'management', src: [] });
    expect(sw.model.location?.text).toBe(sw.own?.model.location?.text);
    const device = infra.devices.find((d) => d.key === 'fsw-campus-01')!;
    expect(device).toMatchObject({ managedBy: 'fgt-campus', ownFile: OWN, version: '7.6.2' });
  });

  it('gives a managed switch the shows taken on it, by hostname or serial number', () => {
    const inputs = withManagedSwitches(client);
    const fgt = client.find((i) => i.hostname === 'FGT-CAMPUS')!;
    expect(Object.keys(fgt.switchStates ?? {})).toEqual(['S248EPTF20000002']);
    const state = inputs.find((i) => i.hostname === 'FSW-CAMPUS-02')!.state!;
    expect(state.managed).toBe(true);
    expect(state.commands.map((c) => c.file)).toContain('show/fsw-campus-02_sessione.txt');
    // The ports seen on the switch, beside the MACs and the LLDP the FortiGate shows.
    expect(state.ports.length).toBeGreaterThan(0);
    expect(state.neighbors.map((n) => `${n.local} ${n.device}`)).toContain('port47 FSW-CAMPUS-01');
  });

  it('says the ports the FortiGate and the switch do not set the same way', () => {
    const own = infra.problems.filter((p) => p.code.startsWith('fortiswitch-'));
    expect(own.map((p) => `${p.code} ${p.values.port}`)).toEqual([
      'fortiswitch-status port50',
      'fortiswitch-vlans port5',
    ]);
    expect(own[1]!.values).toMatchObject({
      fortigate: 'FGT-CAMPUS',
      untaggedA: '20',
      taggedA: '—',
      untaggedB: '10',
      taggedB: '20',
    });
    // The lines of both: the FortiGate, and the own configuration of the switch.
    expect(own[1]!.evidence.map((e) => e.file ?? 'fortigate')).toEqual(['fortigate', OWN]);
    expect(own[1]!.evidence[1]!.config).toBe(true);
  });

  it('reads a FortiSwitch without a FortiGate as a switch of its own', () => {
    const dc = infra.devices.find((d) => d.key === 'fsw-dc-01')!;
    expect(dc).toMatchObject({ type: 'switch', os: 'fortiswitchos', site: expect.any(String) });
    expect(dc.managedBy).toBeUndefined();
    const cable = infra.links.find((l) => l.kind === 'cable' && l.b.node === 'fsw-dc-01');
    expect(cable).toMatchObject({ a: { node: 'fgt-dc', interface: 'x1' }, verified: true });
    // The factory address of the management port is on every FortiSwitch: not a duplicate.
    expect(
      infra.problems.filter(
        (p) => p.code === 'ip-duplicate' && p.devices.some((d) => d.startsWith('fsw-')),
      ),
    ).toEqual([]);
  });
});
