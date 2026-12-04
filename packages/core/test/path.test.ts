import { describe, expect, it } from 'vitest';
import {
  buildCiscoModel,
  buildFortiosModel,
  correlate,
  hostKey,
  lookupAcl,
  lookupPath,
  parseSyntax,
  splitLines,
  type CorrelationInput,
  type FlowPath,
  type PathLookup,
} from '../src';

// The policy lookup across the sites (#30) on a small synthetic client: two FortiGates joined
// by an IPsec tunnel, and behind the second one a layer 3 switch with an access list.

function forti(text: string): CorrelationInput {
  const lines = splitLines(text);
  const model = buildFortiosModel({
    lines,
    tree: parseSyntax(lines, 'fortios'),
    os: 'fortios',
    version: '7.4.4',
  });
  return { hostname: model.hostname!, file: model.hostname!, model };
}

function cisco(text: string): CorrelationInput {
  const lines = splitLines(text);
  const model = buildCiscoModel({
    lines,
    tree: parseSyntax(lines, 'indent', { dialect: 'cisco' }),
    os: 'ios-xe',
  });
  return { hostname: model.hostname!, file: model.hostname!, model };
}

const FGT_A = `config system global
    set hostname "FGT-A"
end
config system snmp sysinfo
    set location "Sede A"
end
config system interface
    edit "wan1"
        set ip 192.0.2.1 255.255.255.252
        set role wan
    next
    edit "lan"
        set ip 10.1.1.1 255.255.255.0
        set role lan
    next
    edit "TO-B"
        set type tunnel
        set interface "wan1"
        set ip 10.255.0.1 255.255.255.255
        set remote-ip 10.255.0.2 255.255.255.255
    next
end
config vpn ipsec phase1-interface
    edit "TO-B"
        set interface "wan1"
        set ike-version 2
        set remote-gw 192.0.2.5
    next
end
config firewall policy
    edit 1
        set name "LAN-verso-B"
        set srcintf "lan"
        set dstintf "TO-B"
        set action accept
        set srcaddr "all"
        set dstaddr "all"
        set schedule "always"
        set service "ALL"
    next
    edit 2
        set name "LAN-verso-Internet"
        set srcintf "lan"
        set dstintf "wan1"
        set action accept
        set srcaddr "all"
        set dstaddr "all"
        set schedule "always"
        set service "ALL"
        set nat enable
    next
end
config router static
    edit 1
        set gateway 192.0.2.2
        set device "wan1"
    next
    edit 2
        set dst 10.2.0.0 255.255.0.0
        set device "TO-B"
    next
end`;

const fgtB = (routeBack: boolean) => `config system global
    set hostname "FGT-B"
end
config system snmp sysinfo
    set location "Sede B"
end
config system interface
    edit "wan1"
        set ip 192.0.2.5 255.255.255.252
        set role wan
    next
    edit "core"
        set ip 10.2.254.1 255.255.255.248
        set role lan
    next
    edit "TO-A"
        set type tunnel
        set interface "wan1"
        set ip 10.255.0.2 255.255.255.255
        set remote-ip 10.255.0.1 255.255.255.255
    next
end
config vpn ipsec phase1-interface
    edit "TO-A"
        set interface "wan1"
        set ike-version 2
        set remote-gw 192.0.2.1
    next
end
config firewall policy
    edit 1
        set name "A-verso-B"
        set srcintf "TO-A"
        set dstintf "core"
        set action accept
        set srcaddr "all"
        set dstaddr "all"
        set schedule "always"
        set service "ALL"
    next
end
config router static
    edit 1
        set gateway 192.0.2.6
        set device "wan1"
    next
    edit 2
        set dst 10.2.0.0 255.255.0.0
        set gateway 10.2.254.2
        set device "core"
    next${
      routeBack
        ? `
    edit 3
        set dst 10.1.0.0 255.255.0.0
        set device "TO-A"
    next`
        : ''
    }
end`;

const SW_B = `hostname SW-B
snmp-server location Sede B
ip routing
!
interface Vlan900
 ip address 10.2.254.2 255.255.255.248
!
interface Vlan10
 ip address 10.2.10.1 255.255.255.0
!
interface Vlan20
 ip address 10.2.20.1 255.255.255.0
 ip access-group ACL-V20 in
!
ip route 0.0.0.0 0.0.0.0 10.2.254.1
!
ip access-list extended ACL-V20
 10 deny   ip 10.2.20.0 0.0.0.255 10.1.0.0 0.0.255.255
 20 permit ip any any
!`;

function client(routeBack = true) {
  const inputs = [forti(FGT_A), forti(fgtB(routeBack)), cisco(SW_B)];
  const infra = correlate(inputs);
  const deviceOf = (key: string) => {
    const i = inputs.find((x) => hostKey(x.hostname) === key);
    return i ? { model: i.model, state: null } : null;
  };
  return { infra, deviceOf };
}

const tcp = (source: string, destination: string, port: number) => ({
  source,
  destination,
  protocol: 6,
  port,
});

/** "FGT-A lan>TO-B yes" for every device on a way, then how it ends. */
function steps(p: FlowPath): string[] {
  return [
    ...p.hops.map(
      (h) =>
        `${h.hostname} ${h.flow.ingress ?? '-'}>${h.egress ?? '-'} ${h.result}${h.link ? ` (${h.link.kind})` : ''}${h.notes.length > 0 ? ` [${h.notes.map((n) => n.code).join(',')}]` : ''}`,
    ),
    `= ${p.end.kind}`,
  ];
}

function only(r: PathLookup) {
  expect(r.routes).toHaveLength(1);
  return r.routes[0]!;
}

describe('Policy lookup across the sites', () => {
  it('follows a flow through the tunnel and the switch, and its answer back', () => {
    const { infra, deviceOf } = client();
    const r = lookupPath(infra, deviceOf, tcp('10.1.1.10', '10.2.10.20', 443));
    expect(r.starts).toEqual([{ device: 'fgt-a', context: 'root', how: 'source' }]);
    const route = only(r);
    expect(route.outcome).toBe('both-ways');
    expect(route.certain).toBe(true);
    expect(steps(route.forward)).toEqual([
      'FGT-A ->TO-B yes',
      'FGT-B TO-A>core yes (ipsec)',
      'SW-B Vlan900>Vlan10 yes (subnet)',
      '= delivered',
    ]);
    expect(route.back.map(steps)).toEqual([
      [
        'SW-B Vlan10>Vlan900 yes',
        'FGT-B core>TO-A yes (subnet) [session]',
        'FGT-A TO-B>lan yes (ipsec) [session]',
        '= delivered',
      ],
    ]);
    // The answer is the flow turned around, as an answer.
    expect(route.back[0]!.hops[0]!.flow).toMatchObject({
      source: '10.2.10.20',
      destination: '10.1.1.10',
      sourcePort: 443,
      reply: true,
    });
    expect(r.groups).toEqual([{ outcome: 'both-ways', certain: true, routes: [0] }]);
  });

  it('finds a flow that arrives but whose answer the access list of the switch drops', () => {
    const { infra, deviceOf } = client();
    const route = only(lookupPath(infra, deviceOf, tcp('10.1.1.10', '10.2.20.20', 443)));
    expect(route.outcome).toBe('one-way');
    expect(route.forward.end.kind).toBe('delivered');
    expect(route.back.map(steps)).toEqual([['SW-B Vlan20>- no', '= blocked']]);
    const acl = route.back[0]!.hops[0]!.switch!.points[0]!;
    expect(acl.name).toBe('ACL-V20');
    expect(acl.lookup?.verdict).toBe('deny');
  });

  it('stops a flow that the reverse path check of the FortiGate drops', () => {
    const { infra, deviceOf } = client(false);
    const route = only(lookupPath(infra, deviceOf, tcp('10.1.1.10', '10.2.10.20', 443)));
    expect(route.outcome).toBe('blocked');
    expect(steps(route.forward)).toEqual([
      'FGT-A ->TO-B yes',
      'FGT-B TO-A>- no (ipsec) [rpf-fails]',
      '= blocked',
    ]);
  });

  it('stops when the flow leaves the client', () => {
    const { infra, deviceOf } = client();
    const route = only(lookupPath(infra, deviceOf, tcp('10.1.1.10', '198.51.100.7', 443)));
    expect(route.outcome).toBe('leaves');
    expect(route.forward.end).toEqual({ kind: 'internet', interface: 'wan1' });
    expect(route.forward.hops[0]!.notes).toEqual([{ code: 'snat', names: ['192.0.2.1'] }]);
    expect(route.back).toEqual([]);
  });

  it('says so when no device has the source and the destination is not public', () => {
    const { infra, deviceOf } = client();
    const r = lookupPath(infra, deviceOf, tcp('203.0.113.50', '10.2.10.20', 443));
    expect(r.starts).toEqual([]);
    expect(only(r).outcome).toBe('stopped');
    expect(only(r).forward.end.kind).toBe('no-start');
  });

  it('starts from the device chosen by hand', () => {
    const { infra, deviceOf } = client();
    const r = lookupPath(infra, deviceOf, tcp('203.0.113.50', '10.2.10.20', 443), {
      start: { device: 'fgt-b' },
    });
    expect(r.starts).toEqual([{ device: 'fgt-b', context: 'root', how: 'given' }]);
    expect(steps(only(r).forward)[0]).toBe('FGT-B ->- no');
  });

  it('stops after the maximum number of steps', () => {
    const { infra, deviceOf } = client();
    const route = only(
      lookupPath(infra, deviceOf, tcp('10.1.1.10', '10.2.10.20', 443), { maxHops: 2 }),
    );
    expect(route.forward.end.kind).toBe('max-hops');
    expect(route.outcome).toBe('stopped');
  });

  it('counts the ways and says when there are more than the limit', () => {
    const { infra, deviceOf } = client();
    const r = lookupPath(infra, deviceOf, tcp('10.1.1.10', '10.2.10.20', 443), { maxPaths: 1 });
    expect(r.truncated).toBe(true);
  });
});

describe('Answers on the access lists', () => {
  it('matches "established" only with the answer of a TCP connection', () => {
    const sw = cisco(`hostname SW-X
ip access-list extended RITORNO
 10 permit tcp any any established
!`);
    const acl = sw.model.contexts[0]!.acls[0]!;
    const groups = sw.model.contexts[0]!.objectGroups;
    const flow = tcp('10.2.10.20', '10.1.1.10', 50000);
    expect(lookupAcl(acl, flow, groups).verdict).toBe('deny');
    expect(lookupAcl(acl, { ...flow, reply: true }, groups).verdict).toBe('accept');
    expect(lookupAcl(acl, { ...flow, protocol: 17, reply: true }, groups).verdict).toBe('deny');
  });
});
