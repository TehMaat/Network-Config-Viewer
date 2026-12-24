// The devices of every brand, as the fake device plays them (#110): the prompt, the way in and the
// pages of each one, with the configurations and the outputs of samples/.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DeviceKind } from '../src/live/commands.js';
import type { FakeOptions } from './fake-device.js';

const file = (path: string) => join(import.meta.dirname, '../../../samples', path);
const sample = (path: string) =>
  readFileSync(file(path), 'latin1')
    .replace(/\r\n/g, '\n')
    .replace(/^\ufeff/, '');

export interface Brand {
  kind: DeviceKind;
  name: string;
  /** Its configuration, among the samples. */
  config: string;
  /** The answers to what comes before the prompt. */
  opening?: string[];
  options: FakeOptions;
}

/** "config vdom", "edit OFFICE", "end": to go around a FortiGate, or a prompt alone. */
const NAVIGATION = /^[\w-]+(?: \([^)]+\))? # (?:config|edit|end)\b|^[\w-]+(?: \([^)]+\))? ?[#>] ?$/;

/** The outputs of a session of samples/, by command: the prompt is whatever comes before it. */
function outputs(name: string, commands: RegExp): Record<string, string> {
  const path = `show/${name.toLowerCase()}_sessione.txt`;
  if (!existsSync(file(path))) return {};
  const out: Record<string, string> = {};
  let command: string | null = null;
  for (const line of sample(path).split('\n')) {
    const typed = commands.exec(line)?.[1]?.trim();
    if (typed) {
      command = typed;
      out[command] = '';
    } else if (NAVIGATION.test(line)) command = null;
    else if (command !== null) out[command] += `${line}\n`;
  }
  return out;
}

const spaces = (mark: string) => `\r${' '.repeat(mark.length)}\r`;
const page = (mark: string, erase = spaces(mark), lines = 30) => ({ mark, erase, lines });
const hash = (name: string, enabled: boolean) => `${name}${enabled ? '#' : '>'} `;
const forti = (name: string, _all: boolean, context: string) =>
  `${name}${context ? ` (${context})` : ''} # `;

function brand(
  kind: DeviceKind,
  name: string,
  config: string,
  command: string,
  prompts: RegExp,
  options: Omit<FakeOptions, 'prompt' | 'outputs'> & { more?: Record<string, string> },
): Brand {
  const { more, ...rest } = options;
  return {
    kind,
    name,
    config,
    ...(rest.opening ? { opening: rest.opening.map((o) => o.answer) } : {}),
    options: {
      prompt: name,
      outputs: { ...outputs(name, prompts), [command]: sample(config), ...more },
      ...rest,
    },
  };
}

const HASH = /^[\w-]+[#>] ?(show .*)$/;
const FORTI = /^[\w-]+(?: \([^)]+\))? # ((?:get|execute|diagnose) .*)$/;
const FORTI_FAIL = "command parse error before 'x'\nCommand fail. Return code -61\n";

const cx = outputs('sw-st-acc1', HASH);
const fgtHq = outputs('fgt-hq', FORTI);

export const BRANDS: Brand[] = [
  brand('fortios', 'FGT-BR1', 'fortigate/fgt-br1-60f-fortios-7.0.conf', 'show', FORTI, {
    shape: forti,
    page: page('--More-- '),
    refusal: FORTI_FAIL,
    opening: [{ asks: "\r\nSolo personale autorizzato\r\n(Press 'a' to accept):", answer: 'a' }],
  }),
  brand('fortios', 'FGT-HQ', 'fortigate/fgt-hq-100f-fortios-7.2-vdom.conf', 'show', FORTI, {
    shape: forti,
    page: page('--More-- ', spaces('--More-- '), 200),
    refusal: FORTI_FAIL,
    vdoms: ['root', 'OFFICE', 'DMZ'],
    more: {
      'get system status': sample('show/fgt-hq_get-system-status.txt').replace(/^FGT-HQ.*\n/gm, ''),
      // Only one of the three has tunnels.
      'sudo root get vpn ipsec tunnel summary': '\n',
      'sudo DMZ get vpn ipsec tunnel summary': '\n',
      'sudo root diagnose vpn ike gateway list': '\n',
      'sudo DMZ diagnose vpn ike gateway list': '\n',
      'sudo root get router info routing-table all': '\n',
      'sudo DMZ get router info routing-table all': '\n',
      'sudo OFFICE get router info bgp summary': fgtHq['get router info bgp summary'] ?? '\n',
    },
  }),
  brand(
    'fortiswitchos',
    'FSW-DC-01',
    'fortiswitch/fsw-dc-01-124f-fortiswitchos-7.6.conf',
    'show',
    FORTI,
    { shape: forti, page: page('--More-- '), refusal: FORTI_FAIL },
  ),
  brand(
    'aos-cx',
    'SW-ST-ACC1',
    'aruba-cx/sw-st-acc1-6300m-aoscx-10.13.txt',
    'show running-config',
    HASH,
    {
      shape: hash,
      page: page('-- MORE --, next page: Space, next line: Enter, quit: q'),
      refusal: 'Invalid input: vsx\n',
      more: { 'show arp all-vrfs': cx['show arp']! },
    },
  ),
  brand(
    'arubaos-switch',
    'SW-BR4-ACC',
    'aruba-switch/sw-br4-acc-2930f-arubaos-16.11-vsf.txt',
    'show running-config',
    HASH,
    {
      shape: (name, all) => `\u001b[24;1H\u001b[2K${hash(name, all)}\u001b[?25h\u001b[24;14H`,
      newline: '\u001bE',
      opening: [
        { asks: 'Copyright\u001bE\u001bE\u001b[24;1HPress any key to continue', answer: '' },
      ],
      enable: 'altra-segreta',
      enableUser: true,
      noPages: 'no page',
      page: page('-- MORE --, next page: Space, next line: Enter, quit: Control-C'),
      refusal: 'Invalid input: stacking\n',
    },
  ),
  brand(
    'comware',
    'SW-BR5-CORE',
    'hpe-comware/sw-br5-core-5130-comware-7.1-irf.txt',
    'display current-configuration',
    /^<[\w-]+>(display .*)$/,
    {
      shape: (name) => `<${name}>`,
      // Never told to stop.
      page: page('  ---- More ----', `\u001b[16D${' '.repeat(16)}\u001b[16D`),
      refusal: " ^\n % Unrecognized command found at '^' position.\n",
    },
  ),
  brand(
    'comware',
    'SW-BR5-MAG',
    'hpe-comware/sw-br5-mag-5120-comware-5.20.txt',
    'display current-configuration',
    /^<[\w-]+>(display .*)$/,
    {
      shape: (name) => `<${name}>`,
      noPages: 'screen-length disable',
      page: page('  ---- More ----'),
      refusal: " ^\n % Unrecognized command found at '^' position.\n",
      opening: [{ asks: 'Press Y or ENTER to continue, N to exit.', answer: '' }],
    },
  ),
  brand(
    'aruba-instant',
    'AP-BR5-01',
    'aruba-instant/iap-br5-instant-8.10.txt',
    'show running-config',
    HASH,
    {
      shape: hash,
      page: page('--More-- (q) quit (u) pageup (/) search (n) repeat'),
      refusal: '% Parse error\n',
    },
  ),
  brand(
    'jetstream',
    'SW-BR7-ACC',
    'tplink/sw-br7-acc-t2600g-52ts.txt',
    'show running-config',
    HASH,
    {
      newline: '\n\r',
      enable: 'altra-segreta',
      page: page('Press any key to continue (Q to quit)'),
      refusal: 'Error: Bad command\n',
    },
  ),
  brand(
    'edgeswitch',
    'SW-BR10-ACC',
    'ubiquiti/sw-br10-acc-es-24-250w.txt',
    'show running-config',
    /^\([\w-]+\) #(show .*)$/,
    {
      shape: (name, all) => `(${name}) ${all ? '#' : '>'}`,
      enable: 'altra-segreta',
      page: page('--More-- or (q)uit'),
    },
  ),
  brand(
    'edgeos',
    'ER-BR10',
    'ubiquiti/er-br10-er4-edgeos-2.0.txt',
    'show configuration commands',
    /^[\w-]+@[\w-]+:~\$ (show .*)$/,
    {
      shape: (name) => `lettura@${name}:~$ `,
      refusal: '\n  Invalid command: [show x]\n\n',
    },
  ),
  brand(
    'junos',
    'FW-BR7',
    'juniper/fw-br7-srx340-junos-22.4.txt',
    'show configuration | display set',
    /^[\w-]+@[\w-]+> (show .*)$/,
    {
      shape: (name) => `root@${name}> `,
      opening: [{ asks: 'root@FW-BR7:~ # ', answer: 'cli' }],
      refusal: '           ^\nsyntax error, expecting <command>.\n\n',
    },
  ),
  brand('gaia', 'fw-br5', 'checkpoint/fw-br5-gaia-r81.20.txt', 'show configuration', /^never$/, {
    shape: (name) => `${name}> `,
    opening: [{ asks: '[Expert@fw-br5:0]# ', answer: 'clish' }],
    noPages: 'set clienv rows 0',
    page: page('-- More --'),
    refusal: "CLINFR0329  Invalid command:'x'.\n",
  }),
  brand(
    'pfsense',
    'fw-br8',
    'pfsense/fw-br8-pfsense-2.7-config.xml',
    'cat /conf/config.xml',
    /^\[[^\]]+\]\[[^\]]+\]\/root: (\S.*)$/,
    {
      shape: (name) => `[2.7.2-RELEASE][admin@${name}.example.org]/root: `,
      opening: [{ asks: ' 7) Ping host\r\n 8) Shell\r\n\r\nEnter an option: ', answer: '8' }],
      refusal: 'x: Command not found.\n',
    },
  ),
  brand(
    'opnsense',
    'fw-br9',
    'opnsense/fw-br9-opnsense-25.1-config.xml',
    'cat /conf/config.xml',
    /^root@[\w-]+:~ # (\S.*)$/,
    {
      shape: (name) => `root@${name}:~ # `,
      opening: [{ asks: '  8) Shell\r\n\r\nEnter an option: ', answer: '8' }],
      refusal: 'x: Command not found.\n',
    },
  ),
  brand(
    'unifi',
    'UCG-BR11',
    'show/ucg-br11_ubios-udapi-server.state',
    'cat /data/udapi-config/ubios-udapi-server/ubios-udapi-server.state',
    /^never$/,
    {
      shape: (name) => `root@${name}:~# `,
      refusal: '-bash: x: command not found\n',
    },
  ),
];
