import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildModel,
  correlate,
  detect,
  deviceFront,
  deviceType,
  expandPorts,
  modelHints,
  portLive,
  readShowFile,
  splitLines,
  type DeviceModel,
} from '../src';
import { readSampleText } from './helpers';

// ArubaOS-Switch, formerly HP ProCurve (#81): the reader, the stacks, the shows.

const HEAD = '; J9773A Configuration Editor; Created on release #YA.16.10.0009\n';

function aos(text: string, head = HEAD): DeviceModel {
  const full = head + text;
  const a = analyzeText(full);
  expect(a.detection.os?.value).toBe('arubaos-switch');
  return buildModel(splitLines(full), a.tree, modelHints(a.detection))!;
}

const sample = (rel: string): DeviceModel => {
  const text = readSampleText(rel);
  const a = analyzeText(text);
  return buildModel(splitLines(text), a.tree, modelHints(a.detection))!;
};

const port = (m: DeviceModel, name: string) => m.interfaces.find((i) => i.name === name)!;
/** The lines, counted from the first of the text, with the header before it. */
const lines = (m: DeviceModel, text: string) => {
  const all = splitLines(HEAD + text);
  return m.coverage.unknownLines.map((l) => all[l - 1]!.trim());
};
const references = (m: DeviceModel, text: string) => {
  const all = splitLines(HEAD + text);
  return m.references.map((r) => [
    all[r.line - 1]!.slice(r.from, r.to),
    all[r.targetLine - 1]!.trim(),
  ]);
};
const ids = (...list: number[]) => ({
  all: false,
  ranges: list.map((id) => ({ from: id, to: id })),
});

const ACC = 'aruba-switch/sw-br4-acc-2930f-arubaos-16.11-vsf.txt';
const MAG = 'aruba-switch/sw-br4-mag-2540-arubaos-16.11.txt';

describe('the lists of ports', () => {
  it('reads numbers, modules, members and trunks', () => {
    expect(expandPorts('1-3,Trk1')).toEqual(['1', '2', '3', 'Trk1']);
    expect(expandPorts('A1-A3,b2')).toEqual(['A1', 'A2', 'A3', 'b2']);
    expect(expandPorts('1/47-1/48,2/A1')).toEqual(['1/47', '1/48', '2/A1']);
    expect(expandPorts('Trk1-Trk2')).toEqual(['Trk1', 'Trk2']);
  });

  it('does not guess a list it does not know', () => {
    expect(expandPorts('1/47-2/2')).toBeNull();
    expect(expandPorts('5-2')).toBeNull();
    expect(expandPorts('all')).toBeNull();
    expect(expandPorts('')).toBeNull();
  });
});

describe('the configuration of an ArubaOS-Switch (#81)', () => {
  it('turns the ports of the VLANs into the VLANs of the ports', () => {
    const text = `hostname "SW"
interface 1
   name "Ufficio 1"
   exit
vlan 1
   name "DEFAULT_VLAN"
   no untagged 1-6
   untagged 7-8
   exit
vlan 10
   name "UFFICI"
   untagged 1-3,5
   exit
vlan 20
   name "VOCE"
   tagged 1,5-6
   voice
   exit
vlan 30
   name "SERVER"
   tagged 5-6
   exit
vlan 40
   untagged 4
   tagged 3
   exit
`;
    const m = aos(text);
    // A phone in front of a computer.
    expect(port(m, '1').switchport).toEqual({ mode: 'access', accessVlan: 10, voiceVlan: 20 });
    expect(port(m, '2').switchport).toEqual({ mode: 'access', accessVlan: 10 });
    // One tagged VLAN that is not for phones is a trunk.
    expect(port(m, '3').switchport).toEqual({
      mode: 'trunk',
      nativeVlan: 10,
      allowed: ids(10, 40),
    });
    expect(port(m, '4').switchport).toEqual({ mode: 'access', accessVlan: 40 });
    expect(port(m, '5').switchport).toEqual({
      mode: 'trunk',
      nativeVlan: 10,
      allowed: ids(10, 20, 30),
    });
    // Tagged only: no native VLAN.
    expect(port(m, '6').switchport).toEqual({ mode: 'trunk', allowed: ids(20, 30) });
    expect(port(m, '8').switchport).toEqual({ mode: 'access', accessVlan: 1 });
    // The port leads to its block and to the lines of its VLANs.
    expect(port(m, '1').src).toEqual([
      [3, 5],
      [8, 8],
      [13, 13],
      [17, 17],
    ]);
    expect(m.interfaces.map((i) => i.name)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
    expect(lines(m, text)).toEqual([]);
  });

  it('gives a trunk its members, and the members its VLANs', () => {
    const text = `hostname "SW"
trunk 21-22 trk1 lacp
trunk 23 trk2 trunk
interface Trk1
   name "Verso il core"
   exit
vlan 1
   untagged 1-20,Trk2
   no untagged Trk1
   exit
vlan 10
   tagged Trk1
   exit
vlan 20
   tagged Trk1
   exit
spanning-tree Trk1 priority 4
`;
    const m = aos(text);
    expect(port(m, 'Trk1')).toMatchObject({
      kind: 'lag',
      members: ['21', '22'],
      description: 'Verso il core',
      switchport: { mode: 'trunk', allowed: ids(10, 20) },
    });
    expect(port(m, '21')).toMatchObject({
      lag: { group: 'Trk1', mode: 'active' },
      switchport: { mode: 'trunk', allowed: ids(10, 20) },
    });
    // Without LACP the group is static.
    expect(port(m, '23').lag).toEqual({ group: 'Trk2', mode: 'on' });
    expect(references(m, text)).toContainEqual(['Trk1', 'trunk 21-22 trk1 lacp']);
    expect(lines(m, text)).toEqual(['spanning-tree Trk1 priority 4']);
  });

  it('reads the VLANs of layer 3, with helpers, VRRP, OSPF and the routes', () => {
    const text = `hostname "SW"
ip routing
ip router-id 192.0.2.2
ip route 0.0.0.0 0.0.0.0 192.0.2.1
ip route 198.51.100.0 255.255.255.0 192.0.2.9 distance 200 name "Riserva"
ip route 203.0.113.0/24 reject
ip route 203.0.113.128 255.255.255.128 vlan 20
interface loopback 0
   ip address 192.0.2.250
   exit
router ospf
   area backbone
   redistribute connected
   enable
   exit
router vrrp ipv4 enable
vlan 10
   name "UFFICI"
   untagged 1-4
   ip address 192.0.2.2 255.255.255.128
   ip helper-address 198.51.100.10
   ip helper-address 198.51.100.11
   ip ospf 192.0.2.2 area backbone
   ip ospf 192.0.2.2 cost 50
   vrrp vrid 1
      virtual-ip-address 192.0.2.126
      priority 200
      enable
      exit
   exit
vlan 20
   ip address 192.0.2.130/26
   ip address 192.0.2.194/26
   ip ospf 192.0.2.130 passive
   ip ospf 192.0.2.130 area backbone
   exit
`;
    const m = aos(text);
    const r = m.contexts[0]!.routing;
    expect(port(m, 'vlan10')).toMatchObject({
      kind: 'svi',
      vlanId: 10,
      ipv4: [{ ip: '192.0.2.2', prefix: 25 }],
      helperAddresses: ['198.51.100.10', '198.51.100.11'],
      ospf: { area: '0.0.0.0', cost: 50 },
    });
    expect(port(m, 'vlan20').ipv4).toEqual([
      { ip: '192.0.2.130', prefix: 26 },
      { ip: '192.0.2.194', prefix: 26, secondary: true },
    ]);
    expect(r.statics.map((s) => [s.gateway, s.device, s.distance, s.name, s.blackhole])).toEqual([
      ['192.0.2.1', undefined, undefined, undefined, undefined],
      ['192.0.2.9', undefined, 200, 'Riserva', undefined],
      [undefined, undefined, undefined, undefined, true],
      [undefined, 'vlan20', undefined, undefined, undefined],
    ]);
    expect(r.ospf[0]).toMatchObject({ routerId: '192.0.2.2', areas: [{ id: '0.0.0.0' }] });
    expect(m.features).toContain('ip-routing');
    expect(JSON.stringify(port(m, 'vlan10'))).toContain('192.0.2.126');
    expect(lines(m, text)).toEqual([]);
  });

  it('reads the access lists with any and host as the switch writes them', () => {
    const text = `hostname "SW"
ip access-list extended "ACL WEB"
   10 remark "Solo il web"
   10 permit tcp 192.0.2.0 0.0.0.255 198.51.100.10 0.0.0.0 eq 443
   20 deny ip 0.0.0.0 255.255.255.255 0.0.0.0 255.255.255.255 log
   exit
ip access-list standard "10"
   10 permit 192.0.2.7 0.0.0.0
   exit
interface 5
   ip access-group "10" in
   exit
vlan 10
   untagged 1-5
   ip address 192.0.2.1 255.255.255.0
   ip access-group "ACL WEB" in
   ip access-group "10" vlan-in
   exit
`;
    const m = aos(text);
    const [web, ten] = m.contexts[0]!.acls;
    expect(web).toMatchObject({ name: 'ACL WEB', type: 'extended' });
    expect(web!.entries.map((e) => e.action)).toEqual(['remark', 'permit', 'deny']);
    expect(web!.entries[0]!.remark).toBe('Solo il web');
    expect(web!.entries[1]).toMatchObject({
      seq: 10,
      protocol: 'tcp',
      source: { kind: 'wildcard', ip: '192.0.2.0', wildcard: '0.0.0.255' },
      destination: { kind: 'host', ip: '198.51.100.10' },
    });
    expect(web!.entries[2]).toMatchObject({
      source: { kind: 'any' },
      destination: { kind: 'any' },
    });
    expect(port(m, '5').aclIn).toBe('10');
    // The ACL on the routed traffic stays the one of the interface, both are bound.
    expect(port(m, 'vlan10').aclIn).toBe('ACL WEB');
    expect(ten!.bindings).toMatchObject([{ interface: '5' }, { interface: 'vlan10' }]);
    expect(lines(m, text)).toEqual([]);
  });

  it('reads what a port does with its clients', () => {
    const text = `hostname "SW"
aaa authorization user-role name "OSPITE"
   vlan-id 30
   exit
aaa port-access authenticator 1-2
aaa port-access authenticator 1-2 client-limit 2
aaa port-access authenticator 1 unauth-vid 30
aaa port-access authenticator active
aaa port-access mac-based 2-3
aaa port-access 3 initial-role "OSPITE"
port-security 4 learn-mode static address-limit 2 mac-address 00005e-005301
port-security 5 learn-mode continuous
spanning-tree 1-4 admin-edge-port
spanning-tree 4 bpdu-protection
lldp admin-status 5 disable
interface 4
   disable
   speed-duplex 100-full
   no power-over-ethernet
   exit
vlan 30
   untagged 1-5
   exit
`;
    const m = aos(text);
    expect(port(m, '1').dot1x).toEqual({
      dot1x: true,
      mab: false,
      roles: [{ event: 'unauth-vid', role: 'VLAN 30' }],
    });
    expect(port(m, '2').dot1x).toEqual({ dot1x: true, mab: true });
    expect(port(m, '3').dot1x).toEqual({
      dot1x: false,
      mab: true,
      roles: [{ event: 'initial-role', role: 'OSPITE', vlan: '30' }],
    });
    expect(port(m, '4')).toMatchObject({
      shutdown: true,
      speed: '100',
      duplex: 'full',
      poe: { mode: 'never' },
      stp: { portfast: true, bpduguard: true },
      portSecurity: {
        enabled: true,
        sticky: true,
        maximum: 2,
        macs: [{ mac: '00:00:5e:00:53:01', sticky: false }],
      },
    });
    expect(port(m, '5').portSecurity?.enabled).toBe(false);
    expect(port(m, '5').discovery).toMatchObject({ lldpTransmit: false, lldpReceive: false });
    expect(references(m, text)).toContainEqual([
      'OSPITE',
      'aaa authorization user-role name "OSPITE"',
    ]);
    expect(lines(m, text)).toEqual([]);

    // Without "authenticator active" 802.1X is not on.
    const off = aos(text.replace('aaa port-access authenticator active\n', ''));
    expect(port(off, '1').dot1x).toBeUndefined();
    expect(port(off, '2').dot1x).toMatchObject({ dot1x: false, mab: true });
  });

  it('listens to CDP only, and takes LLDP as on', () => {
    expect(aos('hostname "SW"\n').discovery).toMatchObject({
      lldp: true,
      cdp: false,
      defaults: ['lldp'],
    });
    expect(aos('hostname "SW"\nno lldp run\n').discovery).toMatchObject({ lldp: false });
  });

  it('leaves a list it does not know among the lines not interpreted', () => {
    const text = 'hostname "SW"\nvlan 10\n   untagged 1/1-2/4\n   exit\n';
    const m = aos(text);
    expect(m.interfaces).toEqual([]);
    expect(lines(m, text)).toEqual(['untagged 1/1-2/4']);
  });
});

describe('the stacks and the fronts', () => {
  it('reads "stacking", with the modules and the management port', () => {
    const m = aos(
      `hostname "SW-STACK"
stacking
   member 1 type "JL322A" mac-address 00005e-005301
   member 1 flexible-module A type JL083A
   member 2 type "JL321A" mac-address 00005e-005302
   exit
oobm
   ip address 192.0.2.20 255.255.255.0
   ip default-gateway 192.0.2.1
   member 1
      ip address dhcp-bootp
      exit
   member 2
      ip address dhcp-bootp
      exit
   exit
vlan 1
   name "DEFAULT_VLAN"
   untagged 1/1-1/48,1/A1-1/A4,2/1-2/48
   exit
`,
      '; hpStack_WC Configuration Editor; Created on release #WC.16.11.0020\n',
    );
    expect(m.model).toBe('JL322A');
    expect(m.stack.map((s) => [s.member, s.model])).toEqual([
      [1, 'JL322A'],
      [2, 'JL321A'],
    ]);
    expect(m.management).toEqual({ ip: '192.0.2.20', interface: 'oobm' });
    expect(port(m, '1/A2').position).toEqual({ member: 1, slot: 1, port: 2, uplink: true });
    const front = deviceFront(m, 2);
    expect(front.ports.filter((p) => /^2\/\d+$/.test(p.name))).toHaveLength(48);
    expect(front.ports.find((p) => p.name === '2/7')?.interface?.name).toBe('2/7');
  });

  it('counts the members once, also when "oobm" lists them again', () => {
    const d = detect(
      splitLines(`Running configuration:

; hpStack_WC Configuration Editor; Created on release #WC.16.11.0020
hostname "SW-VSF"
vsf
   member 1
      type "JL256A" mac-address 00005e-005301
      exit
   member 2
      type "JL254A" mac-address 00005e-005302
      exit
   exit
oobm
   member 1
      ip address dhcp-bootp
      exit
   exit
`),
    );
    expect(d.stack?.value).toBe(2);
    expect(d.model?.value).toBe('JL256A');
    expect(d.hostname?.value).toBe('SW-VSF');
  });

  it('draws the line cards of a 5400R as modules', () => {
    const m = aos(
      `hostname "SW-CORE"
module A type J9986A
module C type J9993A
vlan 1
   untagged A1-A24,C1-C8
   exit
`,
      '; J9850A Configuration Editor; Created on release #KB.16.10.0009\n',
    );
    expect(m.stack.map((s) => [s.member, s.kind])).toEqual([
      [1, undefined],
      [3, 'module'],
    ]);
    expect(port(m, 'C8').position).toMatchObject({ member: 3, port: 8 });
  });

  it('has the front of the switches of the samples', () => {
    expect(deviceType('JL356A')?.name).toBe('HPE Aruba 2540-24G-PoE+-4SFP+');
    expect(deviceType('J9773A')?.name).toBe('HPE Aruba 2530-24G-PoE+');
    const single = deviceFront(sample(MAG), 1);
    expect(single.ports.find((p) => p.name === '27')).toMatchObject({ medium: 'sfp' });
    const second = deviceFront(sample(ACC), 2);
    expect(second.ports.find((p) => p.name === '2/51')).toMatchObject({
      medium: 'sfp',
      uplink: true,
    });
    expect(second.ports.filter((p) => /^2\/\d+$/.test(p.name))).toHaveLength(52);
  });
});

describe('the samples', () => {
  it('reads the stack of branch 4', () => {
    const m = sample(ACC);
    expect(m.location?.text).toBe('Filiale 4 - armadio rete - rack R1');
    // The links of the stack are in no VLAN.
    expect(port(m, '1/49').switchport).toBeUndefined();
    expect(port(m, '1/3')).toMatchObject({
      switchport: { mode: 'access', accessVlan: 10, voiceVlan: 50 },
      dot1x: { dot1x: true, mab: true },
      poe: { mode: 'auto' },
      defaults: ['poe.mode'],
    });
    const all = splitLines(readSampleText(ACC));
    const left = new Set(m.coverage.unknownLines.map((l) => all[l - 1]!.trim().split(/\s/)[0]));
    expect([...left].sort()).toEqual([
      'aaa',
      'activate',
      'cos',
      'device-profile',
      'exit',
      'no',
      'ntp',
      'radius-server',
      'snmp-server',
      'spanning-tree',
      'time',
      'timesync',
      'web-management',
    ]);
  });

  it('joins the two switches by their trunk, and sees the VLAN that is missing', () => {
    const input = (rel: string, show: string) => {
      const model = sample(rel);
      return {
        hostname: model.hostname!,
        file: rel,
        model,
        state: readShowFile(splitLines(readSampleText(show)))!.state,
      };
    };
    const infra = correlate([
      input(ACC, 'show/sw-br4-acc_sessione.txt'),
      input(MAG, 'show/sw-br4-mag_sessione.txt'),
    ]);
    const link = infra.links.find(
      (l) => l.kind === 'lag' && [l.a.node, l.b.node].includes('sw-br4-mag'),
    );
    expect(link).toBeDefined();
    expect(infra.problems.map((p) => p.code)).toEqual(['trunk-allowed']);
  });
});

describe('the shows of an ArubaOS-Switch', () => {
  const acc = readShowFile(splitLines(readSampleText('show/sw-br4-acc_sessione.txt')))!.state;
  const mag = readShowFile(splitLines(readSampleText('show/sw-br4-mag_sessione.txt')))!.state;

  it('reads the state of the ports, of the trunks and of the stack', () => {
    expect(acc).toMatchObject({
      hostname: 'SW-BR4-ACC',
      version: 'WC.16.11.0020',
      serials: ['SG00EXMP41'],
      uptime: '63 days',
    });
    expect(acc.units.map((u) => [u.member, u.model, u.role])).toEqual([
      [1, 'JL256A', 'Commander'],
      [2, 'JL256A', 'Standby'],
    ]);
    expect(acc.ports).toHaveLength(104);
    expect(acc.ports.find((p) => p.name === '1/51')).toMatchObject({
      status: 'connected',
      speed: '10G',
      duplex: 'full',
    });
    expect(acc.ports.find((p) => p.name === '1/47')?.status).toBe('disabled');
    expect(acc.etherchannels).toMatchObject([
      {
        name: 'Trk1',
        flags: 'up',
        protocol: 'LACP',
        members: [
          { name: '1/51', flags: 'up' },
          { name: '2/51', flags: 'up' },
        ],
      },
    ]);
  });

  it('gives a port its MAC addresses, neighbour and PoE', () => {
    const m = sample(ACC);
    const live = portLive(port(m, '1/1'), acc);
    expect(live.macs.map((x) => [x.mac, x.vlan, x.arp.map((a) => a.ip)])).toEqual([
      ['00:00:5e:00:53:d1', 10, ['10.24.10.51']],
      ['00:00:5e:00:53:d2', 50, []],
    ]);
    expect(live.neighbors).toMatchObject([
      { device: 'TEL-BR4-01', port: '00:00:5e:00:53:d2', description: 'WAN PORT' },
    ]);
    expect(live.poe).toMatchObject({ oper: 'delivering', watts: 3.6, class: '2' });
    // The MAC addresses of a trunk are on the trunk.
    expect(portLive(port(m, '1/51'), acc)).toMatchObject({ macsOn: 'Trk1', channelFlags: 'up' });
  });

  it('reads the detail of the neighbours and "show interfaces status"', () => {
    expect(mag.neighbors).toMatchObject([
      { local: '27', device: 'SW-BR4-ACC', port: '1/51', ip: '10.24.99.2' },
      { local: '28', device: 'SW-BR4-ACC', port: '2/51', ip: '10.24.99.2' },
    ]);
    expect(mag.ports.find((p) => p.name === '1')).toMatchObject({ vlan: 'trunk', speed: '1000' });
    expect(mag.ports.find((p) => p.name === '3')).toMatchObject({
      status: 'notconnect',
      type: '100/1000T',
    });
    // The member of a trunk is written "27-Trk1".
    expect(mag.ports.find((p) => p.name === '27')).toMatchObject({ vlan: 'trunk', speed: '10G' });
  });

  it('reads the MAC table of an older release, the ProCurve stack and CDP', () => {
    const text = `SW# show mac-address

 Status and Counters - Port Address Table

  MAC Address   Located on Port
  ------------- ---------------
  00005e-005301 5
  00005e-005302 Trk1
SW# show stacking

 Stack ID         : 00015e00-5301

 MAC Address      : 00005e-005310
 Stack Topology   : Ring
 Stack Status     : Active

  Mbr
  ID  Mac Address   Model                                 Pri Status
  --- ------------- ------------------------------------- --- -------
   1  00005e-005310 Aruba JL322A 2930M-48G-PoE+ Switch    128 Commander
  *2  00005e-005320 Aruba JL321A 2930M-48G Switch         100 Standby
SW# show cdp neighbors detail

 CDP neighbors information for port 12

  Port : 12
  Device ID : SW-CORE.example.org
  Address Type : IP
  Address      : 192.0.2.1
  Platform     : cisco C9300-48P
  Capability   : Switch
  Device Port  : GigabitEthernet1/0/12
  Version      : Cisco IOS Software
SW#
`;
    const s = readShowFile(splitLines(text))!.state;
    expect(s.macs.map((m) => [m.mac, m.port])).toEqual([
      ['00:00:5e:00:53:01', '5'],
      ['00:00:5e:00:53:02', 'Trk1'],
    ]);
    expect(s.units.map((u) => [u.member, u.model, u.role])).toEqual([
      [1, 'JL322A', 'Commander'],
      [2, 'JL321A', 'Standby'],
    ]);
    expect(s.neighbors).toMatchObject([
      { protocol: 'cdp', local: '12', port: 'GigabitEthernet1/0/12', ip: '192.0.2.1' },
    ]);
  });

  it('knows the system from the output, also without a prompt', () => {
    const cases: [string, string | undefined][] = [
      ['show vsf', undefined],
      ['show version', 'WC.16.11.0020'],
      ['show system', 'WC.16.11.0020'],
    ];
    const session = splitLines(readSampleText('show/sw-br4-acc_sessione.txt'));
    for (const [command, version] of cases) {
      const from = session.findIndex((l) => l.endsWith(`# ${command}`));
      const to = session.findIndex((l, i) => i > from && /^SW-BR4-ACC#/.test(l));
      const d = detect(session.slice(from, to));
      expect(d.os?.value, command).toBe('arubaos-switch');
      expect(d.version?.value, command).toBe(version);
    }
    const bare = session.findIndex((l) => l.endsWith('# show interfaces brief'));
    const d = detect(session.slice(bare + 1, bare + 20));
    expect(d.kind.value).toBe('show');
    expect(d.vendor?.value).toBe('hpe');
  });
});
