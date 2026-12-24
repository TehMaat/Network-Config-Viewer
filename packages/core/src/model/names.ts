import type { InterfaceKind } from './types';

// Cisco interface names appear abbreviated in many places: "Gi1/0/1" in show commands,
// "gi1/0/1" on Small Business switches, "Po1" for port-channels. Everything is converted to
// the full name used in IOS running-configs, so that config and show data line up.

const FULL_NAMES: [RegExp, string][] = [
  [/^(?:hundredgige|hundredgigabitethernet|hu)(?=\d)/i, 'HundredGigE'],
  [/^(?:fortygigabitethernet|fortygige|fo)(?=\d)/i, 'FortyGigabitEthernet'],
  [/^(?:twentyfivegige|twentyfivegigabitethernet|twe)(?=\d)/i, 'TwentyFiveGigE'],
  [/^(?:tengigabitethernet|tengige|te|xe)(?=\d)/i, 'TenGigabitEthernet'],
  [/^(?:fivegigabitethernet|fi)(?=\d)/i, 'FiveGigabitEthernet'],
  [/^(?:twogigabitethernet|tw)(?=\d)/i, 'TwoGigabitEthernet'],
  [/^(?:appgigabitethernet|ap)(?=\d)/i, 'AppGigabitEthernet'],
  [/^(?:gigabitethernet|gige|gi|ge)(?=\d)/i, 'GigabitEthernet'],
  [/^(?:fastethernet|fa)(?=\d)/i, 'FastEthernet'],
  [/^(?:port-channel|portchannel|po)(?=\d)/i, 'Port-channel'],
  [/^(?:loopback|lo)(?=\d)/i, 'Loopback'],
  [/^(?:tunnel|tu)(?=\d)/i, 'Tunnel'],
  [/^(?:vlan|vl)(?=\d)/i, 'Vlan'],
  [/^(?:ethernet|eth|et)(?=\d)/i, 'Ethernet'],
  [/^(?:oob|mgmt)(?=\d)/i, 'mgmt'],
];

/** Full Cisco interface name: "Gi1/0/1", "gi1/0/1" → "GigabitEthernet1/0/1"; "vlan 10" → "Vlan10". */
export function normalizeInterfaceName(name: string): string {
  const compact = name.trim().replace(/^([A-Za-z-]+)\s+(?=\d)/, '$1');
  for (const [re, full] of FULL_NAMES) {
    if (re.test(compact)) return compact.replace(re, full);
  }
  return compact;
}

/** Short form used in tables: "GigabitEthernet1/0/1" → "Gi1/0/1". */
export function shortInterfaceName(name: string): string {
  const shorts: [RegExp, string][] = [
    [/^HundredGigE/, 'Hu'],
    [/^FortyGigabitEthernet/, 'Fo'],
    [/^TwentyFiveGigE/, 'Twe'],
    [/^TenGigabitEthernet/, 'Te'],
    // Comware (#83), as its shows write them.
    [/^Ten-GigabitEthernet/, 'XGE'],
    [/^Twenty-FiveGigE/, 'WGE'],
    [/^FortyGigE/, 'FGE'],
    [/^M-GigabitEthernet/, 'M-GE'],
    [/^Bridge-Aggregation/, 'BAGG'],
    [/^Route-Aggregation/, 'RAGG'],
    [/^Vlan-interface/, 'Vlan'],
    [/^LoopBack/, 'Loop'],
    [/^FiveGigabitEthernet/, 'Fi'],
    [/^TwoGigabitEthernet/, 'Tw'],
    [/^AppGigabitEthernet/, 'Ap'],
    [/^GigabitEthernet/, 'Gi'],
    [/^FastEthernet/, 'Fa'],
    [/^Port-channel/, 'Po'],
    [/^Loopback/, 'Lo'],
    [/^Tunnel/, 'Tu'],
  ];
  for (const [re, short] of shorts) {
    if (re.test(name)) return name.replace(re, short);
  }
  return name;
}

/** Relative speed class of an interface type, used to tell uplinks from access ports. */
export function speedClass(name: string): number {
  if (/^HundredGigE/.test(name)) return 100;
  if (/^FortyGig/.test(name)) return 40;
  if (/^Twenty-?FiveGigE/.test(name)) return 25;
  if (/^Ten-?GigabitEthernet/.test(name)) return 10;
  if (/^FiveGigabitEthernet/.test(name)) return 5;
  if (/^TwoGigabitEthernet/.test(name)) return 2.5;
  if (/^GigabitEthernet/.test(name)) return 1;
  if (/^FastEthernet/.test(name)) return 0.1;
  return 0;
}

/** Kind of a Cisco interface from its (normalized) name. */
export function ciscoInterfaceKind(name: string): InterfaceKind {
  if (/^Vlan\d+$/.test(name)) return 'svi';
  if (/^Port-channel\d+$/.test(name)) return 'lag';
  if (/^Loopback\d+$/.test(name)) return 'loopback';
  if (/^Tunnel\d+$/.test(name)) return 'tunnel';
  if (/^AppGigabitEthernet/.test(name)) return 'virtual';
  if (/\.\d+$/.test(name)) return 'subinterface';
  if (
    /^FastEthernet0$/.test(name) ||
    /^(Gigabit|Fast)Ethernet0\/0$/.test(name) ||
    /^mgmt\d/.test(name)
  ) {
    return 'management';
  }
  return 'physical';
}

/** "GigabitEthernet2/0/17" → member 2, slot 0, port 17. "GigabitEthernet0/5" → member 1, slot 0, port 5. */
export function parsePortNumbers(
  name: string,
): { member: number; slot: number; port: number } | null {
  let m = /^[A-Za-z-]+(\d+)\/(\d+)\/(\d+)$/.exec(name);
  if (m) return { member: Number(m[1]), slot: Number(m[2]), port: Number(m[3]) };
  m = /^[A-Za-z-]+(\d+)\/(\d+)$/.exec(name);
  if (m) return { member: Math.max(1, Number(m[1])), slot: 0, port: Number(m[2]) };
  return null;
}

/** MAC address in a single format: "aaaa.bbbb.cccc", "AA-BB-..." → "aa:bb:cc:dd:ee:ff". */
export function normalizeMac(text: string): string | null {
  const hex = text.toLowerCase().replace(/[^0-9a-f]/g, '');
  if (hex.length !== 12) return null;
  if (!/^[0-9a-f.:-]+$/i.test(text.trim())) return null;
  return hex.match(/.{2}/g)!.join(':');
}

/**
 * Interface names of Aruba AOS-CX (#79): "interface lag 10" is "lag10" in the shows, "vlan 100"
 * is "vlan100"; the ports have no word, "1/1/5" (member, slot, port).
 */
export function aoscxInterfaceName(raw: string): string {
  const name = raw.trim().toLowerCase();
  const m = /^(lag|vlan|loopback|tunnel|vxlan)\s*(\d+)$/.exec(name);
  return m ? `${m[1]}${m[2]}` : name;
}

export function aoscxInterfaceKind(name: string): InterfaceKind {
  if (/^vlan\d+$/.test(name)) return 'svi';
  if (/^lag\d+$/.test(name)) return 'lag';
  if (/^loopback\d+$/.test(name)) return 'loopback';
  if (/^(?:tunnel|vxlan)\d+$/.test(name)) return 'tunnel';
  if (name === 'mgmt') return 'management';
  if (/\.\d+$/.test(name)) return 'subinterface';
  return 'physical';
}

/**
 * Interface names of ArubaOS-Switch (#81): "5", "A1", "2/5" on a stack, "Trk1"; the shows write
 * "47-Trk1" for a member of a trunk. The interface of a VLAN is inside its block: "vlan10".
 */
export function arubaosInterfaceName(raw: string): string {
  const name = raw.trim().replace(/\*$/, '');
  const m = /^(vlan|loopback|lo)[ _-]?(\d+)$/i.exec(name);
  if (m) return `${m[1]!.toLowerCase() === 'vlan' ? 'vlan' : 'loopback'}${m[2]}`;
  const member = /^(\S+)-(?:trk|dyn)\d+$/i.exec(name);
  if (member) return member[1]!.toUpperCase();
  const trunk = /^(trk|dyn)(\d+)$/i.exec(name);
  if (trunk) return `${trunk[1]!.toLowerCase() === 'trk' ? 'Trk' : 'Dyn'}${trunk[2]}`;
  return name.toLowerCase() === 'oobm' ? 'oobm' : name.toUpperCase();
}

export function arubaosInterfaceKind(name: string): InterfaceKind {
  if (/^vlan\d+$/.test(name)) return 'svi';
  if (/^(?:Trk|Dyn)\d+$/.test(name)) return 'lag';
  if (/^loopback\d+$/.test(name)) return 'loopback';
  return name === 'oobm' ? 'management' : 'physical';
}

const COMWARE_NAMES: [RegExp, string][] = [
  [/^(?:m-gigabitethernet|m-ge)(?=\d)/i, 'M-GigabitEthernet'],
  [/^(?:hundredgige|hge)(?=\d)/i, 'HundredGigE'],
  [/^(?:fortygige|fge)(?=\d)/i, 'FortyGigE'],
  [/^(?:twenty-fivegige|wge)(?=\d)/i, 'Twenty-FiveGigE'],
  [/^(?:ten-gigabitethernet|tengigabitethernet|xge|te)(?=\d)/i, 'Ten-GigabitEthernet'],
  [/^(?:gigabitethernet|ge|gi)(?=\d)/i, 'GigabitEthernet'],
  [/^(?:ethernet|eth)(?=\d)/i, 'Ethernet'],
  [/^(?:bridge-aggregation|bagg)(?=\d)/i, 'Bridge-Aggregation'],
  [/^(?:route-aggregation|ragg)(?=\d)/i, 'Route-Aggregation'],
  [/^(?:vlan-interface|vlan-int|vlan)(?=\d)/i, 'Vlan-interface'],
  [/^(?:inloopback|inloop)(?=\d)/i, 'InLoopBack'],
  [/^(?:loopback|loop)(?=\d)/i, 'LoopBack'],
  [/^(?:tunnel|tun)(?=\d)/i, 'Tunnel'],
  [/^null(?=\d)/i, 'NULL'],
];

/**
 * Interface names of Comware (#83): the shows write "XGE1/0/49", "BAGG1" and "Vlan10" for the
 * "Ten-GigabitEthernet1/0/49", "Bridge-Aggregation1" and "Vlan-interface10" of the configuration.
 */
export function comwareInterfaceName(raw: string): string {
  const compact = raw.trim().replace(/^([A-Za-z-]+)\s+(?=\d)/, '$1');
  for (const [re, full] of COMWARE_NAMES) if (re.test(compact)) return compact.replace(re, full);
  return compact;
}

export function comwareInterfaceKind(name: string): InterfaceKind {
  if (/^Vlan-interface\d+$/.test(name)) return 'svi';
  if (/^(?:Bridge|Route)-Aggregation\d+$/.test(name)) return 'lag';
  if (/^(?:In)?LoopBack\d+$/.test(name)) return 'loopback';
  if (/^Tunnel\d+$/.test(name)) return 'tunnel';
  if (/^NULL\d+$|^Vsi-interface/i.test(name)) return 'virtual';
  if (/^M-/.test(name)) return 'management';
  if (/\.\d+$/.test(name)) return 'subinterface';
  return 'physical';
}

/**
 * Interface names of a Ubiquiti EdgeSwitch (#91): "0/5" is a port; "interface lag 1" of the
 * configuration is "3/1" in the shows and on its members.
 */
export function edgeswitchInterfaceName(raw: string): string {
  const name = raw.trim().toLowerCase();
  const m = /^(lag|vlan|loopback|tunnel)\s*(\d+)$/.exec(name);
  if (m) return `${m[1]}${m[2]}`;
  const lag = /^3\/(\d+)$/.exec(name);
  return lag ? `lag${lag[1]}` : name;
}

/**
 * Interface names of UniFi (#61): the application writes "Port 5", which LLDP can say as "0/5" for
 * a switch and as "eth4" for a gateway (#114).
 */
export function unifiInterfaceName(raw: string): string {
  const name = raw.trim();
  const port = /^(?:0\/|port\s*)(\d+)$/i.exec(name);
  if (port) return `Port ${port[1]}`;
  const eth = /^eth(\d+)$/.exec(name);
  return eth ? `Port ${Number(eth[1]) + 1}` : name;
}

/**
 * Interface names of Meraki (#118): the ports go by their number, "5", in a stack after the one of
 * their switch, "2/5"; LLDP and CDP say "5" or "Port 5"; the WAN are "wan1" or "internet1".
 */
export function merakiInterfaceName(raw: string): string {
  const name = raw.trim();
  const wan = /^(?:wan|internet)\s*(\d)$/i.exec(name);
  if (wan) return `WAN ${wan[1]}`;
  const lag = /^(?:lag|aggr)\s*(\d+)$/i.exec(name);
  if (lag) return `LAG ${lag[1]}`;
  const port = /^(?:port|lan)?\s*(\d+(?:\/\S+|_\S+)?)$/i.exec(name);
  return port ? `Port ${port[1]}` : name;
}

/**
 * Interface names of Omada (#116): the ports of a switch are "5" or "1/0/5", and LLDP says
 * "gigabitEthernet 1/0/5". Those of the first unit go by their number alone.
 */
export function omadaInterfaceName(raw: string): string {
  const name = raw.trim();
  const lag = /^(?:lag|port-channel)\s*(\d+)$/i.exec(name);
  if (lag) return `LAG ${lag[1]}`;
  const port = /^(?:port\s*|[a-z-]*ethernet\s*)?(?:(\d+)\/(\d+)\/)?(\d+)$/i.exec(name);
  if (!port) return name;
  const [, unit = '1', slot = '0', number] = port;
  return unit === '1' && slot === '0' ? `Port ${number}` : `Port ${unit}/${slot}/${number}`;
}

export function edgeswitchInterfaceKind(name: string): InterfaceKind {
  // "4/1" is the interface of a VLAN, given by "vlan routing 10 1".
  if (/^vlan\d+$|^4\/\d+$/.test(name)) return 'svi';
  if (/^lag\d+$/.test(name)) return 'lag';
  if (/^loopback\d+$/.test(name)) return 'loopback';
  if (/^tunnel\d+$/.test(name)) return 'tunnel';
  return 'physical';
}

const JETSTREAM_NAMES: [RegExp, string][] = [
  [/^(?:twenty-?five-gigabitethernet|twe)(?=\d)/i, 'TwentyFiveGigE'],
  [/^ten-gigabitethernet(?=\d)/i, 'TenGigabitEthernet'],
  [/^(?:two-gigabitethernet|two)(?=\d)/i, 'TwoGigabitEthernet'],
  [/^lag(?=\d)/i, 'Port-channel'],
];

/**
 * Interface names of a TP-Link JetStream (#89): "ten-gigabitEthernet 1/0/25" in the
 * configuration, "Te1/0/25" in the shows. They become the names Cisco gives to the same ports.
 */
export function jetstreamInterfaceName(raw: string): string {
  const compact = raw.trim().replace(/^([A-Za-z-]+)\s+(?=\d)/, '$1');
  for (const [re, full] of JETSTREAM_NAMES) if (re.test(compact)) return compact.replace(re, full);
  return normalizeInterfaceName(compact);
}
