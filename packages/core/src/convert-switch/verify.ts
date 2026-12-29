// Verification of the conversion of a switch (#96): the new configuration is read again as the
// app reads any backup of that system (every line understood), then every port of the old
// switches is compared with the one it became, and VLANs, addresses, routes and access lists with
// what was meant. A difference that the list of items explains is expected.
//
// For a Meraki (#124) there is no text to read: its calls make a network, and the switch is the one
// the reader of the Meraki networks finds in it. For a FortiSwitch managed by a FortiGate (#137) the
// commands are read after what the FortiGate has already, and the switch is the one it manages.

import { analyzeText } from '../analyze';
import { buildModel, modelHints } from '../drivers';
import type { DeviceModel, Interface } from '../model/types';
import { formatPrefix, networkOf } from '../model/ip';
import { managedSwitchModel } from '../model/managed';
import { formatVlanSet } from '../model/vlans';
import { splitLines } from '../text';
import { MERAKI_LAYERS } from '../drivers/meraki';
import { aclLines, convertAcl, groupEntries } from './acl';
import { lagMode } from './convert';
import { fortilinkPrelude } from './fortilink';
import { readMeraki } from './meraki';
import { fixedSpeed, isAccess, layer2 } from './layer2';
import {
  type NewInterface,
  type NewNetworkRule,
  type SwitchConversion,
  type SwitchReasonCode,
  type SwitchSource,
} from './types';

export const PORT_FIELDS = [
  'state',
  'description',
  'untagged',
  'tagged',
  'voice',
  'lag',
  'edge',
  'bpduguard',
  'dot1x',
  'security',
  'poe',
  'speed',
  'mtu',
  'acl',
] as const;
export type PortField = (typeof PORT_FIELDS)[number];

export interface PortDifference {
  field: PortField;
  source: string;
  target: string;
  /** One of the reasons of the port says it. */
  expected: boolean;
}

export interface PortCheck {
  device: string;
  port: string;
  target: string;
  differences: PortDifference[];
  outcome: 'same' | 'expected' | 'different';
}

export type SwitchCheckKind =
  | 'vlan'
  | 'svi'
  | 'loopback'
  | 'management'
  | 'lag'
  | 'route'
  | 'acl'
  | 'object-group'
  | 'routing'
  | 'policy'
  | 'pair';

/** An element of the new configuration, as it was meant and as it is read. */
export interface SwitchCheck {
  kind: SwitchCheckKind;
  name: string;
  meant: string;
  read: string;
  same: boolean;
}

export interface SwitchVerification {
  /** Recognized as a configuration of the system it is written for. */
  recognized: boolean;
  lines: number;
  /** Lines the reader does not understand (1-based). */
  unknownLines: number[];
  ports: PortCheck[];
  checks: SwitchCheck[];
  summary: { ports: number; same: number; expected: number; different: number; checks: number };
  /** The model of the new configuration, for the views. */
  model: DeviceModel | null;
}

/** The reasons that explain a difference in a field. */
const EXPLAINED: Partial<Record<PortField, readonly SwitchReasonCode[]>> = {
  description: ['description-cut'],
  untagged: ['multi-untagged', 'native-tagged', 'lag-differs', 'routed-port', 'port-empty'],
  tagged: [
    'multi-untagged',
    'native-tagged',
    'lag-differs',
    'routed-port',
    'port-empty',
    'vlan-unlisted',
  ],
  poe: ['poe-lost'],
  mtu: ['mtu-capped', 'mtu-network', 'mtu-switch', 'mtu-managed'],
  acl: ['acl-binding', 'acl-port', 'acl-ports'],
  state: ['routed-port', 'port-empty', 'lag-off'],
  lag: ['lag-lacp', 'lag-limit', 'lag-single'],
  edge: ['edge-auto', 'lag-single'],
  dot1x: ['dot1x-policy', 'security-lost'],
  security: ['security-list', 'security-lost', 'mac-limit'],
  speed: ['speed-auto'],
};

type Facts = Record<PortField, string>;

/** What a port does, in words that do not depend on the vendor. */
function portFacts(
  model: DeviceModel,
  i: Interface,
  lag: string,
  aclIn: string | undefined,
  aclOut: string | undefined,
): Facts {
  const l2 = layer2(model, i);
  const own = i.lag ? model.interfaces.find((x) => x.name === i.lag!.group) : undefined;
  const access = l2 && isAccess(model, i, l2);
  const ps = i.portSecurity;
  const mtu = i.mtu ?? own?.mtu;
  const speed = fixedSpeed(i.speed);
  return {
    state: i.shutdown ? 'off' : 'on',
    description: i.description ?? '',
    untagged: l2 && !l2.blocked && l2.untagged !== undefined ? String(l2.untagged) : '',
    tagged: !l2 ? '' : l2.tagged.all ? 'all' : formatVlanSet(l2.tagged),
    voice: typeof access === 'number' ? String(access) : '',
    lag: lag && `${lag} (${lagMode(i.lag?.mode)})`,
    edge: i.lag ? '' : i.stp?.portfast ? 'on' : '',
    bpduguard: i.lag ? '' : i.stp?.bpduguard ? 'on' : '',
    dot1x: i.lag
      ? ''
      : [...(i.dot1x?.dot1x ? ['802.1X'] : []), ...(i.dot1x?.mab ? ['MAC'] : [])].join(' + '),
    security:
      ps?.enabled && !i.lag
        ? [
            ps.maximum ?? '',
            ps.sticky ? 'sticky' : '',
            ...ps.macs.map((m) => m.mac).sort((a, b) => a.localeCompare(b)),
          ]
            .filter((x) => x !== '')
            .join(' ') || 'on'
        : '',
    poe: i.poe?.mode === 'never' ? 'off' : '',
    speed: speed ? `${speed}${/half/.test(`${i.speed} ${i.duplex}`) ? ' half' : ''}` : '',
    mtu: mtu && mtu !== 1500 ? String(mtu) : '',
    acl: i.lag ? '' : [aclIn ? `in ${aclIn}` : '', aclOut ? `out ${aclOut}` : ''].join(' ').trim(),
  };
}

function comparePorts(
  result: SwitchConversion,
  sources: readonly SwitchSource[],
  model: DeviceModel,
): PortCheck[] {
  const out: PortCheck[] = [];
  const items = new Map(result.items.map((i) => [`${i.kind}|${i.device}|${i.source}`, i]));
  const poe = new Map(result.target.ports.map((p) => [p.name, p.poe]));
  for (const p of result.ports) {
    const item = items.get(`port|${p.device}|${p.port}`);
    const source = sources.find((s) => s.key === p.device)?.model;
    const i = source?.interfaces.find((x) => x.name === p.port);
    if (!item?.target || !source || !i) continue;
    // The FortiGate sets up the port of its cable: nothing is written for it.
    if (item.reasons.some((r) => r.code === 'fortilink-cable')) continue;
    const check: PortCheck = {
      device: p.device,
      port: p.port,
      target: item.target,
      differences: [],
      outcome: 'same',
    };
    out.push(check);
    const found = model.interfaces.find((x) => x.name === item.target);
    const lagItem = i.lag && items.get(`lag|${p.device}|${i.lag.group}`);
    const bindings = (direction: 'in' | 'out') =>
      source.contexts[0]?.acls.find((a) =>
        a.bindings.some(
          (b) => b.kind === 'interface' && b.interface === i.name && b.direction === direction,
        ),
      )?.name;
    const acl = (name: string | undefined) =>
      name && (items.get(`acl|${p.device}|${name}`)?.target ?? name);
    const a = portFacts(
      source,
      i,
      lagItem?.target ?? '',
      acl(bindings('in')),
      acl(bindings('out')),
    );
    const b: Facts = found
      ? portFacts(model, found, found.lag?.group ?? '', found.aclIn, found.aclOut)
      : portFacts(
          model,
          { name: '', kind: 'physical', shutdown: true, ipv4: [], src: [] },
          '',
          '',
          '',
        );
    // Without PoE on the new port there is nothing to turn off; and a port that never had it says
    // so on some systems.
    if (!poe.get(item.target)) {
      a.poe = item.reasons.some((r) => r.code === 'poe-lost') ? 'on' : '';
      b.poe = '';
    } else if (result.calls && found) b.poe = found.poe ? '' : 'off';
    const reasons = [...item.reasons, ...(lagItem?.reasons ?? [])].map((r) => r.code);
    for (const field of PORT_FIELDS) {
      if (a[field] === b[field]) continue;
      check.differences.push({
        field,
        source: a[field],
        target: b[field],
        expected: (EXPLAINED[field] ?? []).some((c) => reasons.includes(c)),
      });
    }
    if (check.differences.length > 0)
      check.outcome = check.differences.every((d) => d.expected) ? 'expected' : 'different';
  }
  return out;
}

const addressText = (
  i: Pick<
    Interface,
    'shutdown' | 'ipv4' | 'dhcpClient' | 'vrf' | 'helperAddresses' | 'virtualIps'
  > & {
    aclIn?: string | undefined;
    aclOut?: string | undefined;
    ospf?: { area?: string; cost?: number; passive?: boolean } | undefined;
  },
): string =>
  [
    i.shutdown ? 'off' : '',
    i.vrf ? `vrf ${i.vrf}` : '',
    i.dhcpClient ? 'dhcp' : '',
    ...i.ipv4.map((a) => `${a.ip}/${a.prefix}${a.secondary ? ' secondary' : ''}`),
    ...(i.virtualIps ?? []).map((v) =>
      [
        v.protocol,
        v.group ?? '',
        v.ip,
        v.secondary ? 'secondary' : '',
        v.priority ?? '',
        v.preempt ? 'preempt' : '',
        v.mac ?? '',
      ]
        .filter((x) => x !== '')
        .join(' '),
    ),
    ...(i.helperAddresses ?? []).map((h) => `helper ${h}`),
    i.aclIn ? `in ${i.aclIn}` : '',
    i.aclOut ? `out ${i.aclOut}` : '',
    i.ospf
      ? `ospf ${i.ospf.area}${i.ospf.cost !== undefined ? ` ${i.ospf.cost}` : ''}${i.ospf.passive ? ' passive' : ''}`
      : '',
  ]
    .filter((x) => x !== '')
    .join(', ');

const meantText = (i: NewInterface): string =>
  addressText({
    shutdown: i.shutdown,
    ipv4: i.l3?.addresses ?? [],
    ...(i.l3?.dhcp ? { dhcpClient: true } : {}),
    ...(i.l3?.vrf ? { vrf: i.l3.vrf } : {}),
    helperAddresses: i.l3?.helpers ?? [],
    virtualIps: (i.l3?.gateways ?? []).map((g) => ({ ...g, src: [] })),
    ...(i.aclIn ? { aclIn: i.aclIn } : {}),
    ...(i.aclOut ? { aclOut: i.aclOut } : {}),
    ...(i.l3?.ospf ? { ospf: i.l3.ospf } : {}),
  });

function readText(model: DeviceModel, name: string): string {
  const i = model.interfaces.find((x) => x.name === name);
  if (!i) return '';
  const at = model.contexts[0]?.routing.ospf
    .flatMap((o) => o.interfaces)
    .find((x) => x.name === name);
  return addressText({
    ...i,
    ospf: at && {
      ...(at.area !== undefined ? { area: at.area } : {}),
      ...(at.cost !== undefined ? { cost: at.cost } : {}),
      passive: at.passive && i.kind !== 'loopback',
    },
  });
}

/** A Meraki: its access list is of the network, and its VLANs have no list. */
function compareMeraki(
  result: SwitchConversion,
  network: DeviceModel,
  check: (kind: SwitchCheckKind, name: string, meant: string, read: string) => void,
) {
  const c = result.next;
  if (c.cloud) {
    const { address } = c.cloud;
    const [d] = network.managedSwitches!;
    check('management', 'Management', address?.ip ?? 'dhcp', d!.ip ?? 'dhcp');
  }
  const rules = new Map<string, string[]>();
  for (const r of c.rules ?? [])
    rules.set(`VLAN ${r.vlan}`, [
      ...(rules.get(`VLAN ${r.vlan}`) ?? []),
      [r.policy, serviceText(r), r.srcCidr, '->', r.dstCidr].join(' '),
    ]);
  const read = network.contexts[0]!.policies.filter((p) => p.ruleset === MERAKI_LAYERS.switches);
  for (const [vlan, lines] of rules)
    check(
      'acl',
      vlan,
      lines.join('\n'),
      read
        .filter((p) => p.appliedTo?.includes(vlan))
        .map((p) => (p.text ?? '').replace(/^ACL \d+ /, ''))
        .join('\n'),
    );
}

const serviceText = (r: NewNetworkRule) =>
  r.protocol === 'any'
    ? 'any'
    : `${r.protocol}/${r.dstPort === 'any' ? '*' : r.dstPort}${r.srcPort === 'any' ? '' : ` (${r.srcPort})`}`;

/** The VLANs, the addresses, the routes and the policies of the FortiGate (#137). */
function compareFortilink(
  result: SwitchConversion,
  fortigate: DeviceModel,
  check: (kind: SwitchCheckKind, name: string, meant: string, read: string) => void,
) {
  const c = result.next;
  const f = c.fortilink!;
  const ctx = fortigate.contexts[0]!;
  const parts = (...list: (string | number | undefined)[]) =>
    list.filter((x) => x !== undefined && x !== '').join(' ');
  for (const v of f.vlans) {
    if (v.existing) continue;
    const found = fortigate.interfaces.find((i) => i.name === v.name);
    check(
      'vlan',
      v.name,
      parts(v.id, f.name, v.alias),
      parts(found?.vlanId, found?.parent, found?.alias),
    );
  }
  for (const i of c.svis) check('svi', i.name, meantText(i), readText(fortigate, i.name));
  const route = (r: {
    gateway?: string;
    device?: string;
    blackhole?: boolean;
    distance?: number;
    // Without a word it is 10.
  }) => parts(r.blackhole ? 'blackhole' : r.gateway, r.device, r.distance ?? 10);
  for (const r of c.routes) {
    const dst = formatPrefix(networkOf(r));
    const read = ctx.routing.statics.filter((x) => formatPrefix(x.dst) === dst).map(route);
    check('route', dst, route(r), read.find((x) => x === route(r)) ?? read[0] ?? '');
  }
  f.policies.forEach((p, n) => {
    const read = ctx.policies[n];
    const text = (x: {
      srcintf: string[];
      dstintf: string[];
      srcaddr: string[];
      dstaddr: string[];
      service: string[];
      action: string;
      off: boolean;
    }) =>
      [
        x.off ? 'off' : 'on',
        x.action,
        x.srcintf.join(' '),
        x.srcaddr.join(' '),
        '->',
        x.dstintf.join(' '),
        x.dstaddr.join(' '),
        x.service.join(' '),
      ].join(', ');
    check(
      'policy',
      p.name ?? '',
      text({ ...p, off: !!p.disabled }),
      read ? text({ ...read, off: !read.enabled }) : '',
    );
  });
  const names = (list: readonly { name: string }[]) => list.map((x) => x.name).join(', ');
  const same = <T extends { name: string }>(own: readonly T[], read: readonly { name: string }[]) =>
    names(own.filter((x) => read.some((y) => y.name === x.name)));
  if (f.addresses.length > 0)
    check('object-group', 'firewall address', names(f.addresses), same(f.addresses, ctx.addresses));
  for (const g of f.addressGroups)
    check(
      'object-group',
      g.name,
      g.members.join(', '),
      ctx.addressGroups.find((x) => x.name === g.name)?.members.join(', ') ?? '',
    );
  if (f.services.length > 0)
    check(
      'object-group',
      'firewall service custom',
      names(f.services),
      same(f.services, ctx.services),
    );
}

function compareRest(
  result: SwitchConversion,
  model: DeviceModel,
  network: DeviceModel | undefined,
): SwitchCheck[] {
  const out: SwitchCheck[] = [];
  const c = result.next;
  const ctx = model.contexts[0]!;
  const check = (kind: SwitchCheckKind, name: string, meant: string, read: string) =>
    out.push({ kind, name, meant, read, same: meant === read });
  if (network && !c.fortilink) compareMeraki(result, network, check);
  for (const v of c.vlans) {
    if (v.id === 1 || network) continue;
    const found = model.vlans.find((x) => x.id === v.id && !x.implicit);
    check(
      'vlan',
      String(v.id),
      `${v.id} ${v.name ?? ''}`.trim(),
      found ? `${found.id} ${found.name ?? ''}`.trim() : '',
    );
  }
  for (const l of c.lags) {
    const found = model.interfaces.find((i) => i.name === l.name);
    check(
      'lag',
      l.name,
      `${[...l.members].sort().join(', ')}${l.multiChassis ? ' multi-chassis' : ''}`,
      `${[...(found?.members ?? [])].sort().join(', ')}${found?.mclag ? ' multi-chassis' : ''}`,
    );
  }
  if (network && c.fortilink) {
    compareFortilink(result, network, check);
    return out;
  }
  for (const i of c.svis) check('svi', i.name, meantText(i), readText(model, i.name));
  for (const i of c.loopbacks) check('loopback', i.name, meantText(i), readText(model, i.name));
  if (c.management)
    check(
      'management',
      c.management.name,
      meantText(c.management),
      readText(model, c.management.name),
    );
  for (const i of [...c.ports, ...c.lags])
    if (i.l3 && !i.l2) check('svi', i.name, meantText(i), readText(model, i.name));

  const route = (r: {
    vrf?: string | undefined;
    gateway?: string | undefined;
    device?: string | undefined;
    blackhole?: boolean | undefined;
    distance?: number | undefined;
  }) =>
    `${r.blackhole ? 'blackhole' : (r.gateway ?? r.device ?? '')}${r.vrf ? ` vrf ${r.vrf}` : ''}${r.distance !== undefined && r.distance !== 1 ? ` ${r.distance}` : ''}`;
  for (const r of c.routes) {
    const meant = route(r);
    const found = ctx.routing.statics
      .filter((x) => x.dst.ip === r.ip && x.dst.prefix === r.prefix)
      .map(route);
    check('route', `${r.ip}/${r.prefix}`, meant, found.includes(meant) ? meant : (found[0] ?? ''));
  }
  const groups = new Map(ctx.objectGroups.map((g) => [g.name, g.name]));
  for (const a of c.acls) {
    const found = ctx.acls.find((x) => x.name === a.name);
    const read = found && convertAcl(found, a.name, ctx.objectGroups, groups, c.target.os);
    check(
      'acl',
      a.name,
      aclLines(a).join('\n'),
      read ? [...aclLines(read.acl), ...read.lost].join('\n') : '',
    );
  }
  for (const g of c.objectGroups) {
    const found = ctx.objectGroups.find((x) => x.name === g.name);
    const text = (list: typeof g.entries) =>
      list.map((e) => (e.kind === 'host' ? e.ip : `${e.ip}/${e.prefix}`)).join(', ');
    check(
      'object-group',
      g.name,
      text(g.entries),
      found ? text(groupEntries(found, ctx.objectGroups) ?? []) : '',
    );
  }
  for (const o of c.ospf) {
    // Its areas are those of the interfaces, checked with them.
    if (network) continue;
    const found = ctx.routing.ospf.find((x) => x.process === o.process);
    const text = (id: string | undefined, redistribute: string[], origin: boolean | undefined) =>
      [id ?? '', ...redistribute, origin ? 'default' : ''].filter(Boolean).join(', ');
    check(
      'routing',
      `OSPF ${o.process}`,
      text(o.routerId, o.redistribute, o.defaultOriginate),
      found
        ? text(
            found.routerId,
            found.redistribute.map((r) => r.protocol),
            found.defaultOriginate,
          )
        : '',
    );
  }
  if (c.pair) {
    const p = model.pair;
    const text = (mac: string, role: string | undefined, link: string | undefined, peer?: string) =>
      [mac, role, link, peer].filter(Boolean).join(', ');
    check(
      'pair',
      'VSX',
      text(c.pair.systemMac, c.pair.role, c.pair.peerLink, c.pair.keepalive?.destination),
      p ? text(p.domain, p.role, p.peerLink, p.keepalive?.destination) : '',
    );
  }
  return out;
}

function readConfig(
  lines: string[],
  result: SwitchConversion,
): { model: DeviceModel; network?: DeviceModel } | null {
  const { tree, detection } = analyzeText(result.config);
  if (detection.kind.value !== 'config' || detection.os?.value !== result.target.os) return null;
  const model = buildModel(lines, tree, modelHints(detection));
  return model && { model };
}

/** The commands for a FortiGate, read after what it has already (#137). */
function readFortilink(
  result: SwitchConversion,
): { model: DeviceModel; network: DeviceModel; before: number } | null {
  const prelude = fortilinkPrelude(result.next);
  const text = [...prelude, result.config].join('\n');
  const { tree, detection } = analyzeText(text);
  if (detection.os?.value !== 'fortios') return null;
  const network = buildModel(splitLines(text), tree, modelHints(detection));
  const own = network?.managedSwitches?.[0];
  return network && own
    ? { network, model: managedSwitchModel(network, own), before: prelude.length }
    : null;
}

/** Reads the new configuration again and compares it with the old switches. */
export function verifySwitch(
  result: SwitchConversion,
  sources: readonly SwitchSource[],
): SwitchVerification {
  const lines = splitLines(result.config);
  const read: { model: DeviceModel; network?: DeviceModel; before?: number } | null = result.calls
    ? readMeraki(result.target, result.calls)
    : result.next.fortilink
      ? readFortilink(result)
      : readConfig(lines, result);
  const recognized = read !== null;
  const model = read?.model ?? null;
  const ports = model ? comparePorts(result, sources, model) : [];
  const checks = model ? compareRest(result, model, read?.network) : [];
  const count = (o: PortCheck['outcome']) => ports.filter((p) => p.outcome === o).length;
  return {
    recognized,
    lines: lines.length,
    // The lines before the commands are not of the user.
    unknownLines: ((read?.network ?? model)?.coverage.unknownLines ?? []).map(
      (l) => l - (read?.before ?? 0),
    ),
    ports,
    checks,
    summary: {
      ports: ports.length,
      same: count('same'),
      expected: count('expected'),
      different: count('different') + checks.filter((c) => !c.same).length,
      checks: checks.length,
    },
    model,
  };
}
