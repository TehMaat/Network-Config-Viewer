import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeLines,
  buildEdgeosModel,
  buildModel,
  cleanupReport,
  compareModels,
  detect,
  edgeosStatements,
  lookupFirewall,
  modelHints,
  parseSyntax,
  readShowFile,
  splitLines,
  type DeviceModel,
  type Flow,
} from '../src';

// Ubiquiti EdgeRouter (#63): the configuration of branch 10 as "show configuration commands",
// an older version of it as the config.boot of a backup, and a session log.

const SAMPLES = join(__dirname, '../../../samples');
const TEXT = readFileSync(join(SAMPLES, 'ubiquiti/er-br10-er4-edgeos-2.0.txt'), 'utf8');
const BOOT = readFileSync(join(SAMPLES, 'versioni/er-br10-er4-edgeos-2.0_2025-09-15.boot'), 'utf8');
const SHOWS = join(SAMPLES, 'show/er-br10_sessione.txt');

function model(text = TEXT): DeviceModel {
  const lines = splitLines(text);
  const analysis = analyzeLines(lines);
  return buildModel(lines, analysis.tree, modelHints(analysis.detection))!;
}

/** A small configuration, as the lines of "show configuration commands". */
function edgeos(body: string): DeviceModel {
  const lines = splitLines(`set system host-name ER-TEST\n${body}`);
  return buildEdgeosModel({ lines, tree: parseSyntax(lines, 'set'), os: 'edgeos' });
}

const tcp = (source: string, destination: string, port: number, extra: Partial<Flow> = {}) => ({
  source,
  destination,
  protocol: 6,
  port,
  ...extra,
});

const BASE = `set interfaces ethernet eth0 address 192.0.2.10/29
set interfaces ethernet eth1 address 10.50.10.1/24
set protocols static route 0.0.0.0/0 next-hop 192.0.2.9
`;

describe('EdgeOS detection', () => {
  it('recognises the commands, with the hostname and no version', () => {
    const d = detect(splitLines(TEXT));
    expect(d.kind.value).toBe('config');
    expect(d.vendor?.value).toBe('ubiquiti');
    expect(d.os?.value).toBe('edgeos');
    expect(d.syntax).toBe('set');
    expect(d.hostname?.value).toBe('ER-BR10');
    expect(d.version).toBeUndefined();
  });

  it('recognises config.boot, with the version of its last line', () => {
    const d = detect(splitLines(BOOT));
    expect(d.os?.value).toBe('edgeos');
    expect(d.hostname?.value).toBe('ER-BR10');
    expect(d.version?.value).toBe('2.0.9-hotfix.6');
  });

  it('does not take the commands of Junos for EdgeOS', () => {
    const d = detect(
      splitLines(
        'set version 22.4R3\nset system host-name FW-T\nset interfaces ge-0/0/0 unit 0 family inet address 192.0.2.1/29\nset security zones security-zone trust interfaces ge-0/0/1.0\n',
      ),
    );
    expect(d.os?.value).toBe('junos');
  });

  it('reads the words of config.boot with the path of their blocks', () => {
    const { statements } = edgeosStatements(
      splitLines(
        'interfaces {\n    loopback lo {\n    }\n    ethernet eth0 {\n        description "WAN 1"\n    }\n}\n',
      ),
    );
    expect(statements.map((s) => s.words.map((w) => w.word).join(' '))).toEqual([
      'interfaces loopback lo',
      'interfaces ethernet eth0 description WAN 1',
    ]);
  });
});

describe('EdgeOS model', () => {
  const m = model();
  const ctx = m.contexts[0]!;

  it('understands every line', () => {
    expect(m.coverage.unknown).toBe(0);
    expect(m.hostname).toBe('ER-BR10');
    expect(m.vendor).toBe('ubiquiti');
    expect(m.location?.text).toBe('Filiale 10, armadio di piano');
    expect(m.management).toEqual({ ip: '10.31.10.1', interface: 'switch0' });
  });

  it('reads the switch, its ports, the VLAN interface and the VTI', () => {
    const iface = (name: string) => m.interfaces.find((i) => i.name === name)!;
    expect(iface('switch0')).toMatchObject({ kind: 'hard-switch', members: ['eth2', 'eth3'] });
    expect(iface('switch0.20')).toMatchObject({ kind: 'subinterface', vlanId: 20 });
    expect(iface('vti0').kind).toBe('tunnel');
    expect(iface('eth0').ipv4).toHaveLength(2);
    expect(iface('eth0').aclIn).toBe('WAN_IN');
  });

  it('turns each ruleset into rules of its interfaces, with the default action last', () => {
    const wanIn = ctx.policies.filter((p) => p.ruleset === 'WAN_IN');
    expect(wanIn.map((p) => p.name)).toEqual(['10', '20', '30', '40', 'default-action']);
    expect(wanIn[0]).toMatchObject({ srcintf: ['eth0'], state: ['established', 'related'] });
    expect(wanIn.at(-1)).toMatchObject({ action: 'deny' });
    const local = ctx.policies.filter((p) => p.ruleset === 'WAN_LOCAL');
    expect(local.every((p) => p.stage === 'local')).toBe(true);
    expect(ctx.implicit).toBe('accept');
    expect(ctx.replyRules).toBe(true);
  });

  it('lets the port forward in with automatic rules, only for what it translates', () => {
    const rule = ctx.policies.find((p) => p.ruleset === 'port-forward')!;
    expect(rule).toMatchObject({
      section: 'automatic',
      srcintf: ['eth0', 'switch0'],
      dstaddr: ['10.31.30.10'],
      natRule: 'port-forward 1',
    });
    expect(ctx.natRules?.map((n) => n.name)).toEqual(['port-forward 1', 'rule 1', 'rule 5010']);
  });

  it('reads the tunnel bound to the VTI, with the proposals in the names of FortiOS', () => {
    expect(ctx.ipsec).toMatchObject([
      {
        name: 'VPN-SEDE',
        remoteGw: '203.0.113.2',
        interface: 'eth0',
        bindInterface: 'vti0',
        ikeVersion: 2,
        proposals: ['aes256-sha256'],
        dhgrp: [14],
        stateName: 'peer-203.0.113.2-tunnel-vti',
        phase2: [{ srcSubnet: '0.0.0.0/0', dstSubnet: '0.0.0.0/0', pfs: true }],
      },
    ]);
    expect(ctx.routing.statics.find((r) => r.dst.ip === '10.10.0.0')?.device).toBe('vti0');
  });

  it('reads the same model from config.boot', () => {
    const boot = model(BOOT);
    expect(boot.coverage.unknown).toBe(0);
    const names = (d: DeviceModel) => d.contexts[0]!.policies.map((p) => `${p.ruleset} ${p.name}`);
    const older = names(boot);
    expect(older).not.toContain('WAN_IN 40');
    expect(names(m).filter((n) => !older.includes(n))).toEqual(['LAN_IN 20', 'WAN_IN 40']);
  });

  it('reads policy-based tunnels, negations, routing tables, BGP and OSPF', () => {
    const t = edgeos(`${BASE}set firewall name WAN_IN default-action drop
set firewall name WAN_IN rule 10 action accept
set firewall name WAN_IN rule 10 protocol !tcp
set firewall name WAN_IN rule 10 source address !10.0.0.0/8
set interfaces ethernet eth0 firewall in name WAN_IN
set interfaces ethernet eth1 firewall in modify PBR
set firewall modify PBR rule 10 action modify
set firewall modify PBR rule 10 modify table 2
set firewall modify PBR rule 10 source address 10.50.10.0/24
set protocols static table 2 route 0.0.0.0/0 next-hop 198.51.100.1
set protocols bgp 65010 neighbor 10.255.0.1 remote-as 65000
set protocols bgp 65010 network 10.50.0.0/16
set protocols bgp 65010 parameters router-id 10.50.10.1
set protocols ospf area 0.0.0.0 network 10.50.10.0/24
set vpn ipsec ike-group IKE proposal 1 encryption aes128
set vpn ipsec ike-group IKE proposal 1 hash sha1
set vpn ipsec ike-group IKE proposal 1 dh-group 2
set vpn ipsec esp-group ESP proposal 1 encryption aes128
set vpn ipsec esp-group ESP proposal 1 hash sha1
set vpn ipsec site-to-site peer 198.51.100.20 ike-group IKE
set vpn ipsec site-to-site peer 198.51.100.20 local-address 192.0.2.10
set vpn ipsec site-to-site peer 198.51.100.20 tunnel 1 esp-group ESP
set vpn ipsec site-to-site peer 198.51.100.20 tunnel 1 local prefix 10.50.10.0/24
set vpn ipsec site-to-site peer 198.51.100.20 tunnel 1 remote prefix 10.60.0.0/16
set vpn ipsec auto-firewall-nat-exclude enable
set service something-new foo
`);
    const c = t.contexts[0]!;
    expect(t.coverage.unknownLines).toEqual([30]);
    expect(c.policies.find((p) => p.ruleset === 'WAN_IN' && p.name === '10')).toMatchObject({
      srcaddrNegate: true,
      serviceNegate: true,
    });
    expect(c.routing.policyRoutes).toMatchObject([
      { inputDevices: ['eth1'], srcaddr: ['10.50.10.0/24'], gateway: '198.51.100.1' },
    ]);
    expect(c.routing.statics.find((r) => r.vrf === 'table 2')?.gateway).toBe('198.51.100.1');
    expect(c.routing.bgp).toMatchObject({ asn: '65010', routerId: '10.50.10.1' });
    expect(c.routing.ospf?.[0]?.networks[0]).toMatchObject({ prefix: '10.50.10.0/24' });
    expect(c.ipsec[0]).toMatchObject({
      interface: 'eth0',
      ikeVersion: 1,
      phase2: [{ srcSubnet: '10.50.10.0/24', dstSubnet: '10.60.0.0/16' }],
    });
    // The automatic exclusion: the tunnel passes the rules and the source NAT.
    expect(c.policies[0]).toMatchObject({ section: 'automatic', dstaddr: ['10.50.10.0/24'] });
    expect(c.natRules?.[0]?.text).toContain('auto-firewall-nat-exclude');
  });
});

describe('EdgeOS lookup', () => {
  const m = model();

  it('lets answers through only with a rule for established connections', () => {
    const reply = lookupFirewall(
      m,
      'root',
      tcp('10.31.30.10', '10.31.10.20', 51000, { reply: true, sourcePort: 443 }),
    );
    expect(reply.verdict).toBe('deny');
    const step = reply.steps.find((s) => s.policy.ruleset === 'DMZ_IN')!;
    expect(step.policy.name).toBe('10');
    const internet = lookupFirewall(
      m,
      'root',
      tcp('198.51.100.80', '10.31.10.20', 51000, { reply: true }),
    );
    expect(internet.decision).toMatchObject({
      kind: 'policy',
      policy: { ruleset: 'WAN_IN', name: '10' },
    });
    const fresh = lookupFirewall(m, 'root', tcp('198.51.100.80', '10.31.10.20', 445));
    expect(fresh.decision).toMatchObject({ kind: 'policy', policy: { name: 'default-action' } });
  });

  it('judges a flow to the router with the local rules of its interface', () => {
    const dns = lookupFirewall(m, 'root', {
      source: '10.31.20.30',
      destination: '10.31.20.1',
      protocol: 17,
      port: 53,
    });
    expect(dns.verdict).toBe('accept');
    const ssh = lookupFirewall(m, 'root', tcp('10.31.20.30', '10.31.20.1', 22));
    expect(ssh.decision).toMatchObject({
      kind: 'policy',
      policy: { ruleset: 'GUEST_LOCAL', name: 'default-action' },
    });
    // Without a local ruleset, the router answers: nothing is known.
    const lan = lookupFirewall(m, 'root', tcp('10.31.10.20', '10.31.10.1', 443));
    expect(lan.decision.kind).toBe('local-in');
  });

  it('does not use the rules of the port forward for a flow it did not translate', () => {
    const direct = lookupFirewall(m, 'root', tcp('10.31.10.20', '10.31.30.10', 443));
    expect(direct.decision).toMatchObject({
      kind: 'policy',
      policy: { ruleset: 'LAN_IN', name: '10' },
    });
    const forwarded = lookupFirewall(m, 'root', tcp('198.51.100.200', '192.0.2.146', 8443));
    expect(forwarded.decision).toMatchObject({
      kind: 'policy',
      policy: { ruleset: 'port-forward' },
    });
    expect(forwarded.nat?.destination).toMatchObject({ destination: '10.31.30.10', port: 443 });
  });
});

describe('EdgeOS cleanup and versions', () => {
  it('finds the shadowed rule, without the rules of the answers and of the port forward', () => {
    const lines = splitLines(TEXT);
    const r = cleanupReport(model(), lines);
    const shadowed = r.findings.filter((f) => f.code === 'policy-shadowed');
    expect(shadowed.map((f) => f.subject.name)).toEqual(['20']);
    expect(r.findings.some((f) => f.code === 'policy-partly-covered')).toBe(false);
  });

  it('matches the rules by ruleset and number between config.boot and the commands', () => {
    const changes = compareModels(model(BOOT), model()).changes.filter(
      (c) => c.section === 'policy',
    );
    expect(changes.map((c) => c.kind).sort()).toEqual(['added', 'added', 'changed']);
  });
});

describe('EdgeOS shows', () => {
  const lines = splitLines(readFileSync(SHOWS, 'utf8'));
  const { state, outputs, hostname } = readShowFile(lines);

  it('finds the prompts and the device', () => {
    const d = detect(lines);
    expect(d.kind.value).toBe('show');
    expect(d.vendor?.value).toBe('ubiquiti');
    expect(d.os?.value).toBe('edgeos');
    expect(d.version?.value).toBe('2.0.9-hotfix.7');
    expect(d.model?.value).toBe('EdgeRouter 4');
    expect(hostname).toBe('ER-BR10');
    expect(outputs.every((o) => o.read && o.vendor === 'ubiquiti')).toBe(true);
  });

  it('reads the state: ports, routes, tunnels and ARP', () => {
    expect(state.serials).toEqual(['0000000BR10A']);
    expect(state.ports.find((p) => p.name === 'eth3')).toMatchObject({
      status: 'down',
      statusText: 'u/D',
    });
    expect(state.ports.find((p) => p.name === 'switch0.20')?.description).toBe('Ospiti');
    expect(state.routes.find((r) => r.prefix === '0.0.0.0/0')).toMatchObject({
      code: 'S',
      gateway: '192.0.2.145',
      interface: 'eth0',
      selected: true,
    });
    expect(state.routes.find((r) => r.prefix === '10.10.0.0/16')?.interface).toBe('vti0');
    expect(state.tunnels).toMatchObject([
      { name: 'peer-203.0.113.2-tunnel-vti', remote: '203.0.113.2', selectorsUp: 1 },
    ]);
    expect(state.arp).toHaveLength(6);
  });

  it('reads the routes of EdgeOS 1 and leaves the configuration out', () => {
    const f = readShowFile([
      'ubnt@er-old:~$ show ip route',
      'S>* 0.0.0.0/0 [1/0] via 198.51.100.1, eth0',
      'C>* 10.0.0.0/24 is directly connected, eth1',
      'ubnt@er-old:~$ show configuration commands',
      'set system host-name er-old',
    ]);
    expect(f.state.routes).toMatchObject([
      { prefix: '0.0.0.0/0', gateway: '198.51.100.1', selected: true },
      { prefix: '10.0.0.0/24', interface: 'eth1', code: 'C' },
    ]);
    expect(f.outputs.map((o) => o.command)).toEqual(['show ip route']);
  });
});
