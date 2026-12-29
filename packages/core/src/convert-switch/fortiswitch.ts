// The new switch in the words of FortiSwitchOS 7.6 (#136): a FortiSwitch on its own, not managed
// by a FortiGate. The commands are those of the CLI Reference 7.6.4.

import { intToIp, ipToInt, prefixContains, prefixToMask } from '../model/ip';
import { formatVlanSet } from '../model/vlans';
import { FRAME_OVERHEAD } from '../drivers/fortiswitch';
import { merge } from './iosxe';
import { fortiswitchSeries } from './targets';
import type { NewInterface, NewLag, NewLayer2, NewPort, NewRoute, NewSwitchConfig } from './types';

/** What only who installs the switch knows. */
const PLACEHOLDER = 'CHANGE-ME';
const RADIUS = 'RADIUS';
const RADIUS_GROUP = 'RADIUS-802.1X';
const ALL_VLANS = '1-4094';
/** An MTU a FortiSwitch has without a word. */
const NORMAL_MTU = 1500;

const quote = (text: string) => `"${text.replace(/(["\\])/g, '\\$1')}"`;
const mask = (a: { ip: string; prefix: number }) => `${a.ip} ${prefixToMask(a.prefix)}`;
/** The network of a route: the bits of the host have no meaning. */
const network = (r: NewRoute) =>
  `${intToIp(((ipToInt(r.ip) ?? 0) & (ipToInt(prefixToMask(r.prefix)) ?? 0)) >>> 0)} ${prefixToMask(r.prefix)}`;

/** "config <path>" with its lines, or nothing when there are none. */
export const table = (path: string, lines: string[]): string[] =>
  lines.length > 0 ? [`config ${path}`, ...lines.map((l) => `    ${l}`), 'end'] : [];
export const entry = (name: string | number, lines: string[]): string[] => [
  `edit ${typeof name === 'number' ? name : quote(name)}`,
  ...lines.map((l) => `    ${l}`),
  'next',
];

/** "FS-124F-FPOE" → "FS124FFP": the platform of the first line of a backup. */
export function fortiswitchPlatform(model: string): string {
  const m = /^FS-(T?\d{3,4}[A-Z])(?:-(FPOE|POE))?/.exec(model);
  return m ? `FS${m[1]}${m[2] === 'FPOE' ? 'FP' : m[2] ? 'P' : ''}` : model.replace(/-/g, '');
}

function vlans(l2: NewLayer2): string[] {
  if (l2.access && l2.voice === undefined) return [`set native-vlan ${l2.untagged ?? 1}`];
  const none = l2.untagged === undefined || l2.blocked;
  const out = none ? ['set discard-mode all-untagged'] : [`set native-vlan ${l2.untagged}`];
  if (l2.tagged.all) return [...out, `set allowed-vlans ${ALL_VLANS}`];
  const ranges = none ? l2.tagged.ranges : merge(l2.tagged.ranges, l2.untagged!);
  if (ranges.length > 0)
    out.push(`set allowed-vlans ${formatVlanSet({ all: false, ranges }).replace(/\s+/g, '')}`);
  return out;
}

/** The side of the VLANs, of a port or of a trunk. */
function switchInterface(i: NewInterface, port?: NewPort): string[] {
  const out = i.l2 ? vlans(i.l2) : [];
  if (i.edge) out.push('set edge-port enabled');
  if (i.bpduguard) out.push('set stp-bpdu-guard enabled');
  if (port?.security) {
    const { maximum, sticky } = port.security;
    // Cisco lets one address in when nothing else is written.
    out.push(`set learning-limit ${Math.min(maximum ?? 1, 128)}`);
    if (sticky) out.push('set sticky-mac enable');
  }
  if (port?.dot1x) {
    const { dot1x, mab } = port.dot1x;
    out.push(
      ...table('port-security', [
        // By address: the phone and the computer behind it each give their own name.
        'set port-security-mode 802.1X-mac-based',
        ...(mab ? ['set mac-auth-bypass enable'] : []),
        ...(mab && !dot1x ? ['set auth-order MAB'] : []),
      ]),
      `set security-groups ${quote(RADIUS_GROUP)}`,
    );
  }
  return out;
}

const profile = (vlan: number) => `voice-${vlan}`;

function physical(p: NewPort, lag: NewLag | undefined, ownFrame: boolean): string[] {
  const out: string[] = [];
  if (p.description) out.push(`set description ${quote(p.description)}`);
  if (p.shutdown || lag?.shutdown) out.push('set status down');
  if (p.speed) out.push(`set speed ${p.speed}${p.duplex === 'half' ? 'half' : 'full'}`);
  if (p.poeOff) out.push('set poe-status disable');
  const [tx, rx] = [p.discovery?.lldpTransmit !== false, p.discovery?.lldpReceive !== false];
  if (!tx || !rx) out.push(`set lldp-status ${tx ? 'tx-only' : rx ? 'rx-only' : 'disable'}`);
  if (p.l2?.voice !== undefined && !p.lag)
    out.push(`set lldp-profile ${quote(profile(p.l2.voice))}`);
  // A trunk has neither a state nor a size: its ports have them.
  const mtu = p.mtu ?? lag?.mtu ?? 0;
  if (mtu > NORMAL_MTU && ownFrame) out.push(`set max-frame-size ${mtu + FRAME_OVERHEAD}`);
  return out;
}

function systemInterface(i: NewInterface, own: string[]): string[] {
  const l3 = i.l3!;
  const [first, ...others] = l3.addresses;
  const access = `set allowaccess ping${i.manage ? ' https ssh' : ''}`;
  return entry(i.name, [
    ...(l3.vrf ? [`set vrf ${quote(l3.vrf)}`] : []),
    ...(l3.dhcp ? ['set mode dhcp', 'set defaultgw enable'] : []),
    ...(first && !l3.dhcp ? [`set ip ${mask(first)}`] : []),
    access,
    ...own,
    ...(i.shutdown ? ['set status down'] : []),
    ...(i.description ? [`set description ${quote(i.description)}`] : []),
    ...(l3.helpers.length > 0
      ? [
          'set dhcp-relay-service enable',
          `set dhcp-relay-ip ${l3.helpers.map((h) => quote(h)).join(' ')}`,
        ]
      : []),
    ...(others.length > 0 && !l3.dhcp
      ? [
          'set secondary-IP enable',
          ...table(
            'secondaryip',
            others.flatMap((a, n) => entry(n + 1, [`set ip ${mask(a)}`, 'set allowaccess ping'])),
          ),
        ]
      : []),
    ...table(
      'vrrp',
      l3.gateways.flatMap((g) =>
        entry(g.group ?? 1, [
          `set vrip ${g.ip}`,
          ...(g.priority !== undefined ? [`set priority ${g.priority}`] : []),
          `set preempt ${g.preempt ? 'enable' : 'disable'}`,
        ]),
      ),
    ),
  ]);
}

/** The routes, each with the interface its gateway is behind. */
function routes(c: NewSwitchConfig): string[] {
  const behind = (r: NewRoute) =>
    r.device ??
    c.svis.find(
      (i) =>
        i.l3!.vrf === r.vrf &&
        i.l3!.addresses.some((a) => prefixContains(a, ipToInt(r.gateway ?? '') ?? -1)),
    )?.name;
  return c.routes.flatMap((r, n) => {
    const device = behind(r);
    // A route has a distance of 10 here and of 1 elsewhere: it matters only next to another one.
    const others = c.routes.some(
      (x) => x !== r && x.ip === r.ip && x.prefix === r.prefix && x.vrf === r.vrf,
    );
    return entry(n + 1, [
      ...(r.vrf ? [`set vrf ${quote(r.vrf)}`] : []),
      ...(r.prefix > 0 ? [`set dst ${network(r)}`] : []),
      ...(r.blackhole ? ['set blackhole enable'] : []),
      ...(device && !r.blackhole ? [`set device ${quote(device)}`] : []),
      ...(r.gateway ? [`set gateway ${r.gateway}`] : []),
      ...(r.distance !== undefined || others ? [`set distance ${r.distance ?? 1}`] : []),
      ...(r.name ? [`set comment ${quote(r.name)}`] : []),
    ]);
  });
}

/** The configuration of the new switch, as its backup would write it. */
export function writeFortiswitch(c: NewSwitchConfig): string {
  const model = c.target.members[0]?.model ?? '';
  const single = fortiswitchSeries(model).oneFrameSize;
  const largest = Math.max(0, ...[...c.ports, ...c.lags].map((p) => p.mtu ?? 0));
  const voice = [
    ...new Set(c.ports.flatMap((p) => (p.l2?.voice !== undefined && !p.lag ? [p.l2.voice] : []))),
  ].sort((a, b) => a - b);
  const lagOf = (p: NewPort) => c.lags.find((l) => l.id === p.lag?.id);
  const radius = c.ports.some((p) => p.dot1x);
  const macs = c.ports.flatMap((p) =>
    (p.security?.macs ?? []).map((m) => ({ ...m, port: p.name })),
  );
  const vlanOf = (name: string) => c.ports.find((p) => p.name === name)?.l2?.untagged ?? 1;
  const lines = [
    `#config-version=${fortiswitchPlatform(model)}-${c.target.version}.0-FW-build0000-000000:opmode=0:vdom=0:user=admin`,
    ...table('system global', [`set hostname ${quote(c.target.hostname)}`]),
    ...(c.location ? table('system snmp sysinfo', [`set location ${quote(c.location)}`]) : []),
    ...table(
      'router vrf',
      c.vrfs.flatMap((v, n) => entry(v, [`set vrfid ${n + 1}`])),
    ),
    ...table('system interface', [
      ...(c.management ? systemInterface(c.management, ['set type physical']) : []),
      ...c.svis.flatMap((i) =>
        systemInterface(i, ['set interface "internal"', `set vlanid ${i.vlan}`]),
      ),
      ...c.loopbacks.flatMap((i) => systemInterface(i, ['set type loopback'])),
    ]),
    ...(radius
      ? [
          ...table(
            'user radius',
            entry(RADIUS, [`set server ${quote(PLACEHOLDER)}`, `set secret ${PLACEHOLDER}`]),
          ),
          ...table('user group', entry(RADIUS_GROUP, [`set member ${quote(RADIUS)}`])),
        ]
      : []),
    ...(single && largest > NORMAL_MTU
      ? table('switch global', [`set max-frame-size ${largest + FRAME_OVERHEAD}`])
      : []),
    ...table(
      'switch vlan',
      c.vlans.flatMap((v) => entry(v.id, v.name ? [`set description ${quote(v.name)}`] : [])),
    ),
    ...table('switch lldp settings', [`set status ${c.lldp ? 'enable' : 'disable'}`]),
    ...table(
      'switch lldp profile',
      voice.flatMap((v) =>
        entry(profile(v), [
          'set med-tlvs inventory-management network-policy',
          ...table(
            'med-network-policy',
            entry('voice', ['set status enable', `set vlan ${v}`, 'set assign-vlan enable']),
          ),
        ]),
      ),
    ),
    ...table(
      'switch physical-port',
      c.ports.flatMap((p) => entry(p.name, physical(p, lagOf(p), !single))),
    ),
    ...table(
      'switch trunk',
      c.lags.flatMap((l) =>
        entry(l.name, [
          `set mode ${l.mode === 'on' ? 'static' : `lacp-${l.mode}`}`,
          `set members ${l.members.map(quote).join(' ')}`,
          ...(l.description ? [`set description ${quote(l.description)}`] : []),
        ]),
      ),
    ),
    ...table('switch interface', [
      ...c.ports.flatMap((p) => (p.lag ? [] : entry(p.name, switchInterface(p, p)))),
      ...c.lags.flatMap((l) => entry(l.name, switchInterface(l))),
    ]),
    ...table(
      'switch static-mac',
      macs.flatMap((m, n) =>
        entry(n + 1, [
          `set interface ${quote(m.port)}`,
          `set mac ${m.mac}`,
          `set type ${m.sticky ? 'sticky' : 'static'}`,
          `set vlan-id ${m.vlan ?? vlanOf(m.port)}`,
        ]),
      ),
    ),
    ...table('router static', routes(c)),
  ];
  return `${lines.join('\n')}\n`;
}
