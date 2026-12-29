// Writes a FortiOS configuration (#45, parts 8 and 9: #69, #71) from what the conversion decided,
// in the order FortiOS needs: interfaces, zones, SD-WAN, addresses, groups, services, VIPs, IP
// pools, IPsec, policies, local-in policies, central NAT, routes and dynamic routing. Only what
// the reader of the app understands is written, so that the configuration can be read again and
// checked. Keys are never written: a placeholder stands for each of them.

import type { FortiosVersion } from '../convert/types';
import type { Prefix } from '../model/types';
import { prefixToMask } from '../model/ip';

export interface FgtInterface {
  name: string;
  type: 'physical' | 'vlan' | 'aggregate' | 'loopback' | 'tunnel';
  /** Tunnel: the address of the other end. */
  remoteIp?: Prefix;
  ip?: Prefix;
  secondary?: Prefix[];
  mode?: 'dhcp' | 'pppoe';
  allowaccess?: string[];
  alias?: string;
  description?: string;
  role?: 'lan' | 'wan' | 'dmz';
  /** VLAN: the interface it sits on. */
  parent?: string;
  vlanId?: number;
  /** Aggregate: its ports. */
  members?: string[];
  down?: boolean;
  mtu?: number;
  /** Absent: "root". */
  vdom?: string;
  /** Already on the FortiGate: only what is written here changes (#137). */
  existing?: boolean;
  /** The DHCP servers its requests are sent to. */
  relay?: string[];
}

export interface FgtZone {
  name: string;
  interfaces: string[];
  intrazone: 'allow' | 'deny';
}

export interface FgtAddress {
  name: string;
  type: 'ipmask' | 'iprange' | 'fqdn' | 'geography' | 'interface-subnet';
  subnet?: Prefix;
  start?: string;
  end?: string;
  fqdn?: string;
  country?: string;
  interface?: string;
  comment?: string;
}

export interface FgtAddressGroup {
  name: string;
  members: string[];
  exclude?: string[];
  comment?: string;
}

export interface FgtService {
  name: string;
  protocol: 'TCP/UDP/SCTP' | 'ICMP' | 'IP';
  /** "443", "8000-8100", "53:1024-65535" (destination:source). */
  tcp?: string[];
  udp?: string[];
  sctp?: string[];
  icmpType?: number;
  icmpCode?: number;
  protocolNumber?: number;
  comment?: string;
}

export interface FgtServiceGroup {
  name: string;
  members: string[];
  comment?: string;
}

export interface FgtVip {
  name: string;
  /** One address or a range "a-b". */
  extip: string;
  mappedip: string;
  extintf: string;
  portforward?: { protocol: 'tcp' | 'udp' | 'sctp'; extport: string; mappedport: string };
  comment?: string;
}

export interface FgtIpPool {
  name: string;
  type: 'overload' | 'one-to-one';
  startip: string;
  endip: string;
  comment?: string;
}

export interface FgtPolicy {
  id: number;
  name?: string;
  srcintf: string[];
  dstintf: string[];
  srcaddr: string[];
  dstaddr: string[];
  srcaddrNegate?: boolean;
  dstaddrNegate?: boolean;
  service: string[];
  serviceNegate?: boolean;
  action: 'accept' | 'deny';
  nat?: boolean;
  poolname?: string[];
  logtraffic: 'all' | 'disable';
  disabled?: boolean;
  comments?: string;
}

export interface FgtRoute {
  id: number;
  dst: Prefix;
  /** Through the members of SD-WAN zones, instead of a device and a gateway (#71). */
  sdwanZone?: string[];
  gateway?: string;
  device?: string;
  distance?: number;
  blackhole?: boolean;
  disabled?: boolean;
  comment?: string;
}

/** What stands for a pre-shared key: the configuration never carries one (#71). */
export const PSK_PLACEHOLDER = 'CHANGE-ME';

export interface FgtPhase2 {
  name: string;
  phase1: string;
  proposals: string[];
  dhgrp: number[];
  pfs: boolean;
  autoNegotiate: boolean;
  keylifeSeconds?: number;
  srcSubnet?: Prefix;
  dstSubnet?: Prefix;
}

export interface FgtTunnel {
  name: string;
  interface: string;
  type: 'static' | 'dynamic' | 'ddns';
  remoteGw?: string;
  remoteGwDdns?: string;
  ikeVersion: 1 | 2;
  mode?: 'main' | 'aggressive';
  proposals: string[];
  dhgrp: number[];
  authmethod: 'psk' | 'signature';
  dpd?: 'disable' | 'on-idle' | 'on-demand';
  natTraversal?: 'enable' | 'disable' | 'forced';
  keylife?: number;
  localId?: string;
  peerId?: string;
  phase2: FgtPhase2[];
}

export interface FgtPrefixList {
  name: string;
  rules: { id: number; action: 'permit' | 'deny'; prefix?: Prefix; ge?: number; le?: number }[];
}

export interface FgtBgpNeighbor {
  /** The IP of the neighbour, or the name of the group. */
  name: string;
  remoteAs?: string;
  description?: string;
  updateSource?: string;
  interface?: string;
  prefixListIn?: string;
  prefixListOut?: string;
  routeReflectorClient?: boolean;
  nextHopSelf?: boolean;
  shutdown?: boolean;
}

export interface FgtBgp {
  as: string;
  routerId?: string;
  neighbors: FgtBgpNeighbor[];
  groups: FgtBgpNeighbor[];
  ranges: { id: number; prefix: Prefix; group: string }[];
  networks: { id: number; prefix: Prefix }[];
  redistribute: string[];
}

export interface FgtOspf {
  routerId?: string;
  defaultOriginate?: boolean;
  passive: string[];
  areas: { id: string; type?: 'stub' | 'nssa' }[];
  interfaces: { name: string; interface: string; cost?: number }[];
  networks: { id: number; prefix: Prefix; area: string }[];
  redistribute: string[];
}

export interface FgtPolicyRoute {
  id: number;
  inputDevices: string[];
  src: Prefix[];
  srcaddr: string[];
  dst: Prefix[];
  dstaddr: string[];
  protocol?: number;
  gateway?: string;
  outputDevice?: string;
  action: 'permit' | 'deny';
  disabled?: boolean;
  comments?: string;
}

export interface FgtSdwan {
  zones: string[];
  members: {
    seq: number;
    interface: string;
    zone: string;
    gateway?: string;
    priority?: number;
    cost?: number;
    weight?: number;
    disabled?: boolean;
  }[];
  healthChecks: { name: string; servers: string[]; protocol: string; members: number[] }[];
  rules: {
    id: number;
    name: string;
    mode: 'manual' | 'priority';
    src: string[];
    dst: string[];
    healthCheck?: string;
    priorityMembers: number[];
    disabled?: boolean;
  }[];
}

export interface FgtLocalIn {
  id: number;
  intf: string[];
  srcaddr: string[];
  dstaddr: string[];
  service: string[];
  action: 'accept' | 'deny';
  disabled?: boolean;
  comments?: string;
}

export interface FgtCentralSnat {
  id: number;
  srcintf: string[];
  dstintf: string[];
  origAddr: string[];
  dstAddr: string[];
  /** Absent: no translation. */
  nat?: boolean;
  natippool?: string[];
  disabled?: boolean;
  comments?: string;
}

export interface FortigateConfig {
  /** Model code of the header ("FG100F", "FGT60F"). */
  modelCode: string;
  version: FortiosVersion;
  hostname: string;
  interfaces: FgtInterface[];
  zones: FgtZone[];
  addresses: FgtAddress[];
  addressGroups: FgtAddressGroup[];
  services: FgtService[];
  serviceGroups: FgtServiceGroup[];
  vips: FgtVip[];
  ippools: FgtIpPool[];
  policies: FgtPolicy[];
  routes: FgtRoute[];
  tunnels?: FgtTunnel[];
  localIn?: FgtLocalIn[];
  /** Central NAT: on, with its source NAT table (#71). */
  centralSnat?: FgtCentralSnat[];
  policyRoutes?: FgtPolicyRoute[];
  sdwan?: FgtSdwan;
  prefixLists?: FgtPrefixList[];
  bgp?: FgtBgp;
  ospf?: FgtOspf;
}

/** A string as FortiOS writes it: quoted, without the characters it does not accept. */
export function quote(text: string): string {
  return `"${text.replace(/["\\]/g, "'").replace(/[\r\n\t]+/g, ' ')}"`;
}

const quoted = (list: readonly string[]) => list.map(quote).join(' ');
const ipMask = (p: Prefix) => `${p.ip} ${prefixToMask(p.prefix)}`;

/** The model code of the header: "FG-100F" → "FG100F", "FG-60F" → "FGT60F". */
export function modelCode(model: string | undefined): string {
  if (!model) return 'FGVM64';
  const m = /^FG-?(\d+)(.*)$/i.exec(model);
  if (!m) return model.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const number = Number(m[1]);
  return `${number < 100 ? 'FGT' : 'FG'}${m[1]}${m[2]!.replace(/[^A-Za-z0-9]/g, '').toUpperCase()}`;
}

/** The release written in the header for a version: the first one of the branch. */
const RELEASE: Record<FortiosVersion, string> = {
  '7.0': '7.0.0',
  '7.2': '7.2.0',
  '7.4': '7.4.0',
  '7.6': '7.6.0',
  '8.0': '8.0.0',
};

class Writer {
  readonly lines: string[] = [];
  private depth = 0;

  line(text: string) {
    this.lines.push(`${'    '.repeat(this.depth)}${text}`);
  }
  set(key: string, value: string | number | undefined) {
    if (value === undefined || value === '') return;
    this.line(`set ${key} ${value}`);
  }
  block(path: string, body: () => void) {
    this.line(`config ${path}`);
    this.depth++;
    body();
    this.depth--;
    this.line('end');
  }
  edit(name: string | number, body: () => void) {
    this.line(`edit ${typeof name === 'number' ? name : quote(name)}`);
    this.depth++;
    body();
    this.depth--;
    this.line('next');
  }
}

export function writeFortios(config: FortigateConfig): string {
  const w = new Writer();
  w.lines.push(
    `#config-version=${config.modelCode}-${RELEASE[config.version]}-FW-build0001-000000:opmode=0:vdom=0:user=admin`,
    '#conf_file_ver=1',
    '#buildno=0001',
    '#global_vdom=1',
  );
  w.block('system global', () => {
    w.set('alias', quote(config.hostname));
    w.set('hostname', quote(config.hostname));
  });
  writeSections(w, config);
  return `${w.lines.join('\n')}\n`;
}

/** The sections alone, as commands for a FortiGate that has its configuration already (#137). */
export function fortiosCommands(
  sections: Partial<Omit<FortigateConfig, 'modelCode' | 'version' | 'hostname'>>,
): string[] {
  const w = new Writer();
  writeSections(w, {
    interfaces: [],
    zones: [],
    addresses: [],
    addressGroups: [],
    services: [],
    serviceGroups: [],
    vips: [],
    ippools: [],
    policies: [],
    routes: [],
    ...sections,
  });
  return w.lines;
}

function writeSections(
  w: Writer,
  config: Omit<FortigateConfig, 'modelCode' | 'version' | 'hostname'>,
) {
  if (config.interfaces.length > 0) {
    w.block('system interface', () => {
      for (const i of config.interfaces) {
        w.edit(i.name, () => {
          if (!i.existing) w.set('vdom', quote(i.vdom ?? 'root'));
          if (i.mode) w.set('mode', i.mode);
          if (i.ip) w.set('ip', ipMask(i.ip));
          if (i.allowaccess?.length) w.set('allowaccess', i.allowaccess.join(' '));
          if (i.down) w.set('status', 'down');
          if (i.type === 'aggregate') w.set('type', 'aggregate');
          else if (i.type === 'loopback') w.set('type', 'loopback');
          else if (i.type === 'tunnel') w.set('type', 'tunnel');
          if (i.remoteIp) w.set('remote-ip', ipMask(i.remoteIp));
          else if (i.type === 'physical') w.set('type', 'physical');
          if (i.members?.length) w.set('member', quoted(i.members));
          if (i.alias) w.set('alias', quote(i.alias.slice(0, 25)));
          if (i.description) w.set('description', quote(i.description.slice(0, 255)));
          if (i.role) w.set('role', i.role);
          if (i.mtu) {
            w.set('mtu-override', 'enable');
            w.set('mtu', i.mtu);
          }
          if (i.relay?.length) {
            w.set('dhcp-relay-service', 'enable');
            w.set('dhcp-relay-ip', quoted(i.relay));
          }
          if (i.parent) w.set('interface', quote(i.parent));
          if (i.vlanId !== undefined) w.set('vlanid', i.vlanId);
          if (i.secondary?.length) {
            w.set('secondary-IP', 'enable');
            w.block('secondaryip', () => {
              i.secondary!.forEach((s, n) =>
                w.edit(n + 1, () => {
                  w.set('ip', ipMask(s));
                }),
              );
            });
          }
        });
      }
    });
  }
  if (config.zones.length > 0) {
    w.block('system zone', () => {
      for (const z of config.zones) {
        w.edit(z.name, () => {
          w.set('intrazone', z.intrazone);
          w.set('interface', quoted(z.interfaces));
        });
      }
    });
  }
  if (config.centralSnat) {
    w.block('system settings', () => {
      w.set('central-nat', 'enable');
    });
  }
  if (config.sdwan) writeSdwan(w, config.sdwan);
  if (config.addresses.length > 0) {
    w.block('firewall address', () => {
      for (const a of config.addresses) {
        w.edit(a.name, () => {
          if (a.type !== 'ipmask') w.set('type', a.type);
          if (a.comment) w.set('comment', quote(a.comment.slice(0, 255)));
          if (a.subnet) w.set('subnet', ipMask(a.subnet));
          if (a.start) w.set('start-ip', a.start);
          if (a.end) w.set('end-ip', a.end);
          if (a.fqdn) w.set('fqdn', quote(a.fqdn));
          if (a.country) w.set('country', quote(a.country));
          if (a.interface) w.set('interface', quote(a.interface));
        });
      }
    });
  }
  if (config.addressGroups.length > 0) {
    w.block('firewall addrgrp', () => {
      for (const g of config.addressGroups) {
        w.edit(g.name, () => {
          w.set('member', quoted(g.members));
          if (g.exclude?.length) {
            w.set('exclude', 'enable');
            w.set('exclude-member', quoted(g.exclude));
          }
          if (g.comment) w.set('comment', quote(g.comment.slice(0, 255)));
        });
      }
    });
  }
  if (config.services.length > 0) {
    w.block('firewall service custom', () => {
      for (const s of config.services) {
        w.edit(s.name, () => {
          if (s.protocol !== 'TCP/UDP/SCTP') w.set('protocol', s.protocol);
          if (s.tcp?.length) w.set('tcp-portrange', s.tcp.join(' '));
          if (s.udp?.length) w.set('udp-portrange', s.udp.join(' '));
          if (s.sctp?.length) w.set('sctp-portrange', s.sctp.join(' '));
          if (s.icmpType !== undefined) w.set('icmptype', s.icmpType);
          if (s.icmpCode !== undefined) w.set('icmpcode', s.icmpCode);
          if (s.protocolNumber !== undefined) w.set('protocol-number', s.protocolNumber);
          if (s.comment) w.set('comment', quote(s.comment.slice(0, 255)));
        });
      }
    });
  }
  if (config.serviceGroups.length > 0) {
    w.block('firewall service group', () => {
      for (const g of config.serviceGroups) {
        w.edit(g.name, () => {
          w.set('member', quoted(g.members));
          if (g.comment) w.set('comment', quote(g.comment.slice(0, 255)));
        });
      }
    });
  }
  if (config.vips.length > 0) {
    w.block('firewall vip', () => {
      for (const v of config.vips) {
        w.edit(v.name, () => {
          if (v.comment) w.set('comment', quote(v.comment.slice(0, 255)));
          w.set('extip', v.extip);
          w.set('mappedip', quote(v.mappedip));
          w.set('extintf', quote(v.extintf));
          if (v.portforward) {
            w.set('portforward', 'enable');
            if (v.portforward.protocol !== 'tcp') w.set('protocol', v.portforward.protocol);
            w.set('extport', v.portforward.extport);
            w.set('mappedport', v.portforward.mappedport);
          }
        });
      }
    });
  }
  if (config.ippools.length > 0) {
    w.block('firewall ippool', () => {
      for (const p of config.ippools) {
        w.edit(p.name, () => {
          if (p.type !== 'overload') w.set('type', p.type);
          w.set('startip', p.startip);
          w.set('endip', p.endip);
          if (p.comment) w.set('comments', quote(p.comment.slice(0, 255)));
        });
      }
    });
  }
  if (config.tunnels?.length) writeTunnels(w, config.tunnels);
  if (config.policies.length > 0) {
    w.block('firewall policy', () => {
      for (const p of config.policies) {
        w.edit(p.id, () => {
          if (p.name) w.set('name', quote(p.name));
          if (p.disabled) w.set('status', 'disable');
          w.set('srcintf', quoted(p.srcintf));
          w.set('dstintf', quoted(p.dstintf));
          w.set('action', p.action);
          w.set('srcaddr', quoted(p.srcaddr));
          w.set('dstaddr', quoted(p.dstaddr));
          if (p.srcaddrNegate) w.set('srcaddr-negate', 'enable');
          if (p.dstaddrNegate) w.set('dstaddr-negate', 'enable');
          w.set('schedule', quote('always'));
          w.set('service', quoted(p.service));
          if (p.serviceNegate) w.set('service-negate', 'enable');
          if (p.nat && !config.centralSnat) {
            w.set('nat', 'enable');
            if (p.poolname?.length) {
              w.set('ippool', 'enable');
              w.set('poolname', quoted(p.poolname));
            }
          }
          w.set('logtraffic', p.logtraffic);
          if (p.comments) w.set('comments', quote(p.comments.slice(0, 1023)));
        });
      }
    });
  }
  if (config.localIn?.length) {
    w.block('firewall local-in-policy', () => {
      for (const p of config.localIn!) {
        w.edit(p.id, () => {
          if (p.disabled) w.set('status', 'disable');
          w.set('intf', quoted(p.intf));
          w.set('srcaddr', quoted(p.srcaddr));
          w.set('dstaddr', quoted(p.dstaddr));
          w.set('action', p.action);
          w.set('service', quoted(p.service));
          w.set('schedule', quote('always'));
          if (p.comments) w.set('comments', quote(p.comments.slice(0, 1023)));
        });
      }
    });
  }
  if (config.centralSnat?.length) {
    w.block('firewall central-snat-map', () => {
      for (const r of config.centralSnat!) {
        w.edit(r.id, () => {
          if (r.disabled) w.set('status', 'disable');
          w.set('srcintf', quoted(r.srcintf));
          w.set('dstintf', quoted(r.dstintf));
          w.set('orig-addr', quoted(r.origAddr));
          w.set('dst-addr', quoted(r.dstAddr));
          if (!r.nat) w.set('nat', 'disable');
          else if (r.natippool?.length) w.set('nat-ippool', quoted(r.natippool));
          if (r.comments) w.set('comments', quote(r.comments.slice(0, 1023)));
        });
      }
    });
  }
  if (config.routes.length > 0) {
    w.block('router static', () => {
      for (const r of config.routes) {
        w.edit(r.id, () => {
          if (r.disabled) w.set('status', 'disable');
          if (r.dst.prefix !== 0) w.set('dst', ipMask(r.dst));
          if (r.gateway) w.set('gateway', r.gateway);
          if (r.distance !== undefined) w.set('distance', r.distance);
          if (r.device) w.set('device', quote(r.device));
          if (r.sdwanZone?.length) w.set('sdwan-zone', quoted(r.sdwanZone));
          if (r.blackhole) w.set('blackhole', 'enable');
          if (r.comment) w.set('comment', quote(r.comment.slice(0, 255)));
        });
      }
    });
  }
  if (config.policyRoutes?.length) {
    w.block('router policy', () => {
      for (const r of config.policyRoutes!) {
        w.edit(r.id, () => {
          if (r.disabled) w.set('status', 'disable');
          if (r.inputDevices.length) w.set('input-device', quoted(r.inputDevices));
          if (r.src.length) w.set('src', quoted(r.src.map((x) => ipMask(x).replace(' ', '/'))));
          if (r.srcaddr.length) w.set('srcaddr', quoted(r.srcaddr));
          if (r.dst.length) w.set('dst', quoted(r.dst.map((x) => ipMask(x).replace(' ', '/'))));
          if (r.dstaddr.length) w.set('dstaddr', quoted(r.dstaddr));
          if (r.protocol !== undefined) w.set('protocol', r.protocol);
          if (r.action === 'deny') w.set('action', 'deny');
          if (r.gateway) w.set('gateway', r.gateway);
          if (r.outputDevice) w.set('output-device', quote(r.outputDevice));
          if (r.comments) w.set('comments', quote(r.comments.slice(0, 255)));
        });
      }
    });
  }
  if (config.prefixLists?.length) {
    w.block('router prefix-list', () => {
      for (const l of config.prefixLists!) {
        w.edit(l.name, () => {
          w.block('rule', () => {
            for (const r of l.rules) {
              w.edit(r.id, () => {
                if (r.action === 'deny') w.set('action', 'deny');
                w.set('prefix', r.prefix ? ipMask(r.prefix) : 'any');
                if (r.ge !== undefined) w.set('ge', r.ge);
                if (r.le !== undefined) w.set('le', r.le);
              });
            }
          });
        });
      }
    });
  }
  if (config.ospf) writeOspf(w, config.ospf);
  if (config.bgp) writeBgp(w, config.bgp);
}

function writeTunnels(w: Writer, tunnels: readonly FgtTunnel[]) {
  w.block('vpn ipsec phase1-interface', () => {
    for (const t of tunnels) {
      w.edit(t.name, () => {
        if (t.type !== 'static') w.set('type', t.type);
        w.set('interface', quote(t.interface));
        w.set('ike-version', t.ikeVersion);
        if (t.ikeVersion === 1 && t.mode) w.set('mode', t.mode);
        if (t.localId) w.set('localid', quote(t.localId));
        if (t.peerId) {
          w.set('peertype', 'one');
          w.set('peerid', quote(t.peerId));
        } else w.set('peertype', 'any');
        w.set('proposal', t.proposals.join(' '));
        w.set('dhgrp', t.dhgrp.join(' '));
        if (t.dpd) w.set('dpd', t.dpd);
        if (t.natTraversal) w.set('nattraversal', t.natTraversal);
        if (t.keylife !== undefined) w.set('keylife', t.keylife);
        if (t.authmethod === 'signature') w.set('authmethod', 'signature');
        if (t.remoteGw) w.set('remote-gw', t.remoteGw);
        if (t.remoteGwDdns) w.set('remotegw-ddns', quote(t.remoteGwDdns));
        if (t.authmethod === 'psk') w.set('psksecret', quote(PSK_PLACEHOLDER));
      });
    }
  });
  w.block('vpn ipsec phase2-interface', () => {
    for (const t of tunnels) {
      for (const p of t.phase2) {
        w.edit(p.name, () => {
          w.set('phase1name', quote(p.phase1));
          w.set('proposal', p.proposals.join(' '));
          if (!p.pfs) w.set('pfs', 'disable');
          else w.set('dhgrp', p.dhgrp.join(' '));
          w.set('auto-negotiate', p.autoNegotiate ? 'enable' : 'disable');
          if (p.keylifeSeconds !== undefined) w.set('keylifeseconds', p.keylifeSeconds);
          if (p.srcSubnet) w.set('src-subnet', ipMask(p.srcSubnet));
          if (p.dstSubnet) w.set('dst-subnet', ipMask(p.dstSubnet));
        });
      }
    }
  });
}

function writeSdwan(w: Writer, sdwan: FgtSdwan) {
  w.block('system sdwan', () => {
    w.set('status', 'enable');
    w.block('zone', () => {
      for (const z of sdwan.zones) w.edit(z, () => {});
    });
    w.block('members', () => {
      for (const m of sdwan.members) {
        w.edit(m.seq, () => {
          w.set('interface', quote(m.interface));
          w.set('zone', quote(m.zone));
          if (m.gateway) w.set('gateway', m.gateway);
          if (m.priority !== undefined) w.set('priority', m.priority);
          if (m.cost !== undefined) w.set('cost', m.cost);
          if (m.weight !== undefined) w.set('weight', m.weight);
          if (m.disabled) w.set('status', 'disable');
        });
      }
    });
    if (sdwan.healthChecks.length) {
      w.block('health-check', () => {
        for (const h of sdwan.healthChecks) {
          w.edit(h.name, () => {
            w.set('server', quoted(h.servers));
            w.set('protocol', h.protocol);
            w.set('members', h.members.join(' '));
          });
        }
      });
    }
    if (sdwan.rules.length) {
      w.block('service', () => {
        for (const r of sdwan.rules) {
          w.edit(r.id, () => {
            w.set('name', quote(r.name));
            if (r.disabled) w.set('status', 'disable');
            w.set('mode', r.mode);
            w.set('dst', quoted(r.dst));
            w.set('src', quoted(r.src));
            if (r.healthCheck) w.set('health-check', quote(r.healthCheck));
            w.set('priority-members', r.priorityMembers.join(' '));
          });
        }
      });
    }
  });
}

function writeBgp(w: Writer, bgp: FgtBgp) {
  const neighbor = (n: FgtBgpNeighbor) => {
    if (n.remoteAs) w.set('remote-as', n.remoteAs);
    if (n.description) w.set('description', quote(n.description));
    if (n.interface) w.set('interface', quote(n.interface));
    if (n.updateSource) w.set('update-source', quote(n.updateSource));
    if (n.prefixListIn) w.set('prefix-list-in', quote(n.prefixListIn));
    if (n.prefixListOut) w.set('prefix-list-out', quote(n.prefixListOut));
    if (n.routeReflectorClient) w.set('route-reflector-client', 'enable');
    if (n.nextHopSelf) w.set('next-hop-self', 'enable');
    if (n.shutdown) w.set('shutdown', 'enable');
  };
  w.block('router bgp', () => {
    w.set('as', bgp.as);
    if (bgp.routerId) w.set('router-id', bgp.routerId);
    if (bgp.groups.length) {
      w.block('neighbor-group', () => {
        for (const g of bgp.groups) w.edit(g.name, () => neighbor(g));
      });
    }
    if (bgp.neighbors.length) {
      w.block('neighbor', () => {
        for (const n of bgp.neighbors) w.edit(n.name, () => neighbor(n));
      });
    }
    if (bgp.ranges.length) {
      w.block('neighbor-range', () => {
        for (const r of bgp.ranges) {
          w.edit(r.id, () => {
            w.set('prefix', ipMask(r.prefix));
            w.set('neighbor-group', quote(r.group));
          });
        }
      });
    }
    if (bgp.networks.length) {
      w.block('network', () => {
        for (const n of bgp.networks) {
          w.edit(n.id, () => {
            w.set('prefix', ipMask(n.prefix));
          });
        }
      });
    }
    for (const r of bgp.redistribute) {
      w.block(`redistribute ${quote(r)}`, () => {
        w.set('status', 'enable');
      });
    }
  });
}

function writeOspf(w: Writer, ospf: FgtOspf) {
  w.block('router ospf', () => {
    if (ospf.routerId) w.set('router-id', ospf.routerId);
    if (ospf.defaultOriginate) w.set('default-information-originate', 'enable');
    if (ospf.passive.length) w.set('passive-interface', quoted(ospf.passive));
    w.block('area', () => {
      for (const a of ospf.areas) {
        w.edit(a.id, () => {
          if (a.type) w.set('type', a.type);
        });
      }
    });
    if (ospf.interfaces.length) {
      w.block('ospf-interface', () => {
        for (const i of ospf.interfaces) {
          w.edit(i.name, () => {
            w.set('interface', quote(i.interface));
            if (i.cost !== undefined) w.set('cost', i.cost);
          });
        }
      });
    }
    if (ospf.networks.length) {
      w.block('network', () => {
        for (const n of ospf.networks) {
          w.edit(n.id, () => {
            w.set('prefix', ipMask(n.prefix));
            w.set('area', n.area);
          });
        }
      });
    }
    for (const r of ospf.redistribute) {
      w.block(`redistribute ${quote(r)}`, () => {
        w.set('status', 'enable');
      });
    }
  });
}
