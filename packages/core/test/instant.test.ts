import { describe, expect, it } from 'vitest';
import {
  accessPointNames,
  accessPointsOf,
  analyzeText,
  assignShows,
  buildModel,
  correlate,
  detect,
  emptyState,
  isWirelessCluster,
  modelHints,
  parseInstantRule,
  readShowFile,
  splitLines,
  ssidsOf,
  type DeviceModel,
} from '../src';
import { readSampleText, sampleClient } from './helpers';

// Aruba Instant (#85): the virtual controller, its access points, SSIDs and VLANs. The formats
// come from the CLI reference guide.

const HEAD = 'version 8.10.0.0-8.10.0\nvirtual-controller-country IT\nname CLUSTER\n';

function read(full: string): DeviceModel {
  const a = analyzeText(full);
  expect(a.detection.os?.value).toBe('aruba-instant');
  return buildModel(splitLines(full), a.tree, modelHints(a.detection))!;
}
const iap = (text: string) => read(HEAD + text);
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
const port = (m: DeviceModel, name: string) => m.interfaces.find((i) => i.name === name)!;

const CLUSTER = 'aruba-instant/iap-br5-instant-8.10.txt';
const SHOWS = 'show/ap-br5-01_sessione.txt';

describe('an Aruba Instant configuration (#85)', () => {
  it('is told from a mobility controller, which has virtual APs', () => {
    const own = 'wlan ssid-profile Uffici\n essid Uffici\n\nwlan access-rule Uffici\n index 1\n';
    expect(detect(splitLines(own)).os?.value).toBe('aruba-instant');
    expect(
      detect(splitLines(`${own}\nwlan virtual-ap Uffici\n ssid-profile Uffici\n`)).os?.value,
    ).not.toBe('aruba-instant');
    const d = detect(splitLines(HEAD));
    expect([d.version?.value, d.hostname?.value, d.vendor?.value]).toEqual([
      '8.10.0.0-8.10.0',
      'CLUSTER',
      'hpe',
    ]);
  });

  it('reads an SSID with its VLANs, its servers and its zone', () => {
    const text = `wlan access-rule Uffici
 index 1
 rule any any match any any any permit

wlan access-rule Tecnici
 index 2
 rule any any match any any any permit
 vlan 31

wlan ssid-profile Uffici
 enable
 type employee
 essid "Rete Uffici"
 opmode wpa2-aes
 vlan 10
 auth-server RADIUS-1
 auth-server RADIUS-2
 set-vlan Filter-Id equals staff 30
 set-role Filter-Id equals tecnici Tecnici
 rf-band 5.0
 hide-ssid
 zone piano1,piano2
 dtim-period 1
 dot11r
 a-line-nobody-knows 3

wlan auth-server RADIUS-1
 ip 192.0.2.10
 port 1812
 key CHANGE-ME

wlan auth-server RADIUS-2
 ip 192.0.2.11
 rfc3576
`;
    const m = iap(text);
    expect(m.wireless!.ssids[0]).toMatchObject({
      name: 'Uffici',
      ssid: 'Rete Uffici',
      usage: 'employee',
      security: 'wpa2-aes',
      vlanId: 10,
      otherVlans: [30],
      radiusServer: 'RADIUS-1 (192.0.2.10), RADIUS-2 (192.0.2.11)',
      band: '5 GHz',
      hidden: true,
      zones: ['piano1', 'piano2'],
    });
    expect(m.wireless!.ssids[0]!.disabled).toBeUndefined();
    expect(m.vlans.map((v) => v.id)).toEqual([1, 10, 30, 31]);
    // The role with the name of the profile, and the one a rule gives.
    expect(m.contexts[0]!.acls.map((a) => [a.name, a.bindings.map((b) => b.kind)])).toEqual([
      ['Uffici', ['ssid']],
      ['Tecnici', ['ssid']],
    ]);
    expect(unread(m, text)).toEqual(['a-line-nobody-knows 3']);
    expect(references(m, text)).toEqual(
      expect.arrayContaining([
        ['Uffici', 'wlan access-rule Uffici'],
        ['RADIUS-1', 'wlan auth-server RADIUS-1'],
        ['RADIUS-2', 'wlan auth-server RADIUS-2'],
        ['Tecnici', 'wlan access-rule Tecnici'],
      ]),
    );
  });

  it('keeps inside the cluster the SSIDs with the addresses of the virtual controller', () => {
    const m = iap(`wlan ssid-profile a
 enable
 essid a
 vlan guest

wlan ssid-profile b
 disable
 essid b
 vlan 50

wlan ssid-profile c
 enable
 essid c
 vlan 60,61

ip dhcp Laboratorio
 server-type Local,L3
 server-vlan 50
 subnet 198.51.100.0
 subnet-mask 255.255.255.0
 vlan-ip 198.51.100.1 mask 255.255.255.0
 default-router 198.51.100.1
`);
    expect(m.wireless!.ssids.map((s) => [s.vlanId, s.inside, s.disabled, s.otherVlans])).toEqual([
      [undefined, true, undefined, undefined],
      [50, true, true, undefined],
      [60, undefined, undefined, [61]],
    ]);
    expect(m.vlans.find((v) => v.id === 50)?.name).toBe('Laboratorio');
    expect(port(m, 'vlan 50')).toMatchObject({
      kind: 'svi',
      vlanId: 50,
      ipv4: [{ ip: '198.51.100.1', prefix: 24 }],
    });
  });

  it('gives the wired ports their profile, and port 0 only when it is bridged', () => {
    const profiles = `wired-port-profile stampanti
 switchport-mode access
 native-vlan 12
 shutdown
 access-rule-name stampanti
 speed auto
 duplex auto
 poe
 no dot1x

wired-port-profile campo
 switchport-mode trunk
 allowed-vlan 10,20-21
 native-vlan 1
 no shutdown
 access-rule-name campo

wlan access-rule stampanti
 rule any any match any any any permit

wlan access-rule campo
 rule any any match any any any permit

`;
    const m = iap(
      `${profiles}enet0-port-profile stampanti\nenet1-port-profile stampanti\nenet2-port-profile campo\n`,
    );
    expect(port(m, 'eth0')).toMatchObject({
      shutdown: false,
      position: { member: 1, slot: 0, port: 0, uplink: true },
    });
    expect(port(m, 'eth0').aclIn).toBeUndefined();
    expect(port(m, 'eth1')).toMatchObject({
      shutdown: true,
      description: 'stampanti',
      poe: { mode: 'auto' },
      switchport: { mode: 'access', accessVlan: 12 },
      aclIn: 'stampanti',
    });
    expect(port(m, 'eth2').switchport).toEqual({
      mode: 'trunk',
      nativeVlan: 1,
      allowed: {
        all: false,
        ranges: [
          { from: 10, to: 10 },
          { from: 20, to: 21 },
        ],
      },
    });
    const bridged = iap(`${profiles}enet0-port-profile stampanti\nenet0-bridging\n`);
    expect(port(bridged, 'eth0')).toMatchObject({ shutdown: true, aclIn: 'stampanti' });
  });

  it('names the access points of "per-ap-settings", the others by MAC address', () => {
    const m = iap(`allowed-ap 00:00:5e:00:53:01
allowed-ap 00:00:5e:00:53:02

per-ap-settings 00:00:5e:00:53:01
 hostname AP-01
 ip-address 192.0.2.21 255.255.255.0 192.0.2.1 192.0.2.1 "example.org"
 zonename magazzino
`);
    expect(m.wireless!.accessPoints.map(({ src: _, ...ap }) => ap)).toEqual([
      {
        serial: '',
        name: 'AP-01',
        mac: '00:00:5e:00:53:01',
        enabled: true,
        ip: '192.0.2.21',
        zone: 'magazzino',
      },
      { serial: '', name: '00:00:5e:00:53:02', mac: '00:00:5e:00:53:02', enabled: true },
    ]);
    expect(accessPointNames(m)).toContain('AP-01');
  });

  it('reads the address of the virtual controller and the routes', () => {
    const m = iap(`virtual-controller-ip 192.0.2.20
virtual-controller-vlan 99 255.255.255.0 192.0.2.1
syslocation "Sede - Wi-Fi"

routing-profile
 route 198.51.100.0 255.255.255.0 203.0.113.1
`);
    expect(m.management).toEqual({ ip: '192.0.2.20', interface: 'virtual-controller' });
    expect(port(m, 'virtual-controller').ipv4).toEqual([{ ip: '192.0.2.20', prefix: 24 }]);
    expect(m.location?.text).toBe('Sede - Wi-Fi');
    expect(m.contexts[0]!.routing.statics.map((r) => [r.dst, r.gateway, r.kind])).toEqual([
      [{ ip: '198.51.100.0', prefix: 24 }, '203.0.113.1', 'route'],
      [{ ip: '0.0.0.0', prefix: 0 }, '192.0.2.1', 'default-gateway'],
    ]);
  });
});

describe('the rules of Aruba Instant (#85)', () => {
  const rule = (text: string) => {
    const e = parseInstantRule(text)!;
    return [e.action, e.protocol, e.destination, e.destinationPort, e.options];
  };

  it('reads the destination, the protocol, the ports and the action', () => {
    expect(rule('rule any any match any any any permit')).toEqual([
      'permit',
      'ip',
      { kind: 'any' },
      undefined,
      [],
    ]);
    expect(rule('rule 192.0.2.0 255.255.255.0 match tcp 443 443 deny log')).toEqual([
      'deny',
      'tcp',
      { kind: 'subnet', ip: '192.0.2.0', prefix: 24 },
      { op: 'eq', ports: ['443'] },
      ['log'],
    ]);
    expect(rule('rule 192.0.2.1 255.255.255.255 match udp 67 68 permit')).toEqual([
      'permit',
      'udp',
      { kind: 'host', ip: '192.0.2.1' },
      { op: 'range', ports: ['67', '68'] },
      [],
    ]);
    expect(rule('rule any any match 6 631 631 dst-nat ip 192.0.2.5 631')).toEqual([
      'permit',
      '6',
      { kind: 'any' },
      { op: 'eq', ports: ['631'] },
      ['dst-nat', 'ip', '192.0.2.5', '631'],
    ]);
  });

  it('does not take for an address what is not one', () => {
    expect(rule('rule masterip 0.0.0.0 match tcp 80 80 permit')[2]).toEqual({
      kind: 'other',
      text: 'masterip',
    });
    expect(rule('rule 192.0.2.0 255.255.255.0 invert any any any permit')[2]).toEqual({
      kind: 'other',
      text: '! 192.0.2.0 255.255.255.0',
    });
    expect(rule('rule any any match app facebook deny')[1]).toBe('app facebook');
    expect(parseInstantRule('rule any any match tcp')).toBeNull();
    expect(parseInstantRule('rule any any tcp 80 80 permit')).toBeNull();
  });
});

describe('the shows of Aruba Instant (#85)', () => {
  it('reads the columns of release 6.4 too', () => {
    const { state } = readShowFile(
      splitLines(`AP-01# show aps

2 Access Points
---------------
Name               IP Address  Mode    Spectrum  Clients  Type  Mesh Role  2.4 Channel  2.4 Power (dB)  5.0 Channel  5.0 Power (dB)  Need Antenna Config  From Port  Config Id
----               ----------  ----    --------  -------  ----  ---------  -----------  --------------  -----------  --------------  -------------------  ---------  ---------
00:00:5e:00:53:01  192.0.2.1*  access  disable   4        135   Portal     11           23              149          23              No                   none       2
AP dietro il bar   192.0.2.2   access  disable   0        135   Portal     1            23              44           23              No                   none       2
`),
    );
    expect(state.accessPoints.map(({ src: _s, file: _f, ...a }) => a)).toEqual([
      {
        name: '00:00:5e:00:53:01',
        ip: '192.0.2.1',
        leader: true,
        mode: 'access',
        clients: 4,
        model: 'AP-135',
        channels: ['11', '149'],
      },
      {
        name: 'AP dietro il bar',
        ip: '192.0.2.2',
        mode: 'access',
        clients: 0,
        model: 'AP-135',
        channels: ['1', '44'],
      },
    ]);
  });

  it('reads the session of the example', () => {
    const { state, hostname } = readShowFile(splitLines(readSampleText(SHOWS)));
    expect(hostname).toBe('AP-BR5-01');
    expect([state.model, state.version]).toEqual(['AP-515', '8.10.0.6-8.10.0.6']);
    expect(state.commands.map((c) => c.id)).toEqual([
      'show version',
      'show aps',
      'show clients',
      'show port status',
      'show arp',
      'show ip route',
    ]);
    expect(state.accessPoints[1]).toMatchObject({ zone: 'magazzino', serial: 'CNEXAMPLE2' });
    expect(state.wifiClients).toHaveLength(5);
    // A client without a name, and one without an address.
    expect(state.wifiClients[2]!.name).toBeUndefined();
    expect(state.wifiClients[2]).toMatchObject({ ip: '10.25.20.31', accessPoint: 'AP-BR5-01' });
    expect(state.wifiClients[3]!.ip).toBeUndefined();
    // The pair of the uplink is port 0.
    expect(state.ports.map((p) => [p.name, p.status])).toEqual([
      ['eth0', 'up'],
      ['eth1', 'down'],
    ]);
    expect(state.arp.map((a) => a.ip)).toEqual(['10.25.99.22', '10.25.99.1', '10.25.99.2']);
    expect(state.routes.map((r) => [r.code, r.prefix, r.gateway])).toEqual([
      ['C', '10.25.99.0/24', undefined],
      ['S', '0.0.0.0/0', '10.25.99.1'],
    ]);
  });

  it('go with the cluster of the access point in the prompt', () => {
    const assigned = assignShows(
      [
        { id: 'vc', hostname: 'CLUSTER', aliases: ['AP-01', '00:00:5e:00:53:02'] },
        { id: 'sw', hostname: 'AP-03' },
      ],
      [
        { id: 'a', hostname: 'AP-01', serials: [], fileName: 'x.txt' },
        { id: 'b', hostname: 'AP-03', serials: [], fileName: 'y.txt' },
      ],
    );
    expect([assigned.get('a')?.device, assigned.get('b')?.device]).toEqual(['vc', 'sw']);
  });
});

describe('the access points of a cluster (#85)', () => {
  const live = (name: string, ip: string) => ({ name, ip, channels: [], src: [] });

  it('joins the configuration and the shows by name, address or MAC address', () => {
    const m = iap(`allowed-ap 00:00:5e:00:53:01
allowed-ap 00:00:5e:00:53:02
allowed-ap 00:00:5e:00:53:03
`);
    const state = emptyState();
    state.accessPoints = [
      live('00:00:5e:00:53:01', '192.0.2.1'),
      live('AP-02', '192.0.2.2'),
      live('AP-03', '192.0.2.3'),
    ];
    state.arp = [{ ip: '192.0.2.2', mac: '00:00:5e:00:53:02', src: [] }];
    // The third one is what is left on both sides.
    expect(accessPointsOf(m, state).map((a) => [a.name, a.mac, a.ip])).toEqual([
      ['00:00:5e:00:53:01', '00:00:5e:00:53:01', '192.0.2.1'],
      ['AP-02', '00:00:5e:00:53:02', '192.0.2.2'],
      ['AP-03', '00:00:5e:00:53:03', '192.0.2.3'],
    ]);
  });

  it('adds those only the shows know, without counting one twice', () => {
    const m = iap('allowed-ap 00:00:5e:00:53:01\nallowed-ap 00:00:5e:00:53:02\n');
    const state = emptyState();
    state.accessPoints = [live('AP-A', '192.0.2.1'), live('AP-B', '192.0.2.2')];
    expect(accessPointsOf(m, state).map((a) => a.name)).toEqual(['AP-A', 'AP-B']);
    expect(accessPointsOf(m, null)).toHaveLength(2);
  });

  it('sends the SSIDs of its zone and those of every zone', () => {
    const m = iap(`wlan ssid-profile a
 essid a

wlan ssid-profile b
 essid b
 zone z1

wlan ssid-profile c
 disable
 essid c
`);
    expect(ssidsOf(m, {}).map((s) => s.ssid)).toEqual(['a']);
    expect(ssidsOf(m, { zone: 'z2, z1' }).map((s) => s.ssid)).toEqual(['a', 'b']);
  });
});

describe('Aruba Instant on the map (#85)', () => {
  const infra = correlate(sampleClient());
  const cables = infra.links.filter((l) => l.a.node === 'aps:iap-br5' && l.kind === 'cable');

  it('shows the cluster with its group, cabled to the switch of the branch', () => {
    expect(isWirelessCluster(read(readSampleText(CLUSTER)))).toBe(true);
    expect(infra.devices.find((d) => d.key === 'iap-br5')?.type).toBe('wireless');
    expect(infra.externals.find((e) => e.id === 'aps:iap-br5')).toMatchObject({
      kind: 'ap-group',
      label: 'Aruba AP (3)',
      site: 'filiale-5',
    });
    expect(cables.map((l) => [l.a.interface, l.b.node, l.b.interface])).toEqual([
      ['AP-BR5-01', 'sw-br5-core', 'GigabitEthernet2/0/1'],
      ['AP-BR5-02', 'sw-br5-core', 'GigabitEthernet2/0/2'],
    ]);
    expect(infra.externals.some((e) => e.id === 'host:ap-br5-01')).toBe(false);
  });

  it('finds the SSID whose VLAN is not on the port of its access point', () => {
    const found = infra.problems.filter((p) => p.code === 'wifi-vlans');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      devices: ['sw-br5-core', 'iap-br5'],
      values: { ap: 'AP-BR5-02', vlans: '40 (BR5-Magazzino)' },
      link: cables[1]!.id,
    });
  });

  it('uses the description of the port when LLDP says nothing', () => {
    const inputs = sampleClient().map((c) =>
      c.hostname === 'SW-BR5-CORE' ? { ...c, state: null } : c,
    );
    const link = correlate(inputs).links.find(
      (l) => l.a.node === 'aps:iap-br5' && l.a.interface === 'AP-BR5-01',
    )!;
    expect(link.b).toMatchObject({ node: 'sw-br5-core', interface: 'GigabitEthernet2/0/1' });
    expect(link.verified).toBe(false);
  });
});
