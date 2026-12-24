import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildModel,
  convertToFortigate,
  correlate,
  emptyPlan,
  hasMacTable,
  type MigrationPlan,
  loadFiles,
  lookupFirewall,
  managedSwitchModel,
  managedSwitchState,
  modelHints,
  omadaInterfaceName,
  portLive,
  readShowFile,
  renderOmadaApi,
  splitLines,
} from '../src';
import { readSample } from './helpers';

// A TP-Link Omada network read with the Open API of its controller (#116): branch 13, with a
// gateway, a switch that routes, one that does not and two access points.

const raw = readSample('omada/er-br13_api.txt');
const text = new TextDecoder().decode(raw);

function read(rendered: string) {
  const lines = splitLines(rendered);
  const analysis = analyzeText(rendered);
  const model = buildModel(lines, analysis.tree, modelHints(analysis.detection))!;
  return { lines, detection: analysis.detection, model, ...readShowFile(lines) };
}
const { lines, detection, model, state, outputs } = read(renderOmadaApi(text)!);
const PLAN: MigrationPlan = { ...emptyPlan(), target: { model: 'FG-100F', version: '7.4' } };
const [context] = model.contexts as [(typeof model.contexts)[0]];

/** An answer of the controller, as the server writes it. */
const answer = (path: string, result: unknown, site = 'Sede', id = 'a1') =>
  `CTRL (${site}) # GET /openapi/v1/0a13/sites/${id}/${path}?page=1&pageSize=100\n${JSON.stringify({ errorCode: 0, msg: 'Success.', result })}\n`;
const rows = (...data: object[]) => ({ totalRows: data.length, data });

describe('the answers of an Omada controller', () => {
  it('are shown in order, and the file stays as it is', () => {
    const { texts } = loadFiles([{ name: 'ER-BR13.txt', bytes: raw }]);
    expect(texts[0]!.rendered).toBe('omada-api');
    expect(texts[0]!.bytes).toEqual(raw);
    expect(texts[0]!.decoded.text).toBe(renderOmadaApi(text));
    expect(renderOmadaApi(text.replaceAll('\n', '\r\n'))).toBe(renderOmadaApi(text));
  });

  it('are recognised, with the gateway they are of', () => {
    expect(detection).toMatchObject({
      kind: { value: 'config' },
      vendor: { value: 'tplink' },
      os: { value: 'omada' },
      hostname: { value: 'ER-BR13' },
      model: { value: 'ER7206' },
      version: { value: '2.2.3' },
    });
    expect(detection.commands).toHaveLength(6);
    expect(model.coverage.unknown).toBe(0);
  });

  it('keep the state apart: the configuration does not change with it', () => {
    const [first, last] = model.managedSwitches![0]!.src[0]!;
    const doc = lines.slice(first - 1, last).join('\n');
    expect(doc).toContain('"name": "SW-BR13-CORE"');
    expect(doc).not.toMatch(/uptime|cpuUtil|lastSeen/);
    const config = lines.slice(0, lines.lastIndexOf('  "state": {')).join('\n');
    expect(config).not.toMatch(/portStatus|cpuUtil|linkStatus/);
  });

  it('are not taken for something else', () => {
    expect(
      renderOmadaApi('CTRL (Sede) # GET /openapi/v1/0a13/sites/a1/devices\n<html>'),
    ).toBeNull();
    const { texts } = loadFiles([
      { name: 'a.txt', bytes: new TextEncoder().encode('CTRL (Sede) # GET /openapi/v1/x\n{}') },
    ]);
    expect(texts[0]!.rendered).toBeUndefined();
  });
});

describe('the gateway of an Omada site', () => {
  const iface = (name: string) => model.interfaces.find((i) => i.name === name)!;

  it('has its networks, its WAN and its ports', () => {
    expect(iface('Default')).toMatchObject({
      vlanId: 1,
      ipv4: [{ ip: '10.34.10.1', prefix: 24 }],
    });
    // Only a VLAN: a switch has the address, not the gateway.
    expect(iface('Server')).toMatchObject({ vlanId: 40, ipv4: [] });
    expect(iface('WAN2')).toMatchObject({
      role: 'wan',
      description: 'Fibra',
      ipv4: [{ ip: '192.0.2.194', prefix: 29 }],
    });
    expect(iface('WAN/LAN3')).toMatchObject({ role: 'wan', dhcpClient: true });
    expect(iface('LAN5').switchport).toMatchObject({
      mode: 'trunk',
      nativeVlan: 1,
      allowed: {
        ranges: [
          { from: 20, to: 20 },
          { from: 30, to: 30 },
          { from: 50, to: 50 },
        ],
      },
    });
  });

  it('has its routes, with the backup WAN after the first', () => {
    const { statics } = context.routing;
    expect(statics.filter((r) => r.dst.prefix === 0)).toMatchObject([
      { device: 'WAN2', gateway: '192.0.2.193', distance: 1 },
      { device: 'WAN/LAN3', distance: 2 },
    ]);
    expect(statics.find((r) => r.dst.ip === '10.34.40.0')).toMatchObject({ gateway: '10.34.10.2' });
    expect(statics.filter((r) => !r.enabled)).toHaveLength(2);
  });

  it('has its VPN', () => {
    expect(context.ipsec).toMatchObject([
      {
        name: 'VPN-FORNITORE',
        interface: 'WAN2',
        remoteGw: '203.0.113.131',
        ikeVersion: 2,
        proposals: ['aes256-sha256'],
        dhgrp: [14],
        phase2: [
          { srcSubnet: '10.34.10.0/24', dstSubnet: '172.31.13.0/24', dhgrp: [14] },
          { srcSubnet: '10.34.50.0/24', dstSubnet: '172.31.13.0/24' },
        ],
      },
    ]);
    expect(JSON.stringify(model)).not.toContain('ESEMPIO-SINTETICO');
  });

  it('puts the three lists of rules one after the other', () => {
    expect(context.layers).toMatchObject([
      { name: 'EAP ACL', cleanup: 'accept' },
      { name: 'Switch ACL', cleanup: 'accept' },
      { name: 'Gateway ACL', cleanup: 'accept' },
    ]);
    const places = context.policies.filter((p) => p.appliedTo).map((p) => p.appliedTo);
    expect(places).toEqual([['SSID BR13-Ospiti'], ['SW-BR13-MAG Port 2']]);
  });

  const flow = (source: string, destination: string, port: number, protocol = 6) => {
    const l = lookupFirewall(model, 'default', { source, destination, protocol, port });
    const rule = l.decision.kind === 'policy' ? l.decision.policy.name : l.decision.kind;
    return `${l.verdict} ${rule}`;
  };

  it('says what passes', () => {
    expect(flow('10.34.10.101', '198.51.100.7', 443)).toBe('accept layer-cleanup');
    // From the list of the gateway, and from the one of the switches.
    expect(flow('10.34.10.101', '198.51.100.7', 445)).toBe('deny Uffici, porte da bloccare');
    expect(flow('10.34.10.101', '10.34.40.10', 22)).toBe('deny Uffici, il resto dei server');
    expect(flow('10.34.10.101', '10.34.40.10', 443)).toBe('accept layer-cleanup');
    expect(flow('10.34.50.21', '10.34.10.101', 80)).toBe('deny Telecamere isolate');
    // What the gateway does of its own.
    expect(flow('10.34.50.21', '198.51.100.7', 443)).toBe('deny No Internet Access Telecamere');
    expect(flow('198.51.100.7', '10.34.10.101', 443)).toBe('deny Block Incoming Traffic');
    expect(flow('198.51.100.7', '192.0.2.194', 8443)).toBe('accept Portale');
  });

  it('does not say for certain what depends on the place', () => {
    const l = lookupFirewall(model, 'default', {
      source: '10.34.30.111',
      destination: '10.34.10.101',
      protocol: 6,
      port: 80,
    });
    const step = l.steps.find((s) => s.policy.name === 'Ospiti solo Internet')!;
    expect(step.result).toBe('maybe');
    expect(step.checks.at(-1)).toMatchObject({ field: 'appliedTo', why: ['applied-to'] });
  });

  it('is converted from the rules of the gateway, and says what is left', () => {
    const { items } = convertToFortigate(model, PLAN);
    const policy = (name: string) => items.find((i) => i.kind === 'policy' && i.label === name)!;
    expect(policy('Uffici, porte da bloccare').status).toBe('translated');
    expect(policy('Uffici, il resto dei server')).toMatchObject({
      status: 'unsupported',
      reasons: [{ code: 'ordered-layer', names: ['Switch ACL'] }],
    });
    // TCP and UDP: a VIP for each, and the rule only to them.
    const vips = [
      'VIP-NVR-per-il-fornitore-tcp-9000-9001',
      'VIP-NVR-per-il-fornitore-udp-9000-9001',
    ];
    expect(items.find((i) => i.kind === 'nat' && i.label === 'NVR per il fornitore')).toMatchObject(
      {
        status: 'translated',
        target: vips,
      },
    );
    expect(policy('NVR per il fornitore').reasons).toContainEqual({
      code: 'vip-only',
      names: vips,
    });
  });

  it('never lets in everything when a port forward cannot be converted', () => {
    const copy = structuredClone(model);
    for (const r of copy.contexts[0]!.natRules!)
      if (r.name === 'Portale') r.originalService = 'gre';
    const { items } = convertToFortigate(copy, PLAN);
    for (const kind of ['nat', 'policy'] as const) {
      expect(items.find((i) => i.kind === kind && i.label === 'Portale')).toMatchObject({
        status: 'unsupported',
        target: [],
      });
    }
  });
});

describe('the switches and the access points of an Omada site', () => {
  const sw = (name: string) => model.managedSwitches!.find((s) => s.name === name)!;
  const port = (of: string, name: string) => sw(of).ports.find((p) => p.name === name)!;

  it('have their ports, with the profile and what was changed on the port', () => {
    expect(sw('SW-BR13-CORE')).toMatchObject({ platform: 'omada', model: 'SG3428XMP' });
    expect(port('SW-BR13-CORE', 'Port 9').switchport).toEqual({ mode: 'access', accessVlan: 50 });
    // The VLANs are not those of its profile: only the answer of each network says so.
    expect(port('SW-BR13-CORE', 'Port 5').switchport).toMatchObject({
      nativeVlan: 1,
      allowed: {
        ranges: [
          { from: 20, to: 20 },
          { from: 50, to: 50 },
        ],
      },
    });
    expect(port('SW-BR13-CORE', 'Port 23').shutdown).toBe(true);
    expect(port('SW-BR13-CORE', 'Port 25').lag).toEqual({ group: 'LAG 1', mode: 'active' });
    expect(port('SW-BR13-CORE', 'LAG 1').members).toEqual(['Port 25', 'Port 26']);
  });

  it('route, when they do', () => {
    const own = managedSwitchModel(model, sw('SW-BR13-CORE'));
    expect(own).toMatchObject({ vendor: 'tplink', os: 'omada-switch' });
    expect(own.interfaces.filter((i) => i.kind === 'svi')).toMatchObject([
      { name: 'Vlan1', ipv4: [{ ip: '10.34.10.2' }] },
      { name: 'Vlan40', ipv4: [{ ip: '10.34.40.1' }] },
    ]);
    expect(own.contexts[0]!.routing.statics).toMatchObject([{ gateway: '10.34.10.1' }]);
    expect(own.vlans.map((v) => `${v.id} ${v.name}`)).toEqual([
      '1 Default',
      '20 Voce',
      '30 Ospiti',
      '40 Server',
      '50 Telecamere',
    ]);
  });

  it('have their state', () => {
    expect(outputs.every((o) => o.read)).toBe(true);
    expect(state.serials).toEqual(['ESEMPIOER1301']);
    const core = sw('SW-BR13-CORE');
    const own = managedSwitchState(state, core)!;
    expect(hasMacTable(own)).toBe(true);
    const live = (name: string) => portLive(port('SW-BR13-CORE', name), own);
    expect(live('Port 2')).toMatchObject({
      status: { status: 'up', speed: '1000', duplex: 'full' },
      poe: { oper: 'on', watts: 11.4 },
      neighbors: [{ device: 'AP-BR13-01' }],
    });
    expect(live('Port 12').macs).toMatchObject([
      { mac: '02:00:5e:13:10:06', vlan: 40, arp: [{ ip: '10.34.40.10' }] },
    ]);
    expect(own.ports).toHaveLength(28);
    expect(state.accessPoints).toMatchObject([
      { name: 'AP-BR13-01', channels: ['6', '44'] },
      { name: 'AP-BR13-02', channels: ['11', '100'] },
    ]);
    expect(state.wifiClients[2]).toMatchObject({
      name: 'ospite-01',
      network: 'BR13-Ospiti',
      accessPoint: 'AP-BR13-02',
      signal: '-67 dBm',
    });
  });

  it('are on the map with their cables', () => {
    const { links, externals } = correlate([{ hostname: 'ER-BR13', file: 'api', model, state }]);
    const cables = links.filter((l) => l.kind === 'cable' || l.kind === 'lag');
    const ends = cables.map((l) => [l.a, l.b].map((e) => `${e.node} ${e.interface ?? '-'}`).sort());
    expect(ends).toContainEqual(['er-br13 LAN5', 'sw-br13-core Port 1']);
    expect(ends).toContainEqual(['sw-br13-core LAG 1', 'sw-br13-mag LAG 1']);
    expect(externals.filter((e) => e.kind === 'access-point')).toHaveLength(2);
    expect(cables.filter((l) => l.b.node.startsWith('ap:'))).toHaveLength(2);
  });

  it('write the same port in more ways', () => {
    for (const [name, wanted] of [
      ['5', 'Port 5'],
      ['1/0/5', 'Port 5'],
      ['2/0/5', 'Port 2/0/5'],
      ['ten-gigabitEthernet 1/0/25', 'Port 25'],
      ['LAG1', 'LAG 1'],
      ['LAG 1', 'LAG 1'],
      ['WAN/LAN1', 'WAN/LAN1'],
      ['LAN5', 'LAN5'],
    ] as const)
      expect(omadaInterfaceName(name)).toBe(wanted);
  });
});

describe('a controller with more sites, a stack and no gateway', () => {
  const device = (n: number, more: object = {}) => ({
    type: 'switch',
    mac: `02-00-5E-14-00-0${n}`,
    name: `SW-${n}`,
    modelName: 'SCONOSCIUTO',
    sn: `ESEMPIO140${n}`,
    status: 1,
    ...more,
  });
  const other = (path: string, result: unknown) => answer(path, result, 'Magazzino (nuovo)', 'b2');
  const site = read(
    renderOmadaApi(
      [
        answer('devices', rows(device(1), device(2, { status: 0 }))),
        answer(
          'lan-networks',
          rows(
            { id: 'n1', name: 'Uffici', vlan: 1, primary: true, gatewaySubnet: '10.35.1.1/24' },
            { id: 'n2', name: 'Voce', vlan: 20 },
          ),
        ),
        answer(
          'lan-profiles',
          rows({
            id: 'p1',
            type: 2,
            nativeNetworkId: 'n1',
            networkTagsSetting: 2,
            tagNetworkIds: ['n2'],
          }),
        ),
        answer(
          'stacks',
          rows({
            id: 'st1',
            name: 'STACK',
            masterMac: '02-00-5E-14-00-02',
            member: [{ mac: '02-00-5E-14-00-01' }, { mac: '02-00-5E-14-00-02' }],
          }),
        ),
        answer(
          'switches/ports/overview',
          rows(
            ...[1, 2].map((unit) => ({
              stackId: 'st1',
              standardPort: { unit, slot: 0, port: 7 },
              profileId: 'p1',
              portStatus: { linkStatus: 1, linkSpeed: 4, duplex: 2 },
            })),
          ),
        ),
        answer('acls/osw-acls', [
          {
            id: 'x',
            index: 1,
            policy: 0,
            protocols: [6],
            sourceType: 0,
            sourceIds: ['n1'],
            bindingType: 3,
            networkId: 'n2',
          },
          { id: 'y', index: 2, policy: 0, protocols: [256], sourceType: 6, sourceIds: ['v6'] },
        ]),
        other('devices', rows(device(3, { type: 'gateway', name: 'GW-2' }))),
        other(
          'lan-networks',
          rows({ id: 'm1', name: 'Uffici', vlan: 1, gatewaySubnet: '10.35.2.1/24' }),
        ),
        other('internet', {
          wanPortSettings: [{ portId: 'w', portName: 'WAN', wanPortIpv4Setting: { protoType: 2 } }],
        }),
        other('acls/osg-config-mode', { mode: 1 }),
        other(
          'acls/osg-custom-acls',
          rows(
            {
              index: 1,
              policy: 0,
              protocol: 17,
              direction: 1,
              sourceList: ['10.35.2.0/28'],
              destinationList: [],
              destinationPort: '53',
              logStatus: true,
              description: 'DNS fuori',
              status: true,
            },
            {
              index: 2,
              policy: 1,
              protocol: 6,
              direction: 3,
              sourceList: ['10.35.2.9'],
              destinationList: [],
              destinationPort: '443',
              status: true,
            },
          ),
        ),
        other('acls/osg-acls', rows({ index: 1, policy: 0, description: 'Non in uso' })),
      ].join(''),
    )!,
  );

  it('has a context for each site', () => {
    expect(site.model.contexts.map((c) => c.name)).toEqual(['Sede', 'Magazzino (nuovo)']);
    expect(site.model.hostname).toBe('GW-2');
    // Nobody has the address of a network without a gateway.
    expect(site.model.interfaces.map((i) => `${i.name} ${i.ipv4[0]?.ip ?? '-'}`)).toEqual([
      'Uffici -',
      'Voce -',
      'Uffici (Magazzino (nuovo)) 10.35.2.1',
      'WAN (Magazzino (nuovo)) -',
    ]);
  });

  it('reads a stack as one switch', () => {
    const [stack] = site.model.managedSwitches!;
    expect(site.model.managedSwitches).toHaveLength(1);
    expect(stack).toMatchObject({ name: 'STACK', serial: 'ESEMPIO1402', context: 'Sede' });
    expect(stack!.members).toHaveLength(2);
    expect(stack!.ports.map((p) => p.name)).toEqual(['Port 7', 'Port 2/0/7']);
    // Without the answer of the networks, the VLANs are those of the profile.
    expect(stack!.ports[0]!.switchport).toMatchObject({ mode: 'trunk', nativeVlan: 1 });
    expect(managedSwitchModel(site.model, stack!).stack).toHaveLength(2);
    const own = managedSwitchState(site.state, stack!)!;
    // 4 is 2.5G or 10G: not said.
    expect(own.ports.map((p) => p.speed)).toEqual([undefined, undefined]);
    expect(own.managedSwitches).toHaveLength(1);
  });

  it('has the rules of its switches only, without those of IPv6', () => {
    const [first, second] = site.model.contexts;
    expect(first!.layers!.map((l) => l.name)).toEqual(['Switch ACL']);
    expect(first!.policies).toMatchObject([
      { action: 'deny', service: ['tcp'], appliedTo: ['VLAN 20 Voce'] },
    ]);
    expect(second!.layers!.map((l) => l.name)).toEqual(['Gateway ACL']);
  });

  it('reads the custom rules when they are the ones in use', () => {
    const written = site.model.contexts[1]!.policies.filter((p) => p.section !== 'predefined');
    expect(written).toMatchObject([
      {
        name: 'DNS fuori',
        srcintf: ['LAN'],
        dstintf: ['WAN'],
        srcaddr: ['10.35.2.0/28'],
        service: ['udp/53'],
        logtraffic: 'all',
      },
      { stage: 'local', srcaddr: ['10.35.2.9'], service: ['tcp/443'], action: 'accept' },
    ]);
  });
});
