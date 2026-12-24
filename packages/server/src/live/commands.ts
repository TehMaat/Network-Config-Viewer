// What is typed on a device when it is read over SSH (#108): these commands and no others. They
// only show things; those of "terminal" change how this session writes, never the device.

export interface Recipe {
  /** The output in one piece, without pages and without cut lines. */
  terminal: readonly string[];
  /** The whole configuration: without it there is nothing to read. */
  config: string;
  /** The model and the version come first, then the configuration, then the state. */
  before: readonly string[];
  after: readonly string[];
}

export const RECIPES = {
  'cisco-ios': {
    terminal: ['terminal length 0', 'terminal width 511'],
    before: ['show version'],
    config: 'show running-config',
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
    terminal: ['terminal length 0', 'terminal width 511'],
    before: ['show version'],
    config: 'show running-config',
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
    terminal: ['terminal datadump', 'terminal width 0'],
    before: ['show version'],
    config: 'show running-config',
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
    terminal: ['terminal pager 0'],
    before: ['show version'],
    config: 'show running-config',
    after: ['show interface ip brief', 'show route', 'show crypto ipsec sa', 'show arp'],
  },
} as const satisfies Record<string, Recipe>;

export type DeviceKind = keyof typeof RECIPES;
export const DEVICE_KINDS = Object.keys(RECIPES) as DeviceKind[];

export const commandsOf = (kind: DeviceKind): string[] => {
  const { before, config, after }: Recipe = RECIPES[kind];
  return [...before, config, ...after];
};
