import { apiCallId } from './fortiapi';
import type { ShowCommandId } from './types';

/**
 * Commands as typed are often abbreviated ("sh int status", "sh mac add", "diag vpn ike gate
 * list"): each word typed must be the beginning of the word of the full command. With "args"
 * the command takes values after its words: a serial number, a port.
 */
const COMMANDS: { id: ShowCommandId; words: string[][]; args?: boolean }[] = [
  { id: 'show version', words: [['show', 'version']] },
  { id: 'show inventory', words: [['show', 'inventory']] },
  { id: 'show interfaces status', words: [['show', 'interfaces', 'status']] },
  { id: 'show vlan brief', words: [['show', 'vlan', 'brief']] },
  {
    id: 'show vlan',
    words: [
      ['show', 'vlan'],
      ['show', 'vlans'],
    ],
  },
  { id: 'show etherchannel summary', words: [['show', 'etherchannel', 'summary']] },
  { id: 'show cdp neighbors detail', words: [['show', 'cdp', 'neighbors', 'detail']] },
  { id: 'show lldp neighbors detail', words: [['show', 'lldp', 'neighbors', 'detail']] },
  { id: 'show lldp neighbors', words: [['show', 'lldp', 'neighbors']] },
  {
    id: 'show mac address-table',
    words: [
      ['show', 'mac', 'address-table'],
      ['show', 'mac-address-table'],
      ['show', 'mac', 'address-table', 'dynamic'],
    ],
  },
  // Nexus: "show ip arp vrf all" (#77).
  {
    id: 'show ip arp',
    words: [
      ['show', 'ip', 'arp'],
      ['show', 'ip', 'arp', 'vrf', 'all'],
    ],
  },
  {
    id: 'show arp',
    // Junos: "show arp no-resolve", without the names.
    words: [
      ['show', 'arp'],
      ['show', 'arp', 'no-resolve'],
      // AOS-CX: the addresses of every VRF (#79).
      ['show', 'arp', 'all-vrfs'],
    ],
  },
  { id: 'show power inline', words: [['show', 'power', 'inline']] },
  // Cisco Nexus (#77).
  { id: 'show port-channel summary', words: [['show', 'port-channel', 'summary']] },
  {
    id: 'show vpc',
    words: [
      ['show', 'vpc'],
      ['show', 'vpc', 'brief'],
    ],
  },
  // Aruba AOS-CX (#79).
  {
    id: 'show system',
    words: [
      ['show', 'system'],
      ['show', 'system', 'information'],
    ],
  },
  {
    id: 'show interface brief',
    words: [
      ['show', 'interface', 'brief'],
      ['show', 'interfaces', 'brief'],
    ],
  },
  {
    id: 'show vsf',
    words: [
      ['show', 'vsf'],
      ['show', 'vsf', 'detail'],
    ],
  },
  { id: 'show lacp interfaces', words: [['show', 'lacp', 'interfaces']] },
  {
    id: 'show lldp neighbor-info',
    words: [
      ['show', 'lldp', 'neighbor-info'],
      ['show', 'lldp', 'neighbor-info', 'detail'],
    ],
  },
  { id: 'show vsx brief', words: [['show', 'vsx', 'brief']] },
  { id: 'show vsx status', words: [['show', 'vsx', 'status']] },
  {
    id: 'show power-over-ethernet brief',
    words: [
      ['show', 'power-over-ethernet', 'brief'],
      ['show', 'power-over-ethernet'],
    ],
  },
  // ArubaOS-Switch (#81).
  { id: 'show trunks', words: [['show', 'trunks']] },
  { id: 'show lacp', words: [['show', 'lacp']] },
  { id: 'show stacking', words: [['show', 'stacking']] },
  {
    id: 'show lldp info remote-device',
    words: [['show', 'lldp', 'info', 'remote-device']],
    args: true,
  },
  // Aruba Instant (#85).
  { id: 'show aps', words: [['show', 'aps']] },
  {
    id: 'show clients',
    words: [
      ['show', 'clients'],
      ['show', 'clients', 'wired'],
    ],
  },
  { id: 'show port status', words: [['show', 'port', 'status']] },
  // TP-Link JetStream (#89), all the ports or one of them.
  { id: 'show system-info', words: [['show', 'system-info']] },
  {
    id: 'show lldp neighbor-information',
    words: [['show', 'lldp', 'neighbor-information']],
    args: true,
  },
  {
    id: 'show power inline information',
    words: [['show', 'power', 'inline', 'information']],
    args: true,
  },
  // Ubiquiti EdgeSwitch (#91): "all", or the ports.
  { id: 'show sysinfo', words: [['show', 'sysinfo']] },
  { id: 'show interfaces description', words: [['show', 'interfaces', 'description']] },
  { id: 'show mac-addr-table', words: [['show', 'mac-addr-table']], args: true },
  { id: 'show lldp remote-device', words: [['show', 'lldp', 'remote-device']], args: true },
  { id: 'show poe status', words: [['show', 'poe', 'status']], args: true },
  { id: 'show port-channel', words: [['show', 'port-channel']], args: true },
  { id: 'show interfaces status', words: [['show', 'interfaces', 'status', 'all']] },
  { id: 'show arp', words: [['show', 'arp', 'switch']] },
  // HPE Comware (#83): "dis int br".
  {
    id: 'display version',
    words: [['display', 'version']],
  },
  {
    id: 'display device manuinfo',
    words: [['display', 'device', 'manuinfo']],
  },
  {
    id: 'display interface brief',
    words: [['display', 'interface', 'brief']],
  },
  {
    id: 'display link-aggregation verbose',
    words: [['display', 'link-aggregation', 'verbose']],
  },
  {
    id: 'display vlan brief',
    words: [['display', 'vlan', 'brief']],
  },
  {
    id: 'display vlan all',
    words: [['display', 'vlan', 'all']],
  },
  {
    id: 'display mac-address',
    words: [['display', 'mac-address']],
  },
  {
    id: 'display arp',
    words: [
      ['display', 'arp'],
      ['display', 'arp', 'all'],
    ],
  },
  {
    id: 'display lldp neighbor-information list',
    words: [['display', 'lldp', 'neighbor-information', 'list']],
  },
  {
    id: 'display lldp neighbor-information verbose',
    words: [
      ['display', 'lldp', 'neighbor-information', 'verbose'],
      ['display', 'lldp', 'neighbor-information'],
    ],
  },
  {
    id: 'display irf',
    words: [['display', 'irf']],
  },
  {
    id: 'display poe interface',
    words: [['display', 'poe', 'interface']],
  },
  {
    id: 'display ip routing-table',
    words: [['display', 'ip', 'routing-table']],
  },
  {
    id: 'display bgp peer',
    words: [
      ['display', 'bgp', 'peer'],
      ['display', 'bgp', 'peer', 'ipv4'],
      ['display', 'bgp', 'peer', 'ipv4', 'unicast'],
    ],
  },
  // Cisco ASA (#45, part 1).
  {
    id: 'show interface ip brief',
    words: [
      ['show', 'interface', 'ip', 'brief'],
      ['show', 'ip', 'interface', 'brief'],
    ],
  },
  { id: 'show route', words: [['show', 'route']] },
  { id: 'show crypto ipsec sa', words: [['show', 'crypto', 'ipsec', 'sa']] },
  { id: 'get system status', words: [['get', 'system', 'status']] },
  { id: 'get system interface physical', words: [['get', 'system', 'interface', 'physical']] },
  { id: 'get vpn ipsec tunnel summary', words: [['get', 'vpn', 'ipsec', 'tunnel', 'summary']] },
  { id: 'diagnose vpn ike gateway list', words: [['diagnose', 'vpn', 'ike', 'gateway', 'list']] },
  {
    id: 'get router info routing-table all',
    words: [['get', 'router', 'info', 'routing-table', 'all']],
  },
  { id: 'get router info bgp summary', words: [['get', 'router', 'info', 'bgp', 'summary']] },
  { id: 'diagnose sys sdwan health-check', words: [['diagnose', 'sys', 'sdwan', 'health-check']] },
  {
    id: 'diagnose sys sdwan service',
    // From FortiOS 7.4 the IPv4 rules are in "service4", with the same output.
    words: [
      ['diagnose', 'sys', 'sdwan', 'service'],
      ['diagnose', 'sys', 'sdwan', 'service4'],
    ],
  },
  // FortiSwitches managed by the FortiGate (#15, part 4).
  {
    id: 'execute switch-controller get-conn-status',
    words: [['execute', 'switch-controller', 'get-conn-status']],
  },
  {
    id: 'diagnose switch-controller switch-info mac-table',
    words: [['diagnose', 'switch-controller', 'switch-info', 'mac-table']],
    args: true,
  },
  // The FortiSwitches seen from the FortiGate (#41): "neighbors-summary", a serial number...
  {
    id: 'diagnose switch-controller switch-info lldp',
    words: [['diagnose', 'switch-controller', 'switch-info', 'lldp']],
    args: true,
  },
  {
    id: 'diagnose switch-controller switch-info poe',
    words: [['diagnose', 'switch-controller', 'switch-info', 'poe']],
    args: true,
  },
  // On the FortiSwitch itself (#41).
  {
    id: 'diagnose switch mac-address list',
    words: [['diagnose', 'switch', 'mac-address', 'list']],
  },
  {
    id: 'get switch lldp neighbors-summary',
    words: [['get', 'switch', 'lldp', 'neighbors-summary']],
  },
  {
    id: 'get switch lldp neighbors-detail',
    words: [['get', 'switch', 'lldp', 'neighbors-detail']],
  },
  { id: 'get switch poe inline-status', words: [['get', 'switch', 'poe', 'inline-status']] },
  {
    id: 'diagnose switch physical-ports summary',
    words: [['diagnose', 'switch', 'physical-ports', 'summary']],
  },
  // Hit counters of the rules (#44): the group of the policies and their IDs follow.
  {
    id: 'diagnose firewall iprope show',
    words: [['diagnose', 'firewall', 'iprope', 'show']],
    args: true,
  },
  // With the name of an access list, only that one.
  {
    id: 'show ip access-lists',
    words: [
      ['show', 'ip', 'access-lists'],
      ['show', 'access-lists'],
    ],
    args: true,
  },
  // Juniper Junos (#45, part 4).
  { id: 'show chassis hardware', words: [['show', 'chassis', 'hardware']] },
  { id: 'show interfaces terse', words: [['show', 'interfaces', 'terse']] },
  {
    id: 'show security ipsec security-associations',
    // "detail" names the VPN of each security association.
    words: [
      ['show', 'security', 'ipsec', 'security-associations'],
      ['show', 'security', 'ipsec', 'security-associations', 'detail'],
    ],
  },
  { id: 'show bgp summary', words: [['show', 'bgp', 'summary']] },
  // pfSense and OPNsense (#60): the FreeBSD shell.
  { id: 'cat /etc/version', words: [['cat', '/etc/version']] },
  {
    id: 'cat ubios-udapi-server.state',
    words: [
      ['cat', 'ubios-udapi-server.state'],
      ['cat', '/data/udapi-config/ubios-udapi-server/ubios-udapi-server.state'],
    ],
  },
  { id: 'opnsense-version', words: [['opnsense-version']] },
  {
    id: 'netstat -rn',
    words: [
      ['netstat', '-rn'],
      ['netstat', '-nr'],
      ['netstat', '-4rn'],
      ['netstat', '-rn4'],
      ['netstat', '-rn', '-f', 'inet'],
    ],
  },
  { id: 'ifconfig', words: [['ifconfig'], ['ifconfig', '-a']] },
  {
    id: 'swanctl --list-sas',
    words: [
      ['swanctl', '--list-sas'],
      ['swanctl', '-l'],
    ],
  },
  // Ubiquiti EdgeOS (#63).
  { id: 'show interfaces', words: [['show', 'interfaces']] },
  { id: 'show ip route', words: [['show', 'ip', 'route']] },
  { id: 'show vpn ipsec sa', words: [['show', 'vpn', 'ipsec', 'sa']] },
  {
    id: 'arp -an',
    words: [
      ['arp', '-an'],
      ['arp', '-na'],
      ['arp', '-a'],
    ],
  },
];

/** The canonical command for a command as typed, or undefined when no reader knows it. */
export function commandId(typed: string): ShowCommandId | undefined {
  const api = apiCallId(typed);
  if (api) return api;
  const words = typed
    .trim()
    .toLowerCase()
    .replace(/^do\s+/, '')
    .replace(/\s*\|.*$/, '')
    // JetStream (#89): one LAG, "show etherchannel 2 summary".
    .replace(/^(sh\w*\s+ether\S*)\s+\d+\s+/, '$1 ')
    .split(/\s+/)
    .filter(Boolean);
  // "diag" is "diagnose" and "sys" is also typed "system".
  if (words[0] === 'diag') words[0] = 'diagnose';
  if (words[0] === 'diagnose' && words[1] === 'system') words[1] = 'sys';
  let best: ShowCommandId | undefined;
  let bestLength = 0;
  for (const command of COMMANDS) {
    for (const full of command.words) {
      if (command.args ? words.length < full.length : words.length !== full.length) continue;
      if (full.every((f, i) => f.startsWith(words[i]!)) && full.length > bestLength) {
        best = command.id;
        bestLength = full.length;
      }
    }
  }
  return best;
}
