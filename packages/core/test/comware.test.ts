import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildModel,
  comwareVlans,
  correlate,
  detect,
  deviceFront,
  deviceType,
  hasMacTable,
  modelHints,
  parseComwareRule,
  portLive,
  readShowFile,
  splitLines,
  withHardware,
  type DeviceModel,
} from '../src';
import { readSampleText } from './helpers';

// HPE Comware, FlexNetwork and FlexFabric (#83): the reader, IRF, the output of "display".

const HEAD = '#\n version 7.1.070, Release 3208P02\n#\n sysname SW\n#\n';

function read(full: string): DeviceModel {
  const a = analyzeText(full);
  expect(a.detection.os?.value).toBe('comware');
  return buildModel(splitLines(full), a.tree, modelHints(a.detection))!;
}
const cw = (text: string, head = HEAD) => read(head + text);

const port = (m: DeviceModel, name: string) => m.interfaces.find((i) => i.name === name)!;
/** The lines, counted from the first of the text, with the header before it. */
const unread = (m: DeviceModel, text: string) => {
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

const CORE = 'hpe-comware/sw-br5-core-5130-comware-7.1-irf.txt';
const MAG = 'hpe-comware/sw-br5-mag-5120-comware-5.20.txt';

describe('the VLANs of a Comware port (#83)', () => {
  it('reads the lists with "to"', () => {
    expect(comwareVlans('10 20 to 30 99')).toEqual([
      { from: 10, to: 10 },
      { from: 20, to: 30 },
      { from: 99, to: 99 },
    ]);
    expect(comwareVlans('30 to 20')).toBeNull();
    expect(comwareVlans('all')).toBeNull();
  });

  it('gives a trunk only VLAN 1 until other VLANs are permitted', () => {
    const text = `vlan 1
#
vlan 10
 name UFFICI
#
vlan 20 to 30
#
interface GigabitEthernet1/0/1
 port link-type trunk
#
interface GigabitEthernet1/0/2
 port link-type trunk
 undo port trunk permit vlan 1
 port trunk permit vlan 10 20 to 22
 port trunk pvid vlan 10
#
interface GigabitEthernet1/0/3
 port link-type trunk
 undo port trunk permit vlan 1
 port trunk permit vlan 10
#
interface GigabitEthernet1/0/4
 port link-type trunk
 port trunk permit vlan all
#
interface GigabitEthernet1/0/5
 port access vlan 10
#
interface GigabitEthernet1/0/6
#
return
`;
    const m = cw(text);
    expect(m.vlans.map((v) => v.id)).toEqual([1, 10, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
    expect(port(m, 'GigabitEthernet1/0/1').switchport).toEqual({
      mode: 'trunk',
      nativeVlan: 1,
      allowed: ids(1),
    });
    expect(port(m, 'GigabitEthernet1/0/2').switchport).toEqual({
      mode: 'trunk',
      nativeVlan: 10,
      allowed: { all: false, ranges: [ids(10).ranges[0], { from: 20, to: 22 }] },
    });
    // Its VLAN is not permitted: what comes without a tag goes nowhere.
    expect(port(m, 'GigabitEthernet1/0/3').switchport).toEqual({
      mode: 'trunk',
      allowed: ids(10),
    });
    expect(port(m, 'GigabitEthernet1/0/4').switchport?.allowed?.all).toBe(true);
    expect(port(m, 'GigabitEthernet1/0/5').switchport).toEqual({ mode: 'access', accessVlan: 10 });
    expect(port(m, 'GigabitEthernet1/0/6')).toMatchObject({
      switchport: { mode: 'access', accessVlan: 1 },
      defaults: ['switchport.mode', 'switchport.accessVlan'],
    });
    expect(unread(m, text)).toEqual([]);
    expect(references(m, text)).toContainEqual(['10', 'vlan 10']);
  });

  it('reads the hybrid ports, also in front of a phone', () => {
    const m = cw(`interface GigabitEthernet1/0/1
 port link-type hybrid
 undo port hybrid vlan 1
 port hybrid vlan 50 tagged
 port hybrid vlan 10 untagged
 port hybrid pvid vlan 10
 voice-vlan 50 enable
#
interface GigabitEthernet1/0/2
 port link-type hybrid
 port hybrid vlan 10 20 tagged
 port hybrid vlan 30 untagged
 port hybrid pvid vlan 30
#
`);
    expect(port(m, 'GigabitEthernet1/0/1').switchport).toEqual({
      mode: 'access',
      accessVlan: 10,
      voiceVlan: 50,
    });
    expect(port(m, 'GigabitEthernet1/0/2').switchport).toEqual({
      mode: 'general',
      nativeVlan: 30,
      allowed: ids(10, 20),
      untagged: ids(1, 30),
    });
    expect(m.features).toContain('voice-vlan');
  });
});

describe('the configuration of a Comware switch (#83)', () => {
  it('reads the LAGs, with their mode, and the ports of layer 3', () => {
    const m = cw(`interface Bridge-Aggregation1
 port access vlan 10
 link-aggregation mode dynamic
#
interface Bridge-Aggregation2
#
interface Route-Aggregation3
 ip address 192.0.2.1 30
#
interface GigabitEthernet1/0/1
 port access vlan 10
 port link-aggregation group 1
#
interface GigabitEthernet1/0/2
 port access vlan 10
 port link-aggregation group 1
 lacp mode passive
#
interface GigabitEthernet1/0/3
 port link-aggregation group 2
#
interface Ten-GigabitEthernet1/0/49
 port link-mode route
 port link-aggregation group 3
#
interface Ten-GigabitEthernet1/0/50
 port link-mode route
 ip binding vpn-instance CLIENTI
 ip address 198.51.100.1 255.255.255.0
#
`);
    expect(port(m, 'Bridge-Aggregation1').members).toEqual([
      'GigabitEthernet1/0/1',
      'GigabitEthernet1/0/2',
    ]);
    expect(port(m, 'GigabitEthernet1/0/1').lag).toEqual({
      group: 'Bridge-Aggregation1',
      mode: 'active',
    });
    expect(port(m, 'GigabitEthernet1/0/2').lag?.mode).toBe('passive');
    expect(port(m, 'GigabitEthernet1/0/3').lag).toEqual({
      group: 'Bridge-Aggregation2',
      mode: 'on',
    });
    expect(port(m, 'Route-Aggregation3')).toMatchObject({
      kind: 'lag',
      switchport: { mode: 'routed' },
      members: ['Ten-GigabitEthernet1/0/49'],
      ipv4: [{ ip: '192.0.2.1', prefix: 30 }],
    });
    expect(port(m, 'Ten-GigabitEthernet1/0/50')).toMatchObject({
      vrf: 'CLIENTI',
      switchport: { mode: 'routed' },
      ipv4: [{ ip: '198.51.100.1', prefix: 24 }],
    });
  });

  it('reads VRRP, the relay and the routes', () => {
    const m = cw(`interface Vlan-interface10
 ip address 192.0.2.2 255.255.255.0
 ip address 198.51.100.2 255.255.255.0 sub
 vrrp vrid 1 virtual-ip 192.0.2.1
 vrrp vrid 1 priority 120
 undo vrrp vrid 1 preempt-mode
 dhcp select relay
 dhcp relay server-address 203.0.113.10
#
 ip route-static 0.0.0.0 0 192.0.2.254 preference 80 description Verso il firewall
 ip route-static 10.0.0.0 255.0.0.0 NULL0
 ip route-static vpn-instance CLIENTI 10.1.0.0 16 Vlan-interface10 192.0.2.7
#
`);
    expect(port(m, 'Vlan-interface10')).toMatchObject({
      kind: 'svi',
      vlanId: 10,
      ipv4: [
        { ip: '192.0.2.2', prefix: 24 },
        { ip: '198.51.100.2', prefix: 24, secondary: true },
      ],
      virtualIps: [{ protocol: 'vrrp', group: 1, ip: '192.0.2.1', priority: 120, preempt: false }],
      helperAddresses: ['203.0.113.10'],
    });
    expect(m.contexts[0]!.routing.statics).toMatchObject([
      { dst: { ip: '0.0.0.0', prefix: 0 }, gateway: '192.0.2.254', distance: 80 },
      { dst: { ip: '10.0.0.0', prefix: 8 }, device: 'NULL0', blackhole: true },
      { vrf: 'CLIENTI', device: 'Vlan-interface10', gateway: '192.0.2.7' },
    ]);
    expect(m.contexts[0]!.routing.statics[0]!.name).toBe('Verso il firewall');
  });

  it('reads OSPF and BGP with their policies', () => {
    const text = `interface LoopBack0
 ip address 192.0.2.255 255.255.255.255
#
interface Vlan-interface10
 ip address 192.0.2.2 255.255.255.0
#
ospf 1 router-id 192.0.2.255
 silent-interface Vlan-interface10
 import-route static route-policy STATICHE
 area 0.0.0.0
  network 192.0.2.0 0.0.0.255
#
bgp 65001
 peer 198.51.100.1 as-number 65002
 peer 198.51.100.1 description Fornitore
 #
 address-family ipv4 unicast
  network 192.0.2.0 255.255.255.0
  peer 198.51.100.1 enable
  peer 198.51.100.1 route-policy STATICHE export
#
route-policy STATICHE permit node 10
 if-match ip address prefix-list INTERNE
#
 ip prefix-list INTERNE index 10 permit 10.0.0.0 8 less-equal 24
#
`;
    const m = cw(text);
    const { ospf, bgp, routeMaps, prefixLists } = m.contexts[0]!.routing;
    expect(ospf[0]).toMatchObject({
      process: '1',
      routerId: '192.0.2.255',
      redistribute: [{ protocol: 'static', routeMap: 'STATICHE' }],
    });
    expect(ospf[0]!.interfaces.map((i) => [i.name, i.area, i.passive])).toContainEqual([
      'Vlan-interface10',
      '0.0.0.0',
      true,
    ]);
    expect(bgp).toMatchObject({
      asn: '65001',
      networks: [{ prefix: '192.0.2.0/24' }],
      neighbors: [
        {
          address: '198.51.100.1',
          remoteAs: '65002',
          description: 'Fornitore',
          routeMapOut: 'STATICHE',
        },
      ],
    });
    expect(routeMaps).toMatchObject([
      { name: 'STATICHE', entries: [{ seq: 10, match: ['ip address prefix-list INTERNE'] }] },
    ]);
    expect(prefixLists).toMatchObject([
      { name: 'INTERNE', entries: [{ seq: 10, prefix: '10.0.0.0/8', le: 24 }] },
    ]);
    expect(unread(m, text)).toEqual([]);
    expect(references(m, text)).toContainEqual([
      'INTERNE',
      'ip prefix-list INTERNE index 10 permit 10.0.0.0 8 less-equal 24',
    ]);
  });

  it('counts 802.1X, MAC authentication and port security only when the switch has them on', () => {
    const ports = `interface GigabitEthernet1/0/1
 dot1x
 mac-authentication
 dot1x guest-vlan 20
#
interface GigabitEthernet1/0/2
 port-security port-mode userlogin-secure-or-mac
#
interface GigabitEthernet1/0/3
 port-security max-mac-count 2
 port-security port-mode autolearn
#
`;
    const off = cw(ports);
    expect(off.interfaces.some((i) => i.dot1x)).toBe(false);
    expect(port(off, 'GigabitEthernet1/0/3').portSecurity?.enabled).toBe(false);
    const on = cw(` dot1x\n#\n port-security enable\n#\n${ports}`);
    expect(port(on, 'GigabitEthernet1/0/1').dot1x).toEqual({
      dot1x: true,
      mab: false,
      roles: [{ event: 'guest', role: 'VLAN 20' }],
    });
    expect(port(on, 'GigabitEthernet1/0/2').dot1x).toMatchObject({ dot1x: true, mab: true });
    expect(port(on, 'GigabitEthernet1/0/3').portSecurity).toMatchObject({
      enabled: true,
      maximum: 2,
    });
  });
});

describe('the ACLs of Comware (#83)', () => {
  it('reads the rules, their conditions in any order', () => {
    expect(
      parseComwareRule(
        'rule 5 permit tcp destination 198.51.100.10 0 source 192.0.2.0 0.0.0.255 destination-port range 80 443 logging',
        'extended',
      ),
    ).toMatchObject({
      seq: 5,
      action: 'permit',
      protocol: 'tcp',
      source: { kind: 'wildcard', ip: '192.0.2.0', wildcard: '0.0.0.255' },
      destination: { kind: 'host', ip: '198.51.100.10' },
      destinationPort: { op: 'range', ports: ['80', '443'] },
      options: ['log'],
    });
    expect(parseComwareRule('rule 0 deny', 'standard')).toMatchObject({
      action: 'deny',
      source: { kind: 'any' },
    });
    expect(parseComwareRule('rule 0 permit tcp source nowhere', 'extended')).toBeNull();
  });

  it('knows an ACL by its number and its name, and what passes at its end', () => {
    const text = `acl advanced 3000 name OSPITI
 rule 0 deny ip destination 192.0.2.0 0.0.0.255
#
acl basic 2000
 rule 0 permit source 192.0.2.0 0.0.0.255
#
interface Vlan-interface20
 ip address 198.51.100.1 255.255.255.0
 packet-filter name OSPITI inbound
#
line vty 0 63
 acl 2000 inbound
#
`;
    const acls = (m: DeviceModel) =>
      m.contexts[0]!.acls.map((a) => [a.name, a.implicit, a.bindings.map((b) => b.kind)]);
    const m = cw(text);
    expect(acls(m)).toEqual([
      ['3000', 'permit', ['interface']],
      ['2000', undefined, ['line']],
    ]);
    expect(port(m, 'Vlan-interface20').aclIn).toBe('3000');
    expect(acls(cw(` packet-filter default deny\n#\n${text}`))[0]).toEqual([
      '3000',
      undefined,
      ['interface'],
    ]);
  });
});

describe('the samples of branch 5 (#83)', () => {
  const core = read(readSampleText(CORE));
  const mag = read(readSampleText(MAG));
  const coreShow = readShowFile(splitLines(readSampleText('show/sw-br5-core_sessione.txt')))!;
  const magShow = readShowFile(splitLines(readSampleText('show/sw-br5-mag_sessione.txt')))!;

  it('reads the IRF stack, whose links are in no VLAN', () => {
    expect(core.stack.map((s) => s.member)).toEqual([1, 2]);
    expect(port(core, 'Ten-GigabitEthernet1/0/49').switchport).toBeUndefined();
    expect(core.location?.text).toBe('Filiale 5 - armadio di rete - rack R1');
    expect(port(core, 'GigabitEthernet1/0/2')).toMatchObject({
      poe: { mode: 'auto' },
      stp: { portfast: true, bpduguard: true },
      dot1x: { dot1x: true, mab: true },
    });
    // Without "poe enable" a port gives no power.
    expect(port(core, 'GigabitEthernet2/0/41').poe?.mode).toBe('never');
  });

  it('reads 5.20 with its own words', () => {
    expect(mag.version).toBe('5.20.99');
    expect(mag.discovery?.lldp).toBe(true);
    expect(port(mag, 'GigabitEthernet1/0/1').switchport).toMatchObject({
      mode: 'access',
      accessVlan: 10,
      voiceVlan: 50,
    });
    expect(port(mag, 'GigabitEthernet1/0/7').portSecurity).toMatchObject({
      enabled: true,
      sticky: true,
      maximum: 1,
      macs: [{ mac: '00:00:5e:00:53:ed', vlan: 40 }],
    });
    expect(mag.contexts[0]!.acls[0]!.bindings.map((b) => b.kind)).toEqual(['line']);
  });

  it('reads the output of "display", with the short names of the ports', () => {
    const s = coreShow.state;
    expect(coreShow.hostname).toBe('SW-BR5-CORE');
    expect(s.units.map((u) => [u.member, u.model, u.serial, u.role])).toEqual([
      [1, 'JG937A', 'CN00EXMP51', 'Master'],
      [2, 'JG937A', 'CN00EXMP52', 'Standby'],
    ]);
    const live = portLive(port(core, 'GigabitEthernet1/0/1'), s);
    expect(live.status).toMatchObject({ status: 'connected', speed: '1G', duplex: 'full' });
    expect(live.macs.map((m) => m.vlan)).toEqual([10, 50]);
    // The MAC table is there: a port that is on and has no MAC is worth a look.
    expect(hasMacTable(s)).toBe(true);
    expect(portLive(port(core, 'GigabitEthernet1/0/4'), s).noMac).toBe(true);
    expect(live.neighbors.map((n) => n.device)).toEqual(['TEL-BR5-01']);
    expect(live.poe).toMatchObject({ oper: 'delivering', watts: 3.9 });
    expect(s.etherchannels.map((e) => e.members.map((x) => x.name))).toEqual([
      ['GigabitEthernet1/0/47', 'GigabitEthernet2/0/47'],
      ['Ten-GigabitEthernet1/0/51', 'Ten-GigabitEthernet2/0/51'],
    ]);
    expect(s.routes.find((r) => r.prefix === '0.0.0.0/0')).toMatchObject({
      code: 'S',
      distance: 60,
      gateway: '10.25.30.1',
      interface: 'Vlan-interface30',
    });
    // The older release writes the names in full and the neighbours one by one.
    expect(magShow.state.macs).toHaveLength(6);
    expect(magShow.state.neighbors.map((n) => [n.local, n.device, n.ip])).toEqual([
      ['GigabitEthernet1/0/2', 'TEL-BR5-02', '10.25.50.12'],
      ['GigabitEthernet1/0/25', 'SW-BR5-CORE', '10.25.99.2'],
      ['GigabitEthernet1/0/26', 'SW-BR5-CORE', '10.25.99.2'],
    ]);
  });

  it('joins the two switches by their LAG and says which VLAN misses on one side', () => {
    const infra = correlate([
      { hostname: 'SW-BR5-CORE', file: 'core', model: core, state: coreShow.state },
      { hostname: 'SW-BR5-MAG', file: 'mag', model: mag, state: magShow.state },
    ]);
    const lag = infra.links.find((l) => l.kind === 'lag' && l.b.node === 'sw-br5-mag')!;
    expect(lag).toMatchObject({
      a: { node: 'sw-br5-core', interface: 'Bridge-Aggregation2' },
      b: { interface: 'Bridge-Aggregation1' },
      verified: true,
    });
    expect(infra.problems.map((p) => p.code)).toEqual(['trunk-allowed']);
  });

  it('draws the front of the model for every member of the stack', () => {
    const type = deviceType('5130 48G PoE+ 4SFP+ (370W) EI Switch');
    expect(type?.key).toBe('JG937A');
    expect(deviceType('A5120-24G-PoE+ EI Switch with 2 Interface Slots')?.key).toBe('JG236A');
    expect(deviceType('HPE FF 5700-40XG-2QSFP+ Switch')?.key).toBe('JG896A');
    expect(deviceType('5130 99G Switch')).toBeUndefined();

    const units = coreShow.state.units;
    const stack = withHardware(core, coreShow.state.model, units);
    expect(stack.stack.map((s) => s.model)).toEqual(['JG937A', 'JG937A']);
    const front = deviceFront(stack, 2);
    expect(front.type?.key).toBe('JG937A');
    const up = front.ports.find((p) => p.name === 'Ten-GigabitEthernet2/0/51');
    expect(up?.interface?.description).toBe('SW-BR5-MAG GE1/0/26');
    // Every port of the configuration is on the front, and no port is there twice.
    expect(front.ports.filter((p) => p.interface).length).toBe(52);
    expect(new Set(front.ports.map((p) => p.name)).size).toBe(front.ports.length);
  });

  it('knows the system from the output, also without a prompt', () => {
    const session = splitLines(readSampleText('show/sw-br5-core_sessione.txt'));
    const starts = session.flatMap((l, i) => (/^<SW-BR5-CORE>display/.test(l) ? [i] : []));
    for (const from of starts) {
      const to = session.findIndex((l, i) => i > from && l.startsWith('<SW-BR5-CORE>'));
      const command = session[from]!.slice('<SW-BR5-CORE>'.length);
      const d = detect(session.slice(from + 1, to));
      expect(d.kind.value, command).toBe('show');
      expect(d.vendor?.value, command).toBe('hpe');
    }
  });
});
