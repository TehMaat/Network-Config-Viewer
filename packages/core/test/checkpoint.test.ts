import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeLines,
  buildModel,
  checkpointPorts,
  cleanupReport,
  combineCheckpoint,
  compareModels,
  detect,
  groupCheckpointParts,
  lookupFirewall,
  modelHints,
  parseJson,
  readCheckpointPart,
  splitLines,
  type DeviceModel,
  type Flow,
} from '../src';

// Check Point (#49): the Gaia configuration of branch 5 and its policy exported with
// ShowPolicyPackage, one JSON file per rulebase, all on one line.

const SAMPLES = join(__dirname, '../../../samples/checkpoint');
const PACKAGE = join(SAMPLES, 'show_package-2026-11-30_09-15-02');
const GAIA = join(SAMPLES, 'fw-br5-gaia-r81.20.txt');

function gaia(text = readFileSync(GAIA, 'utf8')): DeviceModel {
  const lines = splitLines(text);
  const analysis = analyzeLines(lines);
  return buildModel(lines, analysis.tree, modelHints(analysis.detection))!;
}

function parts() {
  return readdirSync(PACKAGE)
    .sort()
    .map((name) =>
      readCheckpointPart({ file: name, name, text: readFileSync(join(PACKAGE, name), 'utf8') }),
    );
}

const combined = () => combineCheckpoint(gaia(), parts());

const flow = (source: string, destination: string, port = 443, protocol = 6): Flow => ({
  source,
  destination,
  protocol,
  port,
});

describe('JSON with positions', () => {
  it('keeps the offsets of every object and array, also on one line', () => {
    const text = '[{"a":1,"b":[true,null,"x\\"y"]},{"c":-2.5e3}]';
    const doc = parseJson(text);
    const root = doc.value as { a?: number; b?: unknown[]; c?: number }[];
    expect(root[0]!.b).toEqual([true, null, 'x"y']);
    expect(root[1]!.c).toBe(-2500);
    const first = doc.positions.get(root[0]!)!;
    expect(text.slice(first[0], first[1])).toBe('{"a":1,"b":[true,null,"x\\"y"]}');
    expect(doc.lineOf(first[0])).toBe(1);
  });

  it('counts the lines of a JSON written on several lines', () => {
    const doc = parseJson('{\n  "x": [\n    1\n  ]\n}\n');
    const x = (doc.value as { x: number[] }).x;
    expect(doc.lineOf(doc.positions.get(x)![0])).toBe(2);
  });

  it('refuses what is not JSON', () => {
    expect(() => parseJson('{"a":1,}')).toThrow();
    expect(readCheckpointPart({ file: 'f', name: 'f.json', text: '[{"uid":' }).error).toBeTruthy();
  });
});

describe('Gaia reader', () => {
  it('recognises the show configuration of Gaia', () => {
    const d = detect(splitLines(readFileSync(GAIA, 'utf8')));
    expect(d.kind.value).toBe('config');
    expect(d.vendor?.value).toBe('checkpoint');
    expect(d.os?.value).toBe('gaia');
    expect(d.hostname?.value).toBe('fw-br5');
  });

  it('reads interfaces, VLANs, bonds, routes and SNMP location', () => {
    const m = gaia();
    expect(m.vendor).toBe('checkpoint');
    expect(m.hostname).toBe('fw-br5');
    const byName = (n: string) => m.interfaces.find((i) => i.name === n);
    expect(byName('eth1')).toMatchObject({
      ipv4: [{ ip: '192.0.2.66', prefix: 29 }],
      description: 'Internet',
    });
    expect(byName('eth2.10')).toMatchObject({ kind: 'subinterface', parent: 'eth2', vlanId: 10 });
    expect(byName('bond1')).toMatchObject({ kind: 'lag', members: ['eth3', 'eth4'] });
    expect(byName('eth3')?.lag).toEqual({ group: 'bond1', mode: '8023AD' });
    expect(byName('eth5')?.shutdown).toBe(true);
    expect(m.management).toEqual({ ip: '10.25.99.1', interface: 'Mgmt' });
    expect(m.location?.text).toBe('Filiale 5 - armadio di rete');
    const statics = m.contexts[0]!.routing.statics;
    expect(
      statics.map((r) => [
        `${r.dst.ip}/${r.dst.prefix}`,
        r.gateway ?? (r.blackhole ? 'blackhole' : ''),
      ]),
    ).toEqual([
      ['0.0.0.0/0', '192.0.2.65'],
      ['10.25.40.0/24', '10.25.30.254'],
      ['10.99.0.0/16', 'blackhole'],
    ]);
    // The IGMP line is the only one the reader does not know.
    expect(m.coverage.unknown).toBe(1);
  });
});

describe('Check Point policy', () => {
  it('recognises the JSON files of the policy, not as configurations', () => {
    for (const name of readdirSync(PACKAGE)) {
      const d = detect(splitLines(readFileSync(join(PACKAGE, name), 'utf8')));
      expect(d.kind.value, name).toBe('policy');
      expect(d.vendor?.value, name).toBe('checkpoint');
    }
  });

  it('groups the parts of the package and finds its gateways', () => {
    const groups = groupCheckpointParts(parts());
    expect(groups).toHaveLength(1);
    expect(groups[0]!.files).toHaveLength(5);
    expect(groups[0]!.gateways).toEqual(['fw-br5', 'fw-lab']);
  });

  it('keeps only the rules installed on the gateway, with layers and inline layer', () => {
    const ctx = combined().contexts[0]!;
    expect(ctx.layers?.map((l) => [l.name, l.inline, l.cleanup])).toEqual([
      ['Network', false, 'deny'],
      ['Ospiti', true, 'deny'],
    ]);
    const labels = ctx.policies.map((p) => p.label);
    expect(labels).toEqual(['1', '2', '3', '4', '5', '6', '6.1', '6.2', '7', '8', '9', '11']);
    const guests = ctx.policies.find((p) => p.name === 'Ospiti')!;
    expect(guests).toMatchObject({
      action: 'layer',
      inlineLayer: 'Ospiti',
      section: 'Internet e server',
    });
    const office = ctx.policies.find((p) => p.name === 'Uffici-verso-Internet')!;
    expect(office).toMatchObject({ dstaddrNegate: true, service: ['SVC-WEB'] });
    expect(office.text).toBe('LAN-BR5 → ¬GRP-RETI-INTERNE: SVC-WEB · Accept');
    expect(ctx.policies.find((p) => p.name === 'Prova-FTP')?.enabled).toBe(false);
  });

  it('points every rule to its characters in the JSON file', () => {
    const p = combined().contexts[0]!.policies.find((x) => x.name === 'Stealth')!;
    const [first, last, at] = p.src[0]!;
    expect([first, last]).toEqual([1, 1]);
    expect(at?.file).toBe('Network-SMC_User.json');
    const text = readFileSync(join(PACKAGE, at!.file), 'utf8').slice(at!.from, at!.to);
    expect(text.startsWith('{"uid":')).toBe(true);
    expect(text.endsWith('}')).toBe(true);
    expect(JSON.parse(text).name).toBe('Stealth');
  });

  it('reads the objects and the NAT in the order of Check Point', () => {
    const ctx = combined().contexts[0]!;
    expect(ctx.addresses.find((a) => a.name === 'SRV-WEB01-BR5')?.subnet).toEqual({
      ip: '10.25.30.10',
      prefix: 32,
    });
    expect(ctx.addressGroups.find((g) => g.name === 'GRP-RETI-INTERNE')?.members).toEqual([
      'NET-10',
      'NET-172-16',
      'NET-192-168',
    ]);
    expect(ctx.services.find((s) => s.name === 'https')?.tcp).toEqual([
      { dst: { low: 443, high: 443 } },
    ]);
    expect(checkpointPorts('>1023')).toEqual({ low: 1024, high: 65535 });
    expect(checkpointPorts('<=1023')).toEqual({ low: 1, high: 1023 });
    expect(checkpointPorts('5000-5010')).toEqual({ low: 5000, high: 5010 });
    expect(
      ctx.natRules?.map((r) => [r.section, r.type, r.object ?? r.originalSource.names.join()]),
    ).toEqual([
      ['manual', 'static', 'LAN-BR5'],
      ['auto', 'static', 'SRV-WEB01-BR5'],
      ['auto', 'dynamic', 'LAN-BR5'],
      ['after-auto', 'dynamic', 'NET-OSPITI-BR5'],
    ]);
    expect(ctx.natRules?.[0]?.identity).toBe(true);
  });

  it('turns the community into a tunnel towards the FortiGate of the head office', () => {
    const m = combined();
    expect(m.version).toBe('R81.20');
    const t = m.contexts[0]!.ipsec.find((x) => x.community === 'VPN-SEDE')!;
    expect(t).toMatchObject({
      name: 'VPN-SEDE FGT-HQ',
      remoteGw: '203.0.113.2',
      interface: 'eth1',
      ikeVersion: 2,
      proposals: ['aes256-sha256'],
      dhgrp: [14],
      authMethod: 'psk',
    });
    expect(t.phase2[0]).toMatchObject({
      srcSubnet: '10.25.10.0/24',
      dstSubnet: '10.10.0.0/16',
      dhgrp: [14],
      pfs: true,
    });
  });
});

describe('Check Point lookup', () => {
  const m = combined();
  const ctx = m.contexts[0]!.name;

  it('follows the static NAT of the web server and the rule that publishes it', () => {
    const r = lookupFirewall(m, ctx, flow('198.51.100.20', '192.0.2.68', 443));
    expect(r.nat?.destination?.destination).toBe('10.25.30.10');
    expect(r.egress.interfaces).toEqual(['bond1']);
    expect(r.decision.kind === 'policy' && r.decision.policy.name).toBe('Internet-verso-web');
    expect(r.verdict).toBe('accept');
  });

  it('hides the offices behind the address of the way out', () => {
    const r = lookupFirewall(m, ctx, flow('10.25.10.20', '198.51.100.80', 443));
    expect(r.decision.kind === 'policy' && r.decision.policy.name).toBe('Uffici-verso-Internet');
    expect(r.nat?.source?.address).toBe('192.0.2.66');
  });

  it('decides the VPN column from the tunnels of the community, without NAT', () => {
    const r = lookupFirewall(m, ctx, flow('10.25.10.20', '10.10.10.5', 445));
    expect(r.decision.kind === 'policy' && r.decision.policy.name).toBe('Filiale5-verso-Sede');
    expect(r.nat?.source?.identity).toBe(true);
    const back = lookupFirewall(m, ctx, flow('10.10.10.20', '10.25.10.20', 445));
    expect(back.decision.kind === 'policy' && back.decision.policy.name).toBe(
      'Sede-verso-Filiale5',
    );
  });

  it('hands the guests to the inline layer, and its cleanup drops the rest', () => {
    const web = lookupFirewall(m, ctx, flow('10.25.20.30', '198.51.100.80', 443));
    expect(web.decision.kind === 'policy' && web.decision.policy.label).toBe('6.2');
    expect(web.nat?.source?.address).toBe('192.0.2.67');
    const lan = lookupFirewall(m, ctx, flow('10.25.20.30', '10.25.10.20', 445));
    expect(lan.decision.kind === 'policy' && lan.decision.policy.label).toBe('6.1');
    expect(lan.verdict).toBe('deny');
    const ssh = lookupFirewall(m, ctx, flow('10.25.20.30', '198.51.100.80', 22));
    expect(ssh.decision).toEqual({ kind: 'layer-cleanup', layer: 'Ospiti', action: 'deny' });
  });

  it('every ordered layer must accept', () => {
    const two = structuredClone(m);
    const c = two.contexts[0]!;
    c.layers = [
      { name: 'Network', cleanup: 'deny', inline: false, src: [] },
      { name: 'Extra', cleanup: 'deny', inline: false, src: [] },
      ...c.layers!.filter((l) => l.inline),
    ];
    const r = lookupFirewall(two, c.name, flow('10.25.10.20', '198.51.100.80', 443));
    expect(r.decision).toEqual({ kind: 'layer-cleanup', layer: 'Extra', action: 'deny' });
    c.layers[1]!.cleanup = 'accept';
    const ok = lookupFirewall(two, c.name, flow('10.25.10.20', '198.51.100.80', 443));
    expect(ok.verdict).toBe('accept');
  });
});

describe('Check Point cleanup and compare', () => {
  it('finds the shadowed rule within its layer and the unused objects', () => {
    const report = cleanupReport(combined());
    const shadowed = report.findings.filter((f) => f.code === 'policy-shadowed');
    expect(shadowed.map((f) => [f.subject.name, f.related.map((r) => r.name)])).toEqual([
      ['Uffici-verso-web', ['Internet-verso-web']],
    ]);
    const unused = report.findings
      .filter((f) => f.code === 'object-unused')
      .map((f) => f.subject.name)
      .sort();
    expect(unused).toEqual(['RETE-VECCHIA', 'SRV-WEB01-BR5-BIS']);
    // Used only by a rule of another gateway: not an object of this one.
    expect(combined().contexts[0]!.services.some((s) => s.name === 'TCP-ALTE')).toBe(false);
  });

  it('pairs the rules by uid: a rule moved is not a rule changed', () => {
    const a = combined();
    const b = structuredClone(a);
    const ctx = b.contexts[0]!;
    const rule = ctx.policies.find((p) => p.name === 'Uffici-verso-web')!;
    rule.service = ['SVC-WEB'];
    const changes = compareModels(a, b).changes.filter((c) => c.section === 'policy');
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ kind: 'changed', key: 'Network 8 · Uffici-verso-web' });
    expect(changes[0]!.fields.map((f) => f.field)).toEqual(['service']);
  });
});
