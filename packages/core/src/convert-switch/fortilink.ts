// The new switch as a FortiSwitch managed by a FortiGate (#137): not a configuration of its own,
// but the commands for the FortiGate, from the CLI Reference of FortiOS 7.6.4. The VLANs become
// interfaces of the FortiLink, the ports go under "switch-controller managed-switch" and, when the
// gateways move too, the access lists become policies, all off.

import { serviceSignature } from '../convert/objects';
import { unique } from '../convert/interfaces';
import { builtinAddresses, builtinServices } from '../drivers/fortios-builtins';
import {
  fortiosCommands,
  quote,
  type FgtAddress,
  type FgtAddressGroup,
  type FgtInterface,
  type FgtPolicy,
  type FgtService,
} from '../generate/fortios';
import { formatPrefix, ipToInt, networkOf, prefixContains } from '../model/ip';
import type {
  Acl,
  DeviceModel,
  Interface,
  LogicalContext,
  ObjectGroup,
  PortRange,
  Prefix,
  ServiceObject,
  ServicePorts,
} from '../model/types';
import { vlanSetCount, vlanSetIds } from '../model/vlans';
import { aclRules, groupEntries } from './acl';
import { entry, table } from './fortiswitch';
import type {
  AclAddress,
  AclPort,
  NewAclRule,
  NewFortilink,
  NewFortilinkVlan,
  NewInterface,
  NewLag,
  NewLayer2,
  NewPort,
  NewSwitchConfig,
} from './types';

/** What stands for the serial number: as long as a real one, and refused by any FortiGate. */
export const SERIAL_PLACEHOLDER = 'CHANGE-ME-SERIAL';
const GROUP_PLACEHOLDER = 'CHANGE-ME';
export const FORTILINK = 'fortilink';
/** The numbers the FortiGate gives to the VLANs it makes on its FortiSwitches. */
export const FORTILINK_VLANS = { from: 4088, to: 4094 };
const BUILTIN_VLANS = [
  '_default',
  'quarantine',
  'rspan',
  'voice',
  'video',
  'onboarding',
  'nac_segment',
];
/** The longest name of an interface, of an alias and of a policy. */
const INTERFACE_NAME = 15;
const ALIAS = 25;
const POLICY_NAME = 35;
const OBJECT_NAME = 79;

const nameOf = (text: string) =>
  text
    .trim()
    .replace(/[^A-Za-z0-9_.-]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** The networks of an interface. */
const networks = (i: Pick<Interface, 'ipv4'>): Prefix[] => i.ipv4.map((a) => networkOf(a));
const within = (inner: Prefix, outer: Prefix) =>
  inner.prefix >= outer.prefix && prefixContains(outer, ipToInt(inner.ip) ?? -1);
const overlap = (a: Prefix, b: Prefix) => within(a, b) || within(b, a);

/** What the FortiGate of the plan has already; without one, what a FortiGate usually has. */
export class KnownFortigate {
  readonly name: string;
  readonly vdom: string;
  readonly context: LogicalContext | undefined;
  /** The names taken among the interfaces and the zones. */
  readonly names: Set<string>;
  private readonly vlans: Interface[];

  constructor(readonly model: DeviceModel | undefined) {
    const own = model?.interfaces.filter((i) => i.fortilink).map((i) => i.name) ?? [];
    const used = (model?.managedSwitches ?? []).flatMap((s) => s.fortilink ?? []);
    const count = (name: string) => used.filter((u) => u === name).length;
    this.name = [...new Set([...own, ...used])].sort((a, b) => count(b) - count(a))[0] ?? FORTILINK;
    const at = model?.interfaces.find((i) => i.name === this.name);
    this.vdom = at?.context ?? 'root';
    this.context = model?.contexts.find((c) => c.name === this.vdom) ?? model?.contexts[0];
    this.vlans = model?.interfaces.filter((i) => i.vlanId !== undefined) ?? [];
    this.names = new Set(
      [
        ...BUILTIN_VLANS,
        this.name,
        ...(model?.interfaces.map((i) => i.name) ?? []),
        ...(model?.contexts.flatMap((c) => c.zones.map((z) => z.name)) ?? []),
      ].map((n) => n.toLowerCase()),
    );
  }

  /** It has an interface to manage switches from. */
  get ready(): boolean {
    return (
      !!this.model?.interfaces.some((i) => i.fortilink) ||
      !!this.model?.managedSwitches?.some((s) => s.fortilink)
    );
  }

  /** The interface of a VLAN of the managed switches. */
  vlan(id: number): Interface | undefined {
    return this.vlans.find((i) => i.vlanId === id && i.parent === this.name);
  }

  /** The VLANs of the managed switches. */
  get ids(): number[] {
    return this.vlans.filter((i) => i.parent === this.name).map((i) => i.vlanId!);
  }

  /** The same number on another port of the FortiGate: another VLAN, to it. */
  elsewhere(id: number): Interface | undefined {
    return this.vlan(id) ? undefined : this.vlans.find((i) => i.vlanId === id);
  }

  /** The interface that has a network, or a part of it. */
  connected(p: Prefix, except?: number): Interface | undefined {
    const own = this.model?.interfaces ?? [];
    return own.find(
      (i) =>
        !i.shutdown &&
        !(except !== undefined && i.vlanId === except && i.parent === this.name) &&
        networks(i).some((n) => n.prefix > 0 && n.prefix < 32 && overlap(n, p)),
    );
  }

  has(ip: string): boolean {
    return !!this.model?.interfaces.some((i) => i.ipv4.some((a) => a.ip === ip));
  }

  /** The names of the VLAN interfaces: those it has, and new ones of at most 15 characters. */
  vlanNames(vlans: readonly { id: number; name?: string }[]): NewFortilinkVlan[] {
    return vlans.map(({ id, name }): NewFortilinkVlan => {
      const there = this.vlan(id);
      if (there) return { id, name: there.name, existing: true };
      // Made with the first switch: it is on every FortiLink.
      if (id === 1) return { id, name: BUILTIN_VLANS[0]!, existing: true };
      const whole = nameOf(name ?? '') || `VLAN${id}`;
      const number = `-${id}`;
      const short = whole.slice(0, INTERFACE_NAME);
      const base = this.names.has(short.toLowerCase())
        ? `${whole.slice(0, INTERFACE_NAME - number.length)}${number}`
        : short;
      const own = unique(base, this.names, INTERFACE_NAME);
      return {
        id,
        name: own,
        existing: false,
        ...(own !== whole ? { alias: whole.slice(0, ALIAS) } : {}),
      };
    });
  }
}

// ---- access lists as policies ------------------------------------------------------------------

const ALL_PORTS: PortRange = { low: 1, high: 65535 };

function ranges(port: AclPort | undefined): PortRange[] {
  if (!port) return [ALL_PORTS];
  const [a = 0, b = a] = port.ports;
  switch (port.op) {
    case 'eq':
      return port.ports.map((p) => ({ low: p, high: p }));
    case 'range':
      return [{ low: a, high: b }];
    case 'lt':
      return [{ low: 1, high: a - 1 }];
    case 'gt':
      return [{ low: a + 1, high: 65535 }];
    case 'neq':
      return [
        { low: 1, high: a - 1 },
        { low: a + 1, high: 65535 },
      ].filter((r) => r.low <= r.high);
  }
}

function serviceOf(r: NewAclRule): ServiceObject {
  const out: ServiceObject = {
    name: '',
    protocol: 'TCP/UDP/SCTP',
    tcp: [],
    udp: [],
    sctp: [],
    src: [],
  };
  if (r.protocol === 0) return { ...out, protocol: 'IP' };
  if (r.protocol === 1)
    return { ...out, protocol: 'ICMP', ...(r.icmp !== undefined ? { icmpType: r.icmp } : {}) };
  const field = ({ 6: 'tcp', 17: 'udp', 132: 'sctp' } as const)[r.protocol];
  if (!field) return { ...out, protocol: 'IP', protocolNumber: r.protocol };
  const from = r.sourcePort ? ranges(r.sourcePort) : [undefined];
  out[field] = ranges(r.destinationPort).flatMap((dst) =>
    from.map((src): ServicePorts => ({ dst, ...(src ? { src } : {}) })),
  );
  return out;
}

const portText = (p: ServicePorts) => {
  const one = (r: PortRange) => (r.low === r.high ? `${r.low}` : `${r.low}-${r.high}`);
  return `${one(p.dst)}${p.src ? `:${one(p.src)}` : ''}`;
};

/** The addresses, the groups and the services of the policies: those the FortiGate has first. */
export class PolicyObjects {
  readonly addresses: FgtAddress[] = [];
  readonly addressGroups: FgtAddressGroup[] = [];
  readonly services: FgtService[] = [];
  private readonly addressNames = new Set<string>();
  private readonly serviceNames = new Set<string>();
  private readonly policyNames = new Set<string>();
  private readonly byAddress = new Map<string, string>();
  private readonly byService = new Map<string, string>();
  private readonly groups = new Map<string, string>();

  constructor(context: LogicalContext | undefined) {
    for (const a of [...builtinAddresses(), ...(context?.addresses ?? [])]) {
      this.addressNames.add(a.name.toLowerCase());
      if (a.subnet && a.type === 'ipmask' && !a.interface && a.subnet.prefix > 0) {
        const key = formatPrefix(networkOf(a.subnet));
        if (!this.byAddress.has(key)) this.byAddress.set(key, a.name);
      }
    }
    for (const g of context?.addressGroups ?? []) this.addressNames.add(g.name.toLowerCase());
    for (const v of context?.vips ?? []) this.addressNames.add(v.name.toLowerCase());
    for (const s of [...builtinServices(), ...(context?.services ?? [])]) {
      this.serviceNames.add(s.name.toLowerCase());
      const key = serviceSignature(s);
      if (!this.byService.has(key)) this.byService.set(key, s.name);
    }
    for (const g of context?.serviceGroups ?? []) this.serviceNames.add(g.name.toLowerCase());
    for (const p of context?.policies ?? []) if (p.name) this.policyNames.add(p.name.toLowerCase());
  }

  policyName(list: string, n: number): string {
    const tail = `-${n}`;
    return unique(
      `${(nameOf(list) || 'ACL').slice(0, POLICY_NAME - tail.length)}${tail}`,
      this.policyNames,
      POLICY_NAME,
    );
  }

  private network(p: Prefix): string {
    const key = formatPrefix(p);
    const there = this.byAddress.get(key);
    if (there) return there;
    const name = unique(
      p.prefix === 32 ? `h-${p.ip}` : `n-${p.ip}_${p.prefix}`,
      this.addressNames,
      OBJECT_NAME,
    );
    this.byAddress.set(key, name);
    this.addresses.push({ name, type: 'ipmask', subnet: p });
    return name;
  }

  address(a: AclAddress, device: string, groups: readonly ObjectGroup[]): string {
    if (a.kind === 'host') return this.network({ ip: a.ip, prefix: 32 });
    if (a.kind === 'subnet') return this.network({ ip: a.ip, prefix: a.prefix });
    if (a.kind !== 'group') return 'all';
    const key = `${device}|${a.name}`;
    const there = this.groups.get(key);
    if (there) return there;
    const group = groups.find((g) => g.name === a.name)!;
    const members = [...new Set(prefixesOf(a, groups).map((p) => this.network(p)))];
    const name = unique(nameOf(group.name) || 'group', this.addressNames, OBJECT_NAME);
    this.groups.set(key, name);
    this.addressGroups.push({ name, members });
    return name;
  }

  /** The name of a group a policy uses. */
  group(device: string, name: string): string | undefined {
    return this.groups.get(`${device}|${name}`);
  }

  service(r: NewAclRule): string {
    const s = serviceOf(r);
    const key = serviceSignature(s);
    const there = this.byService.get(key);
    if (there) return there;
    if (key === 'all') return 'ALL';
    const own = { tcp: s.tcp.map(portText), udp: s.udp.map(portText), sctp: s.sctp.map(portText) };
    const words = (['tcp', 'udp', 'sctp'] as const).flatMap((k) =>
      own[k].length > 0 ? [`${k.toUpperCase()}-${own[k].join('_')}`] : [],
    );
    const label =
      s.protocol === 'ICMP'
        ? `ICMP-${s.icmpType}`
        : s.protocol === 'IP'
          ? `IP-${s.protocolNumber}`
          : words.join('-').replace(/:/g, 'from');
    const name = unique(label, this.serviceNames, OBJECT_NAME);
    this.byService.set(key, name);
    this.services.push({
      name,
      protocol: s.protocol as FgtService['protocol'],
      ...(own.tcp.length > 0 ? { tcp: own.tcp } : {}),
      ...(own.udp.length > 0 ? { udp: own.udp } : {}),
      ...(own.sctp.length > 0 ? { sctp: own.sctp } : {}),
      ...(s.icmpType !== undefined ? { icmpType: s.icmpType } : {}),
      ...(s.protocolNumber !== undefined ? { protocolNumber: s.protocolNumber } : {}),
    });
    return name;
  }
}

/** The networks of an address; none: every one. */
function prefixesOf(a: AclAddress, groups: readonly ObjectGroup[]): Prefix[] {
  if (a.kind === 'host') return [{ ip: a.ip, prefix: 32 }];
  if (a.kind === 'subnet') return [{ ip: a.ip, prefix: a.prefix }];
  if (a.kind !== 'group') return [];
  const group = groups.find((g) => g.name === a.name);
  return ((group && groupEntries(group, groups)) ?? []).map((e) => ({
    ip: e.ip,
    prefix: e.kind === 'host' ? 32 : e.prefix,
  }));
}

/** DHCP goes through the relay of the interface, not through the policies. */
const isDhcp = (r: NewAclRule) =>
  r.protocol === 17 &&
  r.destinationPort?.op === 'eq' &&
  r.destinationPort.ports.every((p) => p === 67 || p === 68) &&
  (r.destination.kind === 'any' ||
    (r.destination.kind === 'host' && r.destination.ip === '255.255.255.255'));

export interface AclPolicies {
  policies: FgtPolicy[];
  /** The entries that could not be said, as written. */
  lost: string[];
  /** The entries for the answers: a FortiGate lets them through by itself. */
  stateful: number;
  /** The entries about traffic that does not leave the VLAN, or that the relay carries. */
  local: number;
}

/** The policies of an access list on a VLAN whose gateway is on the FortiGate: all off. */
export function aclPolicies(
  acl: Acl,
  groups: readonly ObjectGroup[],
  at: { interface: string; networks: Prefix[]; direction: 'in' | 'out' },
  /** The interface some networks are behind; "any" when nothing says it. */
  behind: (networks: Prefix[]) => string,
  objects: PolicyObjects,
  source: { key: string; hostname: string },
): AclPolicies {
  const out: AclPolicies = { policies: [], lost: [], stateful: 0, local: 0 };
  const own = new Map(
    groups.flatMap((g) => (groupEntries(g, groups)?.length ? [[g.name, g.name] as const] : [])),
  );
  const policy = (
    action: 'permit' | 'deny',
    from: AclAddress,
    to: AclAddress,
    service: string[],
    text: string,
  ) => {
    const far = behind(prefixesOf(at.direction === 'in' ? to : from, groups));
    out.policies.push({
      // The next free number.
      id: 0,
      name: objects.policyName(acl.name, out.policies.length + 1),
      srcintf: [at.direction === 'in' ? at.interface : far],
      dstintf: [at.direction === 'in' ? far : at.interface],
      srcaddr: [objects.address(from, source.key, groups)],
      dstaddr: [objects.address(to, source.key, groups)],
      service,
      action: action === 'permit' ? 'accept' : 'deny',
      logtraffic: 'all',
      disabled: true,
      comments: `${source.hostname}, ${acl.name}: ${text}`.slice(0, 255),
    });
  };
  for (const e of acl.entries) {
    if (e.action === 'remark') continue;
    const text = e.text.trim().replace(/\s+/g, ' ');
    const rules = aclRules(e, groups, own, 'fortilink');
    if (
      !rules?.length ||
      [rules[0]!.source, rules[0]!.destination].some((a) => a.kind === 'wildcard')
    ) {
      out.lost.push(text);
      continue;
    }
    const [first] = rules;
    if (first!.established) {
      out.stateful++;
      continue;
    }
    const far = prefixesOf(at.direction === 'in' ? first!.destination : first!.source, groups);
    const inside = far.length > 0 && far.every((p) => at.networks.some((n) => within(p, n)));
    if (inside || rules.every(isDhcp)) {
      out.local++;
      continue;
    }
    const services = [...new Set(rules.map((r) => objects.service(r)))];
    policy(first!.action, first!.source, first!.destination, services, text);
  }
  if (acl.implicit === 'permit')
    policy('permit', { kind: 'any' }, { kind: 'any' }, ['ALL'], 'permit ip any any');
  return out;
}

// ---- the commands ------------------------------------------------------------------------------

const voiceProfile = (vlan: number) => `ncv-voice-${vlan}`;
const portPolicy = ({ dot1x, mab }: NonNullable<NewPort['dot1x']>) =>
  `ncv-${dot1x ? (mab ? 'dot1x-mab' : 'dot1x') : 'mab'}`;

/** The numbers with a tag that have an interface: the FortiGate knows a VLAN by its name. */
export const taggedNames = (l2: NewLayer2, vlans: readonly NewFortilinkVlan[]): string[] =>
  l2.tagged.all
    ? []
    : vlans
        .filter((v) => v.id !== l2.untagged && vlanSetIds(l2.tagged).includes(v.id))
        .map((v) => v.name);

/** How many VLANs of a port have no interface: the port never carried them. */
export const unlisted = (l2: NewLayer2, vlans: readonly NewFortilinkVlan[]): number[] =>
  l2.tagged.all || vlanSetCount(l2.tagged) === 0
    ? []
    : vlanSetIds(l2.tagged).filter((id) => id !== l2.untagged && !vlans.some((v) => v.id === id));

function vlans(l2: NewLayer2, all: readonly NewFortilinkVlan[]): string[] {
  const none = l2.untagged === undefined || l2.blocked;
  const native = all.find((v) => v.id === l2.untagged)?.name;
  const out = none
    ? ['set discard-mode all-untagged']
    : native
      ? [`set vlan ${quote(native)}`]
      : [];
  if (l2.tagged.all) return [...out, 'set allowed-vlans-all enable'];
  const names = taggedNames(l2, all);
  if (names.length > 0) out.push(`set allowed-vlans ${names.map(quote).join(' ')}`);
  return out;
}

const DUPLEX_HALF = new Set([10, 100]);
/** The speeds that have a word of their own. */
const SPEEDS = new Set([10, 100, 1000, 2500, 10000, 25000, 40000, 50000, 100000]);

/** The wire of a port: what its aggregate does not say. */
function wire(p: NewPort, lag: NewLag | undefined): string[] {
  const out: string[] = [];
  if (p.description) out.push(`set description ${quote(p.description)}`);
  if (p.shutdown || lag?.shutdown) out.push('set status down');
  if (p.speed && SPEEDS.has(p.speed))
    out.push(
      `set speed ${p.speed}${p.duplex === 'half' && DUPLEX_HALF.has(p.speed) ? 'half' : 'full'}`,
    );
  if (p.poeOff) out.push('set poe-status disable');
  const [tx, rx] = [p.discovery?.lldpTransmit !== false, p.discovery?.lldpReceive !== false];
  if (!tx || !rx) out.push(`set lldp-status ${tx ? 'tx-only' : rx ? 'rx-only' : 'disable'}`);
  return out;
}

/** The side of the VLANs, of a port or of a trunk. */
function switched(i: NewInterface, all: readonly NewFortilinkVlan[], port?: NewPort): string[] {
  const out = i.l2 ? vlans(i.l2, all) : [];
  // An access port unless told otherwise: it is always written.
  out.push(`set edge-port ${i.edge ? 'enable' : 'disable'}`);
  if (i.bpduguard) out.push('set stp-bpdu-guard enabled');
  if (port?.security) {
    out.push(`set learning-limit ${Math.min(port.security.maximum ?? 1, 128)}`);
    if (port.security.sticky) out.push('set sticky-mac enable');
  }
  if (port?.l2?.voice !== undefined)
    out.push(`set lldp-profile ${quote(voiceProfile(port.l2.voice))}`);
  if (port?.dot1x) out.push(`set port-security-policy ${quote(portPolicy(port.dot1x))}`);
  return out;
}

function interfaces(c: NewSwitchConfig, f: NewFortilink): FgtInterface[] {
  return f.vlans.flatMap((v): FgtInterface[] => {
    const svi = c.svis.find((i) => i.vlan === v.id);
    if (v.existing && !svi) return [];
    const [first, ...others] = svi?.l3?.addresses ?? [];
    const relay = svi?.l3?.helpers ?? [];
    return [
      {
        name: v.name,
        type: 'vlan',
        vdom: f.vdom,
        ...(first ? { ip: { ip: first.ip, prefix: first.prefix } } : {}),
        ...(others.length > 0
          ? { secondary: others.map((a) => ({ ip: a.ip, prefix: a.prefix })) }
          : {}),
        ...(relay.length > 0 ? { relay } : {}),
        ...(v.existing
          ? { existing: true }
          : {
              ...(first ? { allowaccess: ['ping'] } : {}),
              ...(v.alias ? { alias: v.alias } : {}),
              ...(svi?.description ? { description: svi.description } : {}),
              role: 'lan',
              parent: f.name,
              vlanId: v.id,
            }),
      },
    ];
  });
}

/** What to know before the commands are pasted, for who opens the file alone. */
function heading(c: NewSwitchConfig, f: NewFortilink): string[] {
  const model = c.target.members[0]?.model ?? '';
  const waits = [
    ...(f.serial ? [] : [`${SERIAL_PLACEHOLDER}: the serial number of the switch`]),
    ...(c.ports.some((p) => p.dot1x)
      ? [`${GROUP_PLACEHOLDER}: the user group with the RADIUS servers of 802.1X`]
      : []),
  ];
  return [
    `# ${c.target.hostname} (${model}): commands for the FortiGate${f.hostname ? ` ${f.hostname}` : ''} that manages it, FortiOS ${c.target.version}.`,
    '# Made by Network Config Viewer, that does not run them.',
    ...(f.multiVdom ? [`# In the VDOM ${f.vdom}: "config vdom", "edit ${f.vdom}".`] : []),
    ...(waits.length > 0 ? ['# To write first:', ...waits.map((w) => `#   ${w}`)] : []),
  ];
}

/** The commands for the FortiGate, in the order it needs them. */
export function writeFortilink(c: NewSwitchConfig): string {
  const f = c.fortilink!;
  const lagOf = (p: NewPort) => c.lags.find((l) => l.id === p.lag?.id);
  const alone = c.ports.filter((p) => !p.lag);
  const voice = [
    ...new Set(alone.flatMap((p) => (p.l2?.voice !== undefined ? [p.l2.voice] : []))),
  ].sort((a, b) => a - b);
  const access = [
    ...new Map(alone.flatMap((p) => (p.dot1x ? [[portPolicy(p.dot1x), p.dot1x] as const] : []))),
  ];
  const vlanName = (id: number | undefined) => f.vlans.find((v) => v.id === id)?.name;
  const macs = alone.flatMap((p) => (p.security?.macs ?? []).map((m) => ({ ...m, port: p })));
  const lines = [
    ...heading(c, f),
    ...fortiosCommands({ interfaces: interfaces(c, f) }),
    ...table(
      'switch-controller lldp-profile',
      voice.flatMap((v) =>
        entry(voiceProfile(v), [
          'set med-tlvs inventory-management network-policy',
          ...table(
            'med-network-policy',
            entry('voice', [
              'set status enable',
              `set vlan-intf ${quote(vlanName(v) ?? '')}`,
              'set assign-vlan enable',
            ]),
          ),
        ]),
      ),
    ),
    ...table(
      'switch-controller security-policy 802-1X',
      access.flatMap(([name, { dot1x, mab }]) =>
        entry(name, [
          // By address: the phone and the computer behind it each give their own name.
          'set security-mode 802.1X-mac-based',
          `set user-group ${quote(GROUP_PLACEHOLDER)}`,
          ...(mab ? ['set mac-auth-bypass enable'] : []),
          ...(mab ? [`set auth-order ${dot1x ? 'dot1x-mab' : 'mab'}`] : []),
        ]),
      ),
    ),
    ...table(
      'switch-controller managed-switch',
      entry(c.target.hostname, [
        `set sn ${quote(f.serial ?? SERIAL_PLACEHOLDER)}`,
        ...(c.location ? [`set description ${quote(c.location.slice(0, 63))}`] : []),
        `set fsw-wan1-peer ${quote(f.name)}`,
        'set fsw-wan1-admin enable',
        ...table('ports', [
          ...c.ports.flatMap((p) =>
            entry(p.name, [...wire(p, lagOf(p)), ...(p.lag ? [] : switched(p, f.vlans, p))]),
          ),
          ...c.lags.flatMap((l) =>
            entry(l.name, [
              'set type trunk',
              `set mode ${l.mode === 'on' ? 'static' : `lacp-${l.mode}`}`,
              `set members ${l.members.map(quote).join(' ')}`,
              ...(l.description ? [`set description ${quote(l.description)}`] : []),
              ...switched(l, f.vlans),
            ]),
          ),
        ]),
        ...table(
          'static-mac',
          macs.flatMap((m, n) => {
            const vlan = vlanName(m.vlan ?? m.port.l2?.untagged);
            return entry(n + 1, [
              `set type ${m.sticky ? 'sticky' : 'static'}`,
              ...(vlan ? [`set vlan ${quote(vlan)}`] : []),
              `set mac ${m.mac}`,
              `set interface ${quote(m.port.name)}`,
            ]);
          }),
        ),
      ]),
    ),
    ...(c.lostRules ?? []).map((r) => `# Not converted, VLAN ${r.vlan}: ${r.text}`),
    ...fortiosCommands({
      addresses: f.addresses,
      addressGroups: f.addressGroups,
      services: f.services,
      policies: f.policies,
      routes: c.routes.map((r) => ({
        id: 0,
        dst: networkOf(r),
        ...(r.gateway ? { gateway: r.gateway } : {}),
        ...(r.device ? { device: r.device } : {}),
        ...(r.distance !== undefined ? { distance: r.distance } : {}),
        ...(r.blackhole ? { blackhole: true } : {}),
        ...(r.name ? { comment: r.name } : {}),
      })),
    }),
  ];
  return `${lines.join('\n')}\n`;
}

/**
 * What the FortiGate has before the commands, as its backup would say it: the FortiLink and the
 * VLANs that are already there. With the commands after it, it is read as any FortiGate.
 */
export function fortilinkPrelude(c: NewSwitchConfig): string[] {
  const f = c.fortilink!;
  const interfaces = [
    ...entry(f.name, [`set vdom ${quote(f.vdom)}`, 'set fortilink enable', 'set type aggregate']),
    ...f.vlans
      .filter((v) => v.existing)
      .flatMap((v) =>
        entry(v.name, [
          `set vdom ${quote(f.vdom)}`,
          `set interface ${quote(f.name)}`,
          `set vlanid ${v.id}`,
        ]),
      ),
  ];
  return [
    `#config-version=FGVM64-${c.target.version}.0-FW-build0000-000000:opmode=0:vdom=0:user=admin`,
    ...table('system interface', interfaces),
  ];
}
