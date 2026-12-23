import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildModel,
  commandId,
  correlate,
  detect,
  deviceFront,
  deviceType,
  mergeStates,
  modelHints,
  portLive,
  readShowFile,
  splitLines,
  vlanGateways,
  withHardware,
  type CorrelationInput,
  type DeviceModel,
  type DeviceState,
  type Problem,
} from '../src';
import { readSampleText, sampleClient } from './helpers';

// Aruba AOS-CX (#79): the reader, the VSX pair, the shows.

const head = (version = 'FL.10.13.1050') =>
  `Current configuration:\n!\n!Version AOS-CX ${version}\n!export-password: default\n`;

function cx(text: string, version?: string): DeviceModel {
  const full = head(version) + text;
  const a = analyzeText(full);
  expect(a.detection.os?.value).toBe('aos-cx');
  return buildModel(splitLines(full), a.tree, modelHints(a.detection))!;
}

const device = (text: string, state?: DeviceState): CorrelationInput => {
  const model = cx(text, 'LL.10.13.1050');
  return {
    hostname: model.hostname!,
    file: `${model.hostname}.txt`,
    model,
    ...(state ? { state } : {}),
  };
};

const sample = (rel: string): DeviceModel => {
  const text = readSampleText(rel);
  const a = analyzeText(text);
  return buildModel(splitLines(text), a.tree, modelHints(a.detection))!;
};

const port = (m: DeviceModel, name: string) => m.interfaces.find((i) => i.name === name)!;
const lines = (m: DeviceModel, text: string) => {
  const all = splitLines(head() + text);
  return m.coverage.unknownLines.map((l) => all[l - 1]!.trim());
};
/** The names in the lines that lead to a definition. */
const references = (m: DeviceModel, text: string) => {
  const all = splitLines(head() + text);
  return m.references.map((r) => all[r.line - 1]!.slice(r.from, r.to));
};
const codes = (problems: readonly Problem[]) =>
  problems
    .filter((p) => p.code.startsWith('pair-'))
    .map((p) => p.code)
    .sort();

const CORE1 = 'aruba-cx/sw-st-core1-8360-aoscx-10.13.txt';
const ACC1 = 'aruba-cx/sw-st-acc1-6300m-aoscx-10.13.txt';

describe('the configuration of an Aruba CX (#79)', () => {
  it('reads access, trunk and routed ports', () => {
    const m = cx(`hostname CX
interface 1/1/1
    no shutdown
    no routing
    vlan access 10
interface 1/1/2
    no routing
    vlan trunk native 1
    vlan trunk allowed 10,20-22
    vlan trunk allowed 30
interface 1/1/3
    routing
    ip address 192.0.2.1/24
    ip address 198.51.100.1/24 secondary
    vrf attach OSPITI
    ip mtu 9000
interface 1/1/4
    vlan trunk allowed all
`);
    expect(port(m, '1/1/1').switchport).toEqual({ mode: 'access', accessVlan: 10 });
    expect(port(m, '1/1/2').switchport).toEqual({
      mode: 'trunk',
      nativeVlan: 1,
      allowed: {
        all: false,
        ranges: [
          { from: 10, to: 10 },
          { from: 20, to: 22 },
          { from: 30, to: 30 },
        ],
      },
    });
    expect(port(m, '1/1/3')).toMatchObject({
      switchport: { mode: 'routed' },
      vrf: 'OSPITI',
      mtu: 9000,
      ipv4: [
        { ip: '192.0.2.1', prefix: 24 },
        { ip: '198.51.100.1', prefix: 24, secondary: true },
      ],
    });
    expect(port(m, '1/1/4').switchport?.allowed?.all).toBe(true);
  });

  it('gives a LAG its LACP mode and its members its VLANs', () => {
    const text = `hostname CX
interface lag 5
    no shutdown
    no routing
    vlan access 20
    lacp mode passive
interface lag 6
    no shutdown
    no routing
    vlan access 30
interface 1/1/1
    no shutdown
    lag 5
interface 1/1/2
    no shutdown
    lag 6
`;
    const m = cx(text);
    expect(port(m, 'lag5').members).toEqual(['1/1/1']);
    expect(port(m, '1/1/1')).toMatchObject({
      lag: { group: 'lag5', mode: 'passive' },
      switchport: { mode: 'access', accessVlan: 20 },
    });
    // Without LACP the LAG is static.
    expect(port(m, '1/1/2').lag).toEqual({ group: 'lag6', mode: 'on' });
    expect(references(m, text)).toEqual(['5', '6']);
  });

  it('knows how the ports of a series are born, and marks what is not sure', () => {
    const text = 'hostname CX\ninterface 1/1/1\n    description Libera\n';
    const core = port(cx(text, 'LL.10.13.1050'), '1/1/1');
    expect(core).toMatchObject({ shutdown: true, switchport: { mode: 'routed' } });
    expect(core.defaults).toEqual(['switchport.mode', 'shutdown']);
    expect(core.unverified).toBeUndefined();

    const campus = port(cx(text, 'ML.10.13.1050'), '1/1/1');
    expect(campus).toMatchObject({
      shutdown: false,
      switchport: { mode: 'access', accessVlan: 1 },
    });
    // A series the app does not know.
    expect(port(cx(text, 'ZZ.10.13.1050'), '1/1/1').unverified).toContain('switchport.mode');
  });

  it('reads VLANs, SVIs and the management port with its gateway', () => {
    const m = cx(`hostname CX
vlan 1,10-11
vlan 20
    name VOCE
    voice
vlan 30
    description OSPITI
    apply access-list ip ACL-OSPITI in
interface mgmt
    no shutdown
    ip static 192.0.2.5/24
    default-gateway 192.0.2.1
    nameserver 192.0.2.53
interface vlan 20
    ip address 198.51.100.1/24
    ip helper-address 192.0.2.10
access-list ip ACL-OSPITI
    10 deny any any 198.51.100.0/255.255.255.0
`);
    expect(m.vlans.map((v) => [v.id, v.name, v.voice])).toEqual([
      [1, undefined, undefined],
      [10, undefined, undefined],
      [11, undefined, undefined],
      [20, 'VOCE', true],
      [30, 'OSPITI', undefined],
    ]);
    expect(m.management).toEqual({ ip: '192.0.2.5', interface: 'mgmt' });
    expect(m.contexts[0]!.routing.statics[0]).toMatchObject({
      gateway: '192.0.2.1',
      vrf: 'mgmt',
      kind: 'default-gateway',
    });
    expect(port(m, 'vlan20')).toMatchObject({
      kind: 'svi',
      vlanId: 20,
      helperAddresses: ['192.0.2.10'],
    });
    expect(m.contexts[0]!.acls[0]!.bindings).toMatchObject([
      { kind: 'interface', interface: 'vlan30', direction: 'in' },
    ]);
  });

  it('reads access lists with groups of addresses and ports', () => {
    const text = `hostname CX
object-group ip address OG-SERVER
    10 192.0.2.10
    20 192.0.2.64/255.255.255.192
object-group port PG-WEB
    10 eq 443
    20 range 8000 8010
access-list ip ACL-WEB
    10 comment Solo il web
    20 permit tcp any OG-SERVER group PG-WEB log
    30 permit udp 198.51.100.0/255.255.255.0 any eq 53
    40 deny any any any count
interface vlan 10
    apply access-list ip ACL-WEB routed-in
`;
    const m = cx(text);
    const ctx = m.contexts[0]!;
    expect(ctx.objectGroups.map((g) => [g.name, g.type, g.entries.length])).toEqual([
      ['OG-SERVER', 'network', 2],
      ['PG-WEB', 'service', 2],
    ]);
    const acl = ctx.acls[0]!;
    expect(acl.entries.map((e) => e.action)).toEqual(['remark', 'permit', 'permit', 'deny']);
    expect(acl.entries[1]).toMatchObject({
      seq: 20,
      protocol: 'tcp',
      source: { kind: 'any' },
      destination: { kind: 'object-group', name: 'OG-SERVER' },
      options: ['log'],
    });
    expect(acl.entries[2]).toMatchObject({
      source: { kind: 'subnet', ip: '198.51.100.0', prefix: 24 },
    });
    // Every protocol is "ip" in the model.
    expect(acl.entries[3]).toMatchObject({ protocol: 'ip', options: ['count'] });
    expect(port(m, 'vlan10').aclIn).toBe('ACL-WEB');
    expect(references(m, text)).toEqual(['OG-SERVER', 'PG-WEB', 'ACL-WEB']);
  });

  it('reads routes, OSPF with its passive interfaces, and BGP', () => {
    const m = cx(`hostname CX
vrf BACKUP
ip route 0.0.0.0/0 192.0.2.1
ip route 203.0.113.0/24 192.0.2.2 vrf BACKUP distance 200
ip route 198.51.100.0/24 blackhole
interface vlan 10
    ip address 192.0.2.10/24
    ip ospf 1 area 0.0.0.0
    ip ospf passive
    ip ospf cost 50
interface vlan 20
    ip address 192.0.2.130/25
    ip ospf 1 area 0.0.0.0
router ospf 1
    router-id 192.0.2.10
    redistribute static
    area 0.0.0.0
router bgp 65010
    bgp router-id 192.0.2.10
    neighbor 192.0.2.1 remote-as 65020
    address-family ipv4 unicast
        neighbor 192.0.2.1 activate
        network 198.51.100.0/24
    exit-address-family
`);
    const r = m.contexts[0]!.routing;
    expect(r.statics.map((s) => [s.gateway, s.vrf, s.distance, s.blackhole])).toEqual([
      ['192.0.2.1', undefined, undefined, undefined],
      ['192.0.2.2', 'BACKUP', 200, undefined],
      [undefined, undefined, undefined, true],
    ]);
    expect(r.ospf[0]).toMatchObject({ process: '1', routerId: '192.0.2.10' });
    expect(port(m, 'vlan10').ospf).toMatchObject({ area: '0.0.0.0', cost: 50 });
    expect(r.bgp).toMatchObject({ asn: '65010' });
    expect(r.bgp!.neighbors[0]).toMatchObject({ address: '192.0.2.1', remoteAs: '65020' });
  });

  it('reads 802.1X with its roles, port security, PoE and spanning tree', () => {
    const text = `hostname CX
port-access role RUOLO-CRITICO
    vlan access 10
interface 1/1/1
    no routing
    vlan access 20
    spanning-tree bpdu-guard
    spanning-tree port-type admin-edge
    no power-over-ethernet
    aaa authentication port-access critical-role RUOLO-CRITICO
    aaa authentication port-access dot1x authenticator
        max-retries 1
        enable
    aaa authentication port-access mac-auth
        enable
interface 1/1/2
    no routing
    vlan access 20
    port-access port-security
        enable
        client-limit 2
        mac-address 00:00:5e:00:53:01
interface 1/1/3
    no routing
    vlan access 20
    loop-protect
    aaa authentication port-access mac-auth
`;
    const m = cx(text);
    expect(port(m, '1/1/1')).toMatchObject({
      stp: { bpduguard: true, portfast: true },
      poe: { mode: 'never' },
      dot1x: {
        dot1x: true,
        mab: true,
        roles: [{ event: 'critical', role: 'RUOLO-CRITICO', vlan: '10' }],
      },
    });
    expect(port(m, '1/1/2').portSecurity).toEqual({
      enabled: true,
      sticky: false,
      maximum: 2,
      macs: [{ mac: '00:00:5e:00:53:01', sticky: false }],
    });
    // Without "enable" the authentication is not on.
    expect(port(m, '1/1/3').dot1x).toBeUndefined();
    expect(lines(m, text)).toEqual(['loop-protect']);
    expect(references(m, text)).toContain('RUOLO-CRITICO');
  });

  it('puts the ports on the front, with the members of a VSF stack', () => {
    const m = sample('show/sw-dc-cx_sessione.txt');
    expect(m.stack.map((s) => [s.member, s.model])).toEqual([
      [1, 'JL727B'],
      [2, 'JL727B'],
    ]);
    // The library has the first revision of the model.
    expect(deviceType('JL727B')?.name).toMatch(/6200F-48G/);
    const second = deviceFront(m, 2);
    expect(second.ports.find((p) => p.name === '2/1/52')).toMatchObject({
      medium: 'sfp',
      uplink: true,
    });
    expect(second.ports.filter((p) => /^2\/1\//.test(p.name))).toHaveLength(52);
  });

  it('draws the line cards of a 6400 as modules', () => {
    const m = cx(
      `hostname CX
interface 1/3/1
    no routing
    vlan access 10
interface 1/4/48
    no routing
    vlan access 10
`,
      'FL.10.13.1050',
    );
    expect(m.stack.map((s) => [s.member, s.kind])).toEqual([
      [1, undefined],
      [3, 'module'],
      [4, 'module'],
    ]);
    expect(port(m, '1/4/48').position).toMatchObject({ member: 4, port: 48 });
  });

  it('leaves in the samples only the lines the app does not use', () => {
    const text = readSampleText(ACC1);
    const m = sample(ACC1);
    const all = splitLines(text);
    const left = new Set(m.coverage.unknownLines.map((l) => all[l - 1]!.trim().split(/\s/)[0]));
    expect([...left].sort()).toEqual([
      'aaa',
      'clock',
      'https-server',
      'ip',
      'loop-protect',
      'ntp',
      'radius',
      'radius-server',
      'server',
      'snmp-server',
      'spanning-tree',
      'ssh',
      'user',
    ]);
  });
});

/** Half of a VSX pair; the options make it different from the other. */
function half(
  n: 1 | 2,
  o: {
    mac?: string;
    role?: string;
    peer?: string;
    gatewayMac?: string;
    isl?: string;
    allowed?: string;
    lag?: string;
  } = {},
): string {
  return `hostname CX-${n === 1 ? 'A' : 'B'}
vrf KA
vlan 1,10,20
interface lag 10 multi-chassis
    description SW-ACC
    no shutdown
    no routing
    vlan trunk native 1
    vlan trunk allowed ${o.allowed ?? '10,20'}
    lacp mode active
${o.lag ?? ''}interface lag 256
    no shutdown
    no routing
    vlan trunk native 1 tag
    vlan trunk allowed all
    lacp mode active
interface 1/1/1
    no shutdown
    lag 10
interface 1/1/47
    no shutdown
    vrf attach KA
    ip address 192.0.2.${n}/30
interface 1/1/49
    no shutdown
    lag 256
interface vlan 10
    ip address 198.51.100.${n + 1}/24
    active-gateway ip 198.51.100.1 mac ${o.gatewayMac ?? '12:00:00:00:00:01'}
vsx
    system-mac ${o.mac ?? '02:01:00:00:00:01'}
${o.isl ?? '    inter-switch-link lag 256\n'}    role ${o.role ?? (n === 1 ? 'primary' : 'secondary')}
    keepalive peer ${o.peer ?? `192.0.2.${3 - n}`} source 192.0.2.${n} vrf KA
`;
}

describe('the VSX pair of two Aruba CX (#79)', () => {
  it('reads the pair, its ISL, its multi-chassis LAGs and its gateways', () => {
    const m = cx(half(1), 'LL.10.13.1050');
    expect(m.pair).toMatchObject({
      kind: 'vsx',
      domain: '02:01:00:00:00:01',
      peerLink: 'lag256',
      role: 'primary',
      keepalive: { destination: '192.0.2.2', source: '192.0.2.1', vrf: 'KA' },
    });
    expect(port(m, 'lag256').trunkRole).toBe('icl');
    expect(port(m, 'lag10')).toMatchObject({ mclag: { id: '10' }, trunkRole: 'mclag' });
    expect(port(m, 'vlan10').virtualIps).toMatchObject([
      { protocol: 'active-gateway', ip: '198.51.100.1', mac: '12:00:00:00:00:01' },
    ]);
    expect(m.features).toContain('vsx');
  });

  it('links the two switches and finds no problem in a good pair', () => {
    const infra = correlate([device(half(1)), device(half(2))]);
    expect(infra.pairs).toMatchObject([{ kind: 'vsx', a: 'cx-a', b: 'cx-b' }]);
    const isl = infra.links.find((l) => l.sources.some((s) => s.kind === 'vsx'))!;
    expect([isl.a.interface, isl.b.interface]).toEqual(['lag256', 'lag256']);
    expect(codes(infra.problems)).toEqual([]);
    // From the switch below, the gateway is the address both of them answer for.
    const acc = device(`hostname SW-ACC
vlan 1,10
interface lag 1
    no shutdown
    no routing
    description CX-A lag 10
    vlan trunk native 1
    vlan trunk allowed 10
    lacp mode active
interface 1/1/49
    no shutdown
    lag 1
`);
    const all = [device(half(1)), device(half(2)), acc];
    const models = new Map(all.map((d) => [d.hostname.toLowerCase(), d.model]));
    const found = vlanGateways(correlate(all), (k) => models.get(k) ?? null, 'sw-acc', 10);
    expect(found.some((g) => JSON.stringify(g).includes('198.51.100.1'))).toBe(true);
  });

  it('finds what is different between the two', () => {
    const of = (a: string, b: string) => correlate([device(a), device(b)]).problems;
    expect(codes(of(half(1), half(2, { role: 'primary' })))).toEqual(['pair-role']);
    expect(codes(of(half(1), half(2, { mac: '02:01:00:00:00:02' })))).toEqual(['pair-domain']);
    expect(codes(of(half(1), half(2, { peer: '203.0.113.9' })))).toEqual(['pair-keepalive']);
    expect(codes(of(half(1), half(2, { gatewayMac: '12:00:00:00:00:02' })))).toEqual([
      'pair-virtual-ip',
    ]);
    expect(codes(of(half(1), half(2, { allowed: '10' })))).toEqual(['pair-lag-vlans']);
    expect(codes(of(half(1), half(2, { isl: '' })))).toContain('pair-peer-link');
    const lag = `interface lag 11 multi-chassis
    no shutdown
    no routing
    vlan access 10
    lacp mode active
`;
    const [one] = of(half(1, { lag }), half(2)).filter((p) => p.code === 'pair-lag-one-side');
    expect(one!.values).toMatchObject({ kind: 'vsx', id: '11', device: 'CX-A', peer: 'CX-B' });
  });

  it('does not make a pair of a vPC domain and a VSX pair', () => {
    const nexus = `!Command: show running-config
version 10.3(4a) Bios:version 05.50
hostname CX-N
feature vpc
vpc domain 10
  peer-keepalive destination 192.0.2.1 source 192.0.2.2
interface mgmt0
  ip address 192.0.2.2/24
`;
    const a = analyzeText(nexus);
    const model = buildModel(splitLines(nexus), a.tree, modelHints(a.detection))!;
    const infra = correlate([device(half(1)), { hostname: 'CX-N', file: 'n.txt', model }]);
    expect(infra.pairs).toEqual([]);
  });

  it('says what the shows see: the ISL, the keepalive, a LAG that is down', () => {
    const state = readShowFile(
      splitLines(`CX-A# show vsx brief
ISL State                              : Out-Of-Sync
Device State                           : Waiting-For-Peer
Keepalive State                        : Keepalive-Failed
Device Role                            : Primary
Number of Multi-chassis LAG interfaces : 1
CX-A# show lacp interfaces
Actor details of all interfaces:
Intf       Aggr       Port  Port  State   System-ID         System Aggr Forwarding
           Name       Id    Pri                             Pri    Key  State
1/1/1      lag10(mc)                                                    down
CX-A#
`),
    ).state;
    expect(state.pair).toMatchObject({
      kind: 'vsx',
      peerUp: false,
      keepaliveUp: false,
      role: 'primary',
      lags: [{ id: '10', port: 'lag10', up: false }],
    });
    const infra = correlate([
      device(half(1), mergeStates([{ file: 's.txt', state }])),
      device(half(2)),
    ]);
    expect(
      infra.problems.filter((p) => p.code === 'pair-state').map((p) => [p.severity, p.values.what]),
    ).toEqual([
      ['error', 'peer'],
      ['warning', 'keepalive'],
      ['warning', 'lag'],
    ]);
  });

  it('finds the problems of the example client, and only those', () => {
    const infra = correlate(sampleClient());
    expect(codes(infra.problems.filter((p) => p.values.kind === 'vsx'))).toEqual([
      'pair-lag-mode',
      'pair-peer-link-vlans',
      'pair-virtual-ip',
    ]);
    expect(infra.devices.find((d) => d.key === 'sw-st-core1')?.model).toBe('JL700C');
    // The LAG of the VSF stack goes to the two Nexus.
    const nexus = infra.links.filter((l) => l.a.interface === 'lag20');
    expect(nexus.map((l) => l.b.node).sort()).toEqual(['sw-dc-nx1', 'sw-dc-nx2']);
  });
});

describe('the shows of an Aruba CX (#79)', () => {
  const state = (rel: string) => readShowFile(splitLines(readSampleText(rel))).state;

  it('knows its commands, also shortened', () => {
    expect(commandId('show vsx status')).toBe('show vsx status');
    expect(commandId('show lldp neighbor-info detail')).toBe('show lldp neighbor-info');
    expect(commandId('show arp all-vrfs')).toBe('show arp');
    expect(commandId('sh int bri')).toBe('show interface brief');
  });

  it('fills the state of the ports with all its commands', () => {
    const s = state('show/sw-st-acc1_sessione.txt');
    expect(s).toMatchObject({
      model: 'JL661A',
      version: 'FL.10.13.1050',
      serials: ['SG00EXMPL53'],
    });
    const m = sample(ACC1);
    const live = portLive(port(m, '1/1/1'), s)!;
    expect(live).toMatchObject({ status: { status: 'connected', speed: '1000', vlan: '10' } });
    expect(live.macs.map((x) => x.vlan)).toEqual([10, 20]);
    expect(live.poe).toMatchObject({ oper: 'delivering', watts: 5.2, class: '2' });
    expect(portLive(port(m, '1/1/4'), s)!.poe).toMatchObject({ oper: 'searching', watts: 0 });
    expect(portLive(port(m, '1/1/9'), s)!.poe).toMatchObject({ admin: 'never' });
    expect(portLive(port(m, '1/1/49'), s)!.neighbors).toMatchObject([
      { device: 'SW-ST-CORE1', port: '1/1/1', description: 'SW-ST-ACC1 1/1/49' },
    ]);
    expect(s.etherchannels).toMatchObject([
      { name: 'lag1', protocol: 'LACP', members: [{ name: '1/1/49' }, { name: '1/1/50' }] },
    ]);
  });

  it('reads the pair and the VSF stack', () => {
    expect(state('show/sw-st-core2_sessione.txt').pair).toMatchObject({
      kind: 'vsx',
      role: 'secondary',
      peerUp: true,
      keepaliveUp: true,
      consistent: true,
      peerLink: { port: 'lag256', up: true },
    });
    expect(state('show/sw-dc-cx_sessione.txt').units).toMatchObject([
      { member: 1, model: 'JL727B', role: 'Conductor' },
      { member: 2, model: 'JL727B', role: 'Standby' },
    ]);
  });

  it('reads the VLANs and the detail of the LLDP neighbours', () => {
    const s = readShowFile(
      splitLines(`CX# show vlan
-------------------------------------------------------------
VLAN  Name          Status  Reason            Type      Interfaces
-------------------------------------------------------------
1     DEFAULT_VLAN  down    no_member_port    default   1/1/3
10    UFFICI        up      ok                static    1/1/1,lag1(mc)
CX# show lldp neighbor-info detail
Port                           : 1/1/1
Neighbor Entries               : 1
Neighbor Chassis-Name          : AP-01
Neighbor Chassis-Description   : Access point
Neighbor Chassis-ID            : 00:00:5e:00:53:01
Neighbor Management-Address    : 192.0.2.30
Chassis Capabilities Available : Bridge, WLAN
Chassis Capabilities Enabled   : WLAN
Neighbor Port-ID               : 00:00:5e:00:53:01
Neighbor Port-Desc             : eth0
TTL                            : 120
------------------------------------------------------------------------------
Port                           : 1/1/2
Neighbor Chassis-Name          :
Neighbor Chassis-ID            : 00:00:5e:00:53:02
Neighbor Port-ID               : 1
CX#
`),
    ).state;
    expect(s.vlans).toMatchObject([
      { id: 1, status: 'down', ports: ['1/1/3'] },
      { id: 10, name: 'UFFICI', status: 'up', ports: ['1/1/1', 'lag1'] },
    ]);
    expect(s.neighbors).toMatchObject([
      { local: '1/1/1', device: 'AP-01', ip: '192.0.2.30', description: 'eth0' },
      { local: '1/1/2', device: '00:00:5e:00:53:02', port: '1' },
    ]);
  });

  it('takes the system from the commands, and from the output without a prompt', () => {
    const typed = detect(splitLines('CX# show vsx brief\nISL State      : In-Sync\nCX#\n'));
    expect(typed.vendor?.value).toBe('hpe');
    expect(typed.os?.value).toBe('aos-cx');
    const pasted = splitLines(`MAC age-time            : 300 seconds
Number of MAC addresses : 1

MAC Address          VLAN     Type                      Port
--------------------------------------------------------------
00:00:5e:00:53:01    10       dynamic                   1/1/1
`);
    expect(detect(pasted).kind.value).toBe('show');
    expect(readShowFile(pasted).state.macs).toMatchObject([{ vlan: 10, port: '1/1/1' }]);
  });

  it('puts the hardware of the shows on the model that has none', () => {
    const m = withHardware(sample(CORE1), state('show/sw-st-core1_sessione.txt').model);
    expect(m.model).toBe('JL700C');
    expect(deviceFront(m).type?.key).toBe('JL700C');
  });
});

describe('trunks and port security of an Aruba CX (#96)', () => {
  it('takes a native VLAN with the tag as a tagged one', () => {
    const m = cx(
      [
        'hostname SW-1',
        'vlan 1,10,20',
        'port-access port-security enable',
        'interface 1/1/1',
        '    no shutdown',
        '    no routing',
        '    vlan trunk native 10 tag',
        '    vlan trunk allowed 10,20',
        'interface 1/1/2',
        '    no shutdown',
        '    no routing',
        '    vlan trunk native 10',
        '    vlan trunk allowed 10,20',
        '',
      ].join('\n'),
    );
    expect(port(m, '1/1/1').switchport?.nativeVlan).toBeUndefined();
    expect(port(m, '1/1/2').switchport?.nativeVlan).toBe(10);
    expect(m.coverage.unknown).toBe(0);
  });
});
