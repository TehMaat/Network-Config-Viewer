// The new switch in the words of IOS-XE 17: a Catalyst 9200 or 9300 (#96).

import { ICMP_TYPES } from '../analysis/flow';
import { intToIp, prefixToMask } from '../model/ip';
import { formatVlanSet } from '../model/vlans';
import type {
  AclAddress,
  AclPort,
  NewAcl,
  NewAclRule,
  NewInterface,
  NewLag,
  NewLayer2,
  NewLayer3,
  NewPort,
  NewSwitchConfig,
} from './types';

const PROTOCOL: Record<number, string> = {
  0: 'ip',
  1: 'icmp',
  2: 'igmp',
  6: 'tcp',
  17: 'udp',
  47: 'gre',
  50: 'esp',
  51: 'ahp',
  88: 'eigrp',
  89: 'ospf',
  103: 'pim',
  132: 'sctp',
};

const wildcard = (prefix: number) => intToIp(2 ** (32 - prefix) - 1);

const address = (a: AclAddress): string => {
  if (a.kind === 'any') return 'any';
  if (a.kind === 'host') return `host ${a.ip}`;
  if (a.kind === 'group') return `object-group ${a.name}`;
  return `${a.ip} ${a.kind === 'subnet' ? wildcard(a.prefix) : a.wildcard}`;
};

const port = (p: AclPort | undefined) => (p ? ` ${p.op} ${p.ports.join(' ')}` : '');

/** IOS takes up to ten ports after "eq" and "neq": the others go on another line. */
function chunks(rule: NewAclRule): NewAclRule[] {
  const p = rule.destinationPort;
  if (!p || p.op !== 'eq' || p.ports.length <= 10) return [rule];
  const out: NewAclRule[] = [];
  for (let i = 0; i < p.ports.length; i += 10)
    out.push({ ...rule, destinationPort: { op: 'eq', ports: p.ports.slice(i, i + 10) } });
  return out;
}

const icmpName = (type: number) =>
  Object.entries(ICMP_TYPES).find(([, n]) => n === type)?.[0] ?? String(type);

function accessList(acl: NewAcl): string[] {
  const out = [`ip access-list ${acl.standard ? 'standard' : 'extended'} ${acl.name}`];
  let seq = 10;
  for (const e of acl.entries) {
    if ('remark' in e) {
      if (e.remark) out.push(` ${seq} remark ${e.remark.slice(0, 100)}`);
      seq += 10;
      continue;
    }
    for (const r of chunks(e)) {
      const log = r.log ? ' log' : '';
      if (acl.standard) {
        const from = r.source.kind === 'host' ? r.source.ip : address(r.source);
        out.push(` ${seq} ${r.action} ${from}${log}`);
      } else
        out.push(
          ` ${seq} ${r.action} ${PROTOCOL[r.protocol] ?? r.protocol} ${address(r.source)}${port(r.sourcePort)}` +
            ` ${address(r.destination)}${port(r.destinationPort)}` +
            `${r.icmp !== undefined ? ` ${icmpName(r.icmp)}` : ''}${r.established ? ' established' : ''}${log}`,
        );
      seq += 10;
    }
  }
  return out;
}

function switchport(l2: NewLayer2): string[] {
  if (l2.access)
    return [
      ` switchport access vlan ${l2.untagged ?? 1}`,
      ' switchport mode access',
      ...(l2.voice !== undefined ? [` switchport voice vlan ${l2.voice}`] : []),
      ...(l2.nonegotiate ? [' switchport nonegotiate'] : []),
    ];
  const allowed = l2.tagged.all
    ? undefined
    : formatVlanSet({
        all: false,
        ranges:
          l2.untagged !== undefined && !l2.blocked
            ? merge(l2.tagged.ranges, l2.untagged)
            : l2.tagged.ranges,
      });
  return [
    ...(l2.untagged !== undefined && l2.untagged !== 1
      ? [` switchport trunk native vlan ${l2.untagged}`]
      : []),
    ...(allowed !== undefined ? [` switchport trunk allowed vlan ${allowed || 'none'}`] : []),
    ' switchport mode trunk',
    ...(l2.nonegotiate ? [' switchport nonegotiate'] : []),
  ];
}

/** One more VLAN in a list of ranges, in order. */
export function merge(ranges: NewLayer2['tagged']['ranges'], vlan: number) {
  const all = [...ranges.map((r) => ({ ...r })), { from: vlan, to: vlan }].sort(
    (a, b) => a.from - b.from,
  );
  const out: typeof all = [];
  for (const r of all) {
    const last = out.at(-1);
    if (last && r.from <= last.to + 1) last.to = Math.max(last.to, r.to);
    else out.push(r);
  }
  return out;
}

function layer3(l3: NewLayer3): string[] {
  const out: string[] = [];
  if (l3.vrf) out.push(` vrf forwarding ${l3.vrf}`);
  if (l3.dhcp) out.push(' ip address dhcp');
  for (const a of l3.addresses)
    out.push(` ip address ${a.ip} ${prefixToMask(a.prefix)}${a.secondary ? ' secondary' : ''}`);
  if (!l3.dhcp && l3.addresses.length === 0) out.push(' no ip address');
  for (const h of l3.helpers) out.push(` ip helper-address ${h}`);
  if (l3.gateways.some((g) => g.protocol === 'hsrp')) out.push(' standby version 2');
  const groups = new Set(l3.gateways.map((g) => `${g.protocol}|${g.group}`));
  for (const key of groups) {
    const own = l3.gateways.filter((g) => `${g.protocol}|${g.group}` === key);
    const { protocol, group, priority, preempt } = own[0]!;
    if (protocol === 'hsrp') {
      for (const g of own)
        out.push(` standby ${group} ip ${g.ip}${g.secondary ? ' secondary' : ''}`);
      if (priority !== undefined) out.push(` standby ${group} priority ${priority}`);
      if (preempt) out.push(` standby ${group} preempt`);
    } else {
      out.push(` vrrp ${group} address-family ipv4`);
      if (priority !== undefined) out.push(`  priority ${priority}`);
      for (const g of own) out.push(`  address ${g.ip} ${g.secondary ? 'secondary' : 'primary'}`);
      out.push('  exit-vrrp');
    }
  }
  if (l3.ospf) {
    out.push(` ip ospf ${l3.ospf.process} area ${l3.ospf.area}`);
    if (l3.ospf.cost !== undefined) out.push(` ip ospf cost ${l3.ospf.cost}`);
  }
  return out;
}

function common(i: NewInterface): string[] {
  return [
    ...(i.mtu ? [` mtu ${i.mtu}`] : []),
    ...(i.aclIn ? [` ip access-group ${i.aclIn} in`] : []),
    ...(i.aclOut ? [` ip access-group ${i.aclOut} out`] : []),
  ];
}

const edge = (i: NewInterface): string[] => [
  ...(i.edge ? [` spanning-tree portfast${i.l2 && !i.l2.access ? ' trunk' : ''}`] : []),
  ...(i.bpduguard ? [' spanning-tree bpduguard enable'] : []),
];

const head = (i: NewInterface): string[] => [
  `interface ${i.name}`,
  ...(i.description ? [` description ${i.description}`] : []),
];

const layers = (i: NewInterface): string[] =>
  i.l2 ? switchport(i.l2) : i.l3 ? [' no switchport', ...layer3(i.l3)] : [];

function physical(p: NewPort, lags: readonly NewLag[]): string[] {
  const lag = p.lag && lags.find((l) => l.id === p.lag!.id);
  const out = head(p);
  // The members say what the Port-channel says, or they do not join it.
  if (lag) {
    if (lag.l2) out.push(...switchport(lag.l2));
    else out.push(' no switchport', ' no ip address');
    if (lag.mtu) out.push(` mtu ${lag.mtu}`);
  } else out.push(...layers(p));
  if (p.security) {
    out.push(' switchport port-security');
    if (p.security.maximum !== undefined)
      out.push(` switchport port-security maximum ${p.security.maximum}`);
    if (p.security.sticky) out.push(' switchport port-security mac-address sticky');
    for (const m of p.security.macs)
      out.push(
        ` switchport port-security mac-address ${m.sticky ? 'sticky ' : ''}${dotted(m.mac)}` +
          (m.vlan ? ` vlan ${m.vlan}` : ''),
      );
  }
  if (p.dot1x) {
    out.push(
      ` authentication host-mode ${p.l2?.voice !== undefined ? 'multi-domain' : 'multi-auth'}`,
    );
    const order = [...(p.dot1x.dot1x ? ['dot1x'] : []), ...(p.dot1x.mab ? ['mab'] : [])].join(' ');
    out.push(` authentication order ${order}`, ` authentication priority ${order}`);
    if (p.dot1x.dot1x) out.push(' authentication port-control auto');
    if (p.dot1x.mab) out.push(' mab');
    if (p.dot1x.dot1x) out.push(' dot1x pae authenticator');
  }
  if (p.poeOff) out.push(' power inline never');
  if (p.speed) out.push(` speed ${p.speed}`);
  if (p.duplex) out.push(` duplex ${p.duplex}`);
  if (!lag) out.push(...common(p));
  if (p.discovery?.cdp === false) out.push(' no cdp enable');
  if (p.discovery?.lldpTransmit === false) out.push(' no lldp transmit');
  if (p.discovery?.lldpReceive === false) out.push(' no lldp receive');
  if (p.lag) out.push(` channel-group ${p.lag.id} mode ${p.lag.mode}`);
  out.push(...edge(lag ? { ...p, ...(lag.l2 ? { l2: lag.l2 } : {}) } : p));
  if (p.shutdown) out.push(' shutdown');
  return out;
}

const dotted = (mac: string) => mac.replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.');

/** The configuration of the new switch, as "show running-config" would write it. */
export function writeIosxe(c: NewSwitchConfig): string {
  const blocks: string[][] = [];
  const add = (...lines: string[]) => lines.length > 0 && blocks.push(lines);
  add(`version ${c.target.version}`);
  add(`hostname ${c.target.hostname}`);
  for (const v of c.vrfs)
    add(`vrf definition ${v}`, ' address-family ipv4', ' exit-address-family');
  const access = c.ports.some((p) => p.dot1x);
  if (access) add('aaa new-model', 'dot1x system-auth-control');
  add(...c.target.members.map((m) => `switch ${m.member} provision ${m.model.toLowerCase()}`));
  if (c.routing) add('ip routing');
  else add('no ip routing');
  if (
    [...c.svis, ...c.ports, ...c.lags].some((i) =>
      i.l3?.gateways.some((g) => g.protocol === 'vrrp'),
    )
  )
    add('fhrp version vrrp v3');
  add(...(c.lldp ? ['lldp run'] : []), ...(c.cdp ? [] : ['no cdp run']));
  // VLAN 1 has its own name, that cannot be changed.
  const vlans = c.vlans.filter((v) => v.id !== 1);
  if (vlans.length > 0) add('vtp mode transparent');
  for (const v of vlans) add(`vlan ${v.id}`, ...(v.name ? [` name ${v.name}`] : []));
  for (const g of c.objectGroups)
    add(
      `object-group network ${g.name}`,
      ...g.entries.map((e) =>
        e.kind === 'host' ? ` host ${e.ip}` : ` ${e.ip} ${prefixToMask(e.prefix)}`,
      ),
    );
  for (const l of c.lags)
    add(...head(l), ...layers(l), ...common(l), ...edge(l), ...(l.shutdown ? [' shutdown'] : []));
  for (const l of c.loopbacks)
    add(...head(l), ...layer3(l.l3!), ...(l.shutdown ? [' shutdown'] : []));
  if (c.management)
    add(
      ...head(c.management),
      ...layer3(c.management.l3!),
      ...(c.management.shutdown ? [' shutdown'] : []),
    );
  for (const p of c.ports) add(...physical(p, c.lags));
  for (const s of c.svis)
    add(...head(s), ...layer3(s.l3!), ...common(s), ...(s.shutdown ? [' shutdown'] : []));
  for (const o of c.ospf) {
    const passive = [...c.svis, ...c.lags, ...c.ports].filter(
      (i) => i.l3?.ospf?.process === o.process && i.l3.ospf.passive,
    );
    add(
      `router ospf ${o.process}${o.vrf ? ` vrf ${o.vrf}` : ''}`,
      ...(o.routerId ? [` router-id ${o.routerId}`] : []),
      ...o.areas.flatMap((a) => (a.type ? [` area ${a.id} ${a.type}`] : [])),
      ...o.redistribute.map((r) => ` redistribute ${r} subnets`),
      ...passive.map((i) => ` passive-interface ${i.name}`),
      ...(o.defaultOriginate ? [' default-information originate'] : []),
    );
  }
  const routes: string[] = [];
  for (const r of c.routes) {
    if (!c.routing && !r.vrf && r.prefix === 0 && r.gateway) {
      routes.push(`ip default-gateway ${r.gateway}`);
      continue;
    }
    routes.push(
      `ip route ${r.vrf ? `vrf ${r.vrf} ` : ''}${r.ip} ${prefixToMask(r.prefix)} ` +
        `${r.blackhole ? 'Null0' : (r.gateway ?? r.device)}` +
        `${r.distance !== undefined ? ` ${r.distance}` : ''}${r.name ? ` name ${r.name}` : ''}`,
    );
  }
  add(...routes);
  for (const a of c.acls) add(...accessList(a));
  if (c.location) add(`snmp-server location ${c.location}`);
  if (c.lineAcl) add('line vty 0 15', ` access-class ${c.lineAcl} in`);
  add('end');
  return `${blocks.map((b) => b.join('\n')).join('\n!\n')}\n`;
}
