// Two switches that work as a pair: the vPC domain of two Nexus (#77), the VSX pair of two Aruba
// CX (#79). The peers are found, the link between them gets its source, and the two halves are compared: what is set on both must
// be the same, or the pair suspends the LAG or the VLAN that differs.

import type { Interface, Switchport, VlanSet } from '../model/types';
import { vlanSetHas } from '../model/vlans';
import type { DeviceInfo } from './devices';
import { configEvidence, showEvidence, type NewLink } from './links';
import type { DevicePair, LinkEvidence, Problem, ProblemCode, Severity } from './types';

interface PairResult {
  pairs: DevicePair[];
  /** The peer-links. */
  links: NewLink[];
  /** The switches that are half of a pair whose other half is not among the devices. */
  alone: string[];
}

const owns = (d: DeviceInfo, ip: string | undefined) =>
  !!ip && d.model.interfaces.some((i) => i.ipv4.some((a) => a.ip === ip));

/**
 * The peers: each one sends its keepalive to an address of the other. When only one side says
 * it, the domain must be the same too: the management networks of two sites may have the same
 * addresses. Without it, a LAG between their peer-links found by the cables is enough.
 */
export function findPairs(devices: readonly DeviceInfo[], cables: readonly NewLink[]): PairResult {
  const halves = devices.filter((d) => d.model.pair);
  const kind = (d: DeviceInfo) => d.model.pair!.kind;
  const peerOf = new Map<string, DeviceInfo>();
  const pairs: DevicePair[] = [];
  const links: NewLink[] = [];
  const keepalive = (x: DeviceInfo, y: DeviceInfo) => owns(y, x.model.pair!.keepalive?.destination);
  const cabled = (x: DeviceInfo, y: DeviceInfo) =>
    cables.some(
      (l) =>
        (l.kind === 'lag' || l.kind === 'cable') &&
        ((l.a.node === x.key && l.b.node === y.key) ||
          (l.a.node === y.key && l.b.node === x.key)) &&
        [l.a, l.b].some((end) => {
          const link = (end.node === x.key ? x : y).model.pair!.peerLink;
          return !!link && link === end.interface;
        }),
    );
  // A VSX pair without its system MAC has nothing to compare.
  const same = (x: DeviceInfo, y: DeviceInfo) =>
    !!x.model.pair!.domain && x.model.pair!.domain === y.model.pair!.domain;
  // From the surest to the least sure.
  for (const test of [
    (x: DeviceInfo, y: DeviceInfo) => keepalive(x, y) && keepalive(y, x) && same(x, y),
    (x: DeviceInfo, y: DeviceInfo) => cabled(x, y),
    (x: DeviceInfo, y: DeviceInfo) => keepalive(x, y) && keepalive(y, x),
    (x: DeviceInfo, y: DeviceInfo) => (keepalive(x, y) || keepalive(y, x)) && same(x, y),
  ]) {
    for (const x of halves) {
      if (peerOf.has(x.key)) continue;
      const found = halves.filter(
        (y) => y !== x && kind(y) === kind(x) && !peerOf.has(y.key) && test(x, y),
      );
      // More than one: the same addresses in two sites, and nothing says which.
      if (found.length !== 1) continue;
      const y = found[0]!;
      peerOf.set(x.key, y);
      peerOf.set(y.key, x);
      const [a, b] = x.key < y.key ? [x, y] : [y, x];
      pairs.push({ kind: a.model.pair!.kind, domain: a.model.pair!.domain, a: a.key, b: b.key });
      const la = a.iface(a.model.pair!.peerLink);
      const lb = b.iface(b.model.pair!.peerLink);
      if (!la || !lb) continue;
      links.push({
        kind: la.kind === 'lag' || lb.kind === 'lag' ? 'lag' : 'cable',
        a: { node: a.key, context: a.contextOf(la), interface: la.name },
        b: { node: b.key, context: b.contextOf(lb), interface: lb.name },
        sources: [
          {
            kind: a.model.pair!.kind,
            device: a.key,
            text: a.model.pair!.domain,
            evidence: [
              ...configEvidence(a.key, a.model.pair!.src),
              ...configEvidence(b.key, b.model.pair!.src),
            ],
          },
        ],
        // The members in their order, the first with the first, until LLDP or CDP say more.
        ...(la.members?.length
          ? {
              cables: la.members.map((port, i) => ({
                a: port,
                ...(lb.members?.[i] ? { b: lb.members[i] } : {}),
                verified: false,
              })),
            }
          : {}),
      });
    }
  }
  return {
    pairs: pairs.sort((x, y) => x.a.localeCompare(y.a)),
    links,
    alone: halves.filter((d) => !peerOf.has(d.key)).map((d) => d.key),
  };
}

/** The interface of the other switch of the pair in the same LAG across the two. */
export function sameLag(peer: DeviceInfo, lag: Interface): Interface | undefined {
  return lag.mclag && peer.model.interfaces.find((i) => i.mclag?.id === lag.mclag!.id);
}

// ---- Checks ---------------------------------------------------------------------------

export type AddProblem = (
  code: ProblemCode,
  severity: Severity,
  devices: string[],
  values: Record<string, string>,
  evidence: LinkEvidence[],
  options?: { link?: string; key?: string; unverified?: boolean },
) => Problem;

/** What the pair is called, for the messages: they say "vPC" or "VSX" (#79). */
const kindOf = (d: DeviceInfo) => ({ kind: d.model.pair!.kind });

const own = (d: DeviceInfo, item: { src: Interface['src'] } | undefined) =>
  item ? configEvidence(d.key, item.src) : [];

/** The VLANs of a port, tagged and not, among those the switch has. */
function carried(d: DeviceInfo, sp: Switchport | undefined): Set<number> {
  const out = new Set<number>();
  if (!sp || sp.mode === 'routed') return out;
  if (sp.mode === 'access') {
    if (sp.accessVlan !== undefined) out.add(sp.accessVlan);
    return out;
  }
  for (const v of d.model.vlans)
    if (vlanSetHas(sp.allowed, v.id) || vlanSetHas(sp.untagged, v.id)) out.add(v.id);
  return out;
}

const list = (vlans: Iterable<number>) => [...vlans].sort((x, y) => x - y).join(', ');
const minus = (x: ReadonlySet<number>, y: ReadonlySet<number>) =>
  new Set([...x].filter((v) => !y.has(v)));

/** The VLANs written for a port: a VLAN allowed on one side only counts even if nobody made it. */
function allowedOnly(x: VlanSet | undefined, y: VlanSet | undefined): number[] {
  if (!x || !y) return [];
  const out: number[] = [];
  for (let v = 1; v <= 4094; v++) if (vlanSetHas(x, v) && !vlanSetHas(y, v)) out.push(v);
  return out;
}

export function checkPairs(
  pairs: readonly DevicePair[],
  alone: readonly string[],
  byKey: ReadonlyMap<string, DeviceInfo>,
  add: AddProblem,
): void {
  for (const key of alone) {
    const d = byKey.get(key)!;
    const pair = d.model.pair!;
    add(
      'pair-peer-missing',
      'info',
      [key],
      {
        ...kindOf(d),
        device: d.input.hostname,
        domain: pair.domain,
        ip: pair.keepalive?.destination ?? '',
      },
      own(d, pair),
    );
  }
  for (const d of byKey.values()) {
    if (!d.model.pair) continue;
    if (!d.model.pair.peerLink)
      add(
        'pair-peer-link',
        'error',
        [d.key],
        { ...kindOf(d), device: d.input.hostname, domain: d.model.pair.domain },
        own(d, d.model.pair),
      );
    checkPeerLinkVlans(d, add);
    checkState(d, add);
  }
  for (const pair of pairs) checkPair(byKey.get(pair.a)!, byKey.get(pair.b)!, add);
}

function checkPair(da: DeviceInfo, db: DeviceInfo, add: AddProblem): void {
  const pa = da.model.pair!;
  const pb = db.model.pair!;
  const names = { ...kindOf(da), a: da.input.hostname, b: db.input.hostname };
  const both = [da.key, db.key];
  if (pa.domain !== pb.domain)
    add(
      'pair-domain',
      'error',
      both,
      { ...names, valueA: pa.domain || '—', valueB: pb.domain || '—' },
      [...own(da, pa), ...own(db, pb)],
    );
  // VSX: one switch is primary and the other secondary, or the pair does not form (#79).
  if (pa.role && pa.role === pb.role)
    add('pair-role', 'error', both, { ...names, value: pa.role }, [...own(da, pa), ...own(db, pb)]);
  for (const [x, y] of [
    [da, db],
    [db, da],
  ] as const) {
    const k = x.model.pair!.keepalive;
    if (k && owns(y, k.destination)) continue;
    add(
      'pair-keepalive',
      'warning',
      [x.key, y.key],
      {
        ...kindOf(x),
        device: x.input.hostname,
        peer: y.input.hostname,
        ip: k?.destination ?? '',
      },
      [...own(x, k ?? x.model.pair), ...own(y, y.iface('mgmt0') ?? y.iface('mgmt'))],
      { key: x.key },
    );
  }

  // The LAGs across the two switches.
  for (const [x, y] of [
    [da, db],
    [db, da],
  ] as const) {
    for (const lag of x.model.interfaces) {
      if (!lag.mclag || sameLag(y, lag)) continue;
      add(
        'pair-lag-one-side',
        'warning',
        [x.key, y.key],
        {
          ...kindOf(x),
          device: x.input.hostname,
          peer: y.input.hostname,
          id: lag.mclag.id,
          port: lag.name,
          description: lag.description ?? '',
        },
        own(x, lag),
        { key: `${x.key}|${lag.mclag.id}` },
      );
    }
  }
  for (const la of da.model.interfaces) {
    const lb = la.mclag && sameLag(db, la);
    if (!la.mclag || !lb) continue;
    const values = { ...names, id: la.mclag.id, portA: la.name, portB: lb.name };
    const evidence = [...own(da, la), ...own(db, lb)];
    const sa = la.switchport;
    const sb = lb.switchport;
    const trunk = sa?.mode === 'trunk' && sb?.mode === 'trunk';
    // What must be the same or the LAG is suspended on one of the two switches.
    const options: [string, string | number | undefined, string | number | undefined][] = [
      ['mode', sa?.mode, sb?.mode],
      ...(trunk
        ? ([['native', sa.nativeVlan ?? 1, sb.nativeVlan ?? 1]] as [string, number, number][])
        : []),
      ...(sa?.mode === 'access' && sb?.mode === 'access'
        ? ([['access', sa.accessVlan ?? 1, sb.accessVlan ?? 1]] as [string, number, number][])
        : []),
      ['mtu', la.mtu ?? 1500, lb.mtu ?? 1500],
    ];
    for (const [what, a, b] of options) {
      if (a === undefined || b === undefined || a === b) continue;
      add(
        'pair-lag-mode',
        'error',
        both,
        { ...values, what, valueA: String(a), valueB: String(b) },
        evidence,
        { key: `${both.join(',')}|${la.mclag.id}|${what}` },
      );
    }
    if (!trunk) continue;
    const onlyA = allowedOnly(sa.allowed, sb.allowed);
    const onlyB = allowedOnly(sb.allowed, sa.allowed);
    if (onlyA.length > 0 || onlyB.length > 0)
      add(
        'pair-lag-vlans',
        'warning',
        both,
        { ...values, onlyA: ranges(onlyA) || '—', onlyB: ranges(onlyB) || '—' },
        evidence,
        { key: `${both.join(',')}|${la.mclag.id}` },
      );
  }

  // The gateways of the VLANs: the same virtual address on both.
  for (const ia of da.model.interfaces) {
    if (ia.kind !== 'svi' || ia.shutdown) continue;
    const ib = db.iface(ia.name);
    if (!ib || ib.shutdown) continue;
    const of = (i: Interface) =>
      (i.virtualIps ?? [])
        .map((v) =>
          v.protocol === 'active-gateway'
            ? [v.ip, v.mac].filter(Boolean).join(' ')
            : `${v.protocol.toUpperCase()} ${v.group}: ${v.ip}`,
        )
        .sort();
    const [va, vb] = [of(ia).join(', '), of(ib).join(', ')];
    if (va === vb) continue;
    add(
      'pair-virtual-ip',
      'warning',
      both,
      { ...names, port: ia.name, valueA: va || '—', valueB: vb || '—' },
      [...own(da, ia), ...own(db, ib)],
      { key: `${both.join(',')}|${ia.name}` },
    );
  }
}

/** The VLANs of the LAGs across the pair that its peer-link does not carry. */
function checkPeerLinkVlans(d: DeviceInfo, add: AddProblem): void {
  const link = d.iface(d.model.pair!.peerLink);
  if (!link?.switchport) return;
  const needed = new Set<number>();
  for (const i of d.model.interfaces)
    if (i.mclag && !i.shutdown) for (const v of carried(d, i.switchport)) needed.add(v);
  const absent = minus(needed, carried(d, link.switchport));
  if (absent.size === 0) return;
  add(
    'pair-peer-link-vlans',
    'warning',
    [d.key],
    { ...kindOf(d), device: d.input.hostname, port: link.name, vlans: list(absent) },
    own(d, link),
  );
}

/** What the switch says of its pair ("show vpc", "show vsx status"). */
function checkState(d: DeviceInfo, add: AddProblem): void {
  const s = d.state?.pair;
  if (!s || !d.model.pair) return;
  const at = (
    what: 'peer' | 'keepalive' | 'consistency' | 'lag',
    severity: Severity,
    text: string,
    item: { src: Interface['src']; file?: string } = s,
    extra: Record<string, string> = {},
    key = '',
  ) =>
    add(
      'pair-state',
      severity,
      [d.key],
      { ...kindOf(d), device: d.input.hostname, what, state: text, ...extra },
      showEvidence(d.key, item),
      { key: `${d.key}|${what}|${key}` },
    );
  if (s.peerUp === false) at('peer', 'error', s.peerText ?? '');
  if (s.keepaliveUp === false) at('keepalive', 'warning', s.keepaliveText ?? '');
  if (s.consistent === false) at('consistency', 'error', s.consistencyText ?? '');
  for (const lag of s.lags) {
    if (lag.up && lag.consistent !== false) continue;
    // A LAG that is off in the configuration is down on purpose.
    if (d.iface(lag.port)?.shutdown) continue;
    at(
      'lag',
      'warning',
      lag.consistent === false && lag.reason ? `${lag.statusText}, ${lag.reason}` : lag.statusText,
      { src: lag.src, file: lag.file ?? s.file },
      { id: lag.id, port: lag.port },
      lag.id,
    );
  }
}

/** "10, 20-25". */
function ranges(vlans: readonly number[]): string {
  const out: string[] = [];
  for (let i = 0; i < vlans.length; i++) {
    const start = vlans[i]!;
    while (vlans[i + 1] === vlans[i]! + 1) i++;
    out.push(vlans[i] === start ? String(start) : `${start}-${vlans[i]}`);
  }
  return out.join(', ');
}
