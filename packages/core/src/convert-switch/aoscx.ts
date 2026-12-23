// The new switch in the words of AOS-CX 10 (#96): a VSF stack, a switch alone, or half of a VSX
// pair.

import { formatVlanSet } from '../model/vlans';
import { prefixToMask } from '../model/ip';
import { merge } from './iosxe';
import { firmwarePrefix } from './targets';
import type {
  AclAddress,
  AclPort,
  NewAcl,
  NewInterface,
  NewLayer2,
  NewLayer3,
  NewPort,
  NewSwitchConfig,
} from './types';

const PROTOCOL: Record<number, string> = {
  0: 'any',
  1: 'icmp',
  2: 'igmp',
  6: 'tcp',
  17: 'udp',
  47: 'gre',
  50: 'esp',
  51: 'ah',
  89: 'ospf',
  103: 'pim',
  132: 'sctp',
};
const ICMP: Record<number, string> = { 0: 'echo-reply', 8: 'echo' };

const address = (a: AclAddress): string => {
  if (a.kind === 'any') return 'any';
  if (a.kind === 'host') return a.ip;
  if (a.kind === 'group') return a.name;
  // A mask with holes never gets here: see aclRules.
  return a.kind === 'subnet' ? `${a.ip}/${prefixToMask(a.prefix)}` : a.ip;
};
const port = (p: AclPort | undefined) => (p ? ` ${p.op} ${p.ports.join(' ')}` : '');

function accessList(acl: NewAcl): string[] {
  const out = [`access-list ip ${acl.name}`];
  let seq = 10;
  for (const e of acl.entries) {
    if ('remark' in e) {
      if (e.remark) out.push(`    ${seq} comment ${e.remark}`);
    } else
      out.push(
        `    ${seq} ${e.action} ${PROTOCOL[e.protocol] ?? e.protocol} ${address(e.source)}${port(e.sourcePort)}` +
          ` ${address(e.destination)}${port(e.destinationPort)}` +
          `${e.icmp !== undefined ? ` icmp-type ${ICMP[e.icmp] ?? e.icmp}` : ''}` +
          `${e.established ? ' established' : ''}${e.log ? ' log' : ''}`,
      );
    seq += 10;
  }
  return out;
}

function vlans(l2: NewLayer2): string[] {
  if (l2.access && l2.voice === undefined) return [`    vlan access ${l2.untagged ?? 1}`];
  const native =
    l2.untagged !== undefined
      ? `    vlan trunk native ${l2.untagged}`
      : '    vlan trunk native 1 tag';
  if (l2.tagged.all) return [native, '    vlan trunk allowed all'];
  const ranges =
    l2.untagged !== undefined && !l2.blocked
      ? merge(l2.tagged.ranges, l2.untagged)
      : l2.tagged.ranges;
  return ranges.length > 0
    ? [native, `    vlan trunk allowed ${formatVlanSet({ all: false, ranges })}`]
    : [native, '    no vlan trunk allowed all'];
}

function layer3(l3: NewLayer3, own: { svi?: boolean; management?: boolean } = {}): string[] {
  const out: string[] = [];
  if (l3.vrf && !own.management) out.push(`    vrf attach ${l3.vrf}`);
  if (l3.dhcp) out.push('    ip dhcp');
  for (const a of l3.addresses)
    out.push(
      own.management
        ? `    ip static ${a.ip}/${a.prefix}`
        : `    ip address ${a.ip}/${a.prefix}${a.secondary ? ' secondary' : ''}`,
    );
  const active = l3.gateways.filter((g) => g.protocol === 'active-gateway');
  if (active[0]?.mac) out.push(`    active-gateway ip mac ${active[0].mac}`);
  for (const g of active) out.push(`    active-gateway ip ${g.ip}`);
  for (const h of l3.helpers) out.push(`    ip helper-address ${h}`);
  if (l3.ospf) {
    out.push(`    ip ospf ${l3.ospf.process} area ${l3.ospf.area}`);
    if (l3.ospf.passive) out.push('    ip ospf passive');
    if (l3.ospf.cost !== undefined) out.push(`    ip ospf cost ${l3.ospf.cost}`);
  }
  for (const group of new Set(
    l3.gateways.flatMap((g) => (g.protocol === 'vrrp' ? [g.group] : [])),
  )) {
    const list = l3.gateways.filter((g) => g.protocol === 'vrrp' && g.group === group);
    out.push(`    vrrp ${group} address-family ipv4`);
    for (const g of list)
      out.push(`        address ${g.ip} ${g.secondary ? 'secondary' : 'primary'}`);
    if (list[0]!.priority !== undefined) out.push(`        priority ${list[0]!.priority}`);
    if (list[0]!.preempt) out.push('        preempt');
    out.push('        no shutdown', '        exit');
  }
  return out;
}

const head = (i: NewInterface, name = i.name): string[] => [
  `interface ${name}`,
  ...(i.description ? [`    description ${i.description}`] : []),
  i.shutdown ? '    shutdown' : '    no shutdown',
];

/** Layer 2 or 3, the MTU, the access lists and the spanning tree of a port or of a LAG. */
function body(i: NewInterface): string[] {
  const out: string[] = [];
  if (i.l2) out.push('    no routing', ...vlans(i.l2));
  else if (i.l3) out.push('    routing', ...layer3(i.l3));
  if (i.mtu) out.push(`    mtu ${i.mtu}`, ...(i.l3 ? [`    ip mtu ${i.mtu}`] : []));
  const routed = i.l3 && !i.l2 ? 'routed-' : '';
  if (i.aclIn) out.push(`    apply access-list ip ${i.aclIn} ${routed}in`);
  if (i.aclOut) out.push(`    apply access-list ip ${i.aclOut} ${routed}out`);
  if (i.edge)
    out.push(`    spanning-tree port-type admin-edge${i.l2 && !i.l2.access ? ' trunk' : ''}`);
  if (i.bpduguard) out.push('    spanning-tree bpdu-guard');
  return out;
}

function physical(p: NewPort): string[] {
  const out = head(p);
  if (p.speed) out.push(`    speed ${speed(p.speed, p.duplex)}`);
  if (p.lag) out.push(`    lag ${p.lag.id}`);
  else out.push(...body(p));
  if (p.poeOff) out.push('    no power-over-ethernet');
  if (p.discovery?.lldpTransmit === false) out.push('    no lldp transmit');
  if (p.discovery?.lldpReceive === false) out.push('    no lldp receive');
  if (p.security) {
    out.push('    port-access port-security', '        enable');
    if (p.security.maximum !== undefined) out.push(`        client-limit ${p.security.maximum}`);
    if (p.security.sticky) out.push('        sticky-learn enable');
    for (const m of p.security.macs)
      out.push(
        `        ${m.sticky ? 'sticky-' : ''}mac-address ${m.mac}${m.vlan ? ` vlan ${m.vlan}` : ''}`,
      );
    out.push('        exit');
  }
  if (p.dot1x?.dot1x || p.dot1x?.mab) {
    // The computer and the phone, each with its own answer.
    out.push(
      `    aaa authentication port-access client-limit ${p.l2?.voice !== undefined ? 2 : 1}`,
    );
    if (p.dot1x.dot1x)
      out.push('    aaa authentication port-access dot1x authenticator', '        enable');
    if (p.dot1x.mab) out.push('    aaa authentication port-access mac-auth', '        enable');
  }
  return out;
}

const speed = (value: number, duplex: string | undefined) =>
  value >= 10000 ? `${value / 1000}g` : `${value}-${duplex === 'half' ? 'half' : 'full'}`;

/** The configuration of the new switch, as "show running-config" would write it. */
export function writeAoscx(c: NewSwitchConfig): string {
  const out: string[] = [
    `!Version AOS-CX ${firmwarePrefix(c.target)}.${c.target.version}`,
    '!export-password: default',
    `hostname ${c.target.hostname}`,
  ];
  if (!c.lldp) out.push('no lldp');
  for (const v of c.vrfs) if (v !== 'mgmt') out.push(`vrf ${v}`);
  if (c.ports.some((p) => p.security)) out.push('port-access port-security enable');
  if (c.location) out.push(`snmp-server system-location ${c.location}`);
  // The links of the stack are in the hands of who cables it: see the issues of the target.
  if (c.target.members.length > 1)
    for (const m of c.target.members)
      out.push(`vsf member ${m.member}`, `    type ${m.model.toLowerCase()}`);
  for (const g of c.objectGroups) {
    out.push(`object-group ip address ${g.name}`);
    g.entries.forEach((e, i) =>
      out.push(
        `    ${(i + 1) * 10} ${e.kind === 'host' ? e.ip : `${e.ip}/${prefixToMask(e.prefix)}`}`,
      ),
    );
  }
  for (const a of c.acls) out.push(...accessList(a));
  for (const v of c.vlans) {
    out.push(`vlan ${v.id}`);
    // The name of VLAN 1 is fixed.
    if (v.name && v.id !== 1) out.push(`    name ${v.name}`);
    if (v.voice) out.push('    voice');
    if (v.aclIn) out.push(`    apply access-list ip ${v.aclIn} in`);
    if (v.aclOut) out.push(`    apply access-list ip ${v.aclOut} out`);
  }
  if (c.ports.some((p) => p.dot1x?.dot1x))
    out.push('aaa authentication port-access dot1x authenticator', '    enable');
  if (c.ports.some((p) => p.dot1x?.mab))
    out.push('aaa authentication port-access mac-auth', '    enable');
  if (c.management) {
    out.push(...head(c.management), ...layer3(c.management.l3!, { management: true }));
    const gateway = managementRoute(c)?.gateway;
    if (gateway) out.push(`    default-gateway ${gateway}`);
  }
  for (const l of c.lags) {
    const fixed = l.mode === 'on';
    out.push(
      ...head(l, `lag ${l.id}${l.multiChassis ? ` multi-chassis${fixed ? ' static' : ''}` : ''}`),
      ...body(l),
      ...(fixed ? [] : [`    lacp mode ${l.mode}`]),
    );
  }
  for (const p of c.ports) out.push(...physical(p));
  for (const l of c.loopbacks)
    out.push(...head(l, l.name.replace(/(\d+)/, ' $1')).slice(0, -1), ...layer3(l.l3!));
  for (const s of c.svis) {
    out.push(...head(s, `vlan ${s.vlan}`), ...layer3(s.l3!, { svi: true }));
    if (s.mtu) out.push(`    ip mtu ${s.mtu}`);
    if (s.aclIn) out.push(`    apply access-list ip ${s.aclIn} routed-in`);
    if (s.aclOut) out.push(`    apply access-list ip ${s.aclOut} routed-out`);
  }
  if (c.pair) {
    out.push(
      'vsx',
      `    system-mac ${c.pair.systemMac}`,
      `    inter-switch-link ${c.pair.peerLink.replace(/^lag/, 'lag ')}`,
      `    role ${c.pair.role}`,
    );
    const k = c.pair.keepalive;
    if (k)
      out.push(
        `    keepalive peer ${k.destination}${k.source ? ` source ${k.source}` : ''}${k.vrf ? ` vrf ${k.vrf}` : ''}`,
      );
  }
  for (const r of c.routes) {
    if (r === managementRoute(c)) continue;
    out.push(
      `ip route ${r.ip}/${r.prefix} ${r.blackhole ? 'blackhole' : (r.gateway ?? r.device)}` +
        `${r.vrf ? ` vrf ${r.vrf}` : ''}${r.distance !== undefined ? ` distance ${r.distance}` : ''}` +
        `${r.name ? ` name ${r.name}` : ''}`,
    );
  }
  for (const o of c.ospf) {
    out.push(`router ospf ${o.process}${o.vrf ? ` vrf ${o.vrf}` : ''}`);
    if (o.routerId) out.push(`    router-id ${o.routerId}`);
    if (o.defaultOriginate) out.push('    default-information originate');
    for (const r of o.redistribute) out.push(`    redistribute ${r}`);
    for (const a of o.areas) out.push(`    area ${a.id}${a.type ? ` ${a.type}` : ''}`);
  }
  return `${out.join('\n')}\n`;
}

/** The default route of the management port, that a CX writes on the port. */
export function managementRoute(c: NewSwitchConfig) {
  return c.management && !c.management.shutdown
    ? c.routes.find((r) => r.vrf === 'mgmt' && r.prefix === 0 && r.gateway)
    : undefined;
}
