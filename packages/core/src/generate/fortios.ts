// Writes a FortiOS configuration (#45, part 8: #69) from what the conversion decided, in the
// order FortiOS needs: interfaces, zones, addresses, groups, services, VIPs, IP pools,
// policies, static routes. Only what the reader of the app understands is written, so that the
// configuration can be read again and checked.

import type { FortiosVersion } from '../convert/types';
import type { Prefix } from '../model/types';
import { prefixToMask } from '../model/ip';

export interface FgtInterface {
  name: string;
  type: 'physical' | 'vlan' | 'aggregate' | 'loopback';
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
  gateway?: string;
  device?: string;
  distance?: number;
  blackhole?: boolean;
  disabled?: boolean;
  comment?: string;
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
  if (config.interfaces.length > 0) {
    w.block('system interface', () => {
      for (const i of config.interfaces) {
        w.edit(i.name, () => {
          w.set('vdom', quote('root'));
          if (i.mode) w.set('mode', i.mode);
          if (i.ip) w.set('ip', ipMask(i.ip));
          if (i.allowaccess?.length) w.set('allowaccess', i.allowaccess.join(' '));
          if (i.down) w.set('status', 'down');
          if (i.type === 'aggregate') w.set('type', 'aggregate');
          else if (i.type === 'loopback') w.set('type', 'loopback');
          else if (i.type === 'physical') w.set('type', 'physical');
          if (i.members?.length) w.set('member', quoted(i.members));
          if (i.alias) w.set('alias', quote(i.alias.slice(0, 25)));
          if (i.description) w.set('description', quote(i.description.slice(0, 255)));
          if (i.role) w.set('role', i.role);
          if (i.mtu) {
            w.set('mtu-override', 'enable');
            w.set('mtu', i.mtu);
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
          if (p.nat) {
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
  if (config.routes.length > 0) {
    w.block('router static', () => {
      for (const r of config.routes) {
        w.edit(r.id, () => {
          if (r.disabled) w.set('status', 'disable');
          if (r.dst.prefix !== 0) w.set('dst', ipMask(r.dst));
          if (r.gateway) w.set('gateway', r.gateway);
          if (r.distance !== undefined) w.set('distance', r.distance);
          if (r.device) w.set('device', quote(r.device));
          if (r.blackhole) w.set('blackhole', 'enable');
          if (r.comment) w.set('comment', quote(r.comment.slice(0, 255)));
        });
      }
    });
  }
  return `${w.lines.join('\n')}\n`;
}
