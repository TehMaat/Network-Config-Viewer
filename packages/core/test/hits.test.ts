// Hit counters of the rules (#44). The outputs below have the shape of real ones (FortiOS
// 7.4, Cisco IOS-XE 16.12), with invented values.
import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildCiscoModel,
  buildFortiosModel,
  buildModel,
  cleanupReport,
  commandId,
  daysBetween,
  hitsCommands,
  hitsSummary,
  aclHitsOf,
  modelHints,
  parseSyntax,
  policyHitsOf,
  readShowFile,
  splitLines,
  uptimeDays,
  withHits,
  type CleanupReport,
} from '../src';
import { readSampleText } from './helpers';

const IPROPE = `fgt-hq # get system status
Version: FortiGate-80E v7.4.9,build2829,250924 (GA.M)
Serial-Number: FGT80ETK00000000
Hostname: fgt-hq
Current HA mode: standalone
System time: Fri Dec 18 10:45:00 2026

fgt-hq # diagnose firewall iprope show 100004 3 7 9 11
idx:3
pkts:52310 (210 480 455 470 502 488 461 437)
bytes:4182300 (16800 38400 36400 37600 40160 39040 36880 34960)
asic_pkts:1250400 (5020 11500 10900 11300 12000 11700 11100 10500)
asic_bytes:980200300 (3935000 9014000 8544000 8857000 9406000 9171000 8701000 8231000)
nturbo_pkts:0 (0 0 0 0 0 0 0 0)
nturbo_bytes:0 (0 0 0 0 0 0 0 0)
flag:0x0
hit count:20150 (85 190 182 188 201 195 184 175)
    first hit:2000-01-01 08:15:40 last hit:2026-12-18 10:42:11
established session count:12
    first est:2000-01-01 08:15:41 last est:2026-12-18 10:42:11
idx:7
pkts:0 (0 0 0 0 0 0 0 0)
bytes:0 (0 0 0 0 0 0 0 0)
asic_pkts:0 (0 0 0 0 0 0 0 0)
asic_bytes:0 (0 0 0 0 0 0 0 0)
nturbo_pkts:0 (0 0 0 0 0 0 0 0)
nturbo_bytes:0 (0 0 0 0 0 0 0 0)
flag:0x0
idx:9
pkts:310 (0 0 0 0 0 0 0 0)
bytes:24800 (0 0 0 0 0 0 0 0)
asic_pkts:0 (0 0 0 0 0 0 0 0)
asic_bytes:0 (0 0 0 0 0 0 0 0)
nturbo_pkts:0 (0 0 0 0 0 0 0 0)
nturbo_bytes:0 (0 0 0 0 0 0 0 0)
flag:0x0
hit count:310 (0 0 0 0 0 0 0 0)
    first hit:2026-02-10 09:00:00 last hit:2026-06-01 17:30:00
idx:11
pkts:4100 (12 30 28 25 27 26 24 23)
bytes:328000 (960 2400 2240 2000 2160 2080 1920 1840)
asic_pkts:0 (0 0 0 0 0 0 0 0)
asic_bytes:0 (0 0 0 0 0 0 0 0)
nturbo_pkts:0 (0 0 0 0 0 0 0 0)
nturbo_bytes:0 (0 0 0 0 0 0 0 0)
flag:0x0
hit count:4100 (12 30 28 25 27 26 24 23)
    first hit:2026-01-05 11:00:00 last hit:2026-12-18 10:44:58
`;

const ACLS = `sw-hq-core#show ip access-lists
Extended IP access list ACL-USERS
    10 permit icmp host 192.0.2.10 any
    20 permit ip 198.51.100.0 0.0.0.255 192.0.2.0 0.0.0.255 (4 matches)
    30 deny ip host 192.0.2.10 192.0.2.0 0.0.0.255 log
    40 permit ip any any (1250400 matches)
Standard IP access list 10
    10 permit 192.0.2.5 (1 match)
Extended IP access list ACL-UNUSED
    10 permit ip any host 192.0.2.20
Extended IP access list ACL-QUIET
    10 permit ip any host 192.0.2.30
    20 deny ip any any
Extended IP access list implicit_deny
    10 deny ip any any
Extended IP access list meraki-fqdn-dns
IPv6 access list V6
    permit ipv6 any any (3 matches) sequence 10
sw-hq-core#show version
Cisco IOS XE Software, Version 16.12.05b
sw-hq-core uptime is 34 weeks, 6 days, 54 minutes
`;

function fortios(text: string) {
  const lines = splitLines(text);
  const model = buildFortiosModel({
    lines,
    tree: parseSyntax(lines, 'fortios'),
    os: 'fortios',
    version: '7.4.9',
  });
  return { model, lines };
}

function cisco(text: string) {
  const lines = splitLines(text);
  const tree = parseSyntax(lines, 'indent', { dialect: 'cisco' });
  return { model: buildCiscoModel({ lines, tree, os: 'ios-xe' }), lines };
}

const policy = (id: number, fields: Record<string, string>) =>
  `    edit ${id}\n${Object.entries({
    srcintf: '"lan"',
    dstintf: '"wan1"',
    srcaddr: '"all"',
    dstaddr: '"all"',
    action: 'accept',
    schedule: '"always"',
    service: '"ALL"',
    logtraffic: 'all',
    ...fields,
  })
    .map(([k, v]) => `        set ${k} ${v}`)
    .join('\n')}\n    next`;

const FGT = `config system interface
    edit "lan"
        set ip 192.0.2.1 255.255.255.0
    next
    edit "wan1"
        set ip 203.0.113.2 255.255.255.0
    next
end
config firewall policy
${policy(3, { name: '"to-internet"' })}
${policy(7, { name: '"after-all"' })}
${policy(9, { name: '"old-rule"' })}
${policy(11, { name: '"after-all-2"' })}
${policy(12, { name: '"not-counted"' })}
end
`;

const codes = (r: CleanupReport | null) =>
  (r?.findings ?? [])
    .filter((f) => f.hits)
    .map((f) => `${f.severity} ${f.code} ${f.subject.id ?? f.subject.name}`);

describe('hit counters: FortiOS', () => {
  it('recognises the command with its group and IDs', () => {
    expect(commandId('diagnose firewall iprope show 100004 1 19 27')).toBe(
      'diagnose firewall iprope show',
    );
    expect(commandId('diag fire iprope show 100004 1')).toBe('diagnose firewall iprope show');
    expect(commandId('diagnose firewall iprope list 100004')).toBeUndefined();
  });

  it('reads every policy of the output, with zero for the ones without "hit count"', () => {
    const { state } = readShowFile(splitLines(IPROPE));
    expect(state.time).toBe('2026-12-18 10:45:00');
    expect(state.policyHits.map((h) => [h.policy, h.hits])).toEqual([
      [3, 20150],
      [7, 0],
      [9, 310],
      [11, 4100],
    ]);
    const first = state.policyHits[0]!;
    // Packets and bytes count what the network processor offloaded too.
    expect(first.packets).toBe(52310 + 1250400);
    expect(first.bytes).toBe(4182300 + 980200300);
    expect(first.daily).toEqual([85, 190, 182, 188, 201, 195, 184, 175]);
    // A date from before the clock was set is not a date.
    expect(first.firstHit).toBeUndefined();
    expect(first.clockUnset).toBe(true);
    expect(first.lastHit).toBe('2026-12-18 10:42:11');
    expect(first.src).toEqual([[9, 20]]);
    expect(state.policyHits[1]).toMatchObject({ hits: 0, packets: 0, bytes: 0 });
    expect(state.policyHits[1]!.lastHit).toBeUndefined();
  });

  it('reads only the group of the forward policies, and the VDOM of the prompt', () => {
    const local = readShowFile(
      splitLines('fgt-hq # diagnose firewall iprope show 100001 3\nidx:3 \nhit count:5 (0)\n'),
    );
    expect(local.state.policyHits).toEqual([]);
    const vdom = readShowFile(
      splitLines('fgt-hq (DMZ) # diagnose firewall iprope show 100004 3\nidx:3 \nflag:0x0\n'),
    );
    expect(vdom.state.policyHits[0]!.context).toBe('DMZ');
  });

  it('marks the policies without traffic and the shadowed ones that see some', () => {
    const { model, lines } = fortios(FGT);
    const { state } = readShowFile(splitLines(IPROPE));
    const report = withHits(cleanupReport(model, lines), model, state);
    // 7 and 11 come after "accept all": shadowed. 7 has no hit, 11 does: something does not
    // add up. 9 had its last hit more than 90 days ago. 12 has no counter: nothing is said.
    expect(codes(report)).toEqual([
      'warning policy-shadowed-traffic 11',
      'info policy-no-traffic 7',
      'info policy-no-traffic 9',
    ]);
    const nine = report!.findings.find(
      (f) => f.code === 'policy-no-traffic' && f.subject.id === '9',
    );
    expect(nine!.hits).toMatchObject({ count: 310, lastHit: '2026-06-01 17:30:00', idle: 199 });
    // The counters run since the oldest real first hit.
    expect(nine!.hits!.period).toBe(daysBetween('2026-01-05 11:00:00', '2026-12-18 10:45:00'));
    expect(nine!.hits!.weak).toBeUndefined();
    expect(policyHitsOf(state, model, model.contexts[0]!.name).size).toBe(4);
  });

  it('says that counters of a few days are weak', () => {
    const { model, lines } = fortios(FGT);
    const recent = IPROPE.replace('2026-02-10 09:00:00', '2026-12-01 09:00:00').replace(
      '2026-01-05 11:00:00',
      '2026-12-02 11:00:00',
    );
    const { state } = readShowFile(splitLines(recent));
    const report = withHits(cleanupReport(model, lines), model, state);
    const seven = report!.findings.find(
      (f) => f.code === 'policy-no-traffic' && f.subject.id === '7',
    );
    expect(seven!.hits).toMatchObject({ count: 0, period: 17, weak: true });
    expect(hitsSummary(model, state)).toMatchObject({
      rules: 4,
      now: '2026-12-18 10:45:00',
      since: '2026-12-01 09:00:00',
      days: 17,
      clockUnset: true,
    });
  });

  it('leaves the report as it is without counters', () => {
    const { model, lines } = fortios(FGT);
    const report = cleanupReport(model, lines);
    expect(withHits(report, model, null)).toBe(report);
    expect(hitsSummary(model, null)).toBeNull();
  });

  it('writes the commands that read the counters of all the policies', () => {
    const { model } = fortios(FGT);
    expect(hitsCommands(model)).toBe(
      'get system status\ndiagnose firewall iprope show 100004 3 7 9 11 12',
    );
    const many = fortios(
      `config vdom\nedit root\nnext\nedit DMZ\nnext\nend\nconfig vdom\nedit root\nconfig firewall policy\n${Array.from(
        { length: 60 },
        (_, i) => policy(i + 1, {}),
      ).join(
        '\n',
      )}\nend\nend\nconfig vdom\nedit DMZ\nconfig firewall policy\n${policy(5, {})}\nend\nend\n`,
    );
    const text = hitsCommands(many.model).split('\n');
    expect(text.slice(0, 5)).toEqual([
      'config global',
      'get system status',
      'end',
      'config vdom',
      'edit root',
    ]);
    // At most 50 IDs on a line.
    expect(text[5]!.split(' ').length).toBe(5 + 50);
    expect(text.slice(-4)).toEqual([
      'config vdom',
      'edit DMZ',
      'diagnose firewall iprope show 100004 5',
      'end',
    ]);
  });
});

describe('hit counters: Cisco IOS', () => {
  it('gives the commands only where the app reads their output (#87)', () => {
    const commands = (rel: string) => {
      const text = readSampleText(rel);
      const analysis = analyzeText(text);
      const model = buildModel(splitLines(text), analysis.tree, modelHints(analysis.detection))!;
      expect(model.contexts.some((c) => c.acls.length > 0)).toBe(true);
      return hitsCommands(model);
    };
    expect(commands('cisco-ios/sw-hq-core-c9300-iosxe-17.12-stack.txt')).toBe(
      'show version\nshow ip access-lists',
    );
    expect(commands('hpe-comware/sw-br5-core-5130-comware-7.1-irf.txt')).toBe('');
    expect(commands('aruba-instant/iap-br5-instant-8.10.txt')).toBe('');
  });

  it('recognises the command, also with the name of a list', () => {
    expect(commandId('show ip access-lists')).toBe('show ip access-lists');
    expect(commandId('sh access-lists')).toBe('show ip access-lists');
    expect(commandId('show ip access-lists ACL-USERS')).toBe('show ip access-lists');
  });

  it('reads the entries, with zero for those without matches', () => {
    const { state } = readShowFile(splitLines(ACLS));
    expect(state.aclHits.map((h) => `${h.acl} ${h.seq} ${h.matches}`)).toEqual([
      'ACL-USERS 10 0',
      'ACL-USERS 20 4',
      'ACL-USERS 30 0',
      'ACL-USERS 40 1250400',
      '10 10 1',
      'ACL-UNUSED 10 0',
      'ACL-QUIET 10 0',
      'ACL-QUIET 20 0',
      'implicit_deny 10 0',
    ]);
    expect(state.aclHits[1]!.src).toEqual([[4, 4]]);
    expect(uptimeDays(state.uptime)).toBe(34 * 7 + 6);
    expect(uptimeDays('138 days,  5 hours,  51 minutes')).toBe(138);
    expect(uptimeDays('1 year, 2 weeks, 3 days')).toBe(365 + 14 + 3);
    expect(uptimeDays('')).toBeUndefined();
  });

  it('marks the entries without traffic of the applied lists only', () => {
    const { model, lines } = cisco(`hostname sw-hq-core
interface Vlan10
 ip address 192.0.2.1 255.255.255.0
 ip access-group ACL-USERS in
!
interface Vlan20
 ip address 198.51.100.1 255.255.255.0
 ip access-group ACL-QUIET in
!
ip access-list extended ACL-USERS
 10 permit icmp host 192.0.2.10 any
 20 permit ip 198.51.100.0 0.0.0.255 192.0.2.0 0.0.0.255
 30 deny ip host 192.0.2.10 192.0.2.0 0.0.0.255 log
 40 permit ip any any
 50 permit tcp any any eq 22
ip access-list extended ACL-UNUSED
 permit ip any host 192.0.2.20
ip access-list extended ACL-QUIET
 permit ip any host 192.0.2.30
 deny ip any any
`);
    const { state } = readShowFile(splitLines(ACLS));
    const report = withHits(cleanupReport(model, lines), model, state);
    // 50 comes after "permit ip any any": shadowed, without a counter in the show (an entry
    // added after the show). ACL-QUIET: no entry moved, the counters may not work there.
    expect(codes(report)).toEqual([
      'info acl-entry-no-traffic 10',
      'info acl-entry-no-traffic 30',
      'info acl-no-counters ACL-QUIET',
    ]);
    // Entries written without a number have 10, 20... as on the device.
    const quiet = model.contexts[0]!.acls.find((a) => a.name === 'ACL-QUIET')!;
    expect([...aclHitsOf(state, quiet).values()].map((h) => h.seq)).toEqual([10, 20]);
  });

  it('warns when a shadowed entry has matches', () => {
    // 20 comes after "permit ip any any" and still counts: the configuration is not the one
    // in use, or the flows take a way the lookup does not follow.
    const { model, lines } = cisco(`hostname sw-hq-core
interface Vlan10
 ip access-group ACL-USERS in
!
ip access-list extended ACL-USERS
 10 permit ip any any
 20 permit ip 198.51.100.0 0.0.0.255 192.0.2.0 0.0.0.255
 30 deny ip host 192.0.2.10 192.0.2.0 0.0.0.255 log
 40 permit ip any any
`);
    const { state } = readShowFile(splitLines(ACLS));
    const report = withHits(cleanupReport(model, lines), model, state);
    expect(codes(report)).toContain('warning acl-entry-shadowed-traffic 20');
  });
});
