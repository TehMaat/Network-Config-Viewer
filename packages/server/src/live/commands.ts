// What is typed on a device when it is read over SSH (#108, #110): these commands and no others.
// They only show things; those of "terminal" change how this session writes, never the device.

/** One command, or the names it has in different versions: the first one that works. */
export type Step = string | readonly string[];

export interface Recipe {
  /** The whole line of the prompt; the name of the device is the first group. */
  prompt: RegExp;
  /** What may come before the prompt, and what is typed then. */
  opening?: readonly { when: RegExp; type: string }[];
  /** With "name>" the user has to become an administrator first, with "enable". */
  enable?: true;
  /** The output in one piece, without pages and without cut lines. */
  terminal: readonly string[];
  /** The whole configuration: without it there is nothing to read. */
  config: string;
  /** The model and the version come first, then the configuration, then the state. */
  before: readonly Step[];
  after: readonly Step[];
  /** The state of the ports, asked again and again while the sockets are surveyed (#127). */
  ports?: string;
  domains?: Domains;
}

/** A FortiGate divided in VDOMs: what is asked to the whole and what to each of them. */
export interface Domains {
  /** The names, from the configuration; none when it is not divided. */
  names(config: string): string[];
  enter: string;
  leave: string;
  /** The same command, for one domain. */
  inside(name: string, command: string): string;
  /** The commands of "after" that are of the whole device. */
  whole: readonly string[];
}

/**
 * The names of the VDOMs: the block at the beginning of the configuration that lists them. A name
 * goes in a command, so only one made of what FortiOS allows is taken.
 */
export function vdomNames(config: string): string[] {
  const list = /^config vdom\r?\n((?:edit \S+\r?\nnext\r?\n)+)end\r?$/m.exec(config)?.[1] ?? '';
  return [...list.matchAll(/^edit "?([\w-]{1,31})"?\r?$/gm)].map((m) => m[1]!);
}

/** "SW-01#", "FW-01/pri/act>", "SW-01(config)#". */
const HASH = /^(\w[\w.\-/:+]*)(?:\([^()\s]*\))?[>#] ?$/;
/** "FGT-01 # ", "FGT-01 (global) # ". */
const FORTI = /^([A-Za-z0-9][\w.-]*)(?: \([^()]+\))? [#$] ?$/;
/** "admin@ER-01:~$ ", "root@UCG-01:~# ". */
const LINUX = /^[\w.-]+@([A-Za-z0-9][\w.-]*):\S*[$#] ?$/;
/** The banner a FortiGate may ask to accept after the password. */
const FORTI_BANNER = { when: /^\(Press 'a' to accept\): ?$/, type: 'a' };
/** The menu of the console: 8 is the shell. */
const PFSENSE_MENU = { when: /^\s*Enter an option: ?$/, type: '8' };
const FREEBSD = [
  'ifconfig',
  'netstat -rn -f inet',
  'swanctl --list-sas',
  'arp -an',
] as const satisfies Step[];

export const RECIPES = {
  'cisco-ios': {
    prompt: HASH,
    enable: true,
    terminal: ['terminal length 0', 'terminal width 511'],
    before: ['show version'],
    config: 'show running-config',
    ports: 'show interfaces status',
    after: [
      'show inventory',
      'show interfaces status',
      'show vlan brief',
      'show etherchannel summary',
      'show cdp neighbors detail',
      'show lldp neighbors detail',
      'show mac address-table',
      'show ip arp',
      'show power inline',
      'show ip access-lists',
    ],
  },
  'cisco-nxos': {
    prompt: HASH,
    enable: true,
    terminal: ['terminal length 0', 'terminal width 511'],
    before: ['show version'],
    config: 'show running-config',
    ports: 'show interface status',
    after: [
      'show inventory',
      'show vpc',
      'show interface status',
      'show vlan brief',
      'show port-channel summary',
      'show cdp neighbors detail',
      'show lldp neighbors detail',
      'show mac address-table',
      'show ip arp vrf all',
    ],
  },
  'cisco-sb': {
    prompt: HASH,
    enable: true,
    terminal: ['terminal datadump', 'terminal width 0'],
    before: ['show version'],
    config: 'show running-config',
    ports: 'show interfaces status',
    after: [
      'show inventory',
      'show interfaces status',
      'show vlan',
      'show lldp neighbors',
      'show mac address-table',
      'show power inline',
    ],
  },
  'cisco-asa': {
    prompt: HASH,
    enable: true,
    terminal: ['terminal pager 0'],
    before: ['show version'],
    config: 'show running-config',
    ports: 'show interface ip brief',
    after: ['show interface ip brief', 'show route', 'show crypto ipsec sa', 'show arp'],
  },
  // To write without pages FortiOS wants its configuration changed: the pages are turned.
  fortios: {
    prompt: FORTI,
    opening: [FORTI_BANNER],
    terminal: [],
    before: ['get system status'],
    config: 'show',
    ports: 'get system interface physical',
    after: [
      'get system interface physical',
      'get vpn ipsec tunnel summary',
      'diagnose vpn ike gateway list',
      'get router info routing-table all',
      'get router info bgp summary',
      'diagnose sys sdwan health-check',
      ['diagnose sys sdwan service4', 'diagnose sys sdwan service'],
      'execute switch-controller get-conn-status',
      'diagnose switch-controller switch-info mac-table',
      'diagnose switch-controller switch-info lldp neighbors-summary',
      'diagnose switch-controller switch-info poe summary',
    ],
    // Never "config vdom" and "edit": with a name that is not there, a VDOM would be made.
    domains: {
      names: vdomNames,
      enter: 'config global',
      leave: 'end',
      inside: (name, command) => `sudo ${name} ${command}`,
      whole: ['get system interface physical'],
    },
  },
  fortiswitchos: {
    prompt: FORTI,
    opening: [FORTI_BANNER],
    terminal: [],
    before: ['get system status'],
    config: 'show',
    ports: 'diagnose switch physical-ports summary',
    after: [
      'diagnose switch physical-ports summary',
      'diagnose switch mac-address list',
      'get switch lldp neighbors-detail',
      'get switch poe inline-status',
    ],
  },
  'aos-cx': {
    prompt: HASH,
    enable: true,
    terminal: ['no page'],
    before: ['show version', 'show system'],
    config: 'show running-config',
    ports: 'show interface brief',
    after: [
      'show vsf',
      'show vsx brief',
      'show vsx status',
      'show interface brief',
      'show lacp interfaces',
      'show mac-address-table',
      'show arp all-vrfs',
      'show power-over-ethernet brief',
      'show lldp neighbor-info',
    ],
  },
  'arubaos-switch': {
    prompt: HASH,
    opening: [{ when: /Press any key to continue ?$/i, type: '' }],
    enable: true,
    terminal: ['no page', 'terminal width 511'],
    before: ['show version', 'show system'],
    config: 'show running-config',
    ports: 'show interfaces brief',
    after: [
      'show vsf',
      'show stacking',
      'show interfaces brief',
      'show trunks',
      'show lacp',
      'show vlans',
      'show mac-address',
      'show arp',
      ['show lldp info remote-device detail', 'show lldp info remote-device'],
      'show power-over-ethernet brief',
      'show ip route',
    ],
  },
  comware: {
    prompt: /^<(\w[\w.-]*)>$/,
    opening: [{ when: /Press Y or ENTER to continue, N to exit\.? ?$/i, type: '' }],
    terminal: ['screen-length disable'],
    before: ['display version', 'display device manuinfo'],
    config: 'display current-configuration',
    ports: 'display interface brief',
    after: [
      'display irf',
      'display interface brief',
      'display link-aggregation verbose',
      ['display vlan brief', 'display vlan all'],
      'display mac-address',
      ['display arp', 'display arp all'],
      ['display lldp neighbor-information verbose', 'display lldp neighbor-information'],
      'display poe interface',
      'display ip routing-table',
      ['display bgp peer ipv4', 'display bgp peer'],
    ],
  },
  // The command line of Instant has no command to write without pages.
  'aruba-instant': {
    prompt: HASH,
    terminal: [],
    before: ['show version'],
    config: 'show running-config',
    after: [
      'show aps',
      'show clients',
      'show clients wired',
      'show port status',
      'show arp',
      'show ip route',
    ],
  },
  jetstream: {
    prompt: HASH,
    enable: true,
    terminal: ['terminal length 0'],
    before: ['show system-info'],
    config: 'show running-config',
    ports: 'show interface status',
    after: [
      'show interface status',
      'show vlan',
      'show etherchannel summary',
      'show mac address-table',
      'show arp',
      'show lldp neighbor-information interface',
      'show power inline information interface',
      'show ip route',
    ],
  },
  edgeswitch: {
    prompt: /^\((\w[\w .-]*)\) ?[>#] ?$/,
    enable: true,
    terminal: ['terminal length 0'],
    before: ['show version', 'show sysinfo'],
    config: 'show running-config',
    ports: 'show interfaces status all',
    after: [
      'show interfaces status all',
      'show vlan',
      'show mac-addr-table',
      'show arp',
      'show lldp remote-device all',
      'show port-channel all',
      'show poe status all',
      'show ip route',
    ],
  },
  edgeos: {
    prompt: LINUX,
    terminal: ['terminal length 0', 'terminal width 512'],
    before: ['show version'],
    config: 'show configuration commands',
    ports: 'show interfaces',
    after: ['show interfaces', 'show ip route', 'show vpn ipsec sa', 'show arp'],
  },
  junos: {
    prompt: /^[\w.-]+@([A-Za-z0-9][\w.-]*)> ?$/,
    // "root" enters in the shell.
    opening: [{ when: /^(?:[\w.-]+@[\w.-]*:\S* ?[#%]|(?:root@\S*)?%) ?$/, type: 'cli' }],
    terminal: [
      'set cli complete-on-space off',
      'set cli screen-length 0',
      'set cli screen-width 0',
    ],
    before: ['show version'],
    config: 'show configuration | display set',
    ports: 'show interfaces terse',
    after: [
      'show chassis hardware',
      'show interfaces terse',
      'show route',
      'show security ipsec security-associations detail',
      'show bgp summary',
      'show lldp neighbors',
      'show arp no-resolve',
    ],
  },
  // Only the gateway: its policy is on the management server.
  gaia: {
    prompt: /^([A-Za-z0-9][\w.-]*)(?::\d+)?> ?$/,
    // The users of the expert mode enter there.
    opening: [{ when: /^\[Expert@[^\]]+\]# ?$/, type: 'clish' }],
    terminal: ['set clienv rows 0'],
    before: [],
    config: 'show configuration',
    after: [],
  },
  pfsense: {
    prompt: /^\[[^\]]+\]\[[\w.-]+@([A-Za-z0-9][\w-]*)[^\]]*\][^:\s]*: ?$/,
    opening: [PFSENSE_MENU],
    terminal: [],
    before: ['cat /etc/version'],
    config: 'cat /conf/config.xml',
    ports: 'ifconfig',
    after: FREEBSD,
  },
  opnsense: {
    prompt: /^[\w.-]+@([A-Za-z0-9][\w-]*)(?:\.[\w.-]+)?:\S* [#%$] ?$/,
    opening: [PFSENSE_MENU],
    terminal: [],
    before: ['opnsense-version'],
    config: 'cat /conf/config.xml',
    ports: 'ifconfig',
    after: FREEBSD,
  },
  // What the gateway runs; its configuration is in the backup of the Network application (#61).
  unifi: {
    prompt: LINUX,
    terminal: [],
    before: [],
    config: 'cat /data/udapi-config/ubios-udapi-server/ubios-udapi-server.state',
    after: [],
  },
} as const satisfies Record<string, Recipe>;

export type SshKind = keyof typeof RECIPES;
export const SSH_KINDS = Object.keys(RECIPES) as SshKind[];
/** Read with their API and not over SSH (#112): their calls are in the files of their brands. */
export const API_KINDS = [
  'fortigate-api',
  'fortimanager',
  'unifi-api',
  'unifi-cloud',
  'omada-api',
  'omada-cloud',
  'meraki',
  'aruba-central',
  // Not a device: what is in the racks (#129).
  'netbox',
] as const;
export type ApiKind = (typeof API_KINDS)[number];

export type DeviceKind = SshKind | ApiKind;
export const DEVICE_KINDS: readonly DeviceKind[] = [...SSH_KINDS, ...API_KINDS];
export const isApi = (kind: DeviceKind): kind is ApiKind =>
  (API_KINDS as readonly string[]).includes(kind);
/** Only a token or a key gets in: a password would be sent as one. */
export const tokenOnly = (kind: DeviceKind): boolean =>
  kind === 'fortigate-api' || kind === 'unifi-cloud' || kind === 'meraki' || kind === 'netbox';

/** Read with their API, and quick to say which port has changed: the other clouds take minutes. */
const WATCHED_APIS = ['fortigate-api', 'unifi-api', 'unifi-cloud', 'omada-api', 'omada-cloud'];
/** The state of its ports can be followed while the sockets are surveyed (#127). */
export const canWatch = (kind: DeviceKind): boolean =>
  isApi(kind) ? WATCHED_APIS.includes(kind) : recipeOf(kind).ports !== undefined;

export const recipeOf = (kind: SshKind): Recipe => RECIPES[kind];

/** The commands of a kind, one after the other. */
export const stepsOf = (kind: SshKind): Step[] => {
  const { before, config, after } = recipeOf(kind);
  return [...before, config, ...after];
};
export const namesOf = (step: Step): readonly string[] =>
  typeof step === 'string' ? [step] : step;
/** Every command that may be typed to read, with all its names. */
export const commandsOf = (kind: SshKind): string[] => stepsOf(kind).flatMap(namesOf);
