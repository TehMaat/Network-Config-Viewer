import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeLines,
  buildModel,
  cleanupReport,
  compareModels,
  detect,
  lookupFirewall,
  modelHints,
  parseXml,
  splitLines,
  XmlError,
  type DeviceModel,
  type Flow,
} from '../src';

// Sophos Firewall (#54): the Entities.xml of branch 6, written on several lines.

const FILE = join(__dirname, '../../../samples/sophos/fw-br6-sfos-20.0-Entities.xml');
const TEXT = readFileSync(FILE, 'utf8');

function model(text = TEXT, file?: string): DeviceModel {
  const lines = splitLines(text);
  const analysis = analyzeLines(lines);
  return buildModel(lines, analysis.tree, {
    ...modelHints(analysis.detection),
    ...(file ? { file } : {}),
  })!;
}

const flow = (source: string, destination: string, port = 443, protocol = 6): Flow => ({
  source,
  destination,
  protocol,
  port,
});

describe('XML with positions', () => {
  it('reads elements, attributes, entities and CDATA, with their offsets', () => {
    const text =
      '<?xml version="1.0"?>\n<a x="1 &amp; 2"><b>t&lt;u</b><c/><d><![CDATA[<x>]]></d></a>';
    const root = parseXml(text);
    expect(root.name).toBe('a');
    expect(root.attributes.x).toBe('1 & 2');
    expect(root.children.map((c) => [c.name, c.text])).toEqual([
      ['b', 't<u'],
      ['c', ''],
      ['d', '<x>'],
    ]);
    const b = root.children[0]!;
    expect(text.slice(b.from, b.to)).toBe('<b>t&lt;u</b>');
  });

  it('refuses what is not XML', () => {
    expect(() => parseXml('<a><b></a>')).toThrow(XmlError);
  });
});

describe('Sophos reader', () => {
  it('recognises the Entities.xml, with version and hostname', () => {
    const d = detect(splitLines(TEXT));
    expect(d.vendor?.value).toBe('sophos');
    expect(d.os?.value).toBe('sfos');
    expect(d.version?.value).toBe('20.0');
    expect(d.hostname?.value).toBe('FW-BR6');
    // Another XML file is not a Sophos configuration.
    expect(detect(splitLines('<?xml version="1.0"?>\n<Configuration>\n</Configuration>')).os).toBe(
      undefined,
    );
  });

  it('reads ports, VLAN, LAG, alias, zones and routes', () => {
    const m = model();
    expect(m.hostname).toBe('FW-BR6');
    expect(m.location?.text).toBe('Filiale 6 - armadio di rete');
    expect(m.management).toEqual({ ip: '10.26.10.1', interface: 'Port1' });
    const byName = new Map(m.interfaces.map((i) => [i.name, i]));
    expect(byName.get('Port2')!.ipv4.map((a) => a.ip)).toEqual(['192.0.2.82', '192.0.2.83']);
    expect(byName.get('Port1.20')).toMatchObject({
      kind: 'subinterface',
      vlanId: 20,
      parent: 'Port1',
    });
    expect(byName.get('LAG-DMZ')).toMatchObject({ kind: 'lag', members: ['Port3', 'Port4'] });
    expect(byName.get('Port3')!.lag?.group).toBe('LAG-DMZ');
    const c = m.contexts[0]!;
    expect(c.zones.map((z) => [z.name, z.interfaces])).toEqual([
      ['LAN', ['Port1']],
      ['WAN', ['Port2']],
      ['DMZ', ['LAG-DMZ']],
      ['VPN', ['VPN-SEDE']],
      ['GUEST', ['Port1.20']],
    ]);
    expect(c.routing.statics.map((r) => [`${r.dst.ip}/${r.dst.prefix}`, r.gateway])).toEqual([
      ['0.0.0.0/0', '192.0.2.81'],
      ['10.26.40.0/24', '10.26.30.254'],
    ]);
    expect(m.features).toEqual(['ipsec', 'lag', 'nat', 'static-routes']);
  });

  it('puts the rules in the order of Position, with their groups and users', () => {
    const c = model().contexts[0]!;
    expect(c.policies.map((p) => p.name)).toEqual([
      'Sede-verso-Filiale6',
      'Filiale6-verso-Sede',
      'Stampa-dalla-sede',
      'Uffici-verso-Internet',
      'Ospiti-verso-Internet',
      'Ospiti-niente-reti-interne',
      'Internet-verso-web',
      'Uffici-verso-DMZ',
      'Uffici-verso-web',
      'Amministratori-SSH',
      'Prova-FTP',
    ]);
    const ssh = c.policies.find((p) => p.name === 'Amministratori-SSH')!;
    expect(ssh.section).toBe('Server DMZ');
    expect(ssh.groups).toEqual(['Amministratori']);
    expect(c.policies.find((p) => p.name === 'Prova-FTP')!.enabled).toBe(false);
  });

  it('leaves the WAF rule and the SD-WAN routes as not understood', () => {
    const m = model();
    expect(m.coverage.sections.map((s) => s.section)).toEqual(['FirewallRule', 'SDWANPolicyRoute']);
    expect(m.warnings.map((w) => w.code)).toEqual(['policy-disabled']);
  });

  it('reads the NAT rules, the linked one with the fields of its firewall rule', () => {
    const nat = model().contexts[0]!.natRules!;
    expect(nat.map((r) => r.name)).toEqual([
      'NAT-Ospiti',
      'Niente-NAT-verso-Sede',
      'DNAT-web',
      'SNAT-Internet',
    ]);
    expect(nat[0]).toMatchObject({
      linkedPolicy: 'Ospiti-verso-Internet',
      originalSource: { names: ['NET-OSPITI-BR6'] },
      originalService: 'SVC-WEB',
    });
    expect(nat[1]!.identity).toBe(true);
    expect(nat[2]!.ingressInterfaces).toEqual(['Port2']);
    expect(nat[3]!.translatedSource).toEqual({ names: [], interface: true });
  });

  it('turns the IPsec connection into a tunnel of the VPN zone', () => {
    const [t] = model().contexts[0]!.ipsec;
    expect(t).toMatchObject({
      name: 'VPN-SEDE',
      interface: 'Port2',
      remoteGw: '203.0.113.2',
      ikeVersion: 2,
      proposals: ['aes256-sha256'],
      dhgrp: [14],
      zone: 'VPN',
    });
    expect(t!.phase2.map((p) => [p.srcSubnet, p.dstSubnet, p.pfs])).toEqual([
      ['10.26.10.0/24', '10.10.0.0/16', true],
    ]);
  });

  it('points every element to its characters in the file', () => {
    const c = model(TEXT, 'br6').contexts[0]!;
    const rule = c.policies[0]!;
    const at = rule.src[0]![2]!;
    expect(at.file).toBe('br6');
    expect(TEXT.slice(at.from, at.to)).toMatch(
      /^<FirewallRule[^]*Sede-verso-Filiale6[^]*<\/FirewallRule>$/,
    );
  });
});

describe('Sophos lookup', () => {
  const m = model();
  const ctx = m.contexts[0]!.name;

  it('translates the destination first, then the rule matches the original address', () => {
    const r = lookupFirewall(m, ctx, flow('198.51.100.200', '192.0.2.83', 443));
    expect(r.nat?.destination?.destination).toBe('10.26.30.10');
    expect(r.egress.interfaces).toEqual(['LAG-DMZ']);
    expect(r.decision.kind === 'policy' && r.decision.policy.name).toBe('Internet-verso-web');
    expect(r.verdict).toBe('accept');
  });

  it('the guests leave with the address of the linked NAT rule', () => {
    const r = lookupFirewall(m, ctx, flow('10.26.20.30', '198.51.100.80', 443));
    expect(r.decision.kind === 'policy' && r.decision.policy.name).toBe('Ospiti-verso-Internet');
    expect(r.nat?.source?.address).toBe('192.0.2.84');
    const lan = lookupFirewall(m, ctx, flow('10.26.20.30', '10.26.10.20', 445));
    expect(lan.decision.kind === 'policy' && lan.decision.policy.name).toBe(
      'Ospiti-niente-reti-interne',
    );
    expect(lan.verdict).toBe('deny');
  });

  it('the offices leave with the address of Port2', () => {
    const r = lookupFirewall(m, ctx, flow('10.26.10.20', '198.51.100.80', 443));
    expect(r.decision.kind === 'policy' && r.decision.policy.name).toBe('Uffici-verso-Internet');
    expect(r.nat?.source?.address).toBe('192.0.2.82');
  });

  it('the traffic of the tunnel is in the VPN zone, without NAT', () => {
    const r = lookupFirewall(m, ctx, flow('10.26.10.20', '10.10.10.5', 445));
    expect(r.decision.kind === 'policy' && r.decision.policy.name).toBe('Filiale6-verso-Sede');
    expect(r.nat?.source?.identity).toBe(true);
    const back = lookupFirewall(m, ctx, flow('10.10.10.20', '10.26.10.20', 445));
    expect(back.decision.kind === 'policy' && back.decision.policy.name).toBe(
      'Sede-verso-Filiale6',
    );
  });

  it('what no rule accepts is dropped', () => {
    const r = lookupFirewall(m, ctx, flow('198.51.100.200', '10.26.30.10', 22));
    expect(r.decision.kind).toBe('implicit-deny');
    expect(r.verdict).toBe('deny');
  });
});

describe('Sophos cleanup and compare', () => {
  it('finds the shadowed rules and the unused objects', () => {
    const report = cleanupReport(model());
    const shadowed = report.findings.filter((f) => f.code === 'policy-shadowed');
    expect(shadowed.map((f) => [f.subject.name, f.related.map((r) => r.name)])).toEqual([
      ['Stampa-dalla-sede', ['Sede-verso-Filiale6']],
      ['Uffici-verso-web', ['Uffici-verso-DMZ']],
    ]);
    const unused = report.findings
      .filter((f) => f.code === 'object-unused')
      .map((f) => f.subject.name)
      .sort();
    expect(unused).toEqual([
      'GRP-RETI-INTERNE-BR6',
      'RETE-VECCHIA-BR6',
      'SRV-WEB01-BR6-BIS',
      'TCP-ALTE-BR6',
    ]);
  });

  it('pairs the rules by name: only the field changed is reported', () => {
    const a = model();
    const changed = TEXT.replace(
      /(<Name>Uffici-verso-web<\/Name>[^]*?<Services>\s*<Service>)HTTPS/,
      '$1HTTP',
    );
    const changes = compareModels(a, model(changed)).changes.filter((c) => c.section === 'policy');
    expect(changes).toHaveLength(1);
    expect(changes[0]!.fields.map((f) => f.field)).toEqual(['service']);
  });
});
