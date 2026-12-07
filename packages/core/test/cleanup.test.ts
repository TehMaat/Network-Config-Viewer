import { describe, expect, it } from 'vitest';
import {
  buildCiscoModel,
  buildFortiosModel,
  cleanupReport,
  covers,
  findingsByPolicy,
  intersects,
  normalize,
  parseSyntax,
  splitLines,
  subtract,
  type CleanupReport,
} from '../src';
import { cutAtWidth, WRAP_WIDTH } from './helpers';

function fortios(text: string) {
  const lines = splitLines(text);
  const model = buildFortiosModel({
    lines,
    tree: parseSyntax(lines, 'fortios'),
    os: 'fortios',
    version: '7.4.4',
  });
  return { model, lines };
}

function cisco(text: string) {
  const lines = splitLines(text);
  const tree = parseSyntax(lines, 'indent', { dialect: 'cisco' });
  return { model: buildCiscoModel({ lines, tree, os: 'ios-xe' }), lines };
}

/** "severity code subject <- related" for each finding, in a compact form. */
function list(r: CleanupReport): string[] {
  return r.findings.map((f) => {
    const subject = f.subject.id
      ? `${f.subject.kind} ${f.subject.id}`
      : `${f.subject.kind} ${f.subject.name}`;
    const related = f.related.map((x) => x.id ?? x.name).join(',');
    return `${f.severity} ${f.code} ${subject}${related ? ` <- ${related}` : ''}${f.names ? ` [${f.names.join(',')}]` : ''}`;
  });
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

const OBJECTS = `config system interface
    edit "lan"
        set ip 10.1.0.1 255.255.0.0
    next
    edit "dmz"
        set ip 10.2.0.1 255.255.0.0
    next
    edit "wan1"
        set ip 203.0.113.2 255.255.255.248
    next
end
config system zone
    edit "INTERNI"
        set interface "lan" "dmz"
    next
end
config firewall address
    edit "LAN"
        set subnet 10.1.0.0 255.255.0.0
    next
    edit "LAN-BASSA"
        set subnet 10.1.0.0 255.255.128.0
    next
    edit "LAN-ALTA"
        set subnet 10.1.128.0 255.255.128.0
    next
    edit "PC-1"
        set subnet 10.1.0.10 255.255.255.255
    next
    edit "PC-1-COPIA"
        set subnet 10.1.0.10 255.255.255.255
    next
    edit "CLOUD"
        set type fqdn
        set fqdn "app.esempio.example"
    next
    edit "NON-USATO"
        set subnet 10.9.9.0 255.255.255.0
    next
end
config firewall addrgrp
    edit "LAN-SENZA-PC1"
        set member "LAN"
        set exclude enable
        set exclude-member "PC-1"
    next
    edit "CON-MANCANTE"
        set member "LAN" "SPARITO"
    next
end
config firewall service custom
    edit "WEB-8080"
        set tcp-portrange 8080
    next
    edit "ALTRO-8080"
        set tcp-portrange 8080
    next
    edit "ALTE"
        set tcp-portrange 1024-65535
    next
end
config firewall service group
    edit "GRP-WEB"
        set member "HTTP" "HTTPS"
    next
end
`;

const firewall = (policies: string[]) =>
  fortios(`${OBJECTS}config firewall policy\n${policies.join('\n')}\nend\n`);

describe('Cleanup of FortiGate policies', () => {
  it('finds a policy that an earlier one with another action covers', () => {
    const { model, lines } = firewall([
      policy(1, { srcaddr: '"LAN"', service: '"GRP-WEB"' }),
      policy(2, { srcaddr: '"PC-1"', service: '"HTTPS"', action: 'deny' }),
    ]);
    expect(list(cleanupReport(model, lines)).filter((l) => l.includes('policy'))).toEqual([
      'error policy-shadowed policy 2 <- 1',
    ]);
  });

  it('finds a policy that earlier ones cover only together, and marks it in the views', () => {
    const { model, lines } = firewall([
      policy(1, { srcaddr: '"LAN-BASSA"' }),
      policy(2, { srcaddr: '"LAN-ALTA"' }),
      policy(3, { srcaddr: '"LAN"', service: '"HTTPS"' }),
    ]);
    const report = cleanupReport(model, lines);
    expect(list(report)).toContain('warning policy-shadowed policy 3 <- 1,2');
    expect(findingsByPolicy(report, 'root').get('3')?.[0]?.sameAction).toBe(true);
  });

  it('expands zones and covers by the ports of the services', () => {
    const { model, lines } = firewall([
      policy(1, { srcintf: '"INTERNI"', service: '"ALTE"' }),
      policy(2, { srcintf: '"dmz"', service: '"WEB-8080"', action: 'deny' }),
      policy(3, { srcintf: '"dmz"', service: '"HTTPS"', action: 'deny' }),
    ]);
    const l = list(cleanupReport(model, lines));
    expect(l).toContain('error policy-shadowed policy 2 <- 1');
    expect(l.some((x) => x.includes('policy 3'))).toBe(false);
  });

  it('never says that an FQDN, users or a schedule cover another policy', () => {
    const { model, lines } = firewall([
      policy(1, { dstaddr: '"CLOUD"' }),
      policy(2, { dstaddr: '"CLOUD"', service: '"HTTPS"', action: 'deny' }),
      policy(3, { groups: '"UFFICIO"' }),
      policy(4, { srcaddr: '"PC-1"', action: 'deny' }),
      policy(5, { schedule: '"orario-ufficio"', dstaddr: '"LAN"' }),
      policy(6, { dstaddr: '"LAN"', action: 'deny', service: '"HTTPS"' }),
    ]);
    const report = cleanupReport(model, lines);
    const l = list(report);
    // The same FQDN holds itself.
    expect(l).toContain('error policy-shadowed policy 2 <- 1');
    expect(l.some((x) => x.includes('shadowed policy 4'))).toBe(false);
    expect(l.some((x) => x.includes('shadowed policy 6'))).toBe(false);
    expect(report.notJudged).toBe(4);
  });

  it('takes the excluded addresses out of a group', () => {
    const { model, lines } = firewall([
      policy(1, { srcaddr: '"LAN-SENZA-PC1"' }),
      policy(2, { srcaddr: '"PC-1"', action: 'deny' }),
      policy(3, { srcaddr: '"PC-1-COPIA"', action: 'deny' }),
    ]);
    const l = list(cleanupReport(model, lines));
    expect(l.some((x) => x.includes('shadowed policy 2'))).toBe(false);
    expect(l).toContain('warning policy-shadowed policy 3 <- 2');
  });

  it('finds a redundant policy only when nothing in between changes the answer', () => {
    const { model, lines } = firewall([
      policy(1, { srcaddr: '"PC-1"', service: '"HTTPS"' }),
      policy(2, { srcaddr: '"LAN"' }),
      policy(3, { srcaddr: '"PC-1"', service: '"HTTP"', nat: 'enable' }),
      policy(4, { srcaddr: '"LAN-BASSA"', service: '"HTTP"', action: 'deny' }),
      policy(5, { srcaddr: '"LAN"', nat: 'enable' }),
    ]);
    const l = list(cleanupReport(model, lines));
    expect(l).toContain('warning policy-redundant policy 1 <- 2');
    // Policy 3 is shadowed by 2; policy 4 crosses nothing it could change.
    expect(l).toContain('warning policy-shadowed policy 3 <- 2');
  });

  it('keeps a policy whose later cover has another NAT, or has a conflict in between', () => {
    const { model, lines } = firewall([
      policy(1, { srcaddr: '"PC-1"' }),
      policy(2, { srcaddr: '"LAN"', nat: 'enable' }),
    ]);
    expect(list(cleanupReport(model, lines)).some((x) => x.includes('redundant'))).toBe(false);
    const other = firewall([
      policy(1, { srcaddr: '"PC-1"' }),
      policy(2, { srcaddr: '"LAN-BASSA"', action: 'deny', service: '"HTTP"' }),
      policy(3, { srcaddr: '"LAN"' }),
    ]);
    expect(list(cleanupReport(other.model, other.lines)).some((x) => x.includes('redundant'))).toBe(
      false,
    );
  });

  it('says when an earlier policy with another action crosses a later one', () => {
    const { model, lines } = firewall([
      policy(1, { srcaddr: '"LAN-BASSA"', service: '"HTTPS"', action: 'deny' }),
      policy(2, { srcaddr: '"LAN"', service: '"HTTP"' }),
      policy(3, { srcaddr: '"PC-1"', service: '"GRP-WEB" "WEB-8080"' }),
    ]);
    const l = list(cleanupReport(model, lines));
    // 3 crosses 1: PC-1 is in LAN-BASSA and HTTPS in GRP-WEB, but 3 also allows 8080.
    expect(l).toContain('info policy-partly-covered policy 3 <- 1');
    // An exception on purpose (narrower and earlier) is not reported.
    expect(l.some((x) => x.includes('partly-covered policy 2'))).toBe(false);
  });

  it('reports unused, duplicated and broken objects', () => {
    const { model, lines } = firewall([
      policy(1, { srcaddr: '"LAN-SENZA-PC1" "CON-MANCANTE"', service: '"WEB-8080" "GRP-WEB"' }),
      policy(2, { srcaddr: '"FANTASMA"', service: '"HTTP"' }),
    ]);
    const l = list(cleanupReport(model, lines));
    expect(l).toContain('warning group-missing-member address-group CON-MANCANTE [SPARITO]');
    expect(l).toContain('warning policy-unknown-object policy 2 [FANTASMA]');
    expect(l).toContain('info object-duplicate address PC-1 <- PC-1-COPIA');
    expect(l).toContain('info object-duplicate service WEB-8080 <- ALTRO-8080');
    const unused = l.filter((x) => x.includes('object-unused'));
    expect(unused).toEqual([
      'info object-unused address LAN-BASSA',
      'info object-unused address LAN-ALTA',
      'info object-unused address PC-1-COPIA',
      'info object-unused address CLOUD',
      'info object-unused address NON-USATO',
      'info object-unused service ALTRO-8080',
      'info object-unused service ALTE',
    ]);
  });

  it('finds the uses of objects also in sections the driver does not read', () => {
    const { model, lines } = fortios(`${OBJECTS}config firewall local-in-policy
    edit 1
        set intf "wan1"
        set srcaddr "NON-USATO"
        set dstaddr "all"
        set service "ALL"
        set schedule "always"
    next
end
`);
    const unused = list(cleanupReport(model, lines)).filter((x) => x.includes('object-unused'));
    expect(unused.some((x) => x.includes('NON-USATO'))).toBe(false);
    // Without the lines, only what the model knows.
    expect(list(cleanupReport(model)).some((x) => x.includes('NON-USATO'))).toBe(true);
  });
});

describe('Cleanup of a FortiGate copied from a terminal', () => {
  it('finds the uses on the lines that continue a cut line (#50)', () => {
    const lines = cutAtWidth(
      [
        'config firewall address',
        '    edit "srv-a"',
        '        set subnet 192.0.2.10 255.255.255.255',
        '    next',
        'end',
        'config firewall local-in-policy',
        '    edit 1',
        `        set srcaddr ${Array.from({ length: 12 }, (_, i) => `"h-${'x'.repeat(10)}-${i}"`).join(' ')} "srv-a"`,
        '    next',
        '    edit 2',
        `        set dstaddr ${Array.from({ length: 12 }, (_, i) => `"h-${'y'.repeat(10)}-${i}"`).join(' ')}`,
        '    next',
        '    edit 3',
        `        set srcaddr ${Array.from({ length: 12 }, (_, i) => `"h-${'z'.repeat(10)}-${i}"`).join(' ')}`,
        '    next',
        'end',
      ],
      WRAP_WIDTH,
    );
    const model = buildFortiosModel({
      lines,
      tree: parseSyntax(lines, 'fortios'),
      os: 'fortios',
      version: '7.4.4',
    });
    // The use is on a line that continues the "set srcaddr" line.
    const use = lines.findIndex((l, i) => i > 5 && l.includes('srv-a'));
    expect(lines[use]).not.toMatch(/^\s*set\s/);
    const unused = list(cleanupReport(model, lines)).filter((x) => x.includes('object-unused'));
    expect(unused.some((x) => x.includes('srv-a'))).toBe(false);
  });
});

describe('Cleanup of access lists', () => {
  const { model, lines } = cisco(`hostname SW
object-group network OG-SRV
 host 10.0.0.5
 10.0.1.0 255.255.255.0
!
object-group network OG-SRV-COPIA
 10.0.1.0 255.255.255.0
 host 10.0.0.5
!
object-group network OG-VUOTO
 description niente
!
object-group network OG-ROTTO
 host 10.0.0.9
 group-object OG-INESISTENTE
!
interface Vlan10
 ip address 10.10.10.1 255.255.255.0
 ip access-group ACL-IN in
!
ip access-list extended ACL-IN
 10 permit tcp 10.10.10.0 0.0.0.255 any range 1 1023
 20 permit tcp host 10.10.10.5 any eq 443
 30 deny tcp any any eq 22
 40 permit tcp any any established
 50 permit tcp any object-group OG-SRV established
 60 permit udp any any neq 53
 70 permit udp any any eq 123
 80 deny ip any object-group OG-SRV-COPIA
ip access-list extended ACL-PBR
 10 permit ip 10.10.10.0 0.0.0.255 any
ip access-list extended ACL-SOLA
 10 permit ip any any
route-map PBR permit 10
 match ip address ACL-PBR
`);

  it('finds entries covered by earlier ones, by ports and by object groups', () => {
    const l = list(cleanupReport(model, lines));
    expect(l).toContain('warning acl-entry-shadowed acl-entry 20 <- 10');
    // 22 is in 1-1023 for the hosts of 10.10.10.0/24 only: not covered.
    expect(l.some((x) => x.includes('shadowed acl-entry 30'))).toBe(false);
    // Established matches only some packets: it never covers 50.
    expect(l.some((x) => x.includes('shadowed acl-entry 50'))).toBe(false);
    expect(l).toContain('warning acl-entry-shadowed acl-entry 70 <- 60');
  });

  it('finds unused ACLs and object groups, and broken ones', () => {
    const l = list(cleanupReport(model, lines));
    expect(l).toContain('warning acl-unused acl ACL-SOLA');
    expect(l.some((x) => x.includes('acl-unused acl ACL-PBR'))).toBe(false);
    expect(l).toContain('warning group-empty object-group OG-VUOTO');
    expect(l).toContain('warning group-missing-member object-group OG-ROTTO [OG-INESISTENTE]');
    expect(l).toContain('info object-unused object-group OG-ROTTO');
    expect(l).toContain('info object-duplicate object-group OG-SRV <- OG-SRV-COPIA');
  });
});

describe('Ranges', () => {
  it('merges, subtracts and compares', () => {
    expect(
      normalize([
        [5, 9],
        [1, 3],
        [4, 4],
      ]),
    ).toEqual([[1, 9]]);
    expect(
      subtract(
        [[0, 10]],
        [
          [3, 4],
          [8, 20],
        ],
      ),
    ).toEqual([
      [0, 2],
      [5, 7],
    ]);
    expect(
      covers(
        [[0, 10]],
        [
          [2, 3],
          [9, 10],
        ],
      ),
    ).toBe(true);
    expect(covers([[0, 10]], [[9, 11]])).toBe(false);
    expect(
      intersects(
        [
          [0, 3],
          [10, 12],
        ],
        [
          [4, 9],
          [12, 15],
        ],
      ),
    ).toBe(true);
    expect(intersects([[0, 3]], [[4, 9]])).toBe(false);
  });
});
