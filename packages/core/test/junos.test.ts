import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeLines,
  buildJunosModel,
  buildModel,
  compareModels,
  detect,
  lookupFirewall,
  modelHints,
  parseSyntax,
  readShowFile,
  splitLines,
  type DeviceModel,
  type Flow,
} from '../src';

// Juniper SRX (#57): the configuration of branch 7 as "show configuration | display set".

const FILE = join(__dirname, '../../../samples/juniper/fw-br7-srx340-junos-22.4.txt');
const TEXT = readFileSync(FILE, 'utf8');
const SHOWS = join(__dirname, '../../../samples/show/fw-br7_sessione.txt');

function model(text = TEXT): DeviceModel {
  const lines = splitLines(text);
  const analysis = analyzeLines(lines);
  return buildModel(lines, analysis.tree, modelHints(analysis.detection))!;
}

/** A small configuration, as the lines of "display set". */
function junos(body: string): DeviceModel {
  const lines = splitLines(`set version 22.4R3\nset system host-name FW-TEST\n${body}`);
  return buildJunosModel({ lines, tree: parseSyntax(lines, 'set'), os: 'junos' });
}

const flow = (source: string, destination: string, port = 443, protocol = 6): Flow => ({
  source,
  destination,
  protocol,
  port,
});

const ZONES = `set security zones security-zone trust interfaces ge-0/0/1.0
set security zones security-zone untrust interfaces ge-0/0/0.0
set interfaces ge-0/0/0 unit 0 family inet address 192.0.2.98/29
set interfaces ge-0/0/1 unit 0 family inet address 10.27.10.1/24
set routing-options static route 0.0.0.0/0 next-hop 192.0.2.97
`;

describe('Junos detection', () => {
  it('recognises "display set" with its version and hostname', () => {
    const d = detect(splitLines(TEXT));
    expect(d.kind.value).toBe('config');
    expect(d.vendor?.value).toBe('juniper');
    expect(d.os?.value).toBe('junos');
    expect(d.syntax).toBe('set');
    expect(d.version?.value).toBe('22.4R3-S2.11');
    expect(d.hostname?.value).toBe('FW-BR7');
  });

  it('recognises the hierarchy with braces, which it does not read', () => {
    const lines = splitLines(
      'system {\n    host-name FW-TEST;\n}\nsecurity {\n    zones {\n        security-zone trust;\n    }\n}\n',
    );
    const d = detect(lines);
    expect(d.os?.value).toBe('junos');
    expect(d.syntax).toBe('set');
    const m = buildJunosModel({ lines, tree: parseSyntax(lines, 'set'), os: 'junos' });
    expect(m.warnings.map((w) => w.code)).toEqual(['junos-braces']);
    expect(m.interfaces).toEqual([]);
  });

  it('groups the lines with the same words into blocks, with an outline', () => {
    const tree = parseSyntax(splitLines(TEXT), 'set');
    const top = tree.nodes.filter((n) => n.kind === 'block').map((n) => n.text);
    expect(top).toContain('system');
    expect(top).toContain('security');
    expect(top).toContain('interfaces');
    const security = tree.nodes.find((n) => n.text === 'security')!;
    expect(security.children.map((n) => n.text)).toContain('security policies');
    expect(tree.diagnostics).toEqual([]);
  });
});

describe('Junos model', () => {
  const m = model();
  const ctx = m.contexts[0]!;

  it('reads the device: units, LAG, VLAN, management and location', () => {
    expect(m.hostname).toBe('FW-BR7');
    expect(m.location?.text).toBe('Filiale 7 - armadio di rete');
    expect(m.management).toEqual({ ip: '10.27.99.2', interface: 'fxp0.0' });
    const unit = m.interfaces.find((i) => i.name === 'ge-0/0/2.20')!;
    expect(unit).toMatchObject({ kind: 'subinterface', parent: 'ge-0/0/2', vlanId: 20 });
    expect(m.interfaces.find((i) => i.name === 'ae0')?.members).toEqual(['ge-0/0/3', 'ge-0/0/4']);
    expect(m.interfaces.find((i) => i.name === 'ge-0/0/3')?.lag).toEqual({
      group: 'ae0',
      mode: 'active',
    });
    expect(m.interfaces.find((i) => i.name === 'ge-0/0/5')?.shutdown).toBe(true);
    expect(m.interfaces.find((i) => i.name === 'ge-0/0/4')?.position).toMatchObject({
      member: 1,
      slot: 0,
      port: 4,
    });
  });

  it('understands every line but the firewall filter', () => {
    expect(m.coverage.unknown).toBe(3);
    expect(m.coverage.unknownLines).toEqual([199, 200, 201]);
  });

  it('orders the policies by pair of zones, then the global ones', () => {
    const names = [...ctx.policies].sort((a, b) => a.order - b.order).map((p) => p.name);
    expect(names.at(-1)).toBe('Ospiti-niente-reti-interne');
    const global = ctx.policies.find((p) => p.name === 'Ospiti-niente-reti-interne')!;
    expect(global).toMatchObject({ ruleset: 'global', srcintf: ['guest'], dstintf: [] });
    expect(ctx.policies.find((p) => p.name === 'FTP-da-Internet')?.enabled).toBe(false);
    expect(ctx.policyIdentity).toBe('name');
  });

  it('reads the NAT: static both ways, destination with the port of the pool, source', () => {
    const [stat, dnat, nonat, pat] = ctx.natRules!;
    expect(stat).toMatchObject({ type: 'static', mappedInterface: 'untrust' });
    expect(stat?.oneWay).toBeUndefined();
    expect(dnat).toMatchObject({
      direction: 'destination',
      oneWay: true,
      originalService: 'tcp/443',
      translatedService: 'port 8443',
      translatedDestination: { names: ['POOL-WEB01'] },
    });
    expect(nonat).toMatchObject({ direction: 'source', identity: true });
    expect(pat).toMatchObject({ direction: 'source', translatedSource: { interface: true } });
  });

  it('names a route-based VPN by its name, with the tunnel interface it is bound to', () => {
    expect(ctx.ipsec).toHaveLength(1);
    expect(ctx.ipsec[0]).toMatchObject({
      name: 'VPN-SEDE',
      interface: 'ge-0/0/0.0',
      bindInterface: 'st0.0',
      remoteGw: '203.0.113.2',
      ikeVersion: 2,
      proposals: ['aes256-sha256'],
      dhgrp: [14],
      keylife: 28800,
    });
    expect(ctx.ipsec[0]!.phase2[0]).toMatchObject({
      srcSubnet: '10.27.10.0/24',
      dstSubnet: '10.10.0.0/16',
      pfs: true,
      keylifeSeconds: 3600,
    });
  });

  it('keeps a deactivated route, disabled', () => {
    const r = ctx.routing.statics.find((s) => s.dst.ip === '10.27.90.0')!;
    expect(r).toMatchObject({ enabled: false, blackhole: true });
  });

  it('reads the port of a pool written on the same line as its address', () => {
    const t = junos(`${ZONES}set security nat destination pool P address 10.27.10.5/32 port 8080
set security nat destination rule-set D from zone untrust
set security nat destination rule-set D rule R match destination-address 192.0.2.99/32
set security nat destination rule-set D rule R then destination-nat pool P
`);
    expect(t.contexts[0]!.natRules![0]).toMatchObject({ translatedService: 'port 8080' });
  });
});

describe('Junos lookup', () => {
  const m = model();

  it('translates the destination and its port before the policies', () => {
    const l = lookupFirewall(m, 'root', flow('198.51.100.200', '192.0.2.99', 443));
    expect(l.nat?.destination).toMatchObject({ destination: '10.27.30.10', port: 8443 });
    expect(l.notes.map((n) => n.code)).toContain('nat-port');
    expect(l.decision).toMatchObject({ kind: 'policy', policy: { name: 'Web-da-Internet' } });
  });

  it('does not translate a destination on another port', () => {
    const l = lookupFirewall(m, 'root', flow('198.51.100.200', '192.0.2.99', 80));
    expect(l.nat?.destination).toBeUndefined();
  });

  it('does not take a source NAT rule as a destination NAT', () => {
    const l = lookupFirewall(m, 'root', flow('10.27.10.20', '10.10.10.5', 445));
    expect(l.nat?.destination).toBeUndefined();
    expect(l.egress.interfaces).toEqual(['st0.0']);
    // The source rule set goes to the zone untrust: the flow to the zone vpn keeps its source.
    expect(l.nat?.source).toBeUndefined();
  });

  it('lets through what no policy matches with "default-policy permit-all"', () => {
    const t = junos(`${ZONES}set security policies default-policy permit-all\n`);
    const l = lookupFirewall(t, 'root', flow('10.27.10.20', '198.51.100.80'));
    expect(l.decision).toEqual({ kind: 'implicit-accept' });
    expect(l.verdict).toBe('accept');
    const deny = junos(ZONES);
    expect(lookupFirewall(deny, 'root', flow('10.27.10.20', '198.51.100.80')).verdict).toBe('deny');
  });
});

describe('Junos versions', () => {
  it('matches the policies by name: a policy moved is moved, not changed', () => {
    const policy = (name: string, app: string) =>
      [
        `set security policies from-zone trust to-zone untrust policy ${name} match source-address any`,
        `set security policies from-zone trust to-zone untrust policy ${name} match destination-address any`,
        `set security policies from-zone trust to-zone untrust policy ${name} match application ${app}`,
        `set security policies from-zone trust to-zone untrust policy ${name} then permit`,
      ].join('\n');
    const a = junos(`${ZONES}${policy('WEB', 'junos-https')}\n${policy('DNS', 'junos-dns-udp')}\n`);
    const b = junos(`${ZONES}${policy('DNS', 'junos-dns-udp')}\n${policy('WEB', 'junos-http')}\n`);
    const changes = compareModels(a, b).changes.filter((c) => c.section === 'policy');
    expect(changes.every((c) => c.kind === 'changed')).toBe(true);
    const web = changes.find((c) => c.fields.some((f) => f.field === 'service'))!;
    expect(web.fields.map((f) => f.field)).toContain('service');
  });
});

describe('Junos shows', () => {
  const lines = splitLines(readFileSync(SHOWS, 'utf8'));
  const { state, outputs, hostname } = readShowFile(lines);

  it('finds the prompts and the device', () => {
    const d = detect(lines);
    expect(d.kind.value).toBe('show');
    expect(d.vendor?.value).toBe('juniper');
    expect(d.os?.value).toBe('junos');
    expect(d.model?.value).toBe('SRX340');
    expect(hostname).toBe('FW-BR7');
    expect(outputs.every((o) => o.read && o.vendor === 'juniper')).toBe(true);
  });

  it('reads the state: ports, routes, tunnels, LLDP and ARP', () => {
    expect(state.serials).toEqual(['CV0000AA0071']);
    expect(state.ports.find((p) => p.name === 'ge-0/0/5')?.status).toBe('disabled');
    expect(state.ports.some((p) => p.name.startsWith('gr-') || p.name.endsWith('.32767'))).toBe(
      false,
    );
    expect(state.routes.find((r) => r.prefix === '0.0.0.0/0')).toMatchObject({
      code: 'S',
      gateway: '192.0.2.97',
      interface: 'ge-0/0/0.0',
      selected: true,
    });
    expect(state.tunnels).toMatchObject([
      { name: 'VPN-SEDE', remote: '203.0.113.2', selectorsTotal: 1, selectorsUp: 1 },
    ]);
    expect(state.neighbors.map((n) => `${n.local} ${n.device}`)).toContain('ge-0/0/1 SW-BR7-ACC');
    expect(state.arp).toHaveLength(6);
  });

  it('reads BGP and discarded routes, and leaves the configuration out', () => {
    const text = [
      'admin@FW-T> show bgp summary',
      'Peer                     AS      InPkt     OutPkt    OutQ   Flaps Last Up/Dwn State|#Active/Received/Accepted/Damped...',
      '10.255.7.1            65000       1234       1240       0       0     2d 3:12:44 Establ',
      '  inet.0: 3/3/3/0',
      '10.255.7.5            65000          0          0       0       1        1:02 Active',
      'admin@FW-T> show route',
      'inet.0: 2 destinations, 2 routes (2 active, 0 holddown, 0 hidden)',
      '10.27.90.0/24      *[Static/5] 1d 02:00:00',
      '                       Discard',
      'vr-ospiti.inet.0: 1 destinations, 1 routes (1 active, 0 holddown, 0 hidden)',
      '10.99.0.0/24       *[Direct/0] 1d 02:00:00',
      '                    >  via ge-0/0/6.0',
      'admin@FW-T> show configuration | display set',
      'set system host-name FW-T',
    ];
    const f = readShowFile(text);
    expect(f.state.bgp).toMatchObject([
      { neighbor: '10.255.7.1', state: 'Established', prefixes: 3 },
      { neighbor: '10.255.7.5', state: 'Active' },
    ]);
    expect(f.state.routes).toMatchObject([{ prefix: '10.27.90.0/24', interface: 'discard' }]);
    expect(f.outputs.map((o) => o.command)).toEqual(['show bgp summary', 'show route']);
  });
});
