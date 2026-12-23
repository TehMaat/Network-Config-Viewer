import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildModel,
  commandId,
  detect,
  deviceFront,
  deviceType,
  jetstreamInterfaceName,
  modelHints,
  parseJetstreamRule,
  readShowFile,
  splitLines,
  type DeviceModel,
} from '../src';
import { readSampleText, sampleModel } from './helpers';

// TP-Link JetStream and Omada managed switches (#89): the reader and the shows.

const HEAD = '!T2600G-28TS\n#\n';

function tp(text: string, head = HEAD): DeviceModel {
  const full = `${head}${text}\n#\nend\n`;
  const a = analyzeText(full);
  expect(a.detection.os?.value).toBe('jetstream');
  return buildModel(splitLines(full), a.tree, modelHints(a.detection))!;
}

const port = (m: DeviceModel, name: string) => m.interfaces.find((i) => i.name === name)!;
/** The text of the lines nobody understood. */
const unknown = (m: DeviceModel, text: string) => {
  const all = splitLines(`${HEAD}${text}`);
  return m.coverage.unknownLines.map((l) => all[l - 1]!.trim());
};
/** A port with these lines, in a switch with a voice VLAN. */
const vlansOf = (...own: string[]) => {
  const m = tp(['voice vlan 50', '#', 'interface gigabitEthernet 1/0/1', ...own].join('\n'));
  return port(m, 'GigabitEthernet1/0/1').switchport;
};
const list = (...ids: number[]) => ({
  all: false,
  ranges: ids.map((id) => ({ from: id, to: id })),
});

const ACC = 'tplink/sw-br7-acc-t2600g-52ts.txt';
const DMZ = 'tplink/sw-br7-dmz-tl-sg3428xmp.txt';

describe('the detection of a JetStream (#89)', () => {
  const os = (text: string) => detect(splitLines(text)).os?.value;

  it('knows the first line with the model, of the old and of the new names', () => {
    for (const [line, model] of [
      ['!T2600G-28TS', 'T2600G-28TS'],
      ['!T1500G-10PS', 'T1500G-10PS'],
      ['!TL-SG3428X', 'TL-SG3428X'],
      ['!SG2210XMP-M2', 'SG2210XMP-M2'],
      ['!TL-SX3016F 1.0', 'TL-SX3016F'],
    ] as const) {
      const d = detect([line, '#', 'vlan 10', ' name "A"', '#', 'end']);
      expect([d.vendor?.value, d.os?.value, d.model?.value]).toEqual([
        'tplink',
        'jetstream',
        model,
      ]);
    }
  });

  it('knows the commands when the first line is missing', () => {
    expect(
      os('#\ninterface gigabitEthernet 1/0/1\n  switchport general allowed vlan 10 tagged\n#'),
    ).toBe('jetstream');
    expect(os('#\ninterface ten-gigabitEthernet 1/0/25\n  shutdown\n#')).toBe('jetstream');
  });

  it('leaves the others alone', () => {
    // A Small Business writes "add", and its blocks have no "#".
    expect(
      os('interface GigabitEthernet1/0/1\n switchport general allowed vlan add 10 tagged\n!\nend'),
    ).not.toBe('jetstream');
    expect(os('!\nversion 15.2\n!\nhostname SW\n!\ninterface GigabitEthernet1/0/1\n!\nend')).toBe(
      'ios',
    );
    expect(os('!TEST\nhostname SW\ninterface Vlan1\n no ip address\nend')).not.toBe('jetstream');
  });

  it('reads the version command, with a prompt and without', () => {
    const info =
      ' System Description   - JetStream 24-Port Gigabit L2 Managed Switch with 4 SFP Slots\n' +
      ' System Name          - SW-01\n' +
      ' Hardware Version     - T2600G-28TS 3.0\n' +
      ' Software Version     - 3.0.0 Build 20170820 Rel.65183(s)\n';
    for (const text of [info, `SW-01#show system-info\n${info}`]) {
      const d = detect(splitLines(text));
      expect(d.kind.value).toBe('show');
      expect(d.vendor?.value).toBe('tplink');
      expect(d.version?.value).toBe('3.0.0');
      expect(d.build?.value).toBe('20170820 Rel.65183');
      expect(d.model?.value).toBe('T2600G-28TS');
      expect(d.hostname?.value).toBe('SW-01');
    }
  });

  it('knows a session by the commands only a JetStream has', () => {
    expect(os('SW-01#show lldp neighbor-information interface\nLLDP Neighbor Information:\n')).toBe(
      'jetstream',
    );
  });
});

describe('the VLANs of a port of a JetStream (#89)', () => {
  it('leaves a port untagged in VLAN 1 until it is taken away', () => {
    expect(vlansOf()).toEqual({ mode: 'access', accessVlan: 1 });
    expect(
      vlansOf(
        '  switchport general allowed vlan 10 untagged',
        '  switchport pvid 10',
        '  no switchport general allowed vlan 1',
      ),
    ).toEqual({ mode: 'access', accessVlan: 10 });
    // Who forgets "no switchport general allowed vlan 1" has a port in two VLANs.
    expect(
      vlansOf('  switchport general allowed vlan 10 untagged', '  switchport pvid 10'),
    ).toEqual({
      mode: 'general',
      nativeVlan: 10,
      allowed: list(),
      untagged: list(1, 10),
    });
  });

  it('tells a phone from a link to another switch', () => {
    const phone = [
      '  switchport general allowed vlan 50 tagged',
      '  switchport general allowed vlan 10 untagged',
      '  switchport pvid 10',
      '  no switchport general allowed vlan 1',
    ];
    const access = { mode: 'access', accessVlan: 10, voiceVlan: 50 };
    expect(vlansOf(...phone, '  voice vlan')).toEqual(access);
    expect(vlansOf(...phone)).toEqual(access);
    expect(vlansOf(...phone, '  switchport general allowed vlan 20 tagged')).toEqual({
      mode: 'trunk',
      nativeVlan: 10,
      allowed: list(10, 20, 50),
    });
    expect(vlansOf('  switchport general allowed vlan 20 tagged', '  auto-voip 20')).toEqual({
      mode: 'access',
      accessVlan: 1,
      voiceVlan: 20,
    });
  });

  it('knows a trunk without a native VLAN, and one with VLAN 1', () => {
    expect(
      vlansOf(
        '  switchport general allowed vlan 20,30-31 tagged',
        '  no switchport general allowed vlan 1',
      ),
    ).toEqual({
      mode: 'trunk',
      allowed: {
        all: false,
        ranges: [
          { from: 20, to: 20 },
          { from: 30, to: 31 },
        ],
      },
    });
    expect(vlansOf('  switchport general allowed vlan 20 tagged')).toEqual({
      mode: 'trunk',
      nativeVlan: 1,
      allowed: list(1, 20),
    });
  });

  it('reads the modes of the older firmware', () => {
    expect(vlansOf('  switchport mode access', '  switchport access vlan 20')).toEqual({
      mode: 'access',
      accessVlan: 20,
    });
    expect(
      vlansOf(
        '  switchport mode trunk',
        '  switchport trunk allowed vlan 20',
        '  switchport trunk native vlan 20',
      ),
    ).toEqual({ mode: 'trunk', nativeVlan: 20, allowed: list(1, 20) });
    expect(vlansOf('  no switchport')).toEqual({ mode: 'routed' });
  });
});

describe('the configuration of a JetStream (#89)', () => {
  it('reads a stack, the routing and the gateways of the older layer 3 switches', () => {
    const text = `hostname "SW-L3"
#
switch 1 provision T3700G-52TQRev1
switch 2 provision T3700G-52TQRev1
#
interface vlan 10
  ip address 192.0.2.2 255.255.255.0
  ip vrrp vrid 4
  ip vrrp vrid 4 virtual-ip 192.0.2.1
  ip vrrp vrid 4 priority 120
  ip vrrp vrid 4 preempt-mode
  ip ospf cost 20
#
interface loopback 1
  ip address 203.0.113.1 255.255.255.255
#
router ospf 1
  router-id 203.0.113.1
  network 192.0.2.0 255.255.255.0 area 0
  network 203.0.113.0 0.0.0.255 area 0
#
ip route 198.51.100.0 255.255.255.0 192.0.2.254 10
ip dhcp relay vlan 10 helper-address 198.51.100.53`;
    const m = tp(text, '!T3700G-52TQ\n#\n');
    expect(m.stack.map((s) => [s.member, s.model])).toEqual([
      [1, 'T3700G-52TQ'],
      [2, 'T3700G-52TQ'],
    ]);
    expect(port(m, 'Vlan10').virtualIps).toMatchObject([
      { protocol: 'vrrp', group: 4, ip: '192.0.2.1', priority: 120, preempt: true },
    ]);
    expect(port(m, 'Vlan10').helperAddresses).toEqual(['198.51.100.53']);
    const { ospf, statics } = m.contexts[0]!.routing;
    expect(ospf[0]!.networks.map((n) => n.prefix)).toEqual(['192.0.2.0/24', '203.0.113.0/24']);
    expect(ospf[0]!.interfaces.map((i) => [i.name, i.cost, i.passive])).toEqual([
      ['Vlan10', 20, false],
      ['Loopback1', undefined, true],
    ]);
    expect(statics[0]).toMatchObject({ gateway: '192.0.2.254', distance: 10 });
    expect(unknown(m, text)).toEqual([]);
  });

  it('gives a LAG the VLANs written on its members when it has none', () => {
    const own = `  switchport general allowed vlan 20 tagged
  channel-group 3 mode active`;
    const m = tp(
      `interface gigabitEthernet 1/0/1\n${own}\n#\ninterface gigabitEthernet 1/0/2\n${own}`,
    );
    const lag = port(m, 'Port-channel3');
    expect(lag.members).toEqual(['GigabitEthernet1/0/1', 'GigabitEthernet1/0/2']);
    expect(lag.switchport).toEqual({ mode: 'trunk', nativeVlan: 1, allowed: list(1, 20) });
  });

  it('asks the clients only with 802.1X on the switch and on the port', () => {
    const ports = `interface gigabitEthernet 1/0/1
  dot1x
  dot1x guest-vlan 20
#
interface gigabitEthernet 1/0/2
  dot1x
  dot1x port-control authorized-force`;
    expect(port(tp(ports), 'GigabitEthernet1/0/1').dot1x).toBeUndefined();
    const m = tp(`dot1x system-auth-control\n#\n${ports}`);
    expect(port(m, 'GigabitEthernet1/0/1').dot1x).toEqual({
      dot1x: true,
      mab: false,
      roles: [{ event: 'guest-vlan', role: 'VLAN 20' }],
    });
    expect(port(m, 'GigabitEthernet1/0/2').dot1x).toBeUndefined();
  });

  it('knows that LLDP is born off, and that there is no CDP', () => {
    expect(tp('vlan 10').discovery).toMatchObject({ lldp: false, cdp: false, defaults: ['lldp'] });
    expect(tp('lldp').discovery).toMatchObject({ lldp: true, cdp: false });
  });

  it('keeps the names of the interfaces of the shows and of the configuration', () => {
    for (const [raw, name] of [
      ['gigabitEthernet 1/0/1', 'GigabitEthernet1/0/1'],
      ['ten-gigabitEthernet 1/0/25', 'TenGigabitEthernet1/0/25'],
      ['two-gigabitEthernet 1/0/1', 'TwoGigabitEthernet1/0/1'],
      ['Te1/0/25', 'TenGigabitEthernet1/0/25'],
      ['port-channel 2', 'Port-channel2'],
      ['LAG2', 'Port-channel2'],
      ['vlan 10', 'Vlan10'],
    ] as const)
      expect(jetstreamInterfaceName(raw)).toBe(name);
  });
});

describe('the access lists of a JetStream (#89)', () => {
  const rule = (text: string) => parseJetstreamRule(text, 'extended')!;

  it('reads addresses, protocols and ports', () => {
    expect(
      rule(
        'rule 10 permit logging enable sip 192.0.2.0 sip-mask 255.255.255.0 dip 198.51.100.5 dip-mask 255.255.255.255 protocol 6 d-port 443 d-port-mask ffff',
      ),
    ).toMatchObject({
      seq: 10,
      action: 'permit',
      protocol: 'tcp',
      source: { kind: 'subnet', ip: '192.0.2.0', prefix: 24 },
      destination: { kind: 'host', ip: '198.51.100.5' },
      destinationPort: { op: 'eq', ports: ['443'] },
      options: ['log'],
    });
    expect(rule('rule 1 deny')).toMatchObject({
      protocol: 'ip',
      source: { kind: 'any' },
      destination: { kind: 'any' },
    });
  });

  it('turns a mask of the port into a range, and keeps the one with holes as it is', () => {
    expect(rule('rule 1 permit protocol 17 s-port 1024 s-port-mask fc00').sourcePort).toEqual({
      op: 'range',
      ports: ['1024', '2047'],
    });
    const odd = rule('rule 1 permit protocol 17 s-port 5 s-port-mask 0f0f');
    expect(odd.sourcePort).toBeUndefined();
    expect(odd.options).toEqual(['s-port', '5', 's-port-mask', '0f0f']);
  });

  it('reads the words of the older firmware', () => {
    expect(
      rule('rule 1 permit sip 192.0.2.0 smask 255.255.255.0 dip 0.0.0.0 dmask 0.0.0.0'),
    ).toMatchObject({
      source: { kind: 'subnet', ip: '192.0.2.0', prefix: 24 },
      destination: { kind: 'any' },
    });
    expect(rule('rule auto drop')).toBeNull();
  });

  it('binds them to the ports and to the VLANs, by number and by name', () => {
    const m = tp(`access-list create 500 name "OSPITI"
access-list ip 500 rule 1 deny logging disable
access-list bind OSPITI interface gigabitEthernet 1/0/1-2,1/0/4
access-list bind 500 interface vlan 20`);
    const acl = m.contexts[0]!.acls[0]!;
    expect(acl.name).toBe('OSPITI');
    expect(acl.bindings.map((b) => (b.kind === 'interface' ? b.interface : b.kind))).toEqual([
      'GigabitEthernet1/0/1',
      'GigabitEthernet1/0/2',
      'GigabitEthernet1/0/4',
      'Vlan20',
    ]);
  });
});

describe('the example switches of the branch 7 (#89)', () => {
  const acc = sampleModel(ACC);
  const dmz = sampleModel(DMZ);

  it('leaves unread only what is not in the model', () => {
    const all = splitLines(readSampleText(ACC));
    const words = acc.coverage.unknownLines.map((l) => all[l - 1]!.split(' ')[0]);
    expect([...new Set(words)]).toEqual([
      'contact-info',
      'serial_port',
      'system-time',
      'user',
      'dot1x',
      'radius-server',
      'aaa',
      'ip',
      'no',
      'telnet',
      'snmp-server',
      'logging',
      'spanning-tree',
    ]);
  });

  it('reads ports, access lists and management', () => {
    expect(port(acc, 'GigabitEthernet1/0/1')).toMatchObject({
      switchport: { mode: 'access', accessVlan: 10, voiceVlan: 50 },
      dot1x: { dot1x: true, mab: true },
      stp: { portfast: true, bpduguard: true },
    });
    expect(port(acc, 'GigabitEthernet1/0/12').portSecurity).toMatchObject({
      enabled: true,
      sticky: true,
      maximum: 1,
    });
    // The network of the default route comes before the VLAN called "Gestione".
    expect(acc.management).toEqual({ ip: '10.27.10.2', interface: 'Vlan10' });
    expect(dmz.management).toEqual({ ip: '10.27.99.4', interface: 'Vlan99' });
    expect(acc.vlans.find((v) => v.id === 1)?.name).toBe('System-VLAN');
    expect(acc.location?.text).toBe('Filiale 7 - armadio di rete - rack R1');
    // PoE is born on: only the servers are without it.
    expect(port(dmz, 'GigabitEthernet1/0/5').poe).toEqual({ mode: 'auto' });
    expect(port(dmz, 'GigabitEthernet1/0/9').poe).toEqual({ mode: 'never' });
    expect(acc.features).not.toContain('poe');
  });

  it('points the names to their blocks', () => {
    const all = splitLines(readSampleText(DMZ));
    const refs = dmz.references.map((r) => [
      all[r.line - 1]!.slice(r.from, r.to),
      all[r.targetLine - 1]!.trim(),
    ]);
    expect(refs).toContainEqual(['1', 'interface port-channel 1']);
    expect(refs).toContainEqual(['30', 'vlan 30']);
    expect(refs).toContainEqual(['1000', 'access-list create 1000 name "DMZ-ENTRATA"']);
    expect(refs).toContainEqual(['99', 'vlan 99']);
  });

  it('draws the front with every port in its place', () => {
    for (const m of [acc, dmz]) {
      const front = deviceFront(m);
      expect(front.notInType).toEqual([]);
      expect(deviceType(m.model)?.ports.map((p) => p.name)).toEqual(
        m.interfaces.filter((i) => i.kind === 'physical').map((i) => i.name),
      );
    }
    expect(deviceType('SG3428X')?.key).toBe('TL-SG3428X');
    expect(deviceType('TL-SG2218P')?.key).toBe('SG2218P');
    expect(deviceType('TL-SL2428P')?.key).toBe('T1500-28PCT');
  });
});

describe('the shows of a JetStream (#89)', () => {
  const read = (rel: string) => {
    const f = readShowFile(splitLines(readSampleText(rel)));
    expect(f.outputs.filter((o) => !o.read).map((o) => o.command)).toEqual([]);
    return f.state;
  };
  const acc = read('show/sw-br7-acc_sessione.txt');
  const dmz = read('show/sw-br7-dmz_sessione.txt');

  it('knows the commands, also for one port or one LAG', () => {
    expect(commandId('show interface status')).toBe('show interfaces status');
    expect(commandId('show etherchannel 2 summary')).toBe('show etherchannel summary');
    expect(commandId('show lldp neighbor-information interface gigabitEthernet 1/0/1')).toBe(
      'show lldp neighbor-information',
    );
    // The short command of an Aruba CX is still its own.
    expect(commandId('show lldp neighbor-info')).toBe('show lldp neighbor-info');
  });

  it('reads the switch, the ports and the VLANs', () => {
    expect(acc).toMatchObject({
      hostname: 'SW-BR7-ACC',
      model: 'T2600G-52TS',
      version: '3.0.0',
      uptime: '41 day, 3 hour, 11 min, 30 sec',
    });
    expect(acc.ports).toHaveLength(52);
    expect(acc.ports[0]).toMatchObject({ status: 'connected', speed: '1000', duplex: 'full' });
    expect(acc.ports[3]).toMatchObject({ status: 'notconnect', statusText: 'LinkDown' });
    expect(acc.vlans.map((v) => [v.id, v.name, v.ports.length])).toEqual([
      [1, 'System-VLAN', 22],
      [10, 'UFFICI', 26],
      [20, 'OSPITI', 2],
      [30, 'DMZ', 1],
      [50, 'VOCE', 9],
      [99, 'GESTIONE', 2],
    ]);
  });

  it('reads the addresses, the routes and the neighbours', () => {
    expect(acc.macs).toHaveLength(7);
    expect(acc.macs.find((m) => m.type === 'static')?.port).toBe('GigabitEthernet1/0/20');
    expect(acc.arp[0]).toMatchObject({ ip: '10.27.10.1', interface: 'Vlan10' });
    expect(acc.routes.map((r) => `${r.code} ${r.prefix}`)).toEqual([
      'S 0.0.0.0/0',
      'C 10.27.10.0/24',
      'C 10.27.99.0/24',
    ]);
    // The description of the neighbour goes on in the next line.
    expect(acc.neighbors[2]).toMatchObject({
      local: 'GigabitEthernet1/0/48',
      device: 'FW-BR7',
      port: 'ge-0/0/1',
      ip: '10.27.99.2',
      description: 'Juniper Networks, Inc. srx340 internet router, kernel JUNOS 22.4R3-S2.11',
    });
  });

  it('reads the LAG and the PoE', () => {
    expect(dmz.etherchannels).toMatchObject([
      { name: 'Port-channel1', flags: 'SU', protocol: 'LACP' },
    ]);
    expect(dmz.poe.filter((p) => p.oper === 'on').map((p) => [p.port, p.watts, p.class])).toEqual([
      ['GigabitEthernet1/0/5', 4.1, '2'],
      ['GigabitEthernet1/0/6', 3.8, '2'],
    ]);
  });
});
