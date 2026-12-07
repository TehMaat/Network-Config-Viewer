import { describe, expect, it } from 'vitest';
import {
  buildAsaModel,
  cleanupReport,
  compareModels,
  lookupFirewall,
  parseSyntax,
  splitLines,
  type DeviceModel,
  type Flow,
} from '../src';

function asa(body: string): DeviceModel {
  const text = `: Saved\n:\nASA Version 9.16(4)\n!\nhostname FW-TEST\n${body}`;
  const lines = splitLines(text);
  return buildAsaModel({
    lines,
    tree: parseSyntax(lines, 'indent', { dialect: 'cisco' }),
    os: 'asa',
    version: '9.16(4)',
  });
}

const flow = (source: string, destination: string, port = 443, protocol = 6): Flow => ({
  source,
  destination,
  protocol,
  port,
});

// Three interfaces: inside 100, outside 0, and two at 50 to try same-security-traffic.
const INTERFACES = `interface GigabitEthernet1/1
 nameif outside
 security-level 0
 ip address 192.0.2.10 255.255.255.248
!
interface GigabitEthernet1/2
 nameif inside
 security-level 100
 ip address 10.1.1.1 255.255.255.0
!
interface GigabitEthernet1/3
 nameif dmz
 security-level 50
 ip address 10.1.2.1 255.255.255.0
!
interface GigabitEthernet1/4
 nameif lab
 security-level 50
 ip address 10.1.3.1 255.255.255.0
!
route outside 0.0.0.0 0.0.0.0 192.0.2.9 1
`;

describe('ASA reader', () => {
  it('reads nameif and security levels as zones of one interface', () => {
    const m = asa(INTERFACES);
    expect(m.os).toBe('asa');
    const inside = m.interfaces.find((i) => i.name === 'GigabitEthernet1/2');
    expect(inside).toMatchObject({ nameif: 'inside', securityLevel: 100 });
    const ctx = m.contexts[0]!;
    expect(ctx.implicit).toBe('security-level');
    expect(ctx.zones.find((z) => z.name === 'dmz')?.interfaces).toEqual(['GigabitEthernet1/3']);
  });

  it('lets the security levels decide without access lists', () => {
    const m = asa(INTERFACES);
    const out = lookupFirewall(m, m.contexts[0]!.name, flow('10.1.1.20', '198.51.100.7'));
    expect(out.decision).toMatchObject({ kind: 'security-level', from: 100, to: 0, pass: true });
    expect(out.verdict).toBe('accept');
    const back = lookupFirewall(m, m.contexts[0]!.name, flow('198.51.100.7', '10.1.1.20'));
    expect(back.decision).toMatchObject({ kind: 'security-level', pass: false });
    expect(back.verdict).toBe('deny');
  });

  it('blocks equal levels unless same-security-traffic permits them', () => {
    const without = asa(INTERFACES);
    const ctx = without.contexts[0]!.name;
    expect(lookupFirewall(without, ctx, flow('10.1.2.5', '10.1.3.5')).verdict).toBe('deny');
    const withIt = asa(`${INTERFACES}same-security-traffic permit inter-interface\n`);
    const r = lookupFirewall(withIt, ctx, flow('10.1.2.5', '10.1.3.5'));
    expect(r.decision).toMatchObject({ kind: 'security-level', from: 50, to: 50, pass: true });
  });

  it('with an access list on the ingress the levels no longer count', () => {
    const m = asa(
      `${INTERFACES}access-list INSIDE_IN extended permit tcp 10.1.1.0 255.255.255.0 any eq 443\naccess-group INSIDE_IN in interface inside\n`,
    );
    const ctx = m.contexts[0]!.name;
    const ok = lookupFirewall(m, ctx, flow('10.1.1.20', '198.51.100.7', 443));
    expect(ok.decision.kind).toBe('policy');
    expect(ok.verdict).toBe('accept');
    // Port 80 is not in the access list: the implicit deny, even if 100 → 0 would pass.
    const no = lookupFirewall(m, ctx, flow('10.1.1.20', '198.51.100.7', 80));
    expect(no.decision.kind).toBe('implicit-deny');
    // The dmz has no access list: the levels still decide there.
    const dmz = lookupFirewall(m, ctx, flow('10.1.2.5', '198.51.100.7', 80));
    expect(dmz.decision.kind).toBe('security-level');
  });

  it('a global access list applies to every interface after the inbound ones', () => {
    const m = asa(
      `${INTERFACES}access-list GLOBAL extended deny ip any host 198.51.100.66\naccess-group GLOBAL global\n`,
    );
    const ctx = m.contexts[0]!.name;
    const r = lookupFirewall(m, ctx, flow('10.1.2.5', '198.51.100.66'));
    expect(r.decision.kind).toBe('policy');
    expect(r.verdict).toBe('deny');
    // Not matched by the global list: implicit deny, the levels no longer decide.
    expect(lookupFirewall(m, ctx, flow('10.1.2.5', '198.51.100.7')).decision.kind).toBe(
      'implicit-deny',
    );
  });

  it('an outbound access list blocks what the inbound side lets through', () => {
    const m = asa(
      `${INTERFACES}access-list OUTSIDE_OUT extended deny tcp any any eq 25\naccess-list OUTSIDE_OUT extended permit ip any any\naccess-group OUTSIDE_OUT out interface outside\n`,
    );
    const ctx = m.contexts[0]!.name;
    const mail = lookupFirewall(m, ctx, flow('10.1.1.20', '198.51.100.7', 25));
    expect(mail.verdict).toBe('deny');
    expect(mail.decision.kind === 'policy' && mail.decision.policy.stage).toBe('out');
    expect(lookupFirewall(m, ctx, flow('10.1.1.20', '198.51.100.7', 443)).verdict).toBe('accept');
  });

  it('follows object NAT: un-NAT of a static host and PAT on the interface', () => {
    const m = asa(`${INTERFACES}object network WEB
 host 10.1.2.10
 nat (dmz,outside) static 192.0.2.11
object network LAN
 subnet 10.1.1.0 255.255.255.0
 nat (inside,outside) dynamic interface
access-list OUTSIDE_IN extended permit tcp any object WEB eq 443
access-group OUTSIDE_IN in interface outside
`);
    const ctx = m.contexts[0]!.name;
    expect(m.contexts[0]!.natRules?.map((r) => [r.section, r.type, r.object])).toEqual([
      ['auto', 'static', 'WEB'],
      ['auto', 'dynamic', 'LAN'],
    ]);
    const web = lookupFirewall(m, ctx, flow('198.51.100.7', '192.0.2.11', 443));
    expect(web.nat?.destination?.destination).toBe('10.1.2.10');
    expect(web.verdict).toBe('accept');
    const out = lookupFirewall(m, ctx, flow('10.1.1.20', '198.51.100.7', 443));
    expect(out.nat?.source?.address).toBe('192.0.2.10');
  });

  it('identity twice NAT keeps the addresses and comes before object NAT', () => {
    const m = asa(`${INTERFACES}object network LAN
 subnet 10.1.1.0 255.255.255.0
 nat (inside,outside) dynamic interface
object network REMOTE
 subnet 10.9.0.0 255.255.0.0
nat (inside,outside) source static LAN LAN destination static REMOTE REMOTE no-proxy-arp route-lookup
route outside 10.9.0.0 255.255.0.0 192.0.2.9 1
`);
    const ctx = m.contexts[0]!.name;
    const rules = m.contexts[0]!.natRules!;
    expect(rules[0]).toMatchObject({ section: 'manual', identity: true });
    const r = lookupFirewall(m, ctx, flow('10.1.1.20', '10.9.1.1', 445));
    expect(r.nat?.source).toMatchObject({ identity: true });
  });

  it('turns a VTI into an IPsec tunnel', () => {
    const m = asa(`${INTERFACES}crypto ipsec ikev2 ipsec-proposal AES256
 protocol esp encryption aes-256
 protocol esp integrity sha-256
crypto ipsec profile VTI-PROF
 set ikev2 ipsec-proposal AES256
 set pfs group14
interface Tunnel1
 nameif vti-hq
 ip address 169.254.10.2 255.255.255.252
 tunnel source interface outside
 tunnel destination 203.0.113.2
 tunnel mode ipsec ipv4
 tunnel protection ipsec profile VTI-PROF
tunnel-group 203.0.113.2 type ipsec-l2l
tunnel-group 203.0.113.2 ipsec-attributes
 ikev2 remote-authentication pre-shared-key 0 esempio-solo-test
 ikev2 local-authentication pre-shared-key 0 esempio-solo-test
`);
    const tunnel = m.contexts[0]!.ipsec.find((t) => t.name === 'Tunnel1');
    expect(tunnel).toBeDefined();
    expect(tunnel).toMatchObject({ remoteGw: '203.0.113.2', interface: 'GigabitEthernet1/1' });
  });

  it('finds shadowed lines and unused objects, as on a FortiGate', () => {
    const m = asa(`${INTERFACES}object network OLD
 host 10.1.1.99
access-list INSIDE_IN extended permit ip 10.1.1.0 255.255.255.0 any
access-list INSIDE_IN extended permit tcp host 10.1.1.20 any eq 443
access-group INSIDE_IN in interface inside
`);
    const report = cleanupReport(m);
    const shadowed = report.findings.find((f) => f.code === 'policy-shadowed');
    expect(shadowed?.subject.id).toBe('2');
    expect(shadowed?.related.map((r) => r.id)).toEqual(['1']);
    expect(
      report.findings.some((f) => f.code === 'object-unused' && f.subject.name === 'OLD'),
    ).toBe(true);
  });

  it('compares two versions line by line: a line added before another is not a change of all', () => {
    const rules = (extra: string) => `${INTERFACES}object network LAN
 subnet 10.1.1.0 255.255.255.0
 nat (inside,outside) dynamic interface
access-list INSIDE_IN extended permit tcp object LAN any eq 443
${extra}access-list INSIDE_IN extended permit udp object LAN any eq 53
access-group INSIDE_IN in interface inside
`;
    const a = asa(rules(''));
    const b = asa(rules('access-list INSIDE_IN extended permit tcp object LAN any eq 80\n'));
    const changes = compareModels(a, b).changes;
    const policies = changes.filter((c) => c.section === 'policy');
    expect(policies.map((c) => c.kind)).toEqual(['added']);
    expect(policies[0]!.key).toContain('permit tcp object LAN any eq 80');
    // The NAT rules pair by their line: the same line, no change.
    expect(changes.filter((c) => c.section === 'nat')).toEqual([]);
    const c = asa(rules('').replace('dynamic interface', 'dynamic 192.0.2.12'));
    const nat = compareModels(a, c).changes.filter((x) => x.section === 'nat');
    expect(nat.map((x) => x.kind).sort()).toEqual(['added', 'removed']);
  });
});
