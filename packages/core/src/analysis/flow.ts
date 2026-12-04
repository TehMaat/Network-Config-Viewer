// A traffic flow to look up in the rules of a device (#20, part 1): what the user asks,
// the names of protocols and ports the configurations use, and the three-valued answers
// of the lookup. Offline, some conditions cannot be known: they are "maybe", never a guess.

import { isIpv4 } from '../model/ip';

/** A flow, as a new connection: from the source to the destination. */
export interface Flow {
  source: string;
  destination: string;
  /** IP protocol number: 6 TCP, 17 UDP, 1 ICMP, 132 SCTP... 0 means any protocol. */
  protocol: number;
  /** Destination port for TCP, UDP and SCTP; ICMP type for ICMP. */
  port?: number;
  sourcePort?: number;
  /** The interface the flow comes in from, when the user knows it. */
  ingress?: string;
  /** The interface the flow goes out of, when the user knows it. */
  egress?: string;
  /**
   * The answer of a connection already open (#30): the way back of a flow. Stateless access
   * lists match it with "established".
   */
  reply?: boolean;
}

/** Yes, no, or it depends on something that cannot be known offline. */
export type Tri = 'yes' | 'no' | 'maybe';

/** The worst of some answers: "no" wins, then "maybe". */
export function allOf(values: readonly Tri[]): Tri {
  if (values.includes('no')) return 'no';
  if (values.includes('maybe')) return 'maybe';
  return 'yes';
}

/** The best of some answers: "yes" wins, then "maybe". */
export function anyOf(values: readonly Tri[]): Tri {
  if (values.includes('yes')) return 'yes';
  if (values.includes('maybe')) return 'maybe';
  return 'no';
}

export function negate(value: Tri): Tri {
  return value === 'yes' ? 'no' : value === 'no' ? 'yes' : 'maybe';
}

export const PROTOCOLS: Record<string, number> = {
  ip: 0,
  icmp: 1,
  igmp: 2,
  tcp: 6,
  udp: 17,
  gre: 47,
  esp: 50,
  ahp: 51,
  ah: 51,
  eigrp: 88,
  ospf: 89,
  pim: 103,
  vrrp: 112,
  sctp: 132,
};

/** "tcp" → 6, "17" → 17; undefined for a name that is not known. */
export function protocolNumber(text: string): number | undefined {
  const t = text.trim().toLowerCase();
  if (/^\d{1,3}$/.test(t) && Number(t) <= 255) return Number(t);
  return PROTOCOLS[t];
}

/** Protocols with ports. */
export const hasPorts = (protocol: number): boolean =>
  protocol === 6 || protocol === 17 || protocol === 132;

/** The names of ports of Cisco IOS and Small Business access lists. */
const PORT_NAMES: Record<string, number> = {
  bgp: 179,
  biff: 512,
  bootpc: 68,
  bootps: 67,
  chargen: 19,
  cmd: 514,
  daytime: 13,
  discard: 9,
  dnsix: 195,
  domain: 53,
  echo: 7,
  exec: 512,
  finger: 79,
  ftp: 21,
  'ftp-data': 20,
  gopher: 70,
  hostname: 101,
  https: 443,
  ident: 113,
  irc: 194,
  isakmp: 500,
  klogin: 543,
  kshell: 544,
  login: 513,
  lpd: 515,
  'mobile-ip': 434,
  nameserver: 42,
  'netbios-dgm': 138,
  'netbios-ns': 137,
  'netbios-ss': 139,
  nntp: 119,
  'non500-isakmp': 4500,
  ntp: 123,
  'pim-auto-rp': 496,
  pop2: 109,
  pop3: 110,
  rip: 520,
  smtp: 25,
  snmp: 161,
  snmptrap: 162,
  ssh: 22,
  sunrpc: 111,
  syslog: 514,
  tacacs: 49,
  talk: 517,
  telnet: 23,
  tftp: 69,
  time: 37,
  uucp: 540,
  who: 513,
  whois: 43,
  www: 80,
  xdmcp: 177,
};

/** "www" → 80, "443" → 443; undefined for a name that is not known. */
export function portNumber(text: string): number | undefined {
  if (/^\d{1,5}$/.test(text) && Number(text) <= 65535) return Number(text);
  return PORT_NAMES[text.toLowerCase()];
}

/** The names of ICMP types in Cisco access lists. */
export const ICMP_TYPES: Record<string, number> = {
  'echo-reply': 0,
  unreachable: 3,
  'source-quench': 4,
  redirect: 5,
  'alternate-address': 6,
  echo: 8,
  'router-advertisement': 9,
  'router-solicitation': 10,
  'time-exceeded': 11,
  'parameter-problem': 12,
  'timestamp-request': 13,
  'timestamp-reply': 14,
  'information-request': 15,
  'information-reply': 16,
  'mask-request': 17,
  'mask-reply': 18,
  traceroute: 30,
};

export type FlowError = 'source' | 'destination' | 'protocol' | 'port' | 'sourcePort';

/** What is wrong in a flow typed by the user. */
export function validateFlow(flow: Flow): FlowError[] {
  const errors: FlowError[] = [];
  if (!isIpv4(flow.source.trim())) errors.push('source');
  if (!isIpv4(flow.destination.trim())) errors.push('destination');
  if (!Number.isInteger(flow.protocol) || flow.protocol < 0 || flow.protocol > 255)
    errors.push('protocol');
  const port = (value: number | undefined, max: number) =>
    value === undefined || (Number.isInteger(value) && value >= 0 && value <= max);
  if (!port(flow.port, flow.protocol === 1 ? 255 : 65535)) errors.push('port');
  if (!port(flow.sourcePort, 65535)) errors.push('sourcePort');
  return errors;
}
