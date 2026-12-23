import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildModel,
  commandId,
  configDate,
  correlate,
  deviceFront,
  deviceType,
  lookupPath,
  modelHints,
  portLive,
  readShowFile,
  splitLines,
  vlanGateways,
  vlanUsage,
  withHardware,
  type CorrelationInput,
  type DeviceModel,
  type DeviceState,
  type Problem,
} from '../src';
import { readSampleText, sampleClient } from './helpers';

const HEAD = '!Command: show running-config\nversion 10.3(4a) Bios:version 05.50\n';

function nexus(text: string): DeviceModel {
  const full = HEAD + text;
  const a = analyzeText(full);
  expect(a.detection.os?.value).toBe('nx-os');
  return buildModel(splitLines(full), a.tree, modelHints(a.detection))!;
}

const device = (text: string, state?: DeviceState): CorrelationInput => {
  const model = nexus(text);
  return {
    hostname: model.hostname!,
    file: `${model.hostname}.txt`,
    model,
    ...(state ? { state } : {}),
  };
};

const port = (m: DeviceModel, name: string) => m.interfaces.find((i) => i.name === name)!;

const NX1 = 'cisco-nxos/sw-dc-nx1-n93180-nxos-10.3.txt';

describe('Cisco NX-OS (#77)', () => {
  it('reads the sample: vPC domain, LAGs, virtual gateways, management', () => {
    const text = readSampleText(NX1);
    const a = analyzeText(text);
    const m = buildModel(splitLines(text), a.tree, modelHints(a.detection))!;
    expect(m.pair).toMatchObject({
      kind: 'vpc',
      domain: '40',
      rolePriority: 100,
      peerGateway: true,
      peerSwitch: true,
      peerLink: 'Port-channel1',
      keepalive: { destination: '10.40.99.12', source: '10.40.99.11', vrf: 'management' },
    });
    expect(port(m, 'Port-channel10')).toMatchObject({
      mclag: { id: '10' },
      trunkRole: 'mclag',
      members: ['Ethernet1/1'],
      mtu: 9216,
      switchport: { mode: 'trunk', nativeVlan: 200 },
    });
    expect(port(m, 'Vlan200').virtualIps).toMatchObject([
      { protocol: 'hsrp', group: 200, ip: '10.40.200.1', priority: 110, preempt: true },
    ]);
    expect(vlanUsage(m).find((u) => u.vlan.id === 200)).toMatchObject({
      gateways: [{ ip: '10.40.200.2' }],
      virtual: ['10.40.200.1'],
    });
    expect(m.management).toEqual({ ip: '10.40.99.11', interface: 'mgmt0' });
    expect(m.location?.text).toBe('Datacenter - rack R3');
    // VLAN 1 has no "no shutdown": it is off.
    expect(port(m, 'Vlan1').shutdown).toBe(true);
    expect(configDate(splitLines(text))).toBe('2025-11-03T08:12:41.000Z');
    // Groups of ports are read as their ports, and the line of the terminal uses its ACL.
    const acl = m.contexts[0]!.acls.find((x) => x.name === 'ACL-BACKUP-IN')!;
    expect(acl.entries[1]).toMatchObject({ destinationPort: { op: 'eq', ports: ['443', '9392'] } });
    expect(m.contexts[0]!.acls.find((x) => x.name === 'ACL-GESTIONE')!.bindings).toHaveLength(1);
  });

  it('works out the layer and the state of the ports from what is written', () => {
    // Layer 3 by default: "switchport" alone is written on the layer 2 ports.
    const l3 = nexus(
      [
        'hostname NX-A',
        'interface Ethernet1/1',
        '  switchport',
        '  switchport access vlan 10',
        '  no shutdown',
        'interface Ethernet1/2',
        '  ip address 192.0.2.1/30',
        '  no shutdown',
        'interface Ethernet1/3',
        'interface Ethernet1/4',
        '  switchport',
      ].join('\n'),
    );
    expect(port(l3, 'Ethernet1/1').switchport).toMatchObject({ mode: 'access', accessVlan: 10 });
    expect(port(l3, 'Ethernet1/2')).toMatchObject({
      shutdown: false,
      switchport: { mode: 'routed' },
    });
    expect(port(l3, 'Ethernet1/3')).toMatchObject({
      shutdown: true,
      switchport: { mode: 'routed' },
      defaults: ['switchport.mode', 'shutdown'],
    });
    expect(port(l3, 'Ethernet1/4').shutdown).toBe(true);

    // Layer 2 by default: "no switchport" is written on the routed ports.
    const l2 = nexus(
      [
        'hostname NX-B',
        'interface Ethernet1/1',
        'interface Ethernet1/2',
        '  no switchport',
        '  ip address 192.0.2.1/30',
        '  no shutdown',
      ].join('\n'),
    );
    expect(port(l2, 'Ethernet1/1')).toMatchObject({
      shutdown: false,
      switchport: { mode: 'access' },
    });
    expect(port(l2, 'Ethernet1/1').unverified ?? []).not.toContain('switchport.mode');

    // Nothing says it: layer 2, to be checked; the default of the system wins.
    expect(port(nexus('hostname A\ninterface Ethernet1/1\n'), 'Ethernet1/1').unverified).toContain(
      'switchport.mode',
    );
    const system = nexus(
      'hostname A\nno system default switchport\nsystem default switchport shutdown\ninterface Ethernet1/1\n',
    );
    expect(port(system, 'Ethernet1/1').switchport?.mode).toBe('routed');
  });

  it('reads routes, VRFs, BGP templates and ranges, OSPF', () => {
    const m = nexus(
      [
        'hostname NX-R',
        'feature bgp',
        'vrf context PROD',
        '  ip route 0.0.0.0/0 Vlan10 192.0.2.9 name USCITA 200',
        'ip route 198.51.100.0/24 Null0',
        'ip prefix-list PL-IN seq 5 permit 0.0.0.0/0',
        'route-map RM-IN permit 10',
        '  match ip address prefix-list PL-IN',
        'interface Vlan10',
        '  no shutdown',
        '  vrf member PROD',
        '  ip address 192.0.2.10/29',
        '  ip router ospf 7 area 0.0.0.1',
        '  vrrp 5',
        '    address 192.0.2.14',
        '    priority 90',
        'router ospf 7',
        '  router-id 192.0.2.10',
        'router bgp 65010',
        '  router-id 192.0.2.10',
        '  address-family ipv4 unicast',
        '    network 198.51.100.0/24',
        '    redistribute direct route-map RM-IN',
        '  template peer SPINE',
        '    remote-as 65000',
        '    update-source Vlan10',
        '    address-family ipv4 unicast',
        '      route-map RM-IN in',
        '  neighbor 192.0.2.9',
        '    inherit peer SPINE',
        '    description Spine 1',
        '  neighbor 203.0.113.0/28 remote-as 65020',
        '  vrf PROD',
        '    neighbor 192.0.2.12 remote-as 65030',
        '      address-family ipv4 unicast',
      ].join('\n'),
    );
    const { routing } = m.contexts[0]!;
    expect(routing.statics).toMatchObject([
      {
        dst: { ip: '0.0.0.0', prefix: 0 },
        vrf: 'PROD',
        device: 'Vlan10',
        gateway: '192.0.2.9',
        name: 'USCITA',
        distance: 200,
      },
      { dst: { ip: '198.51.100.0', prefix: 24 }, blackhole: true },
    ]);
    expect(routing.bgp).toMatchObject({
      asn: '65010',
      routerId: '192.0.2.10',
      neighbors: [
        { address: '192.0.2.9', group: 'SPINE', description: 'Spine 1' },
        { address: '192.0.2.12', remoteAs: '65030', vrf: 'PROD' },
      ],
      ranges: [{ prefix: '203.0.113.0/28', group: '203.0.113.0/28' }],
      networks: [{ prefix: '198.51.100.0/24' }],
      redistribute: [{ protocol: 'direct', routeMap: 'RM-IN' }],
    });
    expect(routing.bgp!.groups[0]).toMatchObject({
      address: 'SPINE',
      remoteAs: '65000',
      routeMapIn: 'RM-IN',
      updateSource: 'Vlan10',
    });
    expect(routing.ospf[0]!.interfaces).toMatchObject([{ name: 'Vlan10', area: '0.0.0.1' }]);
    expect(port(m, 'Vlan10').virtualIps).toMatchObject([
      { protocol: 'vrrp', group: 5, ip: '192.0.2.14', priority: 90 },
    ]);
    expect(m.coverage.unknownLines).toEqual([]);
  });

  it('places the modules of a chassis, the fabric extenders and the breakout ports', () => {
    const many = (prefix: string, n: number) =>
      Array.from({ length: n }, (_, i) => `interface ${prefix}${i + 1}\n  switchport`).join('\n');
    const m = nexus(
      [
        'hostname NX-7K',
        'fex 101',
        '  description Rack 1',
        'interface port-channel101',
        '  switchport mode fex-fabric',
        '  fex associate 101',
        many('Ethernet1/', 4),
        many('Ethernet2/', 4),
        many('Ethernet101/1/', 4),
      ].join('\n'),
    );
    expect(m.stack.map((s) => [s.member, s.kind])).toEqual([
      [1, undefined],
      [2, 'module'],
      [101, 'fex'],
    ]);
    expect(port(m, 'Ethernet101/1/3').position).toMatchObject({ member: 101, port: 3 });
    expect(port(m, 'Port-channel101').fex).toBe(101);
    expect(m.features).toContain('fex');
    // The front has the modules, not the ports of another device.
    expect(deviceFront(m).ports.map((p) => p.name)).toEqual([
      ...[1, 2, 3, 4].map((n) => `Ethernet1/${n}`),
      ...[1, 2, 3, 4].map((n) => `Ethernet2/${n}`),
    ]);
    const b = nexus(`hostname NX\n${many('Ethernet1/', 48)}\ninterface Ethernet1/49/2\n`);
    expect(port(b, 'Ethernet1/49/2').position).toMatchObject({ member: 1, port: 49, uplink: true });
    expect(port(b, 'Ethernet1/48').position!.uplink).toBe(false);
  });

  it('draws the front of the model that the shows say', () => {
    const input = sampleClient().find((c) => c.hostname === 'SW-DC-NX1')!;
    expect(input.model.model).toBeUndefined();
    const model = withHardware(input.model, input.state!.model);
    expect(withHardware(input.model, input.state!.model)).toBe(model);
    const front = deviceFront(model);
    expect(front.type?.key).toBe('N9K-C93180YC-FX');
    expect(front.notInType).toEqual([]);
    expect(front.ports.filter((p) => p.interface)).toHaveLength(55);
    expect(front.ports.find((p) => p.name === 'Ethernet1/53')).toMatchObject({ uplink: true });
    expect(deviceType('N3K-C3172PQ')?.key).toBe('N3K-C3172PQ-10GE');
    expect(deviceType('N5K-C5548UP')).toBeDefined();
  });
});

describe('shows of a Nexus (#77)', () => {
  const show = readShowFile(splitLines(readSampleText('show/sw-dc-nx1_sessione.txt')));
  const { state } = show;

  it('reads version, status, port-channels, MACs, ARP and neighbours', () => {
    expect(show.hostname).toBe('SW-DC-NX1');
    expect(state).toMatchObject({
      model: 'N9K-C93180YC-FX',
      version: '10.3(4a)',
      serials: ['FDO00EXMPL1'],
    });
    const status = (name: string) => state.ports.find((p) => p.name === name);
    expect(status('Ethernet1/1')).toMatchObject({ status: 'connected', speed: '25G' });
    expect(status('Ethernet1/6')).toMatchObject({ status: 'notconnect', statusText: 'xcvrAbsen' });
    expect(status('Ethernet1/10')?.description).toBeUndefined();
    expect(state.etherchannels.find((c) => c.name === 'Port-channel1')).toMatchObject({
      protocol: 'LACP',
      members: [{ name: 'Ethernet1/53' }, { name: 'Ethernet1/54' }],
    });
    // The addresses behind the peer-link and its own are not on a port.
    expect(state.macs.every((m) => /^(Ethernet|Port-channel)\d/.test(m.port!))).toBe(true);
    expect(state.macs.some((m) => m.mac === '00:00:5e:00:53:c6')).toBe(false);
    expect(state.arp).toContainEqual(
      expect.objectContaining({ ip: '10.40.220.21', interface: 'Vlan220' }),
    );
    expect(
      state.neighbors.filter((n) => n.local === 'Ethernet1/53').map((n) => [n.protocol, n.ip]),
    ).toEqual([
      ['cdp', '10.40.99.12'],
      ['lldp', '10.40.99.12'],
    ]);
    const input = sampleClient().find((c) => c.hostname === 'SW-DC-NX1')!;
    const live = portLive(port(input.model, 'Port-channel10'), input.state!);
    expect(live.macs.flatMap((m) => m.arp.map((a) => a.ip))).toContain('10.40.220.21');
  });

  it('reads the state of the pair, up and with faults', () => {
    expect(state.pair).toMatchObject({
      domain: '40',
      role: 'primary',
      peerUp: true,
      keepaliveUp: true,
      consistent: true,
      peerLink: { port: 'Port-channel1', up: true },
    });
    expect(state.pair!.lags.map((l) => [l.id, l.up])).toEqual([
      ['10', true],
      ['11', true],
      ['20', true],
      ['30', true],
    ]);
    const broken = pairState();
    expect(broken).toMatchObject({ peerUp: false, keepaliveUp: false, consistent: false });
    expect(broken!.lags).toMatchObject([
      { id: '10', up: false, statusText: 'down*', consistent: false },
      { id: '11', up: true, consistent: true },
    ]);
    expect(commandId('sh vpc br')).toBe('show vpc');
    expect(commandId('show ip arp vrf all')).toBe('show ip arp');
  });
});

const BROKEN = `NX-A# show vpc
vPC domain id                     : 40
Peer status                       : peer link is down
vPC keep-alive status             : Suspended (Destination IP not reachable)
Configuration consistency status  : failed
vPC role                          : primary

vPC Peer-link status
---------------------------------------------------------------------
id    Port   Status Active vlans
--    ----   ------ -------------------------------------------------
1     Po1    down   -

vPC status
----------------------------------------------------------------------------
Id    Port          Status Consistency Reason                Active vlans
--    ------------  ------ ----------- ------                ---------------
10    Po10          down*  failed      vPC type-1 configuration incompatible -
11    Po11          up     success     success               10
NX-A#
`;
const brokenState = () => readShowFile(splitLines(BROKEN)).state;
const pairState = () => brokenState().pair;

/** Half of a pair: the values that a test changes. */
const half = (
  n: 1 | 2,
  o: {
    domain?: number;
    keepalive?: string;
    allowed?: string;
    native?: number;
    peerAllowed?: string;
    peerLink?: boolean;
  } = {},
) =>
  [
    `hostname NX-${n === 1 ? 'A' : 'B'}`,
    'feature vpc',
    'vlan 10,20',
    `vpc domain ${o.domain ?? 40}`,
    `  peer-keepalive destination ${o.keepalive ?? `192.0.2.${3 - n}`} source 192.0.2.${n}`,
    'interface port-channel1',
    '  switchport mode trunk',
    ...(o.peerAllowed ? [`  switchport trunk allowed vlan ${o.peerAllowed}`] : []),
    ...(o.peerLink === false ? [] : ['  vpc peer-link']),
    'interface port-channel10',
    '  switchport mode trunk',
    `  switchport trunk native vlan ${o.native ?? 10}`,
    `  switchport trunk allowed vlan ${o.allowed ?? '10,20'}`,
    '  vpc 10',
    'interface Ethernet1/1',
    '  switchport mode trunk',
    '  channel-group 1 mode active',
    'interface mgmt0',
    '  vrf member management',
    `  ip address 192.0.2.${n}/24`,
  ].join('\n');

const codes = (problems: Problem[]) =>
  problems
    .map((p) => p.code)
    .filter((c) => c.startsWith('pair-'))
    .sort();

describe('checks between the two switches of a vPC pair (#77)', () => {
  it('finds the peers and draws the peer-link even without shows', () => {
    const infra = correlate([device(half(1)), device(half(2))]);
    expect(infra.pairs).toEqual([{ kind: 'vpc', domain: '40', a: 'nx-a', b: 'nx-b' }]);
    expect(infra.links.find((l) => l.kind === 'lag')).toMatchObject({
      a: { node: 'nx-a', interface: 'Port-channel1' },
      b: { node: 'nx-b', interface: 'Port-channel1' },
      verified: false,
      sources: [{ kind: 'vpc', text: '40' }],
      cables: [{ a: 'Ethernet1/1', b: 'Ethernet1/1' }],
    });
    expect(codes(infra.problems)).toEqual([]);
  });

  it('says what differs between the two', () => {
    const check = (a: Parameters<typeof half>[1], b: Parameters<typeof half>[1]) =>
      correlate([device(half(1, a)), device(half(2, b))]).problems;
    expect(codes(check({}, { domain: 41 }))).toEqual(['pair-domain']);
    expect(codes(check({}, { keepalive: '192.0.2.99' }))).toEqual(['pair-keepalive']);
    expect(codes(check({}, { peerLink: false }))).toEqual(['pair-peer-link']);
    expect(
      check({ peerAllowed: '10' }, {}).find((p) => p.code === 'pair-peer-link-vlans'),
    ).toMatchObject({ devices: ['nx-a'], values: { vlans: '20', port: 'Port-channel1' } });
    expect(codes(check({}, { native: 20 }))).toEqual(['pair-lag-mode']);
    expect(
      check({ allowed: '10,20,30-32' }, {}).find((p) => p.code === 'pair-lag-vlans'),
    ).toMatchObject({ values: { id: '10', onlyA: '30-32', onlyB: '—' } });
  });

  it('says when the other switch is not there, and what the shows say of the pair', () => {
    const alone = correlate([device(half(1), brokenState())]);
    expect(alone.pairs).toEqual([]);
    expect(codes(alone.problems)).toEqual([
      'pair-peer-missing',
      'pair-state',
      'pair-state',
      'pair-state',
      'pair-state',
    ]);
    expect(alone.problems.find((p) => p.values.what === 'lag')).toMatchObject({
      severity: 'warning',
      values: { id: '10', state: 'down*, vPC type-1 configuration incompatible' },
    });
  });

  it('does not mix two pairs with the same addresses in two sites', () => {
    const other = (n: 1 | 2) => half(n, { domain: 50 }).replace(/hostname NX/, 'hostname NY');
    const infra = correlate([device(half(1)), device(half(2)), device(other(1)), device(other(2))]);
    expect(infra.pairs.map((p) => `${p.a} ${p.b}`)).toEqual(['nx-a nx-b', 'ny-a ny-b']);
  });

  it('finds the problems of the example client, and only those', () => {
    const infra = correlate(sampleClient());
    const nexus = infra.problems.filter((p) => p.values.kind !== 'vsx');
    expect(codes(nexus)).toEqual(['pair-lag-one-side', 'pair-lag-vlans', 'pair-virtual-ip']);
    // A LAG across the two switches has fewer cables on each of them: not a problem.
    expect(
      infra.problems.filter((p) => p.code === 'lag-cables' && p.devices.some((d) => /nx/.test(d))),
    ).toEqual([]);
    expect(infra.devices.find((d) => d.key === 'sw-dc-nx1')?.model).toBe('N9K-C93180YC-FX');
  });

  it('takes the virtual address as the gateway, and as the next hop of a flow', () => {
    const clients = sampleClient();
    const of = (key: string) => clients.find((c) => c.hostname.toLowerCase() === key);
    const nx = correlate([
      ...clients.filter((c) => c.hostname === 'SW-DC-NX2'),
      device(
        [
          'hostname NX-ACC',
          'vlan 200',
          'interface port-channel20',
          '  switchport mode trunk',
          '  description SW-DC-NX2 Po10',
        ].join('\n'),
      ),
    ]);
    const acc = device(
      'hostname NX-ACC\nvlan 200\ninterface port-channel20\n  switchport mode trunk\n',
    ).model;
    expect(
      vlanGateways(nx, (k) => (k === 'nx-acc' ? acc : (of(k)?.model ?? null)), 'nx-acc', 200),
    ).toMatchObject([{ device: 'sw-dc-nx2', ip: '10.40.200.1', prefix: 24, virtual: true }]);

    // A next hop that is the virtual address goes to the switch with the highest priority.
    const pair = (n: 1 | 2) =>
      device(
        [
          half(n),
          'interface Vlan10',
          '  no shutdown',
          `  ip address 198.51.100.${n}/28`,
          '  hsrp 10',
          `    priority ${n === 1 ? 100 : 120}`,
          '    ip 198.51.100.14',
          'interface Vlan20',
          '  no shutdown',
          `  ip address 203.0.113.${n}/28`,
        ].join('\n'),
      );
    const clients2 = [
      pair(1),
      pair(2),
      device(
        [
          'hostname NX-C',
          'ip route 203.0.113.0/28 198.51.100.14',
          'interface Vlan10',
          '  no shutdown',
          '  ip address 198.51.100.3/28',
          'interface Vlan30',
          '  no shutdown',
          '  ip address 10.0.30.1/24',
        ].join('\n'),
      ),
    ];
    const path = lookupPath(
      correlate(clients2),
      (key) => {
        const c = clients2.find((x) => x.hostname.toLowerCase() === key);
        return c ? { model: c.model, state: null } : null;
      },
      { source: '10.0.30.5', destination: '203.0.113.9', protocol: 6, port: 443 },
    );
    expect(path.routes[0]!.forward.hops.map((h) => h.device)).toEqual(['nx-c', 'nx-b']);
    expect(path.routes[0]!.forward.end.kind).toBe('delivered');
  });
});
