import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildModel,
  commandId,
  detect,
  deviceFront,
  deviceType,
  edgeswitchInterfaceName,
  edgeswitchModel,
  hasMacTable,
  mergeStates,
  portLive,
  modelHints,
  readShowFile,
  splitLines,
  type DeviceModel,
} from '../src';
import { readSampleText, sampleModel } from './helpers';

// Ubiquiti EdgeSwitch (#91): the reader and the shows.

const HEAD =
  '!Current Configuration:\n!\n!System Description "EdgeSwitch 8-Port 150W, 1.9.3.5447152, Linux 3.6.5"\n' +
  '!System Software Version "1.9.3.5447152"\n!\n';

function es(text: string, head = HEAD): DeviceModel {
  const full = `${head}${text}\nexit\n`;
  const a = analyzeText(full);
  expect(a.detection.os?.value).toBe('edgeswitch');
  return buildModel(splitLines(full), a.tree, modelHints(a.detection))!;
}

const port = (m: DeviceModel, name: string) => m.interfaces.find((i) => i.name === name)!;
/** The text of the lines nobody understood. */
const unknown = (m: DeviceModel, text: string) => {
  const all = splitLines(`${HEAD}${text}`);
  return m.coverage.unknownLines.map((l) => all[l - 1]!.trim());
};
const vlansOf = (...own: string[]) =>
  port(es(['configure', 'interface 0/1', ...own, 'exit'].join('\n')), '0/1').switchport;
const list = (...ids: number[]) => ({
  all: false,
  ranges: ids.map((id) => ({ from: id, to: id })),
});

const ACC = 'ubiquiti/sw-br10-acc-es-24-250w.txt';
const DMZ = 'ubiquiti/sw-br10-dmz-es-8-150w_sessione.txt';

describe('the detection of an EdgeSwitch (#91)', () => {
  const os = (text: string) => detect(splitLines(text)).os?.value;

  it('names the model as the shop does', () => {
    for (const [text, model] of [
      ['EdgeSwitch 24-Port 500W, 0.8.0.4712594', 'ES-24-500W'],
      ['EdgeSwitch 16-Port 10G, 1.7.4.5075842', 'ES-16-XG'],
      ['EdgeSwitch 48-Port Lite', 'ES-48-LITE'],
      ['EdgeSwitch 12-Port Fiber', 'ES-12F'],
      ['ES-16-XG', 'ES-16-XG'],
      ['Another Switch', undefined],
    ] as const)
      expect(edgeswitchModel(text)).toBe(model);
  });

  it('reads the version, the build and the name', () => {
    const d = detect(splitLines(`${HEAD}hostname "SW-01"\nconfigure\nexit\n`));
    expect([d.vendor?.value, d.os?.value, d.model?.value]).toEqual([
      'ubiquiti',
      'edgeswitch',
      'ES-8-150W',
    ]);
    expect([d.version?.value, d.build?.value, d.hostname?.value]).toEqual([
      '1.9.3',
      '5447152',
      'SW-01',
    ]);
  });

  it('knows a file without its first lines, and leaves the others alone', () => {
    expect(os('interface 0/1\nvlan pvid 10\npoe opmode shutdown\nexit\n')).toBe('edgeswitch');
    // The same system on the switches of another vendor.
    expect(
      os('!Current Configuration:\n!\n!System Description "M4300-24X"\n!\nvlan database\nexit'),
    ).not.toBe('edgeswitch');
    expect(os('set interfaces ethernet eth0 address dhcp\nset service gui https-port 443')).toBe(
      'edgeos',
    );
  });

  it('tells its prompt from the one of an EdgeRouter', () => {
    for (const p of ['(SW-01) #', '(SW-01)#', '(UBNT EdgeSwitch) >', '(SW-01) (Config)#do ']) {
      const d = detect(splitLines(`${p}show vlan\n\nVLAN ID VLAN Name   VLAN Type\n`));
      expect([d.vendor?.value, d.os?.value]).toEqual(['ubiquiti', 'edgeswitch']);
    }
    expect(detect(['admin@ER-01:~$ show arp']).os?.value).not.toBe('edgeswitch');
  });

  it('reads the version command without a prompt', () => {
    const text = readSampleText('show/sw-br10-acc_sessione.txt').split('\n').slice(2, 11);
    const d = detect(text);
    expect([d.kind.value, d.os?.value, d.model?.value, d.version?.value]).toEqual([
      'show',
      'edgeswitch',
      'ES-24-250W',
      '1.9.3',
    ]);
  });
});

describe('the blocks of an EdgeSwitch (#91)', () => {
  it('end at their exit, one inside the other too', () => {
    const text = [
      'configure',
      'class-map match-all VOIP ipv4',
      'match ip dscp ef',
      'exit',
      'policy-map QOS in',
      'class VOIP',
      'assign-queue 5',
      'exit',
      'exit',
      'interface 0/1',
      'shutdown',
      'exit',
      'exit',
    ].join('\n');
    const { tree } = analyzeText(`${HEAD}${text}`);
    const top = tree.nodes.filter((n) => n.kind !== 'comment').map((n) => n.text);
    expect(top).toEqual([
      'configure',
      'class-map match-all VOIP ipv4',
      'policy-map QOS in',
      'interface 0/1',
      'exit',
    ]);
    const policy = tree.nodes.find((n) => n.text.startsWith('policy-map'))!;
    expect(policy.children.map((n) => n.text)).toEqual(['class VOIP']);
    expect(policy.children[0]!.children.map((n) => n.text)).toEqual(['assign-queue 5']);
    expect(tree.diagnostics).toEqual([]);
  });

  it('say when an exit is missing', () => {
    const { tree } = analyzeText(`${HEAD}interface 0/1\nshutdown\ninterface 0/2\nexit\n`);
    expect(tree.diagnostics.map((d) => d.code)).toEqual(['unclosed-block']);
    expect(tree.nodes.filter((n) => n.kind === 'block')).toHaveLength(2);
  });
});

describe('the VLANs of a port of an EdgeSwitch (#91)', () => {
  it('leaves a port untagged in VLAN 1 until it is taken away', () => {
    expect(vlansOf()).toEqual({ mode: 'access', accessVlan: 1 });
    expect(
      vlansOf('vlan pvid 10', 'vlan participation exclude 1', 'vlan participation include 10'),
    ).toEqual({ mode: 'access', accessVlan: 10 });
    expect(vlansOf('vlan pvid 10', 'vlan participation include 10')).toEqual({
      mode: 'general',
      nativeVlan: 10,
      allowed: list(),
      untagged: list(1, 10),
    });
  });

  it('gives a tag only to the VLANs the port carries', () => {
    expect(vlansOf('vlan participation include 20', 'vlan tagging 20,30')).toEqual({
      mode: 'trunk',
      nativeVlan: 1,
      allowed: list(1, 20),
    });
    expect(
      vlansOf(
        'vlan acceptframe vlanonly',
        'vlan participation exclude 1',
        'vlan participation include 10,30',
        'vlan tagging 10,30',
      ),
    ).toEqual({ mode: 'trunk', allowed: list(10, 30) });
  });

  it('knows the port of a phone', () => {
    expect(
      vlansOf(
        'vlan pvid 10',
        'vlan participation exclude 1',
        'vlan participation include 10,50',
        'vlan tagging 50',
        'voice vlan 50',
      ),
    ).toEqual({ mode: 'access', accessVlan: 10, voiceVlan: 50 });
  });

  it('reads the modes of the newer firmware', () => {
    expect(vlansOf('switchport mode access', 'switchport access vlan 30')).toEqual({
      mode: 'access',
      accessVlan: 30,
    });
    expect(vlansOf('switchport mode trunk')).toMatchObject({
      mode: 'trunk',
      nativeVlan: 1,
      allowed: { all: true },
    });
    expect(
      vlansOf(
        'switchport mode trunk',
        'switchport trunk native vlan 10',
        'switchport trunk allowed vlan 10,20',
      ),
    ).toEqual({ mode: 'trunk', nativeVlan: 10, allowed: list(10, 20) });
  });

  it('applies the commands for every port', () => {
    const m = es('configure\nvlan participation all include 20\nvlan port tagging all 20');
    expect(port(m, '0/5').switchport).toEqual({
      mode: 'trunk',
      nativeVlan: 1,
      allowed: list(1, 20),
    });
  });
});

describe('the ports of an EdgeSwitch (#91)', () => {
  it('adds the ports the switch does not write, in their order', () => {
    const m = es('configure\ninterface 0/9\nshutdown\nexit\ninterface 0/2\nshutdown\nexit');
    expect(m.interfaces.map((i) => i.name)).toEqual(
      Array.from({ length: 10 }, (_, n) => `0/${n + 1}`),
    );
    expect(port(m, '0/1')).toMatchObject({ shutdown: false, src: [], poe: { mode: 'auto' } });
    expect(port(m, '0/1').defaults).toContain('switchport.mode');
    expect(port(m, '0/9').position).toMatchObject({ port: 9, uplink: true });
    // Without the model, only what is written.
    const text = 'interface 0/2\nvlan pvid 10\npoe opmode shutdown\nexit';
    expect(es(text, '').interfaces.map((i) => i.name)).toEqual(['0/2']);
  });

  it('reads an aggregate by both of its names', () => {
    const m = es(
      [
        'configure',
        'interface 0/9',
        'addport 3/1',
        'exit',
        'interface 0/10',
        'addport lag 1',
        'exit',
        'interface lag 1',
        'no port-channel static',
        'vlan participation include 20',
        'vlan tagging 20',
        'exit',
        'interface 0/1',
        'addport 3/2',
        'exit',
      ].join('\n'),
    );
    expect(port(m, 'lag1').members).toEqual(['0/9', '0/10']);
    expect(port(m, '0/9').lag).toEqual({ group: 'lag1', mode: 'active' });
    expect(port(m, '0/10').switchport).toEqual(port(m, 'lag1').switchport);
    // An aggregate is static until told otherwise.
    expect(port(m, '0/1').lag).toEqual({ group: 'lag2', mode: 'on' });
  });

  it('gives 802.1X to every port once it is on', () => {
    const text = [
      'configure',
      'dot1x system-auth-control',
      'interface 0/1',
      'dot1x port-control force-authorized',
      'exit',
      'interface 0/2',
      'dot1x port-control mac-based',
      'dot1x mac-auth-bypass',
      'exit',
    ].join('\n');
    const m = es(text);
    expect(port(m, '0/1').dot1x).toBeUndefined();
    expect(port(m, '0/2').dot1x).toEqual({ dot1x: true, mab: true });
    expect(port(m, '0/3').dot1x).toEqual({ dot1x: true, mab: false });
    expect(port(es(text.replace('dot1x system-auth-control\n', '')), '0/2').dot1x).toBeUndefined();
  });

  it('needs the global command for the port security', () => {
    const own = 'interface 0/1\nport-security\nport-security max-dynamic 2\nexit';
    expect(port(es(`configure\n${own}`), '0/1').portSecurity?.enabled).toBe(false);
    expect(port(es(`configure\nport-security\n${own}`), '0/1').portSecurity).toEqual({
      enabled: true,
      sticky: false,
      maximum: 2,
      macs: [],
    });
  });
});

describe('the addresses and the rules of an EdgeSwitch (#91)', () => {
  it('reads the address of the switch and the VLANs it routes', () => {
    const m = es(
      [
        'network protocol none',
        'network parms 192.0.2.5 255.255.255.0 192.0.2.1',
        'network mgmt_vlan 99',
        'vlan database',
        'vlan 10,99',
        'vlan name 10 "Uffici"',
        'vlan routing 10 1',
        'exit',
        'configure',
        'ip routing',
        'interface 4/1',
        'routing',
        'ip address 198.51.100.1 255.255.255.0',
        'exit',
        'ip route default 198.51.100.254',
        'ip route 203.0.113.0 255.255.255.0 198.51.100.2 5 description "Magazzino"',
        'ip route 203.0.113.64 255.255.255.192 Null0',
      ].join('\n'),
    );
    expect(m.management).toEqual({ ip: '192.0.2.5', interface: 'network' });
    expect(port(m, 'network')).toMatchObject({ kind: 'svi', vlanId: 99 });
    expect(port(m, 'vlan10')).toMatchObject({
      kind: 'svi',
      vlanId: 10,
      ipv4: [{ ip: '198.51.100.1', prefix: 24 }],
    });
    expect(m.vlans.find((v) => v.id === 10)?.name).toBe('Uffici');
    const { statics } = m.contexts[0]!.routing;
    expect(statics.map((r) => [r.dst.ip, r.dst.prefix, r.gateway, r.distance, r.name])).toEqual([
      ['0.0.0.0', 0, '192.0.2.1', undefined, undefined],
      ['0.0.0.0', 0, '198.51.100.254', undefined, undefined],
      ['203.0.113.0', 24, '198.51.100.2', 5, 'Magazzino'],
      ['203.0.113.64', 26, undefined, undefined, undefined],
    ]);
    expect(statics[3]!.blackhole).toBe(true);
    expect(m.coverage.unknownLines).toEqual([]);
  });

  it('reads the access lists, with "every" and the wildcard masks', () => {
    const m = es(
      [
        'configure',
        'access-list 10 permit 192.0.2.0 0.0.0.255',
        'access-list 10 deny every',
        'ip access-list OSPITI',
        'deny tcp 192.0.2.0 0.0.0.255 any eq 22 log',
        'permit every',
        'exit',
        'ip access-group OSPITI vlan 20 in 1',
        'interface 0/3',
        'ip access-group 10 in 1',
        'ip access-group OSPITI in 2',
        'exit',
      ].join('\n'),
    );
    const [ten, guests] = m.contexts[0]!.acls;
    expect(ten!.type).toBe('standard');
    expect(ten!.entries.map((e) => [e.action, e.source?.kind, e.text])).toEqual([
      ['permit', 'wildcard', 'permit 192.0.2.0 0.0.0.255'],
      ['deny', 'any', 'deny every'],
    ]);
    expect(guests!.entries[0]).toMatchObject({
      action: 'deny',
      protocol: 'tcp',
      destination: { kind: 'any' },
      destinationPort: { op: 'eq', ports: ['22'] },
      options: ['log'],
    });
    expect(guests!.entries[1]).toMatchObject({ protocol: 'ip', text: 'permit every' });
    expect(guests!.bindings.map((b) => (b.kind === 'interface' ? b.interface : ''))).toEqual([
      'vlan20',
      '0/3',
    ]);
    // The first of the two is the one shown on the port.
    expect(port(m, '0/3').aclIn).toBe('10');
    expect(m.coverage.unknownLines).toEqual([]);
  });

  it('says which lines it does not read', () => {
    const text = 'configure\nlogging buffered\ninterface 0/1\nstorm-control broadcast\nexit';
    expect(unknown(es(text), text)).toEqual(['logging buffered', 'storm-control broadcast']);
  });
});

describe('the example switches of branch 10 (#91)', () => {
  it('reads the access switch', () => {
    const m = sampleModel(ACC);
    expect(m).toMatchObject({ vendor: 'ubiquiti', os: 'edgeswitch', model: 'ES-24-250W' });
    expect(m.location?.text).toBe('Filiale 10 - armadio di piano - rack R1');
    expect(m.discovery).toMatchObject({ lldp: true, cdp: false });
    expect(port(m, '0/7').stp).toEqual({ portfast: true, bpduguard: true });
    expect(port(m, '0/24').discovery).toMatchObject({ lldpTransmit: true });
    expect(port(m, '0/20').discovery).toMatchObject({ lldpTransmit: false });
  });

  it('has the fronts of the library, with every port', () => {
    expect(deviceType('ES-24-250W')?.name).toBe('Ubiquiti EdgeSwitch 24 250W');
    // The EdgeSwitch X has another system.
    expect(deviceType('ES-10X')).toBeUndefined();
    const front = deviceFront(sampleModel(ACC), 1);
    expect(front).toBeDefined();
  });

  it('reads the configuration in a session log', () => {
    const m = sampleModel(DMZ);
    expect(m.management).toEqual({ ip: '10.31.10.3', interface: 'network' });
    expect(port(m, 'lag1').switchport).toMatchObject({ mode: 'trunk', allowed: list(10, 30) });
  });
});

describe('the shows of an EdgeSwitch (#91)', () => {
  const read = (rel: string) => readShowFile(splitLines(readSampleText(rel)));
  const acc = read('show/sw-br10-acc_sessione.txt');
  const dmz = read(DMZ);

  it('knows the commands, short ones too', () => {
    expect(commandId('sh mac-addr-t')).toBe('show mac-addr-table');
    expect(commandId('show lldp remote-device detail 0/7')).toBe('show lldp remote-device');
    expect(commandId('show interfaces status all')).toBe('show interfaces status');
    expect(commandId('show poe status 0/1-0/8')).toBe('show poe status');
    expect(commandId('show port-channel summary')).toBe('show port-channel summary');
    expect(edgeswitchInterfaceName('3/2')).toBe('lag2');
    expect(edgeswitchInterfaceName('lag 2')).toBe('lag2');
  });

  it('reads every command of the two sessions', () => {
    for (const f of [acc, dmz]) expect(f.outputs.filter((o) => !o.read)).toEqual([]);
    expect(acc.state).toMatchObject({ model: 'ES-24-250W', version: '1.9.3' });
    expect(acc.state.serials).toEqual(['0000BR10AC01']);
    expect(dmz.state).toMatchObject({ hostname: 'SW-BR10-DMZ', model: 'ES-8-150W' });
  });

  it('reads the ports, the VLANs and the power', () => {
    const p = (name: string) => acc.state.ports.find((x) => x.name === name);
    expect(p('0/25')).toMatchObject({
      status: 'connected',
      speed: '1000',
      duplex: 'full',
      type: '1000BASE-SX',
      description: 'SW-BR10-DMZ 0/9',
    });
    expect(p('0/23')?.status).toBe('disabled');
    expect(p('0/9')?.status).toBe('notconnect');
    expect(p('lag1')?.status).toBe('connected');
    expect(p('4/1')).toBeUndefined();
    expect(acc.state.vlans.map((v) => [v.id, v.name])).toEqual([
      [1, 'default'],
      [10, 'UFFICI'],
      [20, 'OSPITI'],
      [30, 'DMZ'],
      [50, 'VOCE'],
    ]);
    expect(acc.state.poe[0]).toMatchObject({ port: '0/1', oper: 'on', watts: 3.1, class: '2' });
    expect(acc.state.poe[3]).toMatchObject({ oper: 'open circuit', watts: 0 });
  });

  it('reads the tables of addresses and the routes', () => {
    const mac = (end: string) => acc.state.macs.find((m) => m.mac.endsWith(end));
    expect(mac('b1')).toMatchObject({ vlan: 10, port: '0/1', type: 'dynamic' });
    expect(mac('9d')).toMatchObject({ port: 'lag1' });
    expect(mac('9c')).toMatchObject({ port: '4/1', type: 'other' });
    expect(acc.state.arp[0]).toMatchObject({ ip: '10.31.10.1', interface: '4/1' });
    expect(dmz.state.arp[0]).toMatchObject({ ip: '10.31.10.1', interface: 'network' });
    expect(acc.state.routes.map((r) => [r.code, r.prefix, r.gateway, r.interface])).toEqual([
      ['S', '0.0.0.0/0', '10.31.10.1', '4/1'],
      ['C', '10.31.10.0/24', undefined, '4/1'],
    ]);
  });

  it('knows what is behind a port', () => {
    const state = mergeStates([{ file: 'x', state: acc.state }]);
    expect(hasMacTable(state)).toBe(true);
    const live = portLive(port(sampleModel(ACC), '0/1'), state);
    expect(live.macs.map((m) => m.mac)).toEqual(['00:00:5e:00:53:b1', '00:00:5e:00:53:9e']);
    expect(live.poe).toMatchObject({ watts: 3.1 });
  });

  it('reads the neighbours and the aggregate', () => {
    expect(acc.state.neighbors.map((n) => [n.local, n.device, n.port, n.ip])).toEqual([
      ['0/24', 'ER-BR10', 'eth2', undefined],
      ['0/25', 'SW-BR10-DMZ', '0/9', undefined],
      ['0/26', 'SW-BR10-DMZ', '0/10', undefined],
      ['0/24', 'ER-BR10', 'eth2', '10.31.10.1'],
    ]);
    expect(acc.state.etherchannels[0]).toMatchObject({
      name: 'lag1',
      group: 1,
      flags: 'U',
      protocol: 'LACP',
      members: [
        { name: '0/25', flags: 'P' },
        { name: '0/26', flags: 'P' },
      ],
    });
  });
});
