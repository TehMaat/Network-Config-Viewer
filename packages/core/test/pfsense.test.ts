import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeLines,
  buildModel,
  convertToFortigate,
  emptyPlan,
  verifyConversion,
  cleanupReport,
  compareModels,
  detect,
  lookupFirewall,
  modelHints,
  readShowFile,
  splitLines,
  tunnelLive,
  type DeviceModel,
  type Flow,
} from '../src';

// pfSense and OPNsense (#60): the config.xml of branches 8 and 9.

const SAMPLES = join(__dirname, '../../../samples');
const PFSENSE = readFileSync(join(SAMPLES, 'pfsense/fw-br8-pfsense-2.7-config.xml'), 'utf8');
const OPNSENSE = readFileSync(join(SAMPLES, 'opnsense/fw-br9-opnsense-25.1-config.xml'), 'utf8');

function model(text: string): DeviceModel {
  const lines = splitLines(text);
  const analysis = analyzeLines(lines);
  return buildModel(lines, analysis.tree, modelHints(analysis.detection))!;
}

/** A small pfSense configuration: WAN and LAN, with the sections given. */
function pfsense(body: string, nat = '<nat><outbound><mode>automatic</mode></outbound></nat>') {
  return model(`<?xml version="1.0"?>
<pfsense>
  <version>23.3</version>
  <system><hostname>fw-test</hostname><domain>example.org</domain></system>
  <interfaces>
    <wan><enable/><if>igb0</if><ipaddr>192.0.2.10</ipaddr><subnet>29</subnet><gateway>GW</gateway></wan>
    <lan><enable/><if>igb1</if><ipaddr>10.1.1.1</ipaddr><subnet>24</subnet></lan>
  </interfaces>
  <gateways><gateway_item><interface>wan</interface><gateway>192.0.2.9</gateway><name>GW</name><defaultgw4/></gateway_item></gateways>
  ${nat}
  ${body}
</pfsense>`);
}

const flow = (source: string, destination: string, port = 443, protocol = 6): Flow => ({
  source,
  destination,
  protocol,
  port,
});

describe('pfSense and OPNsense detection', () => {
  it('recognises the config.xml of pfSense, with its hostname', () => {
    const d = detect(splitLines(PFSENSE));
    expect(d.kind.value).toBe('config');
    expect(d.vendor?.value).toBe('netgate');
    expect(d.os?.value).toBe('pfsense');
    expect(d.hostname?.value).toBe('fw-br8');
  });

  it('recognises the config.xml of OPNsense', () => {
    const d = detect(splitLines(OPNSENSE));
    expect(d.vendor?.value).toBe('deciso');
    expect(d.os?.value).toBe('opnsense');
    expect(d.hostname?.value).toBe('fw-br9');
  });

  it('recognises an encrypted backup, and OPNsense from its header', () => {
    const pf = detect(
      splitLines('---- BEGIN config.xml ----\nU2FsdGVkX1+ESEMPIO\n---- END config.xml ----'),
    );
    expect(pf.os?.value).toBe('pfsense');
    expect(pf.encrypted?.value).toBe(true);
    const opn = detect(
      splitLines(
        '---- BEGIN config.xml ----\nVersion: OPNsense 25.1\nCipher: AES-256-CBC\n\nU2FsdGVkX1+ESEMPIO\n---- END config.xml ----',
      ),
    );
    expect(opn.os?.value).toBe('opnsense');
    expect(opn.encrypted?.value).toBe(true);
  });
});

describe('pfSense model', () => {
  const m = model(PFSENSE);
  const ctx = m.contexts[0]!;

  it('names the ports as the system does, and the interfaces as the rules do', () => {
    const lan = m.interfaces.find((i) => i.name === 'igb1')!;
    expect(lan.nameif).toBe('LAN');
    expect(m.interfaces.find((i) => i.name === 'igb1.20')?.nameif).toBe('OSPITI');
    const lagg = m.interfaces.find((i) => i.name === 'lagg0')!;
    expect(lagg.kind).toBe('lag');
    expect(lagg.members).toEqual(['igb2', 'igb3']);
    expect(m.interfaces.find((i) => i.name === 'igb5')?.shutdown).toBe(true);
    // The virtual IP is a second address of the WAN.
    expect(m.interfaces.find((i) => i.name === 'igb0')?.ipv4).toContainEqual({
      ip: '192.0.2.115',
      prefix: 29,
      secondary: true,
    });
  });

  it('reads the default gateway and the disabled route', () => {
    expect(ctx.routing.statics.map((r) => [r.gateway, r.device, r.enabled])).toEqual([
      ['192.0.2.113', 'igb0', true],
      ['10.28.10.254', 'igb1', false],
    ]);
  });

  it('puts the rules in the order of pf: automatic, floating quick, interfaces', () => {
    expect(ctx.policies.slice(0, 3).map((p) => [p.ruleset, p.section])).toEqual([
      ['LAN', 'automatic'],
      ['WAN', 'automatic'],
      ['Floating', undefined],
    ]);
    const web = ctx.policies.find((p) => p.name === 'Uffici verso Internet')!;
    expect(web.text).toBe('pass in quick on LAN proto tcp from LAN net to any port PORTE_WEB');
  });

  it('reads the policy-based tunnel into the IPsec interface, and its name in the shows', () => {
    const t = ctx.ipsec[0]!;
    expect(t).toMatchObject({
      name: 'VPN-SEDE',
      stateName: 'con1',
      remoteGw: '203.0.113.2',
      zone: 'IPsec',
      proposals: ['aes256-sha256'],
      dhgrp: [14],
    });
    expect(t.phase2[0]).toMatchObject({ srcSubnet: '10.28.10.0/24', dstSubnet: '10.10.0.0/16' });
  });

  it('understands every section of the sample', () => {
    expect(m.coverage.unknown).toBe(0);
  });
});

describe('pfSense lookups', () => {
  const m = model(PFSENSE);

  it('follows the port forward to the new port', () => {
    const l = lookupFirewall(m, 'root', flow('198.51.100.200', '192.0.2.115'));
    expect(l.verdict).toBe('accept');
    expect(l.nat?.destination).toMatchObject({ destination: '10.28.30.10', port: 8443 });
  });

  it('applies the outbound NAT: automatic, manual, 1:1', () => {
    const office = lookupFirewall(m, 'root', flow('10.28.10.20', '198.51.100.80'));
    expect(office.nat?.source?.address).toBe('192.0.2.114');
    const guests = lookupFirewall(m, 'root', flow('10.28.20.30', '198.51.100.80'));
    expect(guests.nat?.source?.address).toBe('192.0.2.115');
    const ftp = lookupFirewall(m, 'root', flow('10.28.30.20', '198.51.100.80'));
    expect(ftp.nat?.source?.address).toBe('192.0.2.116');
  });

  it('lets out what came in: there are no rules on the way out', () => {
    const l = lookupFirewall(m, 'root', flow('10.10.10.5', '10.28.10.20', 445));
    expect(l.verdict).toBe('accept');
    expect(l.ingress.interfaces).toEqual(['VPN-SEDE']);
  });

  it('stops at the first quick rule, floating ones first', () => {
    const l = lookupFirewall(m, 'root', flow('10.28.20.30', '198.51.100.80', 25));
    expect(l.verdict).toBe('deny');
    expect(l.decision).toMatchObject({ kind: 'policy', policy: { ruleset: 'Floating' } });
  });
});

describe('pfSense cleanup', () => {
  it('finds the shadowed, disabled, duplicate and unused objects of the sample', () => {
    const lines = splitLines(PFSENSE);
    const r = cleanupReport(model(PFSENSE), lines);
    const codes = r.findings.map((f) => `${f.code} ${f.subject.name}`);
    expect(codes).toContain('policy-shadowed Uffici verso il web');
    expect(codes).toContain('policy-disabled FTP da Internet');
    expect(codes).toContain('object-duplicate SRV_WEB01_BR8');
    expect(codes).toContain('object-unused PORTE_ALTE_BR8');
  });
});

describe('OPNsense model', () => {
  const m = model(OPNSENSE);
  const ctx = m.contexts[0]!;

  it('reads the aliases, gateways and routes of the MVC sections', () => {
    expect(ctx.addresses.find((a) => a.name === 'SRV_WEB01_BR9')?.subnet).toEqual({
      ip: '10.29.30.10',
      prefix: 32,
    });
    expect(ctx.addresses.find((a) => a.name === 'BLOCCATI_GEO')?.type).toBe('dynamic');
    expect(ctx.routing.statics.map((r) => [r.dst, r.gateway])).toEqual([
      [{ ip: '0.0.0.0', prefix: 0 }, '192.0.2.129'],
      [{ ip: '10.29.40.0', prefix: 24 }, '10.29.10.254'],
    ]);
  });

  it('reads the swanctl connection, named in the shows by its uuid', () => {
    expect(ctx.ipsec[0]).toMatchObject({
      name: 'VPN-SEDE',
      stateName: '3f6a1c20-0000-4000-8000-000000000901',
      remoteGw: '203.0.113.2',
      interface: 'igc0',
      proposals: ['aes256-sha256'],
      dhgrp: [14],
      keylife: 28800,
    });
  });

  it('makes a zone of the interface group, and puts the automation rules first', () => {
    expect(ctx.zones.find((z) => z.name === 'INTERNE')?.interfaces).toEqual(['igc1', 'igc2']);
    expect(ctx.policies.find((p) => p.ruleset === 'Automation')?.name).toBe('Blocco paesi');
    expect(ctx.policies.at(-1)).toMatchObject({
      ruleset: 'Floating',
      name: 'DNS esterno degli ospiti',
    });
  });

  it('evaluates the non-quick floating rule after the interface rules', () => {
    const dns = { source: '10.29.20.30', destination: '198.51.100.53', protocol: 17, port: 53 };
    expect(lookupFirewall(m, 'root', dns).decision).toMatchObject({
      kind: 'policy',
      policy: { name: 'DNS esterno degli ospiti' },
    });
  });

  it('is unsure about traffic from a geoip alias', () => {
    const l = lookupFirewall(m, 'root', flow('198.51.100.200', '192.0.2.130'));
    expect(l.verdict).toBe('accept');
    expect(l.uncertain.map((p) => p.name)).toEqual(['Blocco paesi']);
  });
});

describe('pfSense details', () => {
  it('binds a VTI tunnel to its interface', () => {
    const m = pfsense(`<ipsec>
      <phase1><ikeid>2</ikeid><iketype>ikev2</iketype><interface>wan</interface>
        <remote-gateway>203.0.113.9</remote-gateway><descr>VTI-DC</descr>
        <encryption><item><encryption-algorithm><name>aes</name><keylen>256</keylen></encryption-algorithm>
        <hash-algorithm>sha256</hash-algorithm><dhgroup>14</dhgroup></item></encryption></phase1>
      <phase2><ikeid>2</ikeid><mode>vti</mode>
        <localid><type>network</type><address>10.255.0.1</address><netbits>30</netbits></localid>
        <remoteid><type>address</type><address>10.255.0.2</address></remoteid></phase2>
    </ipsec>`);
    const t = m.contexts[0]!.ipsec[0]!;
    expect(t.bindInterface).toBe('ipsec2000');
    expect(t.zone).toBeUndefined();
    expect(m.interfaces.find((i) => i.name === 'ipsec2000')?.kind).toBe('tunnel');
  });

  it('makes no automatic outbound NAT in advanced mode', () => {
    const m = pfsense('', '<nat><outbound><mode>advanced</mode></outbound></nat>');
    expect(m.contexts[0]!.natRules ?? []).toEqual([]);
  });

  it('applies an outbound NAT rule to everything but the negated source', () => {
    const m = pfsense(
      `<filter><rule><type>pass</type><interface>lan</interface><source><network>lan</network></source><destination><any/></destination></rule></filter>`,
      `<nat><outbound><mode>advanced</mode>
        <rule><interface>wan</interface><source><network>10.1.1.0/24</network></source>
          <destination><address>10.0.0.0/8</address><not/></destination><target/></rule>
      </outbound></nat>`,
    );
    const out = lookupFirewall(m, 'root', flow('10.1.1.5', '198.51.100.80'));
    expect(out.nat?.source?.address).toBe('192.0.2.10');
    expect(m.contexts[0]!.natRules?.[0]?.text).toContain('!10.0.0.0/8');
  });
});

describe('pfSense comparison', () => {
  it('sees a changed alias and a removed rule', () => {
    const changed = PFSENSE.replace(
      '<address>10.28.30.10</address>',
      '<address>10.28.30.11</address>',
    );
    const dns = changed.indexOf('DNS degli uffici');
    const start = changed.lastIndexOf('<rule>', dns);
    const end = changed.indexOf('</rule>', dns) + '</rule>'.length;
    const after = changed.slice(0, start) + changed.slice(end);
    const r = compareModels(model(PFSENSE), model(after));
    const keys = r.changes.map((c) => `${c.kind} ${c.section} ${c.key}`);
    expect(keys).toContain('changed address SRV_WEB01_BR8');
    expect(keys).toEqual([
      'removed policy LAN: pass in quick on LAN proto udp from LAN net to any port 53',
      'changed address SRV_WEB01_BR8',
    ]);
  });
});

describe('pfSense and OPNsense shows', () => {
  it('reads the shell of pfSense, with the tunnel named as in strongSwan', () => {
    const s = readShowFile(
      splitLines(readFileSync(join(SAMPLES, 'show/fw-br8_sessione.txt'), 'utf8')),
    );
    expect(s.hostname).toBe('fw-br8');
    expect(s.state.version).toBe('2.7.2');
    expect(s.state.ports.find((p) => p.name === 'igb3')).toMatchObject({ status: 'down' });
    expect(s.state.ports.find((p) => p.name === 'igb5')).toMatchObject({ status: 'disabled' });
    expect(s.state.ports.some((p) => p.name === 'lo0' || p.name === 'enc0')).toBe(false);
    expect(s.state.routes.find((r) => r.prefix === '0.0.0.0/0')).toMatchObject({
      code: 'S',
      gateway: '192.0.2.113',
      interface: 'igb0',
    });
    expect(s.state.arp.find((a) => a.ip === '10.28.10.20')).toMatchObject({
      mac: '00:00:5e:00:53:20',
      interface: 'igb1',
    });
    const m = model(PFSENSE);
    const live = tunnelLive(m.contexts[0]!.ipsec[0]!, s.state);
    expect(live).toMatchObject({ up: 1, down: 0 });
    expect(live.instances[0]).toMatchObject({ remote: '203.0.113.2', rxPackets: 5527 });
  });

  it('reads the shell of OPNsense, with the tunnel named by its uuid', () => {
    const lines = splitLines(readFileSync(join(SAMPLES, 'show/fw-br9_sessione.txt'), 'utf8'));
    const d = detect(lines);
    expect(d.vendor?.value).toBe('deciso');
    expect(d.os?.value).toBe('opnsense');
    const s = readShowFile(lines);
    expect(s.state.version).toBe('25.1.5_5');
    expect(s.outputs.every((o) => o.read)).toBe(true);
    const live = tunnelLive(model(OPNSENSE).contexts[0]!.ipsec[0]!, s.state);
    expect(live.up).toBe(1);
  });
});

describe('pfSense gateway groups (#71)', () => {
  const twoWans = () =>
    model(`<?xml version="1.0"?>
<pfsense>
  <version>23.3</version>
  <system><hostname>fw-test</hostname><domain>example.org</domain></system>
  <interfaces>
    <wan><enable/><if>igb0</if><ipaddr>192.0.2.10</ipaddr><subnet>29</subnet><gateway>GW1</gateway></wan>
    <lan><enable/><if>igb1</if><ipaddr>10.1.1.1</ipaddr><subnet>24</subnet></lan>
    <opt1><enable/><if>igb2</if><descr>WAN2</descr><ipaddr>198.51.100.10</ipaddr><subnet>29</subnet><gateway>GW2</gateway></opt1>
  </interfaces>
  <gateways>
    <gateway_item><interface>wan</interface><gateway>192.0.2.9</gateway><name>GW1</name><defaultgw4/></gateway_item>
    <gateway_item><interface>opt1</interface><gateway>198.51.100.9</gateway><name>GW2</name></gateway_item>
    <gateway_group><name>RISERVA</name><item>GW2|1|address</item><item>GW1|2|address</item><trigger>down</trigger></gateway_group>
  </gateways>
  <nat><outbound><mode>automatic</mode></outbound></nat>
  <filter>
    <rule><type>pass</type><interface>lan</interface><gateway>RISERVA</gateway><descr>Ospiti sulla seconda linea</descr>
      <source><address>10.1.1.128/25</address></source><destination><any/></destination></rule>
    <rule><type>pass</type><interface>lan</interface><source><network>lan</network></source><destination><any/></destination></rule>
  </filter>
</pfsense>`);

  it('reads the group of a rule as a policy route through its tiers', () => {
    const pr = twoWans().contexts[0]!.routing.policyRoutes;
    expect(pr).toHaveLength(1);
    expect(pr[0]!.gateway).toBe('198.51.100.9');
    expect(pr[0]!.group?.name).toBe('RISERVA');
    expect(pr[0]!.group?.members.map((m) => [m.gateway, m.tier])).toEqual([
      ['198.51.100.9', 1],
      ['192.0.2.9', 2],
    ]);
  });

  it('turns the group into SD-WAN on the FortiGate, with a rule in the order of the tiers', () => {
    const m = twoWans();
    const r = convertToFortigate(m, {
      ...emptyPlan(),
      target: { model: 'FG-100F', version: '7.4' },
    });
    expect(r.config).toMatch(/config system sdwan\n\s+set status enable/);
    // Tier 1 first: the second line (member 1), then the first.
    expect(r.config).toMatch(/edit 1\n\s+set interface "wan2"/);
    expect(r.config).toMatch(/set name "RISERVA"[\s\S]*?set priority-members 1 2/);
    const rule = r.items.find((i) => i.reasons.some((x) => x.code === 'sdwan-rule'))!;
    expect(rule.reasons.find((x) => x.code === 'sdwan-rule')!.names).toEqual(['RISERVA']);
    // The default route goes through the SD-WAN zone, and the policies to it.
    expect(r.config).toMatch(/set sdwan-zone "virtual-wan-link"/);
    const v = verifyConversion(m, r);
    expect(v.reread).toMatchObject({ unknownLines: [], missing: [] });
    expect(v.summary.different).toBe(0);
  });
});
