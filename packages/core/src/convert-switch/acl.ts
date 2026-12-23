// Access lists in one form for every switch (#96): numbers for protocols and ports, addresses as
// networks, no name of a vendor. The two systems write them in their own words, and the
// verification reads them back in the same form.

import { ICMP_TYPES, portNumber, protocolNumber } from '../analysis/flow';
import { intToIp, ipToInt, wildcardToPrefix } from '../model/ip';
import type { Acl, AclEntry, AddressMatch, ObjectGroup, PortMatch } from '../model/types';
import type {
  AclAddress,
  AclPort,
  NewAcl,
  NewAclRule,
  NewObjectGroup,
  SwitchTargetOs,
} from './types';

/** The networks that cover a range of addresses exactly. */
export function rangeToPrefixes(from: string, to: string): { ip: string; prefix: number }[] {
  let start = ipToInt(from);
  const end = ipToInt(to);
  const out: { ip: string; prefix: number }[] = [];
  if (start === null || end === null) return out;
  while (start <= end && out.length < 64) {
    let prefix = 32;
    while (prefix > 0) {
      const size = 2 ** (32 - (prefix - 1));
      if (start % size !== 0 || start + size - 1 > end) break;
      prefix--;
    }
    out.push({ ip: intToIp(start), prefix });
    start += 2 ** (32 - prefix);
  }
  return out;
}

/** The addresses of a group, with those of the groups inside it; null: it says something else. */
export function groupEntries(
  group: ObjectGroup,
  groups: readonly ObjectGroup[],
  seen: ReadonlySet<string> = new Set(),
): NewObjectGroup['entries'] | null {
  if (group.type !== 'network' || seen.has(group.name)) return null;
  const out: NewObjectGroup['entries'] = [];
  for (const e of group.entries) {
    if (e.kind === 'host') out.push({ kind: 'host', ip: e.ip });
    else if (e.kind === 'subnet')
      out.push(
        e.prefix === 32
          ? { kind: 'host', ip: e.ip }
          : { kind: 'subnet', ip: e.ip, prefix: e.prefix },
      );
    else if (e.kind === 'range')
      out.push(
        ...rangeToPrefixes(e.from, e.to).map((p) =>
          p.prefix === 32
            ? ({ kind: 'host', ip: p.ip } as const)
            : ({ kind: 'subnet', ...p } as const),
        ),
      );
    else if (e.kind === 'group') {
      const inner = groups.find((g) => g.name === e.name);
      const entries = inner && groupEntries(inner, groups, new Set([...seen, group.name]));
      if (!entries) return null;
      out.push(...entries);
    } else return null;
  }
  return out;
}

function address(
  match: AddressMatch | undefined,
  groups: ReadonlyMap<string, string>,
): AclAddress | null {
  if (!match || match.kind === 'any') return { kind: 'any' };
  if (match.kind === 'host') return { kind: 'host', ip: match.ip };
  const network = (ip: string, prefix: number): AclAddress => {
    if (prefix === 0) return { kind: 'any' };
    if (prefix === 32) return { kind: 'host', ip };
    const base = ipToInt(ip);
    return base === null
      ? { kind: 'any' }
      : { kind: 'subnet', ip: intToIp(base - (base % 2 ** (32 - prefix))), prefix };
  };
  if (match.kind === 'subnet') return network(match.ip, match.prefix);
  if (match.kind === 'wildcard') {
    const prefix = wildcardToPrefix(match.wildcard);
    return prefix === null
      ? { kind: 'wildcard', ip: match.ip, wildcard: match.wildcard }
      : network(match.ip, prefix);
  }
  if (match.kind === 'object-group') {
    const name = groups.get(match.name);
    return name ? { kind: 'group', name } : null;
  }
  return null;
}

const portOf = (match: PortMatch): AclPort | null => {
  const ports = match.ports.map(portNumber);
  return ports.length > 0 && ports.every((p) => p !== undefined)
    ? { op: match.op, ports: ports as number[] }
    : null;
};

/** The protocols and ports of a condition: a group of services becomes more of them. */
function services(
  entry: Omit<AclEntry, 'src'>,
  source: readonly ObjectGroup[],
): { protocol: number; destination?: AclPort }[] | null {
  const named = /^object-group:(.+)$/.exec(entry.protocol ?? '')?.[1];
  if (named) {
    const group = source.find((g) => g.name === named && g.type === 'service');
    if (!group || entry.destinationPort) return null;
    const out: { protocol: number; destination?: AclPort }[] = [];
    for (const e of group.entries) {
      if (e.kind !== 'service') return null;
      const port = e.port ? portOf(e.port) : undefined;
      if (port === null) return null;
      for (const name of e.protocol === 'tcp-udp' ? ['tcp', 'udp'] : [e.protocol]) {
        const protocol = protocolNumber(name);
        if (protocol === undefined) return null;
        out.push({ protocol, ...(port ? { destination: port } : {}) });
      }
    }
    return out;
  }
  const protocol = protocolNumber(entry.protocol ?? 'ip');
  if (protocol === undefined) return null;
  if (!entry.destinationPort) return [{ protocol }];
  // A group of ports with a range in it is kept by name.
  const name = entry.destinationPort.ports[0] ?? '';
  const group = source.find((g) => g.name === name && g.type === 'service');
  if (group && portNumber(name) === undefined) {
    const ports = group.entries.map((e) =>
      e.kind === 'service' && e.port ? portOf(e.port) : null,
    );
    return ports.every((p) => p !== null)
      ? ports.map((p) => ({ protocol, destination: p! }))
      : null;
  }
  const port = portOf(entry.destinationPort);
  return port && [{ protocol, destination: port }];
}

/** AOS-CX takes one port at a time and has no "neq". */
const splitPort = (port: AclPort | undefined, os: SwitchTargetOs): (AclPort | undefined)[] => {
  if (!port || os === 'ios-xe') return [port];
  if (port.op === 'eq') return port.ports.map((p) => ({ op: 'eq', ports: [p] }));
  if (port.op === 'neq') {
    const p = port.ports[0]!;
    return [
      ...(p > 0 ? [{ op: 'lt' as const, ports: [p] }] : []),
      ...(p < 65535 ? [{ op: 'gt' as const, ports: [p] }] : []),
    ];
  }
  return [port];
};

/** The rules an entry becomes; null when something in it cannot be said on the new switch. */
export function aclRules(
  entry: Omit<AclEntry, 'src'>,
  source: readonly ObjectGroup[],
  /** The names of the groups on the new switch, by the old one. */
  groups: ReadonlyMap<string, string>,
  os: SwitchTargetOs,
): NewAclRule[] | null {
  const list = services(entry, source);
  const from = address(entry.source, groups);
  const to = address(entry.destination, groups);
  const sourcePort = entry.sourcePort ? portOf(entry.sourcePort) : undefined;
  if (!list || !from || !to || sourcePort === null) return null;
  if (os === 'aos-cx' && (from.kind === 'wildcard' || to.kind === 'wildcard')) return null;
  const more: Pick<NewAclRule, 'icmp' | 'established' | 'log'> = {};
  for (let i = 0; i < entry.options.length; i++) {
    const word = entry.options[i]!;
    const type = ICMP_TYPES[word] ?? (/^\d{1,3}$/.test(word) ? Number(word) : undefined);
    if (/^(log|log-input)$/.test(word)) more.log = true;
    else if (word === 'established') more.established = true;
    else if (word === 'count' || word === 'icmp-type') continue;
    else if (list[0]?.protocol === 1 && type !== undefined && more.icmp === undefined)
      more.icmp = type;
    else return null;
  }
  return list.flatMap((s) =>
    splitPort(sourcePort, os).flatMap((sp) =>
      splitPort(s.destination, os).map((dp) => ({
        action: entry.action as 'permit' | 'deny',
        protocol: s.protocol,
        source: from,
        ...(sp ? { sourcePort: sp } : {}),
        destination: to,
        ...(dp ? { destinationPort: dp } : {}),
        ...more,
      })),
    ),
  );
}

export interface ConvertedAcl {
  acl: NewAcl;
  /** The entries that could not be said, as written. */
  lost: string[];
}

/** An access list on the new switch, under a name. */
export function convertAcl(
  acl: Acl,
  name: string,
  source: readonly ObjectGroup[],
  groups: ReadonlyMap<string, string>,
  os: SwitchTargetOs,
): ConvertedAcl {
  const lost: string[] = [];
  const entries: NewAcl['entries'] = [];
  for (const e of acl.entries) {
    if (e.action === 'remark') {
      entries.push({ remark: e.remark ?? '' });
      continue;
    }
    const rules = aclRules(e, source, groups, os);
    if (rules) entries.push(...rules);
    else {
      lost.push(e.text.trim());
      entries.push({ remark: `NCV not converted: ${e.text.trim()}`.slice(0, 100) });
    }
  }
  if (acl.implicit === 'permit')
    entries.push({
      action: 'permit',
      protocol: 0,
      source: { kind: 'any' },
      destination: { kind: 'any' },
    });
  const standard =
    os === 'ios-xe' &&
    acl.type === 'standard' &&
    entries.every(
      (e) =>
        'remark' in e ||
        (e.protocol === 0 && e.destination.kind === 'any' && e.source.kind !== 'group'),
    );
  return { acl: { name, standard, entries }, lost };
}

/** One line for each rule: two lists with the same lines decide the same. */
export function aclLines(acl: Pick<NewAcl, 'entries'>): string[] {
  const at = (a: AclAddress) =>
    a.kind === 'any'
      ? 'any'
      : a.kind === 'host'
        ? `${a.ip}/32`
        : a.kind === 'subnet'
          ? `${a.ip}/${a.prefix}`
          : a.kind === 'wildcard'
            ? `${a.ip}:${a.wildcard}`
            : `@${a.name}`;
  const port = (p: AclPort | undefined) => (p ? ` ${p.op} ${p.ports.join(' ')}` : '');
  return acl.entries.flatMap((e) =>
    'remark' in e
      ? []
      : [
          `${e.action} ${e.protocol} ${at(e.source)}${port(e.sourcePort)} ${at(e.destination)}${port(e.destinationPort)}` +
            `${e.icmp !== undefined ? ` type ${e.icmp}` : ''}${e.established ? ' established' : ''}${e.log ? ' log' : ''}`,
        ],
  );
}
