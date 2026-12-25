import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildModel,
  convertSwitch,
  convertToFortigate,
  correlate,
  deviceType,
  emptyPlan,
  emptySwitchPlan,
  hasMacTable,
  type MigrationPlan,
  loadFiles,
  lookupFirewall,
  managedSwitchModel,
  managedSwitchState,
  merakiInterfaceName,
  modelHints,
  portLive,
  readShowFile,
  renderMerakiApi,
  splitLines,
  typedPorts,
} from '../src';
import { readSample } from './helpers';

// Two Meraki networks read with the Dashboard API (#118): branch 14, the hub of the VPN, with a pair
// of firewalls, a stack that routes, a switch and two access points; branch 15, a spoke with a
// small firewall and a switch.

const raw = readSample('meraki/filiale-14_api.txt');
const text = new TextDecoder().decode(raw);

function read(rendered: string) {
  const lines = splitLines(rendered);
  const analysis = analyzeText(rendered);
  const model = buildModel(lines, analysis.tree, modelHints(analysis.detection))!;
  return { lines, detection: analysis.detection, model, ...readShowFile(lines) };
}
const hub = read(renderMerakiApi(text)!);
const spoke = read(
  renderMerakiApi(new TextDecoder().decode(readSample('meraki/filiale-15_api.txt')))!,
);
const { lines, detection, model, state } = hub;
const PLAN: MigrationPlan = { ...emptyPlan(), target: { model: 'FG-100F', version: '7.4' } };
const [context] = model.contexts as [(typeof model.contexts)[0]];

/** An answer of the Dashboard, as the server writes it. */
const answer = (path: string, body: unknown) =>
  `Sede # GET /api/v1/${path}\n${JSON.stringify(body)}\n`;

describe('the answers of the Dashboard of Meraki', () => {
  it('are shown in order, and the file stays as it is', () => {
    const { texts } = loadFiles([{ name: 'Filiale-14.txt', bytes: raw }]);
    expect(texts[0]!.rendered).toBe('meraki-api');
    expect(texts[0]!.bytes).toEqual(raw);
    expect(texts[0]!.decoded.text).toBe(renderMerakiApi(text));
    expect(renderMerakiApi(text.replaceAll('\n', '\r\n'))).toBe(renderMerakiApi(text));
  });

  it('are recognised, with the firewall they are of', () => {
    expect(detection).toMatchObject({
      kind: { value: 'config' },
      vendor: { value: 'cisco' },
      os: { value: 'meraki' },
      hostname: { value: 'MX-BR14' },
      model: { value: 'MX85' },
      version: { value: '18.2.11' },
    });
    expect(detection.commands).toHaveLength(7);
    expect(model.coverage.unknown).toBe(0);
    expect(hub.outputs.every((o) => o.read)).toBe(true);
  });

  it('say which device, stack or network they are about', () => {
    const { collections } = JSON.parse(lines.join('\n')) as {
      collections: Record<string, { serial?: string; stackId?: string; number?: number }[]>;
    };
    expect(collections['devices/switch/ports']![0]!.serial).toBe('Q2ES-BR14-0003');
    expect(collections['switch/routing/interfaces']![0]!.stackId).toBe('601400000000000001');
    expect(collections['wireless/ssids/l3FirewallRules']!.map((d) => d.number)).toEqual([0, 1, 2]);
  });

  it('are not taken for something else', () => {
    expect(renderMerakiApi('Sede # GET /api/v1/networks/N_1/clients\n<html>')).toBeNull();
    const { texts } = loadFiles([
      { name: 'a.txt', bytes: new TextEncoder().encode('FGT # GET /api/v2/monitor/x\n{}') },
    ]);
    expect(texts[0]!.rendered).toBeUndefined();
  });

  it('never bring a key into the model', () => {
    expect(JSON.stringify([model, spoke.model])).not.toContain('ESEMPIO-SINTETICO');
  });
});

describe('the firewall of a Meraki network', () => {
  const iface = (name: string) => model.interfaces.find((i) => i.name === name)!;

  it('has its networks, its ports and the address the pair shares', () => {
    expect(iface('Voce')).toMatchObject({
      vlanId: 20,
      ipv4: [{ ip: '10.35.20.1', prefix: 24 }],
      helperAddresses: ['10.35.40.10'],
    });
    expect(iface('WAN 1').ipv4.map((a) => a.ip)).toEqual(['192.0.2.210', '192.0.2.211']);
    expect(iface('Port 5').switchport).toMatchObject({ mode: 'trunk', nativeVlan: 99 });
    expect(model.stack).toHaveLength(2);
    expect(model.features).toContain('ha');
    // The one the switches are managed from.
    expect(model.management).toEqual({ ip: '10.35.99.1', interface: 'Gestione' });
  });

  it('without VLANs has one network, and takes the address from the provider', () => {
    const find = (name: string) => spoke.model.interfaces.find((i) => i.name === name);
    expect(find('LAN')).toMatchObject({ ipv4: [{ ip: '10.36.10.1', prefix: 24 }] });
    expect(find('WAN 1')).toMatchObject({ dhcpClient: true, addressingMode: 'pppoe' });
    expect(find('WAN 2')).toMatchObject({ shutdown: true });
  });

  it('has its routes, and those of the VPN', () => {
    const { statics } = context.routing;
    expect(statics.filter((r) => r.dst.prefix === 0)).toMatchObject([
      { device: 'WAN 1', gateway: '192.0.2.209', distance: 1 },
      { device: 'WAN 2', distance: 2 },
    ]);
    const to = (ip: string, m = model) =>
      m.contexts[0]!.routing.statics.find((r) => r.dst.ip === ip);
    expect(to('10.35.40.0')).toMatchObject({ gateway: '10.35.99.2' });
    expect(to('10.36.10.0')).toMatchObject({ device: 'AutoVPN Filiale 15' });
    expect(to('172.30.14.0')).toMatchObject({ device: 'Fornitore-gestionale' });
    // A spoke reaches the others through its hub.
    expect(to('10.37.10.0', spoke.model)).toMatchObject({ device: 'AutoVPN Filiale 14' });
  });

  it('has its VPN: that with others only for the networks with the tag', () => {
    expect(context.ipsec).toMatchObject([
      { type: 'autovpn', autoVpn: { peerName: 'Filiale 15' } },
      { type: 'autovpn', autoVpn: { peerName: 'Filiale 16' } },
      {
        name: 'Fornitore-gestionale',
        interface: 'WAN 1',
        remoteGw: '198.51.100.77',
        ikeVersion: 2,
        proposals: ['aes256-sha256'],
        dhgrp: [14],
      },
    ]);
    // The network of the guests is not in the VPN.
    const [, , peer] = context.ipsec;
    expect(peer!.phase2.map((p) => p.srcSubnet)).toEqual([
      '10.35.10.0/24',
      '10.35.20.0/24',
      '10.35.99.0/24',
      '10.35.40.0/24',
    ]);
    expect(spoke.model.contexts[0]!.ipsec).toHaveLength(1);
  });

  const flow = (source: string, destination: string, port: number, protocol = 6, ingress = '') => {
    const l = lookupFirewall(model, 'default', {
      source,
      destination,
      protocol,
      port,
      ...(ingress ? { ingress } : {}),
    });
    const { decision } = l;
    return `${l.verdict} ${decision.kind === 'policy' ? decision.policy.name : decision.kind}`;
  };

  it('says what passes', () => {
    // To the VPN: only the rules of the VPN.
    expect(flow('10.35.10.21', '10.36.10.21', 445)).toBe(
      'deny Niente condivisioni verso le filiali piccole',
    );
    expect(flow('10.35.10.21', '10.36.10.21', 23)).toBe('accept Default rule');
    // The policy of a VLAN is in the place of the rules of the network.
    expect(flow('10.35.30.15', '198.51.100.99', 25)).toBe('deny Niente posta');
    expect(flow('10.35.30.15', '198.51.100.99', 23)).toBe('accept Ospiti (Ospiti)');
    expect(flow('10.35.10.21', '198.51.100.99', 23)).toBe('deny Niente telnet');
    // A layer 7 rule on addresses, and the rules of the switches.
    expect(flow('10.35.10.21', '203.0.113.200', 443)).toBe('deny L7 2');
    expect(flow('10.35.10.21', '10.35.40.10', 23)).toBe('deny Niente telnet ai server');
  });

  it('lets in from Internet only what it forwards', () => {
    expect(flow('198.51.100.99', '192.0.2.210', 443)).toBe('accept Portale (WAN 1)');
    expect(flow('198.51.100.99', '192.0.2.218', 443, 6, 'WAN 2')).toBe('accept Portale (WAN 2)');
    // Not forwarded to this source: it is for the firewall itself, and no rule speaks of the port.
    expect(flow('198.51.100.99', '192.0.2.210', 2222)).toBe('unknown local-in');
    expect(flow('198.51.100.20', '192.0.2.210', 2222)).toBe('accept Assistenza gestionale');
    expect(flow('203.0.113.50', '192.0.2.212', 5060, 17)).toBe('accept Centralino');
    expect(flow('198.51.100.99', '192.0.2.212', 5060, 17)).toBe('deny Default rule');
    expect(flow('198.51.100.99', '10.35.40.10', 443)).toBe('deny Default rule');
    // Of the firewall itself.
    expect(flow('198.51.100.10', '192.0.2.211', 443)).toBe('accept web restricted');
    expect(flow('198.51.100.99', '192.0.2.211', 443)).toBe('deny web restricted');
  });

  it('sends some traffic out of the other WAN, but not what is inside', () => {
    const out = (destination: string) =>
      lookupFirewall(model, 'default', {
        source: '10.35.30.15',
        destination,
        protocol: 6,
        port: 443,
      }).egress;
    expect(out('198.51.100.99')).toMatchObject({ how: 'policy-route', interfaces: ['WAN 2'] });
    expect(out('10.35.40.10')).toMatchObject({ how: 'route', interfaces: ['Gestione'] });
  });

  it('shows the applications that are blocked, that no address can tell', () => {
    const [first] = context.policies.filter((p) => p.name === 'Stampa dai server');
    expect(first!.profiles).toEqual({ application: 'Peer-to-peer (P2P), blockedCountries AQ' });
  });

  it('leaves out the objects only the other networks use', () => {
    const own = (m: typeof model) =>
      m.contexts[0]!.addresses.filter((a) => !a.inline).map((a) => a.name);
    expect(own(model)).toEqual(['SRV-APP', 'SRV-POSTA', 'VECCHIO-NAS', 'Aggiornamenti']);
    // In the rules of nobody: unused wherever it is seen from.
    expect(own(spoke.model)).toEqual(['VECCHIO-NAS']);
  });

  it('is converted, without the VPN that is only of Meraki', () => {
    const { items, config } = convertToFortigate(model, PLAN);
    const of = (kind: string, label: string) =>
      items.find((i) => i.kind === kind && i.label === label);
    expect(of('nat', 'Portale (WAN 2)')?.status).toBe('translated');
    expect(of('vpn', 'Fornitore-gestionale')?.status).toBe('review');
    expect(items.filter((i) => i.kind === 'vpn')).toHaveLength(1);
    expect(of('policy', 'Ospiti lontani dai server')).toMatchObject({
      status: 'unsupported',
      reasons: [{ code: 'ordered-layer', names: ['Switch ACL'] }],
    });
    // The preference is only for Internet: a route before it stops for what is inside.
    expect(config).toMatch(/set action deny[\s\S]*set output-device "wan2"/);
  });
});

describe('the switches and the access points of a Meraki network', () => {
  const sw = (name: string) => model.managedSwitches!.find((s) => s.name === name)!;
  const port = (of: string, name: string) => sw(of).ports.find((p) => p.name === name)!;

  it('have their ports, those of a stack after the number of the switch', () => {
    expect(sw('SW-BR14-CORE')).toMatchObject({ platform: 'meraki', model: 'MS250-24P' });
    expect(sw('SW-BR14-CORE').members).toHaveLength(2);
    expect(port('SW-BR14-CORE', 'Port 1/5')).toMatchObject({
      description: 'Ufficio 01',
      switchport: { mode: 'access', accessVlan: 10, voiceVlan: 20 },
      stp: { bpduguard: true },
    });
    expect(port('SW-BR14-CORE', 'LAG 1').members).toEqual(['Port 1/23', 'Port 2/23']);
    expect(port('SW-BR14-MAG', 'LAG 1').members).toEqual(['Port 23', 'Port 24']);
    expect(port('SW-BR14-CORE', 'Port 1/21').shutdown).toBe(true);
    expect(port('SW-BR14-CORE', 'Port 1/19').dot1x).toMatchObject({ dot1x: true });
    expect(port('SW-BR14-CORE', 'Port 1/20').portSecurity).toMatchObject({
      sticky: true,
      maximum: 1,
      macs: [{ mac: '02:00:5e:14:01:20' }],
    });
  });

  it('route, when they do', () => {
    const own = managedSwitchModel(model, sw('SW-BR14-CORE'));
    expect(own).toMatchObject({ vendor: 'cisco', os: 'meraki-switch' });
    expect(own.interfaces.filter((i) => i.kind === 'svi')).toMatchObject([
      { name: 'Vlan99', ipv4: [{ ip: '10.35.99.2' }], helperAddresses: ['10.35.40.10'] },
      { name: 'Vlan40', ipv4: [{ ip: '10.35.40.1' }] },
    ]);
    // It gives no addresses there, and sends nobody elsewhere (#125).
    expect(own.interfaces.find((i) => i.name === 'Vlan40')!.helperAddresses).toBeUndefined();
    // Written twice, as the gateway of the interface and as a route: it is one.
    expect(own.contexts[0]!.routing.statics).toMatchObject([{ gateway: '10.35.99.1' }]);
  });

  it('keep their DHCP relay in a Catalyst and in an Aruba CX', () => {
    const own = managedSwitchModel(model, sw('SW-BR14-CORE'));
    for (const [os, member, line] of [
      ['ios-xe', 'C9300-48P', ' ip helper-address 10.35.40.10'],
      ['aos-cx', 'JL661A', '    ip helper-address 10.35.40.10'],
    ] as const) {
      const plan = emptySwitchPlan(os);
      plan.target.members = [{ model: member }, { model: member }];
      const { config } = convertSwitch({ sources: [{ key: 'core', model: own }], plan });
      expect(config.split('\n').filter((l) => l.includes('helper'))).toEqual([line]);
    }
  });

  it('have their state', () => {
    expect(state.serials).toEqual(['Q2ES-BR14-0001', 'Q2ES-BR14-0002']);
    const own = managedSwitchState(state, sw('SW-BR14-CORE'))!;
    expect(portLive(port('SW-BR14-CORE', 'Port 1/5'), own)).toMatchObject({
      status: { status: 'up', speed: '1000', duplex: 'full' },
      poe: { oper: 'on' },
      macs: [{ mac: '02:00:5e:14:01:01', vlan: 10 }, { vlan: 20 }],
    });
    expect(hasMacTable(own)).toBe(true);
    // The ports of the firewall do not have theirs.
    expect(hasMacTable(state)).toBe(false);
    expect(portLive(port('SW-BR14-CORE', 'Port 2/23'), own).neighbors[0]).toMatchObject({
      device: 'SW-BR14-MAG',
      port: 'Port 24',
    });
    expect(state.accessPoints).toMatchObject([
      { name: 'AP-BR14-1', clients: 2, channels: ['6', '44'] },
      { name: 'AP-BR14-2', clients: 1, channels: ['11', '37', '100'] },
    ]);
    // One is of yesterday.
    expect(state.wifiClients).toHaveLength(3);
    expect(state.tunnels.map((t) => t.selectorsUp)).toEqual([1, 0, 1]);
  });

  it('have the Wi-Fi networks that somebody uses', () => {
    expect(model.wireless!.ssids).toMatchObject([
      { name: 'Azienda', security: 'enterprise', radiusServer: '10.35.40.10', vlanId: 10 },
      { name: 'Ospiti', security: 'open', vlanId: 30, captivePortal: 'internal' },
      { name: 'Magazzino', security: 'personal', band: '5GHz', zones: ['magazzino'] },
    ]);
    // The Wi-Fi inside a small firewall.
    expect(spoke.model.wireless).toMatchObject({ ssids: [{ name: 'Azienda' }], accessPoints: [] });
  });

  it('are drawn with their ports, each on its own switch', () => {
    for (const m of [model, spoke.model])
      for (const s of m.managedSwitches!) {
        const own = managedSwitchModel(m, s);
        for (const member of own.stack.length > 1 ? [1, 2] : [1]) {
          const { ports, left } = typedPorts(deviceType(s.model)!, own, member);
          expect(ports.filter((p) => !p.type.mgmt && !p.interface)).toEqual([]);
          expect(left).toEqual([]);
        }
      }
    const { ports } = typedPorts(deviceType('MX85')!, model);
    const found = ports.filter((p) => p.interface).map((p) => p.name);
    expect(found).toHaveLength(12);
    expect(found).toContain('WAN 1');
  });

  it('write the same port in more ways', () => {
    for (const [name, wanted] of [
      ['5', 'Port 5'],
      ['Port 5', 'Port 5'],
      ['port3', 'Port 3'],
      ['2/5', 'Port 2/5'],
      ['1_MA-MOD-4X10G_2', 'Port 1_MA-MOD-4X10G_2'],
      ['wan1', 'WAN 1'],
      ['internet2', 'WAN 2'],
      ['LAG 1', 'LAG 1'],
      ['Gestione', 'Gestione'],
    ] as const)
      expect(merakiInterfaceName(name)).toBe(wanted);
  });
});

describe('two Meraki networks', () => {
  const infra = correlate([
    { hostname: 'MX-BR14', file: '14', model, state },
    { hostname: 'MX-BR15', file: '15', model: spoke.model, state: spoke.state },
  ]);

  it('are joined by their VPN, and the cables by what the devices hear', () => {
    const vpn = infra.links.filter((l) => l.kind === 'ipsec' && l.b.node === 'mx-br15');
    expect(vpn).toMatchObject([
      {
        a: { node: 'mx-br14', tunnel: 'AutoVPN Filiale 15' },
        b: { tunnel: 'AutoVPN Filiale 14' },
        verified: true,
        state: { a: { status: 'up' }, b: { status: 'up' } },
      },
    ]);
    // A network that was not read is a peer, by its name.
    expect(infra.externals.find((e) => e.label === 'Filiale 16')).toMatchObject({ kind: 'peer' });
    expect(infra.links.filter((l) => l.kind === 'lag')).toHaveLength(1);
    expect(infra.links.filter((l) => l.b.node.startsWith('ap:') && l.verified)).toHaveLength(2);
    expect(infra.problems).toEqual([]);
  });
});

describe('a network without a firewall', () => {
  const base = { networkId: 'N_1', firmware: 'switch-17-2-1' };
  const alone = read(
    renderMerakiApi(
      [
        answer('organizations/9/devices?networkIds%5B%5D=N_1', [
          {
            ...base,
            name: 'SW-A',
            serial: 'Q2ES-0000-0001',
            productType: 'switch',
            model: 'MS425',
          },
          { ...base, name: 'AP-A', serial: 'Q2ES-0000-0002', productType: 'wireless' },
        ]),
        answer('networks/N_1', { id: 'N_1', name: 'Sede', productTypes: ['switch', 'wireless'] }),
        answer('devices/Q2ES-0000-0001/switch/ports', [
          { portId: '1', enabled: true, type: 'trunk', vlan: 1, allowedVlans: '1,20-22' },
        ]),
        answer('networks/N_1/switch/accessControlLists', {
          rules: [
            { policy: 'deny', protocol: 'any', srcCidr: 'any', dstCidr: 'any', vlan: '20' },
            { policy: 'deny', protocol: 'any', srcCidr: 'fd00::/8', dstCidr: 'any' },
          ],
        }),
        answer('networks/N_1/wireless/ssids', [
          { number: 0, name: 'Casa', enabled: true, authMode: 'psk', ipAssignmentMode: 'NAT mode' },
        ]),
      ].join(''),
    )!,
  );

  it('has the name of the network, and nobody has its addresses', () => {
    expect(alone.detection.hostname?.value).toBe('Sede');
    expect(alone.model.hostname).toBe('Sede');
    expect(alone.model.interfaces).toEqual([]);
    expect(alone.model.contexts[0]!.natRules ?? []).toEqual([]);
    expect(alone.model.managedSwitches).toMatchObject([
      {
        name: 'SW-A',
        ports: [{ switchport: { allowed: { ranges: [{ from: 1 }, { from: 20, to: 22 }] } } }],
      },
    ]);
    expect(alone.model.wireless!.ssids).toMatchObject([{ inside: true, localBridging: false }]);
  });

  it('has switches that route: OSPF, and a spare with the same addresses', () => {
    const pair = (n: number) => `Q2ES-0000-000${n}`;
    const svi = (area: string, vlanId: number, isPassiveEnabled: boolean) => ({
      name: `Rete ${vlanId}`,
      subnet: `10.99.${vlanId}.0/24`,
      interfaceIp: `10.99.${vlanId}.1`,
      vlanId,
      ospfSettings: { area, cost: 5, isPassiveEnabled },
    });
    const { model: site } = read(
      renderMerakiApi(
        [
          answer(
            'organizations/9/devices?networkIds%5B%5D=N_1',
            [1, 2].map((n) => ({
              ...base,
              name: `SW-${n}`,
              serial: pair(n),
              productType: 'switch',
              model: 'MS425-16',
            })),
          ),
          answer('networks/N_1', { id: 'N_1', name: 'Sede', productTypes: ['switch'] }),
          ...[1, 2].flatMap((n) => [
            answer(`devices/${pair(n)}/switch/routing/interfaces`, [
              svi('0', 10, true),
              svi('0', 20, false),
              svi('ospfDisabled', 30, false),
            ]),
            answer(`devices/${pair(n)}/switch/warmSpare`, {
              enabled: true,
              primarySerial: pair(1),
              spareSerial: pair(2),
            }),
          ]),
        ].join(''),
      )!,
    );
    const [first, second] = site.managedSwitches!.map((s) => managedSwitchModel(site, s));
    expect(first!.contexts[0]!.routing.ospf).toMatchObject([
      {
        areas: [{ id: '0' }],
        interfaces: [
          { name: 'Vlan10', area: '0', cost: 5, passive: true },
          { name: 'Vlan20', passive: false },
        ],
      },
    ]);
    const vlan10 = { name: 'Vlan10', virtualIps: [{ protocol: 'vrrp', ip: '10.99.10.1' }] };
    expect(first!.interfaces[0]).toMatchObject({ ...vlan10, ipv4: [{ ip: '10.99.10.1' }] });
    expect(second!.interfaces[0]).toMatchObject({ ...vlan10, ipv4: [] });
    // The same address on the two is not a mistake.
    expect(correlate([{ hostname: 'Sede', file: '1', model: site }]).problems).toEqual([]);
  });

  it('has the rules of its switches, on the VLAN they are for', () => {
    // The rule for IPv6 says nothing of the flows that can be looked up.
    expect(alone.model.contexts[0]!.policies).toMatchObject([{ appliedTo: ['VLAN 20'] }]);
  });
});
