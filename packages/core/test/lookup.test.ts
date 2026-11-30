import { describe, expect, it } from 'vitest';
import {
  buildCiscoModel,
  buildFortiosModel,
  lookupAcl,
  lookupFirewall,
  lookupSwitch,
  parseSyntax,
  portMatchTri,
  protocolNumber,
  routeLookup,
  splitLines,
  validateFlow,
  type DeviceModel,
  type FirewallLookup,
  type Flow,
} from '../src';
import { sampleClient } from './helpers';

function fortios(text: string): DeviceModel {
  const lines = splitLines(text);
  return buildFortiosModel({
    lines,
    tree: parseSyntax(lines, 'fortios'),
    os: 'fortios',
    version: '7.4.4',
  });
}

function cisco(text: string): DeviceModel {
  const lines = splitLines(text);
  const tree = parseSyntax(lines, 'indent', { dialect: 'cisco' });
  return buildCiscoModel({ lines, tree, os: 'ios-xe' });
}

const flow = (source: string, destination: string, protocol = 6, port?: number): Flow => ({
  source,
  destination,
  protocol,
  ...(port !== undefined ? { port } : {}),
});

/** "#id result field:result..." for every policy evaluated, and the decision. */
function trace(r: FirewallLookup): string[] {
  const steps = r.steps.map(
    (s) =>
      `#${s.policy.id} ${s.result}${s.checks
        .filter((c) => c.result !== 'yes')
        .map((c) => ` ${c.field}:${c.result}${c.why.length > 0 ? `(${c.why.join(',')})` : ''}`)
        .join('')}`,
  );
  const d = r.decision;
  return [...steps, `=> ${d.kind}${d.kind === 'policy' ? ` ${d.policy.id}` : ''} ${r.verdict}`];
}

const FGT = `config system interface
    edit "port1"
        set ip 10.1.1.1 255.255.255.0
    next
    edit "port2"
        set ip 10.2.2.1 255.255.255.0
    next
    edit "port3"
        set ip 10.3.3.1 255.255.255.0
    next
    edit "wan1"
        set ip 203.0.113.2 255.255.255.248
        set role wan
    next
end
config system zone
    edit "LAN"
        set intrazone allow
        set interface "port1" "port2"
    next
end
config firewall address
    edit "NET-1"
        set subnet 10.1.1.0 255.255.255.0
    next
    edit "HOST-1-50"
        set subnet 10.1.1.50 255.255.255.255
    next
    edit "NET-2"
        set subnet 10.2.2.0 255.255.255.0
    next
    edit "SRV-WEB"
        set subnet 10.3.3.80 255.255.255.255
    next
    edit "CLOUD"
        set type fqdn
        set fqdn "app.esempio.example"
    next
end
config firewall addrgrp
    edit "GRP-1-NO-50"
        set member "NET-1"
        set exclude enable
        set exclude-member "HOST-1-50"
    next
end
config firewall vip
    edit "VIP-WEB"
        set extip 203.0.113.3
        set mappedip "10.3.3.80"
        set extintf "wan1"
        set portforward enable
        set extport 8080
        set mappedport 80
    next
end
config firewall service custom
    edit "WEB-ALT"
        set tcp-portrange 8000-8999
    next
    edit "DNS-FROM-53"
        set udp-portrange 53:53
    next
end
config firewall policy
    edit 10
        set name "disattivata"
        set status disable
        set srcintf "LAN"
        set dstintf "wan1"
        set srcaddr "all"
        set dstaddr "all"
        set action accept
        set schedule "always"
        set service "ALL"
    next
    edit 11
        set name "verso-cloud"
        set srcintf "port1"
        set dstintf "wan1"
        set srcaddr "NET-1"
        set dstaddr "CLOUD"
        set action accept
        set schedule "always"
        set service "HTTPS"
    next
    edit 12
        set name "solo-utenti"
        set srcintf "port1"
        set dstintf "wan1"
        set srcaddr "NET-1"
        set dstaddr "all"
        set action accept
        set schedule "always"
        set service "HTTPS"
        set groups "UFFICIO"
    next
    edit 13
        set name "senza-il-50"
        set srcintf "port1"
        set dstintf "wan1"
        set srcaddr "GRP-1-NO-50"
        set dstaddr "all"
        set action accept
        set schedule "always"
        set service "HTTPS" "WEB-ALT"
        set nat enable
    next
    edit 14
        set name "web-pubblicato"
        set srcintf "wan1"
        set dstintf "port3"
        set srcaddr "all"
        set dstaddr "VIP-WEB"
        set action accept
        set schedule "always"
        set service "HTTP"
    next
    edit 15
        set name "non-verso-la-2"
        set srcintf "port1"
        set dstintf "port3"
        set srcaddr "all"
        set dstaddr "NET-2"
        set dstaddr-negate enable
        set action accept
        set schedule "always"
        set service "PING"
    next
end
config router static
    edit 1
        set gateway 203.0.113.1
        set device "wan1"
    next
    edit 2
        set dst 192.0.2.0 255.255.255.0
        set blackhole enable
    next
end
`;

describe('Policy lookup on a FortiGate', () => {
  const m = fortios(FGT);
  const run = (f: Flow) => lookupFirewall(m, 'root', f);

  it('finds the first policy that matches, with the reasons for the ones before', () => {
    const r = run(flow('10.1.1.10', '198.51.100.7', 6, 443));
    expect(r.ingress).toMatchObject({ interfaces: ['port1'], how: 'route' });
    expect(r.egress).toMatchObject({ interfaces: ['wan1'], how: 'route' });
    expect(trace(r)).toEqual([
      '#10 no status:no',
      '#11 maybe dstaddr:maybe(fqdn)',
      '#12 maybe users:maybe(users)',
      '#13 yes',
      '=> policy 13 accept',
    ]);
    expect(r.uncertain.map((p) => p.id)).toEqual([11, 12]);
  });

  it('takes an excluded address out of a group', () => {
    const r = run(flow('10.1.1.50', '198.51.100.7', 6, 8443));
    expect(trace(r)).toContain('#13 no srcaddr:no');
    expect(r.decision.kind).toBe('implicit-deny');
  });

  it('matches services by port, and says when the port is missing', () => {
    expect(trace(run(flow('10.1.1.10', '198.51.100.7', 6, 8500))).at(-1)).toBe(
      '=> policy 13 accept',
    );
    const r = run(flow('10.1.1.10', '198.51.100.7', 6));
    expect(
      r.steps.find((s) => s.policy.id === 13)?.checks.find((c) => c.field === 'service'),
    ).toMatchObject({ result: 'maybe', why: ['port-missing'] });
  });

  it('applies the VIP before the routing and the policies, with the mapped port', () => {
    const r = run(flow('198.51.100.20', '203.0.113.3', 6, 8080));
    expect(r.ingress.interfaces).toEqual(['wan1']);
    expect(r.vip).toMatchObject({ destination: '10.3.3.80', port: 80 });
    expect(r.egress.interfaces).toEqual(['port3']);
    expect(trace(r).at(-1)).toBe('=> policy 14 accept');
    expect(r.notes).toContainEqual({ code: 'vip-port', names: ['8080', '80'] });
    // The port the VIP does not forward: no translation.
    expect(run(flow('198.51.100.20', '203.0.113.3', 6, 80)).vip).toBeUndefined();
  });

  it('reads negated addresses', () => {
    expect(trace(run(flow('10.1.1.10', '10.3.3.9', 1, 8))).at(-1)).toBe('=> policy 15 accept');
    const r = run(flow('10.1.1.10', '10.2.2.9', 1, 8));
    expect(r.decision.kind).not.toBe('policy');
  });

  it('lets two interfaces of a zone with intrazone allow talk without a policy', () => {
    const r = run(flow('10.1.1.10', '10.2.2.9', 6, 445));
    expect(r.decision).toEqual({ kind: 'intrazone', zone: 'LAN' });
    expect(r.verdict).toBe('accept');
  });

  it('stops at the addresses of the FortiGate, at blackholes and without a route', () => {
    expect(run(flow('10.1.1.10', '10.2.2.1', 6, 443)).decision).toEqual({
      kind: 'local-in',
      interface: 'port2',
    });
    expect(run(flow('10.2.2.1', '10.1.1.10', 6, 443)).decision.kind).toBe('local-out');
    const black = run(flow('10.1.1.10', '192.0.2.10', 6, 443));
    expect(black.decision.kind).toBe('blackhole');
    expect(black.verdict).toBe('deny');
  });

  it('uses the interfaces given by the user', () => {
    const r = run({ ...flow('10.9.9.9', '10.3.3.80', 1, 8), ingress: 'port1', egress: 'port3' });
    expect(r.ingress.how).toBe('given');
    expect(r.egress.how).toBe('given');
    expect(trace(r).at(-1)).toBe('=> policy 15 accept');
  });
});

describe('Policy routes, SD-WAN, central NAT and match-vip', () => {
  const m = fortios(`config system settings
    set central-nat enable
end
config system interface
    edit "lan"
        set ip 10.1.1.1 255.255.255.0
    next
    edit "wan1"
        set ip 203.0.113.2 255.255.255.248
    next
    edit "wan2"
        set ip 198.51.100.2 255.255.255.248
    next
end
config firewall address
    edit "GUEST"
        set subnet 10.1.1.128 255.255.255.128
    next
end
config firewall vip
    edit "VIP-1"
        set extip 203.0.113.4
        set mappedip "10.1.1.20"
    next
end
config system sdwan
    set status enable
    config zone
        edit "underlay"
        next
    end
    config members
        edit 1
            set interface "wan1"
            set zone "underlay"
            set gateway 203.0.113.1
        next
        edit 2
            set interface "wan2"
            set zone "underlay"
            set gateway 198.51.100.1
        next
    end
    config service
        edit 1
            set name "ospiti-su-wan2"
            set src "GUEST"
            set dst "all"
            set priority-members 2
        next
    end
end
config router static
    edit 1
        set sdwan-zone "underlay"
    next
end
config router policy
    edit 1
        set input-device "lan"
        set src "10.1.1.10/255.255.255.255"
        set dst "0.0.0.0/0.0.0.0"
        set action deny
    next
    edit 2
        set input-device "lan"
        set src "10.1.1.0/255.255.255.0"
        set dst "192.0.2.0/255.255.255.0"
        set output-device "wan1"
    next
end
config firewall policy
    edit 1
        set srcintf "wan1"
        set dstintf "lan"
        set srcaddr "all"
        set dstaddr "all"
        set action deny
        set match-vip enable
        set schedule "always"
        set service "ALL"
    next
    edit 2
        set srcintf "lan"
        set dstintf "underlay"
        set srcaddr "all"
        set dstaddr "all"
        set action accept
        set schedule "always"
        set service "ALL"
    next
end
`);
  const run = (f: Flow) => lookupFirewall(m, 'root', f);

  it('says the VDOM uses central NAT', () => {
    expect(m.contexts[0]!.centralNat).toBe(true);
    expect(run(flow('10.1.1.20', '192.0.2.9')).notes).toContainEqual({ code: 'central-nat' });
  });

  it('follows the policy routes in order, and a deny route goes back to the routing table', () => {
    const r = run(flow('10.1.1.20', '192.0.2.9', 6, 443));
    expect(r.egress).toMatchObject({ how: 'policy-route', interfaces: ['wan1'] });
    const back = run(flow('10.1.1.10', '192.0.2.9', 6, 443));
    expect(back.egress.how).not.toBe('policy-route');
  });

  it('lets the SD-WAN rules choose the members, and says when more than one can be used', () => {
    const guest = run(flow('10.1.1.200', '198.51.100.99', 6, 443));
    expect(guest.egress).toMatchObject({ how: 'sdwan-rule', interfaces: ['wan2'] });
    expect(trace(guest).at(-1)).toBe('=> policy 2 accept');
    const other = run(flow('10.1.1.20', '198.51.100.99', 6, 443));
    expect(other.egress.interfaces).toEqual(['wan1', 'wan2']);
    expect(other.notes).toContainEqual({ code: 'sdwan-choice', names: ['wan1', 'wan2'] });
    // The zone holds both members: the policy matches either way.
    expect(trace(other).at(-1)).toBe('=> policy 2 accept');
  });

  it('matches a deny policy with match-vip on the translated flows', () => {
    const r = run({ ...flow('192.0.2.50', '203.0.113.4', 6, 443), ingress: 'wan1' });
    expect(r.vip?.destination).toBe('10.1.1.20');
    expect(trace(r)).toEqual(['#1 yes', '=> policy 1 deny']);
  });
});

describe('Policy lookup on the samples', () => {
  const client = sampleClient();
  const device = (host: string) => client.find((c) => c.hostname === host)!;
  const hq = device('FGT-HQ');

  it('sends the guests of the head office out of wan2, where no policy lets them through', () => {
    // The policy route "Ospiti su wan2" sends them to wan2; policy 2 only allows wan1.
    const r = lookupFirewall(
      hq.model,
      'OFFICE',
      flow('10.10.50.20', '93.184.216.34', 6, 443),
      hq.state,
    );
    expect(r.egress).toMatchObject({ how: 'policy-route', interfaces: ['wan2'] });
    expect(
      r.steps.find((s) => s.policy.id === 2)?.checks.find((c) => c.field === 'dstintf'),
    ).toMatchObject({ result: 'no', names: ['wan2'] });
    expect(r.decision.kind).toBe('implicit-deny');
  });

  it('publishes the mail server through its VIP', () => {
    const r = lookupFirewall(
      hq.model,
      'OFFICE',
      flow('198.51.100.200', '203.0.113.3', 6, 25),
      hq.state,
    );
    expect(r.vip?.vip.name).toBe('VIP-MAIL-SMTP');
    expect(r.egress.interfaces).toEqual(['VL100-SRV']);
    expect(trace(r).at(-1)).toBe('=> policy 6 accept');
  });

  it('uses the routing table of the shows, and warns when only the config is known', () => {
    const f = flow('10.10.10.5', '10.21.10.9', 6, 445);
    const shown = lookupFirewall(hq.model, 'OFFICE', f, hq.state);
    expect(shown.egress.route?.origin).toBe('show');
    expect(shown.egress.interfaces).toEqual(['ADVPN-WAN1', 'ADVPN-WAN2']);
    expect(trace(shown).at(-1)).toBe('=> policy 5 accept');
    const config = lookupFirewall(hq.model, 'OFFICE', f, null);
    expect(config.egress.interfaces).toEqual(['wan1']);
    expect(config.notes).toContainEqual({ code: 'dynamic-routing' });
  });

  it('follows the ACL of the guests on the core switch, after its policy routing', () => {
    const core = device('SW-HQ-CORE');
    const dns = lookupSwitch(core.model, flow('10.10.70.20', '10.40.100.53', 17, 53), core.state);
    expect(dns.ingress.interfaces).toEqual(['Vlan70']);
    expect(dns.egress).toMatchObject({
      how: 'pbr',
      interfaces: ['Vlan900'],
      pbr: { routeMap: 'PBR-OSPITI', nextHop: '10.10.254.1' },
    });
    expect(dns.verdict).toBe('accept');
    const internal = lookupSwitch(
      core.model,
      flow('10.10.70.20', '10.10.10.5', 6, 443),
      core.state,
    );
    expect(internal.verdict).toBe('deny');
    expect(
      internal.decision.kind === 'acl' && internal.decision.point.lookup?.decision,
    ).toMatchObject({
      kind: 'entry',
      entry: { seq: 20 },
    });
    const web = lookupSwitch(core.model, flow('10.10.70.20', '93.184.216.34', 6, 443), core.state);
    expect(web.points[0]?.lookup?.decision).toMatchObject({ kind: 'entry', entry: { seq: 30 } });
  });
});

describe('ACL lookup', () => {
  const m = cisco(`hostname SW
ip routing
!
object-group network OG-SRV
 host 10.0.0.5
 10.0.1.0 255.255.255.0
!
object-group service OG-WEB
 tcp eq www
 tcp range 8000 8100
!
interface Vlan10
 ip address 10.10.10.1 255.255.255.0
 ip access-group ACL-IN in
!
interface Vlan20
 ip address 10.20.20.1 255.255.255.0
 ip access-group ACL-OUT out
!
interface Vlan30
 ip address 10.30.30.1 255.255.255.0
 ip access-group NON-DEFINITA in
!
ip access-list extended ACL-IN
 10 remark solo web verso i server
 20 permit object-group OG-WEB 10.10.10.0 0.0.0.255 object-group OG-SRV
 30 permit tcp any any established
 40 permit icmp any any echo
 50 permit udp any host 10.20.20.5 eq domain time-range ORARIO
 60 permit tcp any host 10.20.20.6 gt 1023
 70 deny ip any 10.20.20.0 0.0.0.255 log
 80 permit ip any any
ip access-list extended ACL-OUT
 10 permit tcp 10.10.10.0 0.0.0.255 any eq 22
ip access-list standard ACL-STD
 10 deny host 10.10.10.66
 20 permit any
`);
  const ctx = m.contexts[0]!;
  const acl = (name: string) => ctx.acls.find((a) => a.name === name)!;
  const decide = (name: string, f: Flow) => {
    const r = lookupAcl(acl(name), f, ctx.objectGroups);
    return r.decision.kind === 'entry'
      ? `${r.decision.entry.seq} ${r.verdict}`
      : `${r.decision.kind} ${r.verdict}`;
  };

  it('evaluates the entries in order, with object groups for addresses and services', () => {
    expect(decide('ACL-IN', flow('10.10.10.7', '10.0.1.9', 6, 8080))).toBe('20 accept');
    expect(decide('ACL-IN', flow('10.10.10.7', '10.0.1.9', 6, 80))).toBe('20 accept');
    expect(decide('ACL-IN', flow('10.10.10.7', '10.20.20.9', 6, 80))).toBe('70 deny');
    expect(decide('ACL-IN', flow('10.10.10.7', '10.20.20.9', 1, 8))).toBe('40 accept');
    expect(decide('ACL-IN', flow('10.10.10.7', '10.20.20.9', 1, 0))).toBe('70 deny');
    expect(decide('ACL-IN', flow('10.10.10.7', '10.20.20.6', 6, 3389))).toBe('60 accept');
    expect(decide('ACL-IN', flow('10.10.10.7', '10.20.20.6', 6, 443))).toBe('70 deny');
    expect(decide('ACL-STD', flow('10.10.10.66', '1.2.3.4'))).toBe('10 deny');
    expect(decide('ACL-OUT', flow('10.30.30.7', '1.2.3.4', 6, 22))).toBe('implicit-deny deny');
  });

  it('never matches established on a new connection, and cannot know a time range', () => {
    const r = lookupAcl(acl('ACL-IN'), flow('10.10.10.7', '10.20.20.5', 17, 53), ctx.objectGroups);
    const e30 = r.steps.find((s) => s.entry.seq === 30)!;
    expect(e30.checks.find((c) => c.field === 'protocol')?.result).toBe('no');
    expect(r.steps.find((s) => s.entry.seq === 50)).toMatchObject({ result: 'maybe' });
    expect(r.uncertain.map((e) => e.seq)).toEqual([50]);
    const tcp = lookupAcl(acl('ACL-IN'), flow('10.10.10.7', '10.20.20.9', 6, 22), ctx.objectGroups);
    expect(
      tcp.steps.find((s) => s.entry.seq === 30)?.checks.find((c) => c.field === 'option'),
    ).toMatchObject({ result: 'no', why: ['established'] });
  });

  it('follows the flow from the ACL in to the ACL out', () => {
    const r = lookupSwitch(m, flow('10.10.10.7', '10.20.20.9', 6, 22));
    expect(r.ingress.interfaces).toEqual(['Vlan10']);
    expect(r.egress.interfaces).toEqual(['Vlan20']);
    expect(
      r.points.map((p) => `${p.interface} ${p.direction} ${p.name} ${p.lookup?.verdict}`),
    ).toEqual(['Vlan10 in ACL-IN deny', 'Vlan20 out ACL-OUT accept']);
    expect(r.verdict).toBe('deny');
    const ssh = lookupSwitch(m, flow('10.10.10.7', '10.30.30.9', 6, 22));
    expect(ssh.verdict).toBe('accept');
    // No route to the destination: the switch drops the flow.
    expect(lookupSwitch(m, flow('10.10.10.7', '10.0.1.9', 6, 22)).decision.kind).toBe('no-route');
  });

  it('lets traffic through an ACL that is applied but not defined, and says so', () => {
    const r = lookupSwitch(m, flow('10.30.30.7', '10.10.10.9', 6, 22));
    expect(r.notes).toContainEqual({ code: 'missing-acl', names: ['NON-DEFINITA'] });
    expect(r.verdict).toBe('accept');
  });
});

describe('Flows, ports and routes', () => {
  it('checks what the user types', () => {
    expect(validateFlow(flow('10.0.0.1', '10.0.0.2', 6, 443))).toEqual([]);
    expect(validateFlow(flow('10.0.0', '10.0.0.2', 300, 70000))).toEqual([
      'source',
      'protocol',
      'port',
    ]);
    expect(protocolNumber('udp')).toBe(17);
    expect(protocolNumber('47')).toBe(47);
    expect(protocolNumber('foo')).toBeUndefined();
  });

  it('reads the port operators of the access lists, with the names of the ports', () => {
    expect(portMatchTri({ op: 'eq', ports: ['www', '443'] }, 80)).toBe('yes');
    expect(portMatchTri({ op: 'neq', ports: ['22'] }, 22)).toBe('no');
    expect(portMatchTri({ op: 'range', ports: ['1024', '2048'] }, 2048)).toBe('yes');
    expect(portMatchTri({ op: 'lt', ports: ['1024'] }, 1024)).toBe('no');
    expect(portMatchTri({ op: 'eq', ports: ['sconosciuto'] }, 80)).toBe('maybe');
    expect(portMatchTri({ op: 'eq', ports: ['80'] }, undefined)).toBe('maybe');
  });

  it('resolves a gateway without an interface through the connected networks', () => {
    const m = cisco(`hostname R
ip routing
interface Vlan900
 ip address 10.9.9.2 255.255.255.248
ip route 0.0.0.0 0.0.0.0 10.9.9.1
`);
    expect(routeLookup(m, m.contexts[0]!.name, '8.8.8.8', null)).toMatchObject({
      interfaces: ['Vlan900'],
      origin: 'config',
      dynamic: false,
    });
  });
});
