import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildModel,
  convertSwitch,
  correlate,
  EMPTY_MIGRATIONS,
  emptySwitchPlan,
  internalPorts,
  isEmptyMigrations,
  isSwitchConvertible,
  managedSwitchModel,
  merakiScript,
  mergedPeers,
  mergeMigrations,
  migrationFile,
  modelHints,
  portId,
  SERIAL_PLACEHOLDER,
  splitLines,
  SWITCH_TARGETS,
  switchPlanOf,
  switchTargets,
  uplinkModules,
  verifySwitch,
  withSwitchPlan,
  type DeviceModel,
  type MigrationFile,
  type NewMember,
  type SwitchConversion,
  type SwitchConversionInput,
  type SwitchPlan,
  type SwitchSource,
  type SwitchTarget,
  type SwitchTargetOs,
} from '../src';
import { aclLines, convertAcl, rangeToPrefixes } from '../src/convert-switch/acl';
import { switchTargetTypes } from '../src/rack/devicetypes';
import { readSampleText, sampleClient, SAMPLES_DIR, sampleModel } from './helpers';

// The conversion of every switch of the samples to a Catalyst, to an Aruba CX (#96), to a Meraki
// (#124) and to a FortiSwitch, on its own (#136) or managed by a FortiGate with the gateways on it
// (#137), in a compact form that can be read and checked by hand. After a deliberate change,
// rewrite it with
// NCV_UPDATE_EXPECTED=1 npx vitest run test/convert-switch.test.ts and review the diff.
const EXPECTED = join(SAMPLES_DIR, 'expected-switch-conversion.json');
const update = process.env.NCV_UPDATE_EXPECTED === '1';

const SAMPLES = [
  'cisco-ios/sw-br1-acc-c2960x-ios-15.2-stack.txt',
  'cisco-ios/sw-hq-acc1-c3850-iosxe-16.12-stack.txt',
  'cisco-ios/sw-hq-acc2-c9200-iosxe-17.9.txt',
  'cisco-ios/sw-hq-core-c9300-iosxe-17.12-stack.txt',
  'cisco-nxos/sw-dc-nx1-n93180-nxos-10.3.txt',
  'cisco-nxos/sw-dc-nx2-n93180-nxos-10.3.txt',
  'cisco-sb/sw-br2-acc-sg350-28p-2.5.txt',
  'cisco-sb/sw-br3-acc-cbs350-48p-3.4-stack.txt',
  'cisco-sb/sw-hq-acc3-c1300-48p-4.1-stack.txt',
  'aruba-cx/sw-st-acc1-6300m-aoscx-10.13.txt',
  'aruba-cx/sw-st-core1-8360-aoscx-10.13.txt',
  'aruba-cx/sw-st-core2-8360-aoscx-10.13.txt',
  'aruba-switch/sw-br4-acc-2930f-arubaos-16.11-vsf.txt',
  'aruba-switch/sw-br4-mag-2540-arubaos-16.11.txt',
  'hpe-comware/sw-br5-core-5130-comware-7.1-irf.txt',
  'hpe-comware/sw-br5-mag-5120-comware-5.20.txt',
  'tplink/sw-br7-acc-t2600g-52ts.txt',
  'tplink/sw-br7-dmz-tl-sg3428xmp.txt',
  'ubiquiti/sw-br10-acc-es-24-250w.txt',
  'ubiquiti/sw-br10-dmz-es-8-150w_sessione.txt',
  'fortiswitch/fsw-campus-01-248e-fortiswitchos-7.6.conf',
  'fortiswitch/fsw-dc-01-124f-fortiswitchos-7.6.conf',
];

const source = (model: DeviceModel): SwitchSource => ({
  key: model.hostname!.toLowerCase(),
  model,
});
const sample = (path: string) => source(sampleModel(path));
const plan = (os: SwitchTargetOs, members: NewMember[], more: Partial<SwitchPlan> = {}) => ({
  ...emptySwitchPlan(os),
  target: { os, members },
  ...more,
});
const convert = (
  sources: SwitchSource[],
  os: SwitchTargetOs,
  members: NewMember[],
  more: Partial<SwitchConversionInput> &
    Pick<SwitchTarget, 'gateways' | 'serial' | 'hostname'> & { ports?: SwitchPlan['ports'] } = {},
) => {
  const { ports, gateways, serial, hostname, ...rest } = more;
  const own = plan(os, members, ports ? { ports } : {});
  const target: SwitchTarget = {
    ...own.target,
    ...(hostname ? { hostname } : {}),
    ...(gateways ? { gateways } : {}),
    ...(serial ? { serial } : {}),
    ...(rest.fortigate ? { fortigate: rest.fortigate.key } : {}),
  };
  return convertSwitch({ sources, plan: { ...own, target }, ...rest });
};

const C9300: NewMember = { model: 'C9300-48P', module: 'C9300-NM-8X' };
const CX6300: NewMember = { model: 'JL661A' };
const CX8360: NewMember = { model: 'JL704C' };
const MS250: NewMember = { model: 'MS250-48FP' };
const FS448: NewMember = { model: 'FS-448E-FPOE' };
const FS548: NewMember = { model: 'FS-548D-FPOE' };
const FS124: NewMember = { model: 'FS-124F-FPOE' };

const item = (r: SwitchConversion, kind: string, name: string, device?: string) =>
  r.items.find((i) => i.kind === kind && i.source === name && (!device || i.device === device))!;
const codes = (r: SwitchConversion, kind: string, name: string, device?: string) =>
  item(r, kind, name, device).reasons.map((x) => x.code);
const place = (r: SwitchConversion, device: string, port: string) =>
  r.choices[portId(device, port)];

/** The configuration of an interface or of another block, without its first line. */
const block = (config: string, head: string) => {
  const lines = config.split('\n');
  const from = lines.indexOf(head);
  expect(from, head).toBeGreaterThanOrEqual(0);
  const to = lines.findIndex((l, i) => i > from && !l.startsWith(' '));
  return lines.slice(from + 1, to).map((l) => l.trim());
};

const read = (text: string): SwitchSource => {
  const a = analyzeText(text);
  return source(buildModel(splitLines(text), a.tree, modelHints(a.detection))!);
};

function summary(r: SwitchConversion, sources: SwitchSource[]) {
  const v = verifySwitch(r, sources);
  const items: Record<string, Record<string, number>> = {};
  for (const i of r.items) {
    items[i.kind] ??= {};
    items[i.kind]![i.status] = (items[i.kind]![i.status] ?? 0) + 1;
  }
  const reasons: Record<string, number> = {};
  for (const i of r.items) for (const x of i.reasons) reasons[x.code] = (reasons[x.code] ?? 0) + 1;
  return {
    target: r.target.members.map((m) => m.model).join(' + '),
    issues: r.issues.map((i) => i.code),
    items,
    reasons,
    lags: r.next.lags.map((l) => `${l.name}: ${l.members.join(', ')}`),
    unknown: v.unknownLines.length,
    verification: v.summary,
  };
}

describe('conversion of the switches of the samples', () => {
  const actual: Record<string, Record<string, ReturnType<typeof summary>>> = {};
  for (const path of SAMPLES) {
    it(`converts ${path} to every system and reads it again`, () => {
      const s = sample(path);
      expect(isSwitchConvertible(s.model)).toBe(true);
      const members = new Set(
        s.model.interfaces.flatMap((i) => (i.kind === 'physical' ? [i.position?.member ?? 1] : [])),
      ).size;
      const out: Record<string, ReturnType<typeof summary>> = {};
      for (const os of SWITCH_TARGETS) {
        const model = {
          'ios-xe': C9300,
          'aos-cx': s.model.pair ? CX8360 : CX6300,
          meraki: MS250,
          fortiswitchos: FS448,
          fortilink: FS448,
        }[os];
        // A FortiSwitch is never in a stack.
        const alone = os === 'fortiswitchos' || os === 'fortilink';
        const target = Array.from({ length: alone ? 1 : members }, () => model);
        const r = convert([s], os, target, os === 'fortilink' ? { gateways: true } : {});
        const v = verifySwitch(r, [s]);
        expect(v.recognized).toBe(true);
        expect(v.unknownLines).toEqual([]);
        // What differs is among the reasons of the items.
        expect(v.ports.filter((p) => p.outcome === 'different')).toEqual([]);
        expect(v.checks.filter((c) => !c.same)).toEqual([]);
        // Every port of the old switch is in the list once.
        const ports = s.model.interfaces.filter((i) => i.kind === 'physical');
        expect(r.items.filter((i) => i.kind === 'port')).toHaveLength(ports.length);
        out[os] = summary(r, [s]);
      }
      actual[s.model.hostname!] = out;
    });
  }

  it('gives the expected results', () => {
    if (update) writeFileSync(EXPECTED, `${JSON.stringify(actual, null, 2)}\n`);
    expect(actual).toEqual(JSON.parse(readFileSync(EXPECTED, 'utf8')));
  });

  it('never carries a password or a key', () => {
    for (const path of SAMPLES) {
      const text = readSampleText(path);
      const secrets = [...text.matchAll(/(?:secret|password|key|community)\s+(?:\d+\s+)?(\S{8,})/g)]
        .map((m) => m[1]!)
        .filter((x) => /esempio|example/i.test(x));
      for (const r of [
        convert([sample(path)], 'ios-xe', [C9300]),
        convert([sample(path)], 'meraki', [MS250]),
        convert([sample(path)], 'fortiswitchos', [FS448]),
        convert([sample(path)], 'fortilink', [FS448], { gateways: true }),
      ])
        for (const x of secrets)
          expect(r.config + (r.calls ? merakiScript(r) : '')).not.toContain(x);
    }
  });
});

describe('ports of the new switch', () => {
  it('keeps the numbers, and the uplinks on the uplinks', () => {
    const s = sample('cisco-ios/sw-hq-acc2-c9200-iosxe-17.9.txt');
    const r = convert([s], 'aos-cx', [CX6300]);
    expect(place(r, s.key, 'GigabitEthernet1/0/7')).toEqual({ port: '1/1/7' });
    expect(place(r, s.key, 'GigabitEthernet1/1/1')).toEqual({ port: '1/1/49' });
  });

  it('puts two switches of 24 ports on one of 48', () => {
    const a = sample('aruba-switch/sw-br4-mag-2540-arubaos-16.11.txt');
    const b = sample('tplink/sw-br7-dmz-tl-sg3428xmp.txt');
    const r = convert([a, b], 'aos-cx', [CX6300]);
    expect(place(r, a.key, '5')).toEqual({ port: '1/1/5' });
    expect(place(r, b.key, 'GigabitEthernet1/0/5')).toEqual({ port: '1/1/29' });
    const v = verifySwitch(r, [a, b]);
    expect(v.summary.different).toBe(0);
    // Both have a LAG 1: the second one takes another number, and says it.
    expect(item(r, 'lag', 'Port-channel1', b.key).target).toBe('lag2');
    expect(codes(r, 'lag', 'Port-channel1', b.key)).toContain('renumbered');
    // One address of management for the new switch, and one default route.
    expect(codes(r, 'svi', 'Vlan99', b.key)).toEqual(['address-merged']);
    expect(codes(r, 'route', '0.0.0.0/0', b.key)).toEqual(['route-merged']);
  });

  it('follows the choices of the user, and says when a port is chosen twice', () => {
    const s = sample('cisco-ios/sw-hq-acc2-c9200-iosxe-17.9.txt');
    const r = convert([s], 'ios-xe', [C9300], {
      ports: {
        [s.key]: {
          'GigabitEthernet1/0/1': { port: 'GigabitEthernet1/0/40' },
          'GigabitEthernet1/0/2': { port: 'GigabitEthernet1/0/40' },
          'GigabitEthernet1/0/3': { skip: true },
          'GigabitEthernet1/0/4': { port: 'GigabitEthernet9/0/1' },
        },
      },
    });
    expect(item(r, 'port', 'GigabitEthernet1/0/1').target).toBe('GigabitEthernet1/0/40');
    expect(codes(r, 'port', 'GigabitEthernet1/0/2')).toEqual(['port-twice']);
    expect(codes(r, 'port', 'GigabitEthernet1/0/3')).toEqual(['user']);
    expect(codes(r, 'port', 'GigabitEthernet1/0/4')).toEqual(['no-port']);
    expect(r.config).not.toContain('interface GigabitEthernet1/0/3\n');
    expect(verifySwitch(r, [s]).summary.different).toBe(0);
  });

  it('leaves out the ports nobody uses when there is no room, and tells of the others', () => {
    const s = sample('cisco-ios/sw-br1-acc-c2960x-ios-15.2-stack.txt');
    const r = convert([s], 'aos-cx', [{ model: 'JL677A' }]);
    expect(r.target.ports.length).toBeGreaterThan(0);
    const out = r.items.filter((i) => i.kind === 'port' && !i.target);
    expect(out.some((i) => i.reasons[0]!.code === 'no-port' && i.status === 'unsupported')).toBe(
      true,
    );
    for (const i of out) if (i.reasons[0]!.code === 'unused') expect(i.status).toBe('skipped');
  });

  it('drops the cables between the switches that become one', () => {
    const a = sample('aruba-switch/sw-br4-acc-2930f-arubaos-16.11-vsf.txt');
    const b = sample('aruba-switch/sw-br4-mag-2540-arubaos-16.11.txt');
    const members = b.model.interfaces.filter((i) => i.lag).map((i) => i.name);
    const r = convert([a, b], 'aos-cx', [CX6300, CX6300, CX6300], {
      internal: members.map((p) => portId(b.key, p)),
    });
    for (const p of members) expect(codes(r, 'port', p, b.key)).toEqual(['internal']);
    expect(codes(r, 'lag', 'Trk1', b.key)).toEqual(['internal']);
  });

  it('knows the models and their network modules', () => {
    expect(switchTargets('ios-xe').map((t) => t.key)).toContain('C9300-48P');
    expect(switchTargets('aos-cx').map((t) => t.key)).toContain('JL661A');
    expect(switchTargets('ios-xe').every((t) => /^C9[23]00/.test(t.key))).toBe(true);
    expect(uplinkModules('C9300-48P')[0]).toBe('C9300-NM-8X');
    expect(uplinkModules('JL661A')).toEqual([]);
    const s = sample('cisco-ios/sw-hq-acc2-c9200-iosxe-17.9.txt');
    const issues = (members: NewMember[], os: SwitchTargetOs = 'ios-xe') =>
      convert([s], os, members).issues.map((i) => i.code);
    expect(issues([{ model: 'C9300-48P' }])).toEqual(['no-module']);
    expect(issues([C9300, { model: 'C9200-48P', module: 'C9200-NM-4X' }])).toContain('stack-mixed');
    expect(issues([CX8360, CX8360], 'aos-cx')).toContain('no-stack');
    expect(issues(Array.from({ length: 9 }, () => C9300))).toContain('stack-size');
  });
});

describe('pairs of switches', () => {
  const nx1 = () => sample('cisco-nxos/sw-dc-nx1-n93180-nxos-10.3.txt');
  const nx2 = () => sample('cisco-nxos/sw-dc-nx2-n93180-nxos-10.3.txt');

  it('makes a VSX pair of a vPC domain', () => {
    const [a, b] = [nx1(), nx2()];
    const first = convert([a], 'aos-cx', [CX8360], { peer: b });
    const second = convert([b], 'aos-cx', [CX8360], { peer: a });
    expect(first.next.pair).toMatchObject({ role: 'primary', peerLink: 'lag1' });
    expect(second.next.pair).toMatchObject({ role: 'secondary', peerLink: 'lag1' });
    // The two halves have the same system MAC, and the same MAC for their gateways.
    expect(first.next.pair!.systemMac).toBe(second.next.pair!.systemMac);
    expect(first.config).toContain('interface lag 10 multi-chassis');
    expect(block(first.config, 'vsx')).toEqual([
      'system-mac 02:00:00:00:00:28',
      'inter-switch-link lag 1',
      'role primary',
      'keepalive peer 10.40.99.12 source 10.40.99.11 vrf mgmt',
    ]);
    expect(block(first.config, 'interface vlan 200')).toContain('active-gateway ip 10.40.200.1');
    expect(codes(first, 'svi', 'Vlan200')).toContain('gateway-active');
    const model = verifySwitch(first, [a]).model!;
    expect(model.pair?.peerLink).toBe('lag1');
    expect(model.interfaces.find((i) => i.name === 'lag10')?.mclag).toEqual({ id: '10' });
  });

  it('says the role is to check without the other half', () => {
    const r = convert([nx1()], 'aos-cx', [CX8360]);
    expect(item(r, 'pair', 'vPC 40').reasons.map((x) => x.code)).toContain('vsx-role');
  });

  it('puts the two halves on a stack: one gateway, whole aggregates, no peer-link', () => {
    const sources = [nx1(), nx2()];
    expect(mergedPeers(sources).get(sources[0]!.key)).toBe(sources[1]!.key);
    const r = convert(sources, 'ios-xe', [C9300, C9300]);
    expect(r.next.lags.map((l) => l.id)).toEqual([10, 11, 20, 30]);
    expect(r.next.lags[0]!.members).toEqual(['GigabitEthernet1/0/1', 'GigabitEthernet2/0/1']);
    expect(block(r.config, 'interface Vlan200')).toContain('ip address 10.40.200.1 255.255.255.0');
    expect(r.config).not.toContain('standby');
    expect(codes(r, 'svi', 'Vlan200', sources[1]!.key)).toEqual(['pair-merged']);
    expect(codes(r, 'lag', 'Port-channel1')).toEqual(['internal']);
    // The two switches did not allow the same VLANs on the vPC 11.
    expect(codes(r, 'lag', 'Port-channel11', sources[1]!.key)).toContain('lag-differs');
    expect(verifySwitch(r, sources).summary.different).toBe(0);
  });

  it('keeps HSRP on a switch alone, and tells that the aggregates lose a side', () => {
    const s = nx1();
    const r = convert([s], 'ios-xe', [C9300]);
    expect(block(r.config, 'interface Vlan200')).toEqual(
      expect.arrayContaining([
        'standby version 2',
        'standby 200 ip 10.40.200.1',
        'standby 200 priority 110',
        'standby 200 preempt',
      ]),
    );
    expect(codes(r, 'lag', 'Port-channel10')).toContain('mclag-lost');
    expect(item(r, 'pair', 'vPC 40').status).toBe('unsupported');
    const vlan = verifySwitch(r, [s]).model!.interfaces.find((i) => i.name === 'Vlan200')!;
    expect(vlan.virtualIps).toMatchObject([
      { protocol: 'hsrp', group: 200, ip: '10.40.200.1', priority: 110, preempt: true },
    ]);
  });

  it('writes VRRP on an Aruba CX that is not in a pair, with a group it can have', () => {
    const s = read(
      'version 17.9\nhostname SW-A\nip routing\ninterface GigabitEthernet1/0/1\n switchport mode access\n' +
        'interface Vlan300\n ip address 192.0.2.2 255.255.255.0\n standby 300 ip 192.0.2.1\n standby 300 priority 120\nend\n',
    );
    const r = convert([s], 'aos-cx', [CX6300]);
    expect(block(r.config, 'interface vlan 300')).toEqual(
      expect.arrayContaining(['vrrp 46 address-family ipv4', 'address 192.0.2.1 primary']),
    );
    expect(codes(r, 'svi', 'Vlan300')).toEqual(['gateway-vrrp']);
    expect(verifySwitch(r, [s]).checks.every((c) => c.same)).toBe(true);
  });

  it('keeps the VSX pair of two Aruba CX', () => {
    const s = sample('aruba-cx/sw-st-core1-8360-aoscx-10.13.txt');
    const r = convert([s], 'aos-cx', [CX8360]);
    expect(r.next.pair?.systemMac).toBe(s.model.pair!.domain);
    expect(item(r, 'pair', `VSX ${s.model.pair!.domain}`).status).toBe('translated');
    const low = convert([s], 'aos-cx', [CX6300]);
    expect(low.issues.map((i) => i.code)).toContain('vsx-model');
    expect(low.next.pair).toBeUndefined();
  });
});

describe('what a port does', () => {
  const port = (lines: string[], extra = '') =>
    read(
      `version 17.9\nhostname SW-A\n${extra}interface GigabitEthernet1/0/1\n${lines.map((l) => ` ${l}\n`).join('')}end\n`,
    );
  const both = (s: SwitchSource) => ({
    ios: block(convert([s], 'ios-xe', [C9300]).config, 'interface GigabitEthernet1/0/1'),
    cx: block(convert([s], 'aos-cx', [CX6300]).config, 'interface 1/1/1'),
  });

  it('a computer with a phone', () => {
    const { ios, cx } = both(
      port(['switchport access vlan 10', 'switchport mode access', 'switchport voice vlan 20']),
    );
    expect(ios).toEqual([
      'switchport access vlan 10',
      'switchport mode access',
      'switchport voice vlan 20',
    ]);
    expect(cx).toContain('vlan trunk native 10');
    expect(cx).toContain('vlan trunk allowed 10,20');
  });

  it('a trunk whose native VLAN does not pass', () => {
    const { ios, cx } = both(
      port([
        'switchport trunk native vlan 999',
        'switchport trunk allowed vlan 10-12',
        'switchport mode trunk',
      ]),
    );
    expect(ios).toEqual([
      'switchport trunk native vlan 999',
      'switchport trunk allowed vlan 10-12',
      'switchport mode trunk',
    ]);
    expect(cx.slice(-2)).toEqual(['vlan trunk native 999', 'vlan trunk allowed 10-12']);
  });

  it('port security and 802.1X, with what the whole switch needs', () => {
    const s = port([
      'switchport mode access',
      'switchport port-security maximum 2',
      'switchport port-security mac-address sticky',
      'switchport port-security mac-address sticky 0000.5e00.5301',
      'switchport port-security',
      'authentication port-control auto',
      'mab',
      'dot1x pae authenticator',
    ]);
    const cx = convert([s], 'aos-cx', [CX6300]);
    expect(cx.config).toContain('\nport-access port-security enable\n');
    expect(cx.config).toContain('\naaa authentication port-access mac-auth\n    enable\n');
    expect(block(cx.config, 'interface 1/1/1')).toEqual(
      expect.arrayContaining(['client-limit 2', 'sticky-mac-address 00:00:5e:00:53:01']),
    );
    expect(convert([s], 'ios-xe', [C9300]).config).toContain(
      'aaa new-model\ndot1x system-auth-control',
    );
    expect(codes(cx, 'other', '802.1X')).toEqual(['dot1x-radius']);
    expect(verifySwitch(cx, [s]).summary.different).toBe(0);
  });

  it('several VLANs without a tag: one stays, and the others are told', () => {
    const s = read(
      'config-file-header\nSW-B\nv2.5.9.54 / RLINUX\n@\nhostname SW-B\n' +
        'interface GigabitEthernet1\n switchport mode general\n switchport general allowed vlan add 10,20 untagged\n' +
        ' switchport general allowed vlan add 30 tagged\n switchport general pvid 10\n!\n',
    );
    const r = convert([s], 'aos-cx', [CX6300]);
    const own = r.items.find((i) => i.kind === 'port')!;
    expect(own.reasons).toContainEqual({ code: 'multi-untagged', names: ['20'] });
    expect(own.status).toBe('review');
  });

  it('PoE, medium and speed that the new port does not have', () => {
    const s = sample('hpe-comware/sw-br5-core-5130-comware-7.1-irf.txt');
    const poor = convert([s], 'ios-xe', [{ model: 'C9300-48T', module: 'C9300-NM-4G' }]);
    expect(codes(poor, 'port', 'GigabitEthernet1/0/1')).toContain('poe-lost');
    const reasons = poor.items.flatMap((i) => i.reasons.map((x) => x.code));
    expect(reasons).toContain('speed');
    expect(reasons).toContain('slower');
  });

  it('a FortiSwitch of a FortiGate and a switch of a UniFi console', () => {
    for (const path of [
      'fortigate/fgt-campus-200f-fortios-7.6.conf',
      'ubiquiti/ucg-br11-network-9.0_backup.unf',
    ]) {
      const gateway = sampleModel(path);
      expect(gateway.managedSwitches?.length).toBeGreaterThan(0);
      for (const managed of gateway.managedSwitches!) {
        const s = source(managedSwitchModel(gateway, managed));
        expect(isSwitchConvertible(s.model)).toBe(true);
        for (const [os, member] of [
          ['ios-xe', C9300],
          ['aos-cx', CX6300],
          ['meraki', MS250],
          ['fortiswitchos', FS448],
          ['fortilink', FS448],
        ] as const) {
          const v = verifySwitch(convert([s], os, [member]), [s]);
          expect(v.unknownLines).toEqual([]);
          expect(v.ports.filter((p) => p.outcome === 'different')).toEqual([]);
          expect(v.checks.filter((c) => !c.same)).toEqual([]);
        }
      }
    }
  });

  it('a firewall is not a switch', () => {
    expect(isSwitchConvertible(sampleModel('fortigate/fgt-campus-200f-fortios-7.6.conf'))).toBe(
      false,
    );
    expect(isSwitchConvertible(null)).toBe(false);
  });
});

describe('access lists', () => {
  const acl = (lines: string[]) => {
    const s = read(
      `version 17.9\nhostname SW-A\nobject-group service WEB\n tcp eq 80\n tcp eq 443\n!\n` +
        `ip access-list extended TEST\n${lines.map((l) => ` ${l}\n`).join('')}` +
        `interface GigabitEthernet1/0/1\n switchport mode access\n ip access-group TEST in\nend\n`,
    );
    const ctx = s.model.contexts[0]!;
    const own = ctx.acls[0]!;
    const of = (os: SwitchTargetOs) => convertAcl(own, 'TEST', ctx.objectGroups, new Map(), os);
    return { ios: of('ios-xe'), cx: of('aos-cx'), s };
  };

  it('a range of addresses is the networks that cover it', () => {
    expect(rangeToPrefixes('192.0.2.5', '192.0.2.8')).toEqual([
      { ip: '192.0.2.5', prefix: 32 },
      { ip: '192.0.2.6', prefix: 31 },
      { ip: '192.0.2.8', prefix: 32 },
    ]);
  });

  it('ports one by one on a CX, and groups of services in their entries', () => {
    const { ios, cx } = acl([
      'permit tcp any any eq 22 www',
      'deny udp any any neq 53',
      'permit object-group WEB any host 192.0.2.10',
    ]);
    expect(aclLines(ios.acl)).toEqual([
      'permit 6 any any eq 22 80',
      'deny 17 any any neq 53',
      'permit 6 any 192.0.2.10/32 eq 80',
      'permit 6 any 192.0.2.10/32 eq 443',
    ]);
    expect(aclLines(cx.acl)).toEqual([
      'permit 6 any any eq 22',
      'permit 6 any any eq 80',
      'deny 17 any any lt 53',
      'deny 17 any any gt 53',
      'permit 6 any 192.0.2.10/32 eq 80',
      'permit 6 any 192.0.2.10/32 eq 443',
    ]);
  });

  it('an entry that cannot be said stays as a remark, and is told', () => {
    const { ios, cx, s } = acl([
      'permit ip 192.0.2.0 0.0.0.254 any',
      'permit tcp any any eq 443 time-range ORARIO',
    ]);
    expect(ios.lost).toHaveLength(1);
    expect(cx.lost).toHaveLength(2);
    const r = convert([s], 'aos-cx', [CX6300]);
    expect(item(r, 'acl', 'TEST').status).toBe('review');
    expect(r.config).toContain('comment NCV not converted: permit tcp any any eq 443');
  });

  it('the packet filter of Comware lets pass what no entry matches', () => {
    const s = sample('hpe-comware/sw-br5-core-5130-comware-7.1-irf.txt');
    const r = convert([s], 'ios-xe', [C9300, C9300]);
    // A number that IOS gives to nobody.
    const own = item(r, 'acl', '3040');
    expect(own.target).toBe('ACL-3040');
    expect(own.reasons.map((x) => x.code)).toContain('acl-permit');
    expect(block(r.config, 'ip access-list extended ACL-3040').at(-1)).toMatch(
      /permit ip any any$/,
    );
  });
});

describe('a Meraki, that has calls in place of a configuration', () => {
  const call = (r: SwitchConversion, path: string | RegExp) =>
    r.calls!.filter((c) => (typeof path === 'string' ? c.path === path : path.test(c.path)));
  const port = (r: SwitchConversion, n: number | string, member = 1) =>
    call(r, `/devices/{serial${member}}/switch/ports/${n}`)[0]!.body;
  const ios = (...lines: string[]) =>
    read(
      [
        'version 17.9',
        'hostname SW-PROVA',
        'ip routing',
        'vlan 10',
        ' name UFFICI',
        'vlan 20',
        ' name TELEFONI',
        'vlan 30',
        ' name STAMPANTI',
        ...lines,
        'end',
      ].join('\n'),
    );
  const same = (r: SwitchConversion, s: SwitchSource) => {
    const v = verifySwitch(r, [s]);
    expect(v.recognized).toBe(true);
    expect(v.unknownLines).toEqual([]);
    expect(v.summary.different).toBe(0);
  };

  it('a trunk, a computer with a phone, a port that is off', () => {
    const s = ios(
      'interface GigabitEthernet1/0/1',
      ' description PC-01',
      ' switchport mode access',
      ' switchport access vlan 10',
      ' switchport voice vlan 20',
      ' spanning-tree portfast',
      ' spanning-tree bpduguard enable',
      'interface GigabitEthernet1/0/2',
      ' switchport trunk native vlan 30',
      ' switchport trunk allowed vlan 10,20,30',
      ' switchport mode trunk',
      ' spanning-tree portfast trunk',
      'interface GigabitEthernet1/0/3',
      ' switchport trunk native vlan 999',
      ' switchport trunk allowed vlan 10-20',
      ' switchport mode trunk',
      ' power inline never',
      'interface GigabitEthernet1/0/4',
      ' description VECCHIA',
      ' switchport mode access',
      ' switchport access vlan 30',
      ' shutdown',
    );
    const r = convert([s], 'meraki', [MS250]);
    expect(port(r, 1)).toEqual({
      name: 'PC-01',
      enabled: true,
      type: 'access',
      vlan: 10,
      voiceVlan: 20,
      poeEnabled: true,
      rstpEnabled: true,
      stpGuard: 'bpdu guard',
      accessPolicyType: 'Open',
    });
    expect(port(r, 2)).toMatchObject({
      type: 'trunk',
      vlan: 30,
      allowedVlans: '10,20,30',
      stpPortFastTrunk: true,
    });
    // The native VLAN did not pass: nothing without a tag passes.
    expect(port(r, 3)).toMatchObject({ vlan: null, allowedVlans: '10-20', poeEnabled: false });
    expect(port(r, 4)).toMatchObject({ enabled: false, vlan: 30 });
    expect(codes(r, 'port', 'GigabitEthernet1/0/1')).toEqual(['edge-auto']);
    same(r, s);
  });

  it('802.1X waits for its policy, and port security is a list of addresses', () => {
    const s = ios(
      'interface GigabitEthernet1/0/1',
      ' switchport mode access',
      ' switchport access vlan 10',
      ' authentication port-control auto',
      ' mab',
      ' dot1x pae authenticator',
      'interface GigabitEthernet1/0/2',
      ' switchport mode access',
      ' switchport access vlan 10',
      ' switchport port-security maximum 2',
      ' switchport port-security mac-address sticky',
      ' switchport port-security mac-address sticky 0200.5e00.5301',
      ' switchport port-security',
      'interface GigabitEthernet1/0/3',
      ' switchport mode access',
      ' switchport access vlan 10',
      ' switchport port-security mac-address 0200.5e00.5302',
      ' switchport port-security',
      'interface GigabitEthernet1/0/4',
      ' switchport trunk allowed vlan 10,20',
      ' switchport mode trunk',
      ' switchport port-security maximum 5',
      ' switchport port-security',
    );
    const r = convert([s], 'meraki', [MS250]);
    expect(port(r, 1)).toMatchObject({
      accessPolicyType: 'Custom access policy',
      accessPolicyNumber: '{policyHybrid}',
    });
    expect(r.config).toContain('{policyHybrid}: the number of the access policy');
    expect(port(r, 2)).toMatchObject({
      accessPolicyType: 'Sticky MAC allow list',
      stickyMacAllowList: ['02:00:5e:00:53:01'],
      stickyMacAllowListLimit: 2,
    });
    expect(port(r, 3)).toMatchObject({
      accessPolicyType: 'MAC allow list',
      macAllowList: ['02:00:5e:00:53:02'],
    });
    expect(port(r, 4)).not.toHaveProperty('accessPolicyType');
    expect(codes(r, 'port', 'GigabitEthernet1/0/4')).toContain('security-lost');
    same(r, s);
  });

  it('an access switch has the address where it is managed, and nothing to route', () => {
    const s = sample('cisco-ios/sw-hq-acc2-c9200-iosxe-17.9.txt');
    const r = convert([s], 'meraki', [{ model: 'MS120-24P' }]);
    expect(r.issues).toEqual([]);
    expect(call(r, /routing/)).toEqual([]);
    const last = r.calls!.at(-1)!;
    expect(last).toMatchObject({ path: '/devices/{serial1}/managementInterface', optional: true });
    expect(last.body).toEqual({
      wan1: {
        usingStaticIp: true,
        staticIp: '10.10.99.12',
        staticSubnetMask: '255.255.255.0',
        staticGatewayIp: '10.10.99.250',
        staticDns: ['{dns}'],
        vlan: 99,
      },
    });
    expect(item(r, 'svi', 'Vlan99')).toMatchObject({ target: 'Management', status: 'review' });
  });

  it('a core: the interface of the default gateway first, then the others, relays and routes', () => {
    const s = ios(
      'interface Loopback0',
      ' ip address 10.0.255.1 255.255.255.255',
      'interface GigabitEthernet1/0/1',
      ' no switchport',
      ' ip address 10.0.250.1 255.255.255.252',
      'interface Vlan10',
      ' ip address 10.0.10.1 255.255.255.0',
      ' ip address 10.0.11.1 255.255.255.0 secondary',
      ' ip helper-address 10.0.30.5',
      'interface Vlan20',
      ' ip address 10.0.20.1 255.255.255.0',
      ' shutdown',
      'interface Vlan30',
      ' ip address 10.0.30.1 255.255.255.0',
      'router ospf 1',
      ' network 10.0.0.0 0.0.255.255 area 0.0.0.10',
      'ip route 0.0.0.0 0.0.0.0 10.0.30.254',
      'ip route 0.0.0.0 0.0.0.0 10.0.10.254 200',
      'ip route 10.9.0.0 255.255.0.0 10.0.30.9',
      'ip route 10.8.0.0 255.255.0.0 10.0.250.2',
      'ip route 10.7.0.0 255.255.0.0 Null0',
    );
    const r = convert([s], 'meraki', [MS250]);
    const own = call(r, /routing/).map((c) => [c.path.replace(/^.*routing\//, ''), c.body]);
    expect(own).toEqual([
      [
        'ospf',
        { enabled: true, areas: [{ areaId: '10', areaName: 'Area 10', areaType: 'normal' }] },
      ],
      [
        'interfaces',
        {
          name: 'STAMPANTI',
          subnet: '10.0.30.0/24',
          interfaceIp: '10.0.30.1',
          vlanId: 30,
          defaultGateway: '10.0.30.254',
          ospfSettings: { area: '10', isPassiveEnabled: false },
        },
      ],
      [
        'interfaces',
        {
          name: 'UFFICI',
          subnet: '10.0.10.0/24',
          interfaceIp: '10.0.10.1',
          vlanId: 10,
          ospfSettings: { area: '10', isPassiveEnabled: false },
        },
      ],
      ['interfaces/{vlan10}/dhcp', { dhcpMode: 'dhcpRelay', dhcpRelayServerIps: ['10.0.30.5'] }],
      [
        'staticRoutes',
        {
          name: '10.9.0.0/16',
          subnet: '10.9.0.0/16',
          nextHopIp: '10.0.30.9',
          advertiseViaOspfEnabled: false,
        },
      ],
    ]);
    // A port with an address is closed: on a Meraki it would be born a trunk with every VLAN.
    expect(port(r, 1)).toMatchObject({ enabled: false, type: 'access' });
    expect(codes(r, 'port', 'GigabitEthernet1/0/1')).toContain('routed-port');
    expect(codes(r, 'svi', 'Vlan10')).toEqual(['secondary-lost']);
    expect(codes(r, 'svi', 'Vlan20')).toEqual(['svi-off']);
    expect(codes(r, 'loopback', 'Loopback0')).toEqual(['no-loopback']);
    expect(codes(r, 'route', '10.8.0.0/16')).toEqual(['route-gateway']);
    expect(codes(r, 'route', '10.7.0.0/16')).toEqual(['route-blackhole']);
    expect(
      r.items.filter((i) => i.source === '0.0.0.0/0').map((i) => i.reasons.map((x) => x.code)),
    ).toEqual([[], ['route-distance']]);
    same(r, s);

    // Below the MS250 there is no OSPF; of the smallest models nobody says whether they route.
    const small = convert([s], 'meraki', [{ model: 'MS210-24P' }]);
    expect(codes(small, 'routing', 'OSPF 1')).toEqual(['no-ospf']);
    expect(JSON.stringify(small.calls)).not.toContain('ospf');
    same(small, s);
    const least = convert([s], 'meraki', [{ model: 'MS130-24P' }]);
    expect(least.issues.map((i) => i.code)).toEqual(['layer3-check']);
  });

  it('the access lists of the VLANs, in the only list of the network', () => {
    const s = ios(
      'interface GigabitEthernet1/0/1',
      ' switchport mode access',
      ' switchport access vlan 10',
      ' ip access-group PORTA in',
      'interface Vlan10',
      ' ip address 10.0.10.1 255.255.255.0',
      ' ip access-group UFFICI in',
      ' ip access-group USCITA out',
      'interface Vlan20',
      ' ip address 10.0.20.1 255.255.255.0',
      'ip route 0.0.0.0 0.0.0.0 10.0.20.254',
      'ip access-list extended UFFICI',
      ' remark Posta',
      ' permit tcp any host 10.0.30.5 eq 25 465',
      ' permit tcp any host 10.0.30.6 range 5000 5002',
      ' permit icmp any any',
      ' permit tcp any any established',
      ' deny   udp any any range 1000 9000',
      'ip access-list extended USCITA',
      ' permit ip any any',
      'ip access-list extended PORTA',
      ' permit ip any any',
      'ip access-list extended NESSUNO',
      ' permit ip any any',
    );
    const r = convert([s], 'meraki', [{ model: 'MS390-24UX' }]);
    const [list] = call(r, /accessControlLists/);
    const rules = list!.body['rules'] as Record<string, string>[];
    expect(rules.every((x) => x.vlan === '10')).toBe(true);
    expect(
      rules.map((x) => `${x.policy} ${x.protocol} ${x.srcCidr} ${x.dstCidr} ${x.dstPort}`),
    ).toEqual([
      // The list was on the address: it did not see what stays in the VLAN.
      'allow any 10.0.10.0/24 10.0.10.0/24 any',
      'allow tcp any 10.0.30.5/32 25',
      'allow tcp any 10.0.30.5/32 465',
      'allow tcp any 10.0.30.6/32 5000',
      'allow tcp any 10.0.30.6/32 5001',
      'allow tcp any 10.0.30.6/32 5002',
      'deny any any any any',
    ]);
    expect(rules[1]!.comment).toBe('Posta');
    expect(item(r, 'acl', 'UFFICI')).toMatchObject({ target: 'VLAN 10', status: 'review' });
    expect(item(r, 'acl', 'UFFICI').reasons).toEqual([
      { code: 'acl-network' },
      {
        code: 'acl-entry',
        names: [
          'permit icmp any any',
          'permit tcp any any established',
          'deny   udp any any range 1000 9000',
        ],
      },
    ]);
    expect(r.config).toContain('#    not converted, VLAN 10: permit icmp any any');
    expect(codes(r, 'acl', 'USCITA')).toEqual(['acl-out']);
    expect(codes(r, 'acl', 'PORTA')).toEqual(['acl-port']);
    expect(codes(r, 'port', 'GigabitEthernet1/0/1')).toEqual(['acl-port']);
    expect(codes(r, 'acl', 'NESSUNO')).toEqual(['acl-unbound']);
    // An MS390 does not look at the VLAN of a rule.
    expect(r.issues.map((i) => i.code)).toEqual(['no-module', 'acl-vlan']);
    same(r, s);
  });

  it('a list on the address where the switch is managed is not for the whole VLAN', () => {
    const s = ios(
      'interface Vlan10',
      ' ip address 10.0.10.2 255.255.255.0',
      ' ip access-group GESTIONE in',
      'ip route 0.0.0.0 0.0.0.0 10.0.10.1',
      'interface GigabitEthernet1/0/1',
      ' switchport mode access',
      ' switchport access vlan 10',
      'ip access-list standard GESTIONE',
      ' permit 10.0.99.0 0.0.0.255',
    );
    const r = convert([s], 'meraki', [MS250]);
    expect(call(r, /accessControlLists/)).toEqual([]);
    expect(codes(r, 'acl', 'GESTIONE')).toEqual(['acl-cloud']);
    expect(r.next.cloud).toEqual({
      vlan: 10,
      address: { ip: '10.0.10.2', prefix: 24 },
      gateway: '10.0.10.1',
    });
  });

  it('aggregates only with LACP, of two to eight ports, across the members of a stack', () => {
    const member = (n: string, group: number, mode: string) => [
      `interface GigabitEthernet${n}`,
      ' switchport mode trunk',
      ` channel-group ${group} mode ${mode}`,
    ];
    const s = ios(
      ...[5, 6, 7].flatMap((g) => [`interface Port-channel${g}`, ' switchport mode trunk']),
      ...member('1/0/1', 5, 'on'),
      ...member('2/0/1', 5, 'on'),
      ...member('1/0/2', 6, 'active'),
      ...Array.from({ length: 9 }, (_, n) => member(`1/0/${n + 10}`, 7, 'active')).flat(),
    );
    const r = convert([s], 'meraki', [MS250, MS250]);
    const [one, two] = call(r, /linkAggregations/).map(
      (c) => c.body['switchPorts'] as { serial: string; portId: string }[],
    );
    expect(one).toEqual([
      { serial: '{serial1}', portId: '1' },
      { serial: '{serial2}', portId: '1' },
    ]);
    expect(two).toHaveLength(8);
    expect(codes(r, 'lag', 'Port-channel5')).toEqual(['lag-lacp']);
    expect(item(r, 'lag', 'Port-channel6')).toMatchObject({ status: 'unsupported' });
    expect(codes(r, 'lag', 'Port-channel6')).toEqual(['lag-single']);
    expect(item(r, 'lag', 'Port-channel7').reasons).toEqual([
      { code: 'lag-limit', names: ['Port 1/18'] },
    ]);
    expect(place(r, 'sw-prova', 'GigabitEthernet2/0/1')).toEqual({ port: 'Port 2/1' });
    expect(call(r, '/networks/{network}/switch/stacks')[0]!.gives).toEqual({
      name: 'stack',
      field: 'id',
    });
    same(r, s);
  });

  it('knows which models stack, and the ports of the modules of an MS390', () => {
    const s = sample('cisco-ios/sw-hq-acc2-c9200-iosxe-17.9.txt');
    const issues = (...models: string[]) =>
      convert(
        [s],
        'meraki',
        models.map((model) => ({ model })),
      ).issues.map((i) => i.code);
    expect(issues('MS210-24P', 'MS225-24P')).toEqual([]);
    expect(issues('MS250-24P', 'MS350-24P')).toEqual(['stack-mixed']);
    expect(issues('MS120-24P', 'MS120-24P')).toEqual(['no-stack']);
    expect(issues('MS425-16', 'MS425-16')).toEqual(['stack-links']);
    expect(issues(...Array<string>(9).fill('MS250-24P'))).toEqual(['stack-size']);
    const r = convert([s], 'meraki', [{ model: 'MS390-24UX', module: 'MA-MOD-8X10G' }]);
    expect(place(r, 'sw-hq-acc2', 'GigabitEthernet1/1/1')).toEqual({
      port: 'Port 1_MA-MOD-8X10G_1',
    });
    expect(call(r, /linkAggregations/)[0]!.body['switchPorts']).toEqual([
      { serial: '{serial1}', portId: '1_MA-MOD-8X10G_1' },
      { serial: '{serial1}', portId: '1_MA-MOD-8X10G_2' },
    ]);
    same(r, s);
    const models = switchTargets('meraki').map((m) => m.key);
    expect(models).toContain('MS150-48FP-4X');
    expect(models.some((m) => /^MS220|^MR|^MX/.test(m))).toBe(false);
    expect(merakiScript(convert([s], 'ios-xe', [C9300]))).toBe('');
  });
});

describe('a FortiSwitch on its own', () => {
  const ios = (text: string) => read(`version 17.9\nhostname SW-A\n${text}end\n`);
  /** The lines of an entry of a table, without the indentation. */
  const edit = (config: string, table: string, name: string) => {
    const lines = config.split('\n');
    const top = lines.indexOf(`config ${table}`);
    expect(top, table).toBeGreaterThanOrEqual(0);
    const from = lines.indexOf(`    edit ${name}`, top);
    expect(from, name).toBeGreaterThan(top);
    return lines.slice(from + 1, lines.indexOf('    next', from)).map((l) => l.trim());
  };
  const clean = (r: SwitchConversion, s: SwitchSource) => {
    const v = verifySwitch(r, [s]);
    expect(v.unknownLines).toEqual([]);
    expect(v.ports.filter((p) => p.outcome === 'different')).toEqual([]);
    expect(v.checks.filter((c) => !c.same)).toEqual([]);
  };

  it('its first line is that of a backup, for every model of the library', () => {
    const models = switchTargetTypes('fortiswitchos').map((x) => x.key);
    expect(models).toContain('FS-124F-FPOE');
    expect(models).toContain('FS-T1024E');
    const s = ios('interface GigabitEthernet1/0/1\n switchport access vlan 10\n');
    for (const model of models) {
      const text = convert([s], 'fortiswitchos', [{ model }]).config;
      const d = analyzeText(text).detection;
      expect([d.vendor?.value, d.os?.value], model).toEqual(['fortinet', 'fortiswitchos']);
      // A backup does not say which way the air goes, or that the ports are of fibre.
      expect(d.model?.value, model).toBe(
        model.replace('FS-', 'FortiSwitch ').replace(/-(?:FIBER|B2F)$/, ''),
      );
    }
  });

  it('a computer with a phone, a trunk, a port without VLANs and one that is off', () => {
    const s = ios(
      'interface GigabitEthernet1/0/1\n switchport mode access\n switchport access vlan 10\n' +
        ' switchport voice vlan 20\n spanning-tree portfast\n spanning-tree bpduguard enable\n' +
        'interface GigabitEthernet1/0/2\n description "Verso l\'altro"\n switchport mode trunk\n' +
        ' switchport trunk native vlan 999\n switchport trunk allowed vlan 10-12\n mtu 9000\n' +
        'interface GigabitEthernet1/0/3\n switchport mode trunk\n shutdown\n speed 100\n duplex half\n' +
        'interface GigabitEthernet1/0/4\n switchport mode access\n switchport access vlan 30\n power inline never\n',
    );
    const r = convert([s], 'fortiswitchos', [FS448]);
    expect(edit(r.config, 'switch interface', '"port1"')).toEqual([
      'set native-vlan 10',
      'set allowed-vlans 10,20',
      'set edge-port enabled',
      'set stp-bpdu-guard enabled',
    ]);
    expect(edit(r.config, 'switch physical-port', '"port1"')).toEqual([
      'set lldp-profile "voice-20"',
    ]);
    expect(edit(r.config, 'switch lldp profile', '"voice-20"')).toContain(
      'set med-tlvs inventory-management network-policy',
    );
    // A native VLAN that does not pass: nothing without a tag goes in.
    expect(edit(r.config, 'switch interface', '"port2"')).toEqual([
      'set discard-mode all-untagged',
      'set allowed-vlans 10-12',
    ]);
    expect(edit(r.config, 'switch physical-port', '"port2"')).toEqual([
      'set description "\\"Verso l\'altro\\""',
      'set max-frame-size 9018',
    ]);
    expect(edit(r.config, 'switch interface', '"port3"')).toEqual([
      'set native-vlan 1',
      'set allowed-vlans 1-4094',
    ]);
    expect(edit(r.config, 'switch physical-port', '"port3"')).toEqual([
      'set status down',
      'set speed 100half',
    ]);
    expect(edit(r.config, 'switch physical-port', '"port4"')).toEqual(['set poe-status disable']);
    clean(r, s);
  });

  it('802.1X by address, and port security as a limit', () => {
    const s = ios(
      'interface GigabitEthernet1/0/1\n switchport mode access\n switchport access vlan 10\n' +
        ' authentication port-control auto\n mab\n dot1x pae authenticator\n' +
        'interface GigabitEthernet1/0/2\n switchport mode access\n switchport access vlan 10\n' +
        ' mab\n' +
        'interface GigabitEthernet1/0/3\n switchport mode access\n switchport access vlan 10\n' +
        ' switchport port-security maximum 2\n switchport port-security mac-address sticky\n' +
        ' switchport port-security mac-address sticky 0000.5e00.5301\n switchport port-security\n',
    );
    const r = convert([s], 'fortiswitchos', [FS448]);
    const first = edit(r.config, 'switch interface', '"port1"');
    expect(first).toContain('set port-security-mode 802.1X-mac-based');
    expect(first).toContain('set mac-auth-bypass enable');
    expect(first).not.toContain('set auth-order MAB');
    expect(edit(r.config, 'switch interface', '"port2"')).toContain('set auth-order MAB');
    expect(edit(r.config, 'user radius', '"RADIUS"')).toEqual([
      'set server "CHANGE-ME"',
      'set secret CHANGE-ME',
    ]);
    expect(edit(r.config, 'switch interface', '"port3"')).toEqual([
      'set native-vlan 10',
      'set learning-limit 2',
      'set sticky-mac enable',
    ]);
    expect(edit(r.config, 'switch static-mac', '1')).toEqual([
      'set interface "port3"',
      'set mac 00:00:5e:00:53:01',
      'set type sticky',
      'set vlan-id 10',
    ]);
    expect(codes(r, 'port', 'GigabitEthernet1/0/3')).toEqual(['mac-limit']);
    clean(r, s);
  });

  const core =
    'vrf definition BACKUP\n address-family ipv4\n' +
    'interface GigabitEthernet1/0/1\n no switchport\n ip address 192.0.2.1 255.255.255.252\n' +
    'interface Vlan10\n ip address 198.51.100.2 255.255.255.0\n ip helper-address 203.0.113.5\n' +
    ' standby 10 ip 198.51.100.1\n standby 10 ip 198.51.100.9 secondary\n' +
    ' standby 10 priority 120\n standby 10 preempt\n' +
    'interface Vlan20\n vrf forwarding BACKUP\n ip address 203.0.113.1 255.255.255.0\n' +
    'router ospf 1\n network 198.51.100.0 0.0.0.255 area 0\n' +
    'ip route 0.0.0.0 0.0.0.0 198.51.100.254\n' +
    'ip route 0.0.0.0 0.0.0.0 198.51.100.253 250\n' +
    'ip route vrf BACKUP 0.0.0.0 0.0.0.0 203.0.113.254\n';

  it('a core: relays, VRRP, a VRF, and two gateways with their distances', () => {
    const s = ios(core);
    const r = convert([s], 'fortiswitchos', [FS548]);
    expect(edit(r.config, 'system interface', '"vlan10"')).toEqual([
      'set ip 198.51.100.2 255.255.255.0',
      'set allowaccess ping https ssh',
      'set interface "internal"',
      'set vlanid 10',
      'set dhcp-relay-service enable',
      'set dhcp-relay-ip "203.0.113.5"',
      'config vrrp',
      'edit 10',
      'set vrip 198.51.100.1',
      'set priority 120',
      'set preempt enable',
      'next',
      'end',
    ]);
    expect(edit(r.config, 'system interface', '"vlan20"').slice(0, 3)).toEqual([
      'set vrf "BACKUP"',
      'set ip 203.0.113.1 255.255.255.0',
      'set allowaccess ping',
    ]);
    // Without a word a route has a distance of 10 here: next to another one it is written.
    expect(edit(r.config, 'router static', '1')).toEqual([
      'set device "vlan10"',
      'set gateway 198.51.100.254',
      'set distance 1',
    ]);
    expect(edit(r.config, 'router static', '3')).toEqual([
      'set vrf "BACKUP"',
      'set device "vlan20"',
      'set gateway 203.0.113.254',
    ]);
    expect(codes(r, 'svi', 'Vlan10')).toEqual(
      expect.arrayContaining(['gateway-group', 'management-access']),
    );
    expect(codes(r, 'port', 'GigabitEthernet1/0/1')).toContain('routed-port');
    expect(edit(r.config, 'switch physical-port', '"port1"')).toContain('set status down');
    expect(codes(r, 'routing', 'OSPF 1')).toEqual(['ospf-license']);
    expect(r.issues).toEqual([{ code: 'advanced-license', names: ['VRRP', 'VRF'] }]);
    clean(r, s);
  });

  it('an entry-level model has no VRRP and no VRF, and routes slowly', () => {
    const s = ios(
      `${core}interface Vlan30\n ip address 192.0.2.129 255.255.255.128\n` +
        'interface GigabitEthernet1/0/2\n switchport mode access\n mtu 9000\n',
    );
    const r = convert([s], 'fortiswitchos', [FS124]);
    expect(r.issues).toEqual([{ code: 'software-routing', names: ['FS-124F-FPOE'] }]);
    expect(codes(r, 'svi', 'Vlan10')).toContain('no-vrrp');
    expect(item(r, 'svi', 'Vlan20')).toMatchObject({
      status: 'unsupported',
      reasons: [{ code: 'no-vrf', names: ['BACKUP'] }],
    });
    expect(r.config).not.toMatch(/config vrrp|vrf/);
    expect(r.items.filter((i) => i.kind === 'route').map((i) => i.status)).toContain('unsupported');
    expect(r.config).toContain('config switch global\n    set max-frame-size 9018\nend');
    expect(codes(r, 'port', 'GigabitEthernet1/0/2')).toContain('mtu-switch');
    clean(r, s);
  });

  it('a trunk that is off turns off its ports', () => {
    const s = ios(
      'interface Port-channel1\n switchport mode trunk\n shutdown\n' +
        'interface GigabitEthernet1/0/1\n switchport mode trunk\n channel-group 1 mode active\n' +
        'interface GigabitEthernet1/0/2\n switchport mode trunk\n channel-group 1 mode active\n',
    );
    const r = convert([s], 'fortiswitchos', [FS448]);
    expect(edit(r.config, 'switch trunk', '"LAG1"')).toEqual([
      'set mode lacp-active',
      'set members "port1" "port2"',
    ]);
    expect(edit(r.config, 'switch physical-port', '"port1"')).toEqual(['set status down']);
    expect(codes(r, 'lag', 'Port-channel1')).toEqual(['lag-off']);
    // The VLANs are of the trunk, not of its ports.
    expect(edit(r.config, 'switch interface', '"LAG1"')).toContain('set allowed-vlans 1-4094');
    expect(r.config.slice(r.config.indexOf('config switch interface'))).not.toContain('"port1"');
    clean(r, s);
  });

  it('is never in a stack', () => {
    const s = ios('interface GigabitEthernet1/0/1\n switchport access vlan 10\n');
    const r = convert([s], 'fortiswitchos', [FS448, FS448]);
    expect(r.issues.map((x) => x.code)).toContain('no-stack');
  });
});

describe('a FortiSwitch managed by a FortiGate', () => {
  const ios = (text: string) => read(`version 17.9\nhostname SW-A\n${text}end\n`);
  const campus = () => sample('fortigate/fgt-campus-200f-fortios-7.6.conf');
  const SERIAL = 'S448EFTF00000001';
  /** The lines of an entry of a table, up to its end. */
  const edit = (config: string, table: string, name: string) => {
    const lines = config.split('\n');
    const top = lines.findIndex((l) => l.trim() === `config ${table}`);
    expect(top, table).toBeGreaterThanOrEqual(0);
    const at = `${' '.repeat(lines[top]!.search(/\S/) + 4)}`;
    const from = lines.indexOf(`${at}edit ${name}`, top);
    expect(from, name).toBeGreaterThan(top);
    return lines.slice(from + 1, lines.indexOf(`${at}next`, from)).map((l) => l.trim());
  };
  const issues = (r: SwitchConversion) => r.issues.map((i) => i.code);
  const clean = (r: SwitchConversion, sources: SwitchSource[]) => {
    const v = verifySwitch(r, sources);
    expect(v.recognized).toBe(true);
    expect(v.unknownLines).toEqual([]);
    expect(v.ports.filter((p) => p.outcome === 'different')).toEqual([]);
    expect(v.checks.filter((c) => !c.same)).toEqual([]);
    return v;
  };

  const access =
    'vlan 10\n name UFFICI\nvlan 20\n name VOCE\nvlan 30\n name Magazzino e spedizioni\n' +
    'interface GigabitEthernet1/0/1\n switchport mode access\n switchport access vlan 10\n' +
    ' switchport voice vlan 20\n spanning-tree portfast\n spanning-tree bpduguard enable\n' +
    'interface GigabitEthernet1/0/2\n description Verso il CED\n switchport mode trunk\n' +
    ' switchport trunk native vlan 999\n switchport trunk allowed vlan 10,30,77\n mtu 9000\n' +
    'interface GigabitEthernet1/0/3\n switchport mode access\n switchport access vlan 30\n' +
    ' power inline never\n shutdown\n' +
    'interface Vlan10\n ip address 198.51.100.2 255.255.255.0\n' +
    'ip route 0.0.0.0 0.0.0.0 198.51.100.254\n';

  it('ports and VLANs, without the address the old switch was managed from', () => {
    const s = ios(access);
    const r = convert([s], 'fortilink', [FS448], { serial: SERIAL });
    expect(edit(r.config, 'system interface', '"UFFICI"')).toEqual([
      'set vdom "root"',
      'set role lan',
      'set interface "fortilink"',
      'set vlanid 10',
    ]);
    // A name has 15 characters: the whole one is the alias.
    expect(edit(r.config, 'system interface', '"Magazzino-e-spe"')).toContain(
      'set alias "Magazzino-e-spedizioni"',
    );
    const own = edit(r.config, 'switch-controller managed-switch', '"SW-A"');
    expect(own).toContain(`set sn "${SERIAL}"`);
    expect(own).toContain('set fsw-wan1-peer "fortilink"');
    expect(edit(r.config, 'ports', '"port1"')).toEqual([
      'set vlan "UFFICI"',
      'set allowed-vlans "VOCE"',
      'set edge-port enable',
      'set stp-bpdu-guard enabled',
      'set lldp-profile "ncv-voice-20"',
    ]);
    expect(edit(r.config, 'med-network-policy', '"voice"')).toContain('set vlan-intf "VOCE"');
    // The native VLAN does not pass, and 77 is on no list of the switch.
    expect(edit(r.config, 'ports', '"port2"')).toEqual([
      'set description "Verso il CED"',
      'set discard-mode all-untagged',
      'set allowed-vlans "UFFICI" "Magazzino-e-spe"',
      'set edge-port disable',
    ]);
    expect(item(r, 'port', 'GigabitEthernet1/0/2').reasons).toEqual(
      expect.arrayContaining([
        { code: 'vlan-unlisted', names: ['77'] },
        { code: 'mtu-managed', names: ['9000'] },
      ]),
    );
    expect(edit(r.config, 'ports', '"port3"').slice(0, 2)).toEqual([
      'set status down',
      'set poe-status disable',
    ]);
    // One address only: it is to manage the switch, and the FortiGate does it now.
    expect(codes(r, 'svi', 'Vlan10')).toEqual(['managed-address']);
    expect(codes(r, 'route', '0.0.0.0/0')).toEqual(['managed-address']);
    expect(r.config).not.toMatch(/set ip |config firewall|config router/);
    expect(issues(r)).toEqual(['no-fortigate']);
    clean(r, [s]);
  });

  const core =
    'vlan 10\n name UFFICI\nvlan 20\n name SERVER\nvlan 30\n name OSPITI\n' +
    'interface GigabitEthernet1/0/1\n switchport mode access\n switchport access vlan 10\n' +
    ' ip access-group PORTA in\n' +
    'interface Vlan10\n ip address 198.51.100.2 255.255.255.128\n ip helper-address 203.0.113.5\n' +
    ' standby 10 ip 198.51.100.1\n ip access-group UFFICI-IN in\n' +
    'interface Vlan20\n ip address 203.0.113.1 255.255.255.128\n' +
    'interface Vlan30\n ip address 192.0.2.129 255.255.255.128\n shutdown\n' +
    'router ospf 1\n network 198.51.100.0 0.0.0.255 area 0\n' +
    'ip access-list extended UFFICI-IN\n permit tcp any any established\n' +
    ' permit udp any any eq bootps\n permit tcp any host 203.0.113.5 eq 443\n' +
    ' deny ip any 203.0.113.0 0.0.0.127\n permit tcp any any eq 25 fragments\n permit ip any any\n' +
    'ip access-list extended PORTA\n permit ip any any\n' +
    'ip route 0.0.0.0 0.0.0.0 198.51.100.126\n' +
    'ip route 192.0.2.0 255.255.255.128 203.0.113.9 200\n' +
    'ip route 192.0.2.64 255.255.255.192 10.0.0.1\n' +
    'ip route 192.0.2.0 255.255.255.128 203.0.113.8\n';

  it('leaves the gateways where they are unless the user says otherwise', () => {
    const s = ios(core);
    const r = convert([s], 'fortilink', [FS448], { serial: SERIAL });
    for (const name of ['Vlan10', 'Vlan20', 'Vlan30'])
      expect(codes(r, 'svi', name)).toEqual(['gateway-stays']);
    expect(codes(r, 'route', '0.0.0.0/0')).toEqual(['gateway-stays']);
    expect(codes(r, 'routing', 'OSPF 1')).toEqual(['gateway-stays']);
    expect(codes(r, 'acl', 'UFFICI-IN')).toEqual(['gateway-stays']);
    // The one of a port has no place on a managed switch, wherever the gateways are.
    expect(codes(r, 'acl', 'PORTA')).toEqual(['acl-ports']);
    expect(r.issues).toContainEqual({ code: 'gateways-left', names: ['10', '20'] });
    expect(r.config).not.toMatch(/set ip |config firewall|config router/);
    clean(r, [s]);
  });

  it('moves the gateways with the relay and the routes, and proposes policies that are off', () => {
    const s = ios(core);
    const r = convert([s], 'fortilink', [FS448], { serial: SERIAL, gateways: true });
    expect(edit(r.config, 'system interface', '"UFFICI"')).toEqual([
      'set vdom "root"',
      // The address the clients have as their gateway.
      'set ip 198.51.100.1 255.255.255.128',
      'set allowaccess ping',
      'set role lan',
      'set dhcp-relay-service enable',
      'set dhcp-relay-ip "203.0.113.5"',
      'set interface "fortilink"',
      'set vlanid 10',
    ]);
    expect(codes(r, 'svi', 'Vlan10')).toEqual(
      expect.arrayContaining(['gateway-single', 'gateway-moved']),
    );
    expect(codes(r, 'svi', 'Vlan30')).toEqual(['svi-off']);
    expect(codes(r, 'routing', 'OSPF 1')).toEqual(['fortigate-routing']);
    expect(codes(r, 'route', '0.0.0.0/0')).toEqual(['route-default']);
    expect(codes(r, 'route', '192.0.2.64/26')).toEqual(['route-gateway']);
    expect(edit(r.config, 'router static', '0')).toEqual([
      'set dst 192.0.2.0 255.255.255.128',
      'set gateway 203.0.113.9',
      'set distance 200',
      'set device "SERVER"',
    ]);
    // Without a word a route has a distance of 10 there: next to a backup one it is written.
    expect(r.next.routes.map((x) => [x.gateway, x.distance])).toEqual([
      ['203.0.113.9', 200],
      ['203.0.113.8', 1],
    ]);
    const { policies } = r.next.fortilink!;
    expect(policies.map((p) => [p.action, p.srcintf, p.dstintf, p.service])).toEqual([
      ['accept', ['UFFICI'], ['SERVER'], ['HTTPS']],
      ['deny', ['UFFICI'], ['SERVER'], ['ALL']],
      ['accept', ['UFFICI'], ['any'], ['ALL']],
    ]);
    // Nothing opens by itself.
    expect(policies.every((p) => p.disabled)).toBe(true);
    const text = r.config.slice(r.config.indexOf('config firewall policy'));
    expect(text.match(/edit 0/g)).toHaveLength(5);
    expect(text.match(/set status disable/g)).toHaveLength(3);
    expect(item(r, 'acl', 'UFFICI-IN').reasons).toEqual([
      { code: 'acl-policies', names: ['3'] },
      { code: 'acl-stateful', names: ['1'] },
      { code: 'acl-local', names: ['1'] },
      { code: 'acl-entry', names: ['permit tcp any any eq 25 fragments'] },
    ]);
    expect(r.config).toContain('# Not converted, VLAN 10: permit tcp any any eq 25 fragments');
    expect(r.issues).toEqual([
      { code: 'no-fortigate', names: [] },
      { code: 'policies-off', names: ['3'] },
      { code: 'open-vlans', names: ['SERVER'] },
    ]);
    const v = clean(r, [s]);
    expect(v.checks.filter((c) => c.kind === 'policy')).toHaveLength(3);
    // A policy that is on is seen.
    const on = verifySwitch({ ...r, config: r.config.replace('set status disable', '') }, [s]);
    expect(on.checks.filter((c) => !c.same).map((c) => c.kind)).toEqual(['policy']);
  });

  it('takes the names, the VLANs and the networks of the FortiGate of the client', () => {
    const fortigate = campus();
    const s = ios(
      'vlan 10\n name UFFICI\nvlan 30\n name PRODUZIONE\n' +
        'interface GigabitEthernet1/0/1\n switchport mode access\n switchport access vlan 10\n' +
        'interface GigabitEthernet1/0/2\n switchport mode access\n switchport access vlan 30\n' +
        'interface GigabitEthernet1/0/3\n switchport mode trunk\n' +
        'interface Vlan10\n ip address 10.30.10.9 255.255.255.0\n' +
        'interface Vlan30\n ip address 198.51.100.1 255.255.255.0\n' +
        'interface Vlan99\n ip address 10.30.99.1 255.255.255.0\n',
    );
    const r = convert([s], 'fortilink', [FS448], {
      serial: SERIAL,
      gateways: true,
      fortigate,
      uplinks: [portId(s.key, 'GigabitEthernet1/0/3')],
    });
    expect(item(r, 'vlan', '10')).toMatchObject({
      target: 'VL10-DATA',
      reasons: [{ code: 'vlan-existing', names: ['VL10-DATA'] }],
    });
    expect(r.config).not.toContain('edit "VL10-DATA"');
    expect(edit(r.config, 'ports', '"port1"')[0]).toBe('set vlan "VL10-DATA"');
    expect(item(r, 'svi', 'Vlan10').reasons).toEqual([
      { code: 'gateway-taken', names: ['VL10-DATA', '10.30.10.1/24'] },
    ]);
    expect(codes(r, 'svi', 'Vlan99')).toEqual(['gateway-existing']);
    expect(codes(r, 'svi', 'Vlan30')).toEqual(['gateway-moved']);
    // The cable to the FortiGate: FortiLink makes its own trunk.
    expect(item(r, 'port', 'GigabitEthernet1/0/3')).toMatchObject({
      target: 'port3',
      reasons: [{ code: 'fortilink-cable' }],
    });
    expect(r.config).not.toContain('edit "port3"');
    expect(issues(r)).toEqual(['open-vlans']);
    clean(r, [s]);
  });

  it('a network the FortiGate has elsewhere, and the routes it had to the old switch', () => {
    const fortigate = read(
      '#config-version=FGT60F-7.4.3-FW-build2573-240201:opmode=0:vdom=0:user=admin\n' +
        'config system global\n    set hostname "FGT-A"\nend\n' +
        'config system interface\n' +
        '    edit "fortilink"\n        set vdom "root"\n        set fortilink enable\n        set type aggregate\n    next\n' +
        '    edit "transito"\n        set vdom "root"\n        set ip 198.51.100.126 255.255.255.128\n        set interface "internal"\n        set vlanid 10\n    next\n' +
        'end\nconfig router static\n    edit 1\n        set dst 203.0.113.0 255.255.255.128\n        set gateway 198.51.100.1\n        set device "transito"\n    next\nend\n',
    );
    const s = ios(core);
    const r = convert([s], 'fortilink', [FS448], { serial: SERIAL, gateways: true, fortigate });
    // The commands are for the release of the FortiGate.
    expect(r.target.version).toBe('7.4');
    expect(item(r, 'svi', 'Vlan10').reasons.at(-1)).toEqual({
      code: 'subnet-fortigate',
      names: ['198.51.100.1/25', 'transito'],
    });
    expect(codes(r, 'route', '0.0.0.0/0')).toEqual(['route-default']);
    expect(r.issues).toContainEqual({ code: 'vlan-elsewhere', names: ['transito (internal)'] });
    expect(r.issues).toContainEqual({ code: 'fortigate-routes', names: ['203.0.113.0/25'] });
    // The list of a VLAN that stays out has no policies.
    expect(codes(r, 'acl', 'UFFICI-IN')).toEqual(['acl-gateway']);
    clean(r, [s]);
  });

  it('says what is missing of the switch and of the FortiGate', () => {
    const s = ios('interface GigabitEthernet1/0/1\n switchport access vlan 10\n');
    const run = (more: Parameters<typeof convert>[3]) => {
      const r = convert([s], 'fortilink', [FS448], more);
      clean(r, [s]);
      return r;
    };
    const none = run({});
    expect(issues(none)).toEqual(['no-fortigate', 'no-serial']);
    expect(none.config).toContain(`set sn "${SERIAL_PLACEHOLDER}"`);
    expect(none.config).toContain(`#   ${SERIAL_PLACEHOLDER}: the serial number of the switch`);
    const old = sample('fortigate/fgt-br1-60f-fortios-7.0.conf');
    expect(issues(run({ fortigate: old, serial: SERIAL }))).toEqual([
      'fortigate-old',
      'no-fortilink',
    ]);
    expect(issues(run({ fortigate: campus(), serial: 'S448' }))).toEqual(['serial-format']);
    // Of an FS-124F: not the model that was chosen.
    expect(issues(run({ fortigate: campus(), serial: 'S124FFTF00000001' }))).toEqual([
      'serial-model',
    ]);
    const there = campus().model.managedSwitches![0]!;
    const twice = run({ fortigate: campus(), serial: there.serial, hostname: there.name });
    expect(issues(twice)).toEqual(expect.arrayContaining(['name-used', 'serial-used']));
    const long = run({ hostname: 'SW-PIANO TERRA-CORRIDOIO', serial: SERIAL });
    expect(long.target.hostname).toBe('SW-PIANO-TERRA-C');
    expect(issues(long)).toEqual(['name-cut', 'no-fortigate']);
    // Chosen, and not among the devices of the client any more.
    const gone = convertSwitch({
      sources: [s],
      plan: {
        ...plan('fortilink', [FS448]),
        target: { os: 'fortilink', members: [FS448], fortigate: 'fgt-x', serial: SERIAL },
      },
    });
    expect(gone.issues).toEqual([{ code: 'fortigate-missing', names: ['fgt-x'] }]);
  });

  it('802.1X with a group to choose, and the addresses of port security', () => {
    const s = ios(
      'interface GigabitEthernet1/0/1\n switchport mode access\n switchport access vlan 10\n' +
        ' authentication port-control auto\n mab\n dot1x pae authenticator\n' +
        'interface GigabitEthernet1/0/2\n switchport mode access\n switchport access vlan 10\n' +
        ' switchport port-security maximum 2\n switchport port-security mac-address sticky\n' +
        ' switchport port-security mac-address sticky 0000.5e00.5301\n switchport port-security\n',
    );
    const r = convert([s], 'fortilink', [FS448], { serial: SERIAL });
    expect(edit(r.config, 'ports', '"port1"')).toContain(
      'set port-security-policy "ncv-dot1x-mab"',
    );
    expect(edit(r.config, 'switch-controller security-policy 802-1X', '"ncv-dot1x-mab"')).toContain(
      'set user-group "CHANGE-ME"',
    );
    expect(codes(r, 'other', '802.1X')).toEqual(['dot1x-group']);
    expect(edit(r.config, 'ports', '"port2"')).toEqual(
      expect.arrayContaining(['set learning-limit 2', 'set sticky-mac enable']),
    );
    expect(edit(r.config, 'static-mac', '1')).toEqual([
      'set type sticky',
      'set vlan "VLAN10"',
      'set mac 00:00:5e:00:53:01',
      'set interface "port2"',
    ]);
    clean(r, [s]);
  });

  it('keeps the choices, with the serial number as on the label', () => {
    const file = withSwitchPlan(EMPTY_MIGRATIONS, 'sw-a', {
      ...plan('fortilink', [FS448]),
      target: {
        os: 'fortilink',
        members: [FS448],
        fortigate: 'fgt-campus',
        serial: ' s448eftf-00000001',
        gateways: true,
      },
    });
    expect(switchPlanOf(file, 'sw-a').target).toMatchObject({
      fortigate: 'fgt-campus',
      serial: SERIAL,
      gateways: true,
    });
  });
});

describe('the choices of the conversions of the switches', () => {
  const example = JSON.parse(
    readFileSync(join(SAMPLES_DIR, 'migrazione-esempio.json'), 'utf8'),
  ) as MigrationFile;
  const client = sampleClient();
  const { links } = correlate(client);
  const run = (key: string) => {
    const own = switchPlanOf(example, key);
    const sources = [key, ...(own.with ?? [])].map((k) => ({
      key: k,
      model: client.find((i) => i.model.hostname?.toLowerCase() === k)!.model,
    }));
    const internal = internalPorts(links, sources);
    const result = convertSwitch({ sources, plan: own, internal });
    return { result, internal, summary: verifySwitch(result, sources).summary };
  };

  it('puts the two switches of a branch of the example client on one stack', () => {
    const { result, internal, summary: s } = run('sw-br7-acc');
    // The cable between the two is not needed any more.
    expect(internal).toEqual([
      'sw-br7-acc|GigabitEthernet1/0/46',
      'sw-br7-dmz|GigabitEthernet1/0/24',
    ]);
    expect(codes(result, 'port', 'GigabitEthernet1/0/24', 'sw-br7-dmz')).toEqual(['internal']);
    expect(item(result, 'port', 'GigabitEthernet1/0/44', 'sw-br7-acc').target).toBe('2/1/47');
    expect(result.target.hostname).toBe('SW-BR7-CORE');
    expect(s).toMatchObject({ ports: 78, different: 0 });
  });

  it('puts the vPC pair of the example client on one stack', () => {
    const { result, summary: s } = run('sw-dc-nx1');
    expect(result.issues).toEqual([]);
    expect(item(result, 'port', 'Ethernet1/53', 'sw-dc-nx1').reasons).toEqual([
      { code: 'internal' },
    ]);
    expect(s).toMatchObject({ ports: 100, different: 0 });
  });

  it('writes only what was chosen, next to the firewalls', () => {
    expect(switchPlanOf(EMPTY_MIGRATIONS, 'sw-a')).toEqual(emptySwitchPlan());
    const file = withSwitchPlan(example, 'sw-a', {
      target: { os: 'aos-cx', members: [{ model: 'JL661A' }], hostname: '  ' },
      with: ['sw-b', 'sw-b'],
      ports: { 'sw-a': { '1': { port: '1/1/5' }, '2': { skip: true }, '3': {} }, 'sw-b': {} },
    });
    expect(file.migrations).toEqual(example.migrations);
    expect(file.switches!['sw-a']).toEqual({
      target: { os: 'aos-cx', members: [{ model: 'JL661A' }] },
      with: ['sw-b'],
      ports: { 'sw-a': { '1': { port: '1/1/5' }, '2': { skip: true } } },
    });
    const { updatedAt: _updatedAt, ...rest } = example;
    expect(migrationFile(example)).toEqual(rest);
    const tab = withSwitchPlan(EMPTY_MIGRATIONS, 'sw-br7-acc', emptySwitchPlan('aos-cx'));
    expect(isEmptyMigrations(tab)).toBe(false);
    const merged = mergeMigrations(example, tab);
    expect(merged.switches!['sw-br7-acc']!.target.members).toEqual([]);
    expect(merged.switches!['sw-dc-nx1']).toEqual(example.switches!['sw-dc-nx1']);
    expect(merged.migrations).toEqual(example.migrations);
  });

  it('a release that is not written any more gives way to the default', () => {
    const file: MigrationFile = {
      ...EMPTY_MIGRATIONS,
      switches: { a: { target: { os: 'ios-xe', version: '16.12', members: [] }, ports: {} } },
    };
    expect(switchPlanOf(file, 'a').target.version).toBeUndefined();
  });
});
