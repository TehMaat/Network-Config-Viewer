import { describe, expect, it } from 'vitest';
import {
  buildCiscoModel,
  buildFortiosModel,
  compareModels,
  diffHunks,
  diffLines,
  parseSyntax,
  splitLines,
  type TextDiff,
} from '../src';

function fortios(text: string) {
  const lines = splitLines(text);
  return buildFortiosModel({
    lines,
    tree: parseSyntax(lines, 'fortios'),
    os: 'fortios',
    version: '7.4.4',
  });
}

function cisco(text: string) {
  const lines = splitLines(text);
  return buildCiscoModel({
    lines,
    tree: parseSyntax(lines, 'indent', { dialect: 'cisco' }),
    os: 'ios-xe',
  });
}

/** Both texts rebuilt from the diff: the diff must give them back exactly. */
function rebuild(a: string[], b: string[], d: TextDiff) {
  const left = d.lines.filter((l) => l.kind !== 'added').map((l) => a[l.a! - 1]);
  const right = d.lines.filter((l) => l.kind !== 'removed').map((l) => b[l.b! - 1]);
  return { left, right };
}

describe('Line diff', () => {
  it('finds the shortest edit and gives both texts back', () => {
    const a = ['a', 'b', 'c', 'a', 'b', 'b', 'a'];
    const b = ['c', 'b', 'a', 'b', 'a', 'c'];
    const d = diffLines(a, b);
    expect(d.added + d.removed).toBe(5);
    expect(rebuild(a, b, d)).toEqual({ left: a, right: b });
    expect(d.truncated).toBe(false);
  });

  it('keeps the same lines at the start and at the end out of the search', () => {
    const a = ['x', '1', '2', 'y'];
    const b = ['x', '1', 'nuova', '2', 'y'];
    const d = diffLines(a, b);
    expect(d.lines.map((l) => l.kind)).toEqual(['same', 'same', 'added', 'same', 'same']);
    expect(d.lines[2]).toEqual({ kind: 'added', b: 3 });
  });

  it('works on random texts, and gives up the shortest edit beyond the limit', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let n = 0; n < 50; n++) {
      const a = Array.from({ length: Math.floor(rnd() * 30) }, () => String(Math.floor(rnd() * 5)));
      const b = Array.from({ length: Math.floor(rnd() * 30) }, () => String(Math.floor(rnd() * 5)));
      expect(rebuild(a, b, diffLines(a, b))).toEqual({ left: a, right: b });
    }
    const a = Array.from({ length: 100 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 100 }, (_, i) => `b${i}`);
    const d = diffLines(a, b, 10);
    expect(d.truncated).toBe(true);
    expect(rebuild(a, b, d)).toEqual({ left: a, right: b });
  });

  it('groups the changes with their context', () => {
    const a = Array.from({ length: 40 }, (_, i) => `r${i}`);
    const b = [...a];
    b[5] = 'x';
    b[8] = 'y';
    b[30] = 'z';
    const d = diffLines(a, b);
    const hunks = diffHunks(d, 3);
    expect(hunks).toHaveLength(2);
    expect(
      d.lines.slice(hunks[0]!.from, hunks[0]!.to).filter((l) => l.kind !== 'same'),
    ).toHaveLength(4);
  });
});

const fgt = (
  policies: string,
  address = '10.1.0.0 255.255.0.0',
  extra = '',
) => `config firewall address
    edit "LAN"
        set subnet ${address}
    next
${extra}end
config firewall policy
${policies}end
`;

const policy = (id: number, name: string, uuid: string, service = '"ALL"') => `    edit ${id}
        set name "${name}"
        set uuid ${uuid}
        set srcintf "lan"
        set dstintf "wan1"
        set srcaddr "LAN"
        set dstaddr "all"
        set action accept
        set schedule "always"
        set service ${service}
    next
`;

describe('Comparison of two versions', () => {
  it('finds policies added, removed, changed and moved, by their uuid', () => {
    const before = fortios(
      fgt(
        policy(1, 'uno', 'u1') +
          policy(2, 'due', 'u2') +
          policy(3, 'tre', 'u3') +
          policy(4, 'quattro', 'u4'),
      ),
    );
    const after = fortios(
      fgt(
        policy(1, 'uno', 'u1') +
          policy(3, 'tre', 'u3', '"HTTPS"') +
          policy(2, 'due', 'u2') +
          policy(5, 'cinque', 'u5'),
        '10.1.0.0 255.255.128.0',
        `    edit "NUOVO"
        set subnet 10.9.0.0 255.255.0.0
    next
`,
      ),
    );
    const r = compareModels(before, after);
    const text = r.changes.map(
      (c) =>
        `${c.kind} ${c.section} ${c.key}${c.fields.map((f) => ` ${f.field}:${f.before}→${f.after}`).join('')}`,
    );
    expect(text).toEqual([
      // 2 and 3 swapped: one of the two is the one that moved.
      'changed policy 2 · due position:2→3',
      'changed policy 3 · tre service:ALL→HTTPS',
      'removed policy 4 · quattro',
      'added policy 5 · cinque',
      'changed address LAN subnet:10.1.0.0/16→10.1.0.0/17',
      'added address NUOVO',
    ]);
    expect(r).toMatchObject({ added: 2, removed: 1, changed: 3 });
    expect(r.changes[0]!.srcA).toBeDefined();
    expect(r.changes[0]!.srcB).toBeDefined();
  });

  it('pairs ACL entries by number and says nothing when only the lines move', () => {
    const before = cisco(`hostname SW
interface Vlan10
 description Uffici
!
ip access-list extended ACL-IN
 10 permit tcp any any eq 80
 20 deny ip any any
`);
    const after = cisco(`hostname SW
!
!
interface Vlan10
 description Uffici
!
ip access-list extended ACL-IN
 10 permit tcp any any eq 443
 15 permit udp any any eq 53
 20 deny ip any any
`);
    const r = compareModels(before, after);
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0]).toMatchObject({ section: 'acl', key: 'ACL-IN', kind: 'changed' });
    expect(r.changes[0]!.fields).toEqual([
      { field: 'entry 10', before: 'permit tcp any any eq 80', after: 'permit tcp any any eq 443' },
      { field: 'entry 15', before: '', after: 'permit udp any any eq 53' },
    ]);
  });

  it('shows a renamed element as removed and added, never guessed', () => {
    const r = compareModels(
      cisco('hostname SW\ninterface Vlan10\n description A\n'),
      cisco('hostname SW\ninterface Vlan20\n description A\n'),
    );
    expect(r.changes.map((c) => `${c.kind} ${c.key}`)).toEqual(['removed Vlan10', 'added Vlan20']);
  });
});
