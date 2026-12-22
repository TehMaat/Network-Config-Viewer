import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeLines,
  buildModel,
  buildPlaceholderModel,
  correlate,
  detect,
  modelHints,
  readShowFile,
  splitLines,
  type DeviceModel,
} from '../src';

// HPE Aruba switches recognised without a reader (#64), and session logs with the configuration
// and other commands (#66).

const SAMPLES = join(__dirname, '../../../samples');
const CX_SESSION = readFileSync(join(SAMPLES, 'show/sw-dc-cx_sessione.txt'), 'utf8');
const C9200 = readFileSync(join(SAMPLES, 'cisco-ios/sw-hq-acc2-c9200-iosxe-17.9.txt'), 'utf8');

const detectText = (text: string) => detect(splitLines(text));

function analyse(text: string) {
  const lines = splitLines(text);
  const analysis = analyzeLines(lines);
  const hints = modelHints(analysis.detection);
  return {
    lines,
    analysis,
    hints,
    model: buildModel(lines, analysis.tree, hints),
    placeholder: buildPlaceholderModel(lines, hints),
  };
}

const AOS_CX = `Current configuration:
!
!Version ArubaOS-CX FL.10.10.1010
!export-password: default
hostname SW-BR1-CORE
snmp-server system-location Filiale 1 - CED
!
vlan 1,10
interface 1/1/1
    no shutdown
    vlan access 10
interface vlan 10
    ip address 192.0.2.2/24
`;

const ARUBAOS_SWITCH = `; JL256A Configuration Editor; Created on release #WC.16.10.0009
; Ver #14:41.44.00.04.19.02.13.98.82.34.61.18.28.f3.84.9c.63.ff.37.27:05
hostname "SW BR1 ACC"
snmp-server location "Filiale 1 - piano terra"
stacking
   member 1 type "JL256A" mac-address 00005e-005301
   member 2 type "JL256A" mac-address 00005e-005302
   exit
vlan 1
   name "DEFAULT_VLAN"
   untagged 1/1-1/48
   ip address 192.0.2.3 255.255.255.0
   exit
`;

const COMWARE = `#
 version 7.1.070, Release 3208P02
#
 sysname SW-BR1-DIST
#
 irf mac-address persistent timer
 irf member 1 priority 32
 irf member 2 priority 1
#
 snmp-agent sys-info location Filiale 1 - CED
#
interface Vlan-interface10
 ip address 192.0.2.4 255.255.255.0
#
return
`;

describe('HPE Aruba switches (#64)', () => {
  it('recognises AOS-CX, not Cisco, with the members of the VSF stack', () => {
    const plain = detectText(AOS_CX);
    expect(plain.kind.value).toBe('config');
    expect(plain.vendor?.value).toBe('hpe');
    expect(plain.os?.value).toBe('aos-cx');
    expect(plain.version?.value).toBe('FL.10.10.1010');
    expect(plain.hostname?.value).toBe('SW-BR1-CORE');
    expect(plain.os?.evidence).toMatchObject({ rule: 'aoscx.version', line: 3 });

    const d = detectText(CX_SESSION);
    expect(d.vendor?.value).toBe('hpe');
    expect(d.os?.value).toBe('aos-cx');
    expect(d.version?.value).toBe('ML.10.16.1040');
    expect(d.model?.value).toBe('JL727B');
    expect(d.stack?.value).toBe(2);
    expect(d.hostname?.value).toBe('SW-DC-CX');
  });

  it('recognises ArubaOS-Switch from its first line, with the host name between quotes', () => {
    const d = detectText(ARUBAOS_SWITCH);
    expect(d.kind.value).toBe('config');
    expect(d.vendor?.value).toBe('hpe');
    expect(d.os?.value).toBe('arubaos-switch');
    expect(d.version?.value).toBe('WC.16.10.0009');
    expect(d.model?.value).toBe('JL256A');
    expect(d.hostname?.value).toBe('SW BR1 ACC');
    expect(d.stack?.value).toBe(2);
  });

  it('recognises Comware from the blocks separated by "#", with IRF', () => {
    const d = detectText(COMWARE);
    expect(d.kind.value).toBe('config');
    expect(d.vendor?.value).toBe('hpe');
    expect(d.os?.value).toBe('comware');
    expect(d.version?.value).toBe('7.1.070');
    expect(d.build?.value).toBe('3208P02');
    expect(d.hostname?.value).toBe('SW-BR1-DIST');
    expect(d.stack?.value).toBe(2);
    expect(d.syntax).toBe('indent');
  });

  it('takes the vendor of the shows of an AOS-CX switch from their output, not from the prompt', () => {
    const d = detectText(`SW-DC-CX# show version
-----------------------------------------------------------------------------
AOS-CX
-----------------------------------------------------------------------------
Version      : ML.10.16.1040
SW-DC-CX# show system
Hostname               : SW-DC-CX
Product Name           : JL727B 6200F 48G CL4 4SFP+370W Swch
AOS-CX Version         : ML.10.16.1040
`);
    expect(d.kind.value).toBe('show');
    expect(d.vendor?.value).toBe('hpe');
    expect(d.os?.value).toBe('aos-cx');
    expect(d.model?.value).toBe('JL727B');
    expect(d.version?.value).toBe('ML.10.16.1040');
  });

  it('reads the Comware prompt and "display current-configuration"', () => {
    const d = detectText(
      `<SW-BR1-DIST>display version
HPE Comware Software, Version 7.1.070, Release 3208P02
HPE 5130 24G 4SFP+ EI Switch uptime is 0 weeks, 2 days, 1 hour, 4 minutes
<SW-BR1-DIST>display current-configuration
${COMWARE}<SW-BR1-DIST>`,
    );
    expect(d.kind.value).toBe('config');
    expect(d.os?.value).toBe('comware');
    expect(d.model?.value).toBe('5130 24G 4SFP+ EI Switch');
    expect(d.configLines).toEqual([5, 20]);
    expect(d.commands?.map((c) => c.command)).toEqual(['display version']);
  });

  it('puts a system without a reader on the map with its name, place and stack', () => {
    const cx = analyse(CX_SESSION);
    expect(cx.model).toBeNull();
    const placeholder = cx.placeholder!;
    expect(placeholder).toMatchObject({
      vendor: 'hpe',
      os: 'aos-cx',
      hostname: 'SW-DC-CX',
      model: 'JL727B',
      unread: true,
      location: { text: 'Datacenter - rack R2' },
    });
    expect(placeholder.stack.map((s) => [s.member, s.model])).toEqual([
      [1, 'JL727B'],
      [2, 'JL727B'],
    ]);
    expect(placeholder.interfaces).toEqual([]);

    expect(analyse(ARUBAOS_SWITCH).placeholder?.location?.text).toBe('Filiale 1 - piano terra');
    expect(analyse(COMWARE).placeholder?.location?.text).toBe('Filiale 1 - CED');
    // A system with a reader has its model, not a placeholder; a file without a name has none.
    expect(analyse(C9200).placeholder).toBeNull();
    expect(analyse(AOS_CX.replace('hostname SW-BR1-CORE\n', '')).placeholder).toBeNull();
  });

  it('places the device in the site of its location, and moves it by hand', () => {
    const input = (hostname: string, model: DeviceModel) => ({ hostname, file: hostname, model });
    const cx = analyse(CX_SESSION).placeholder!;
    const infra = correlate([input('SW-DC-CX', cx)]);
    const device = infra.devices.find((d) => d.key === 'sw-dc-cx')!;
    expect(device).toMatchObject({ type: 'switch', vendor: 'hpe', os: 'aos-cx', unread: true });
    expect(infra.sites.find((s) => s.id === device.site)?.name).toBe('Datacenter');

    const moved = correlate([input('SW-DC-CX', cx)], { deviceSites: { 'SW-DC-CX': 'Magazzino' } });
    const site = moved.sites.find((s) => s.devices.includes('sw-dc-cx'));
    expect(site).toMatchObject({ name: 'Magazzino', source: 'manual' });
  });
});

describe('session logs with the configuration and other commands (#66)', () => {
  const VERSION = `Cisco IOS XE Software, Version 17.09.04a
cisco C9200L-48P-4G (ARM64) processor with 600000K/6147K bytes of memory.
Model Number                       : C9200L-48P-4G
`;
  const session = (config: string) => {
    const configLines = splitLines(config);
    while (configLines.at(-1) === '') configLines.pop();
    return {
      text: `SW-HQ-ACC2#terminal length 0
SW-HQ-ACC2#show running-config
${configLines.join('\n')}
SW-HQ-ACC2#show version
${VERSION}SW-HQ-ACC2#`,
      length: configLines.length,
    };
  };

  it('reads the configuration on its lines and the other commands as shows', () => {
    const { text, length } = session(C9200);
    const s = analyse(text);
    const d = s.analysis.detection;
    expect(d.kind.value).toBe('config');
    expect(d.os?.value).toBe('ios-xe');
    expect(d.hostname?.value).toBe('SW-HQ-ACC2');
    expect(d.configLines).toEqual([3, 2 + length]);
    expect(d.commands?.map((c) => c.command)).toEqual(['terminal length 0', 'show version']);

    // The same model as the configuration alone, two lines further down.
    const alone = analyse(C9200).model!;
    const model = s.model!;
    expect(model.interfaces.map((i) => i.name)).toEqual(alone.interfaces.map((i) => i.name));
    expect(model.vlans.map((v) => v.id)).toEqual(alone.vlans.map((v) => v.id));
    expect(model.interfaces[0]!.src[0]![0]).toBe(alone.interfaces[0]!.src[0]![0] + 2);
    // The prompts and the output of "show version" are not lines of the configuration.
    expect(model.coverage.total).toBe(alone.coverage.total);
    expect(model.coverage.unknown).toBe(alone.coverage.unknown);

    const shows = readShowFile(s.lines);
    expect(shows.outputs.map((o) => o.command)).toEqual(['terminal length 0', 'show version']);
  });

  it('keeps the last configuration when there are two', () => {
    const { text } = session(C9200);
    const twice = `SW-HQ-ACC2#show running-config
hostname SW-HQ-ACC2
${text}`;
    const d = detectText(twice);
    expect(d.configLines?.[0]).toBe(5);
  });

  it('leaves a part of the configuration among the shows', () => {
    const d = detectText(`SW-HQ-ACC2#show running-config interface GigabitEthernet1/0/1
interface GigabitEthernet1/0/1
 switchport mode access
end
SW-HQ-ACC2#show version
${VERSION}`);
    expect(d.kind.value).toBe('show');
    expect(d.configLines).toBeUndefined();
  });

  it('reads the configuration of the AOS-CX sample and its shows', () => {
    const s = analyse(CX_SESSION);
    const d = s.analysis.detection;
    expect(d.configLines).toEqual([9, 107]);
    expect(d.commands?.map((c) => c.command)).toEqual([
      'show system',
      'show version',
      'show lldp neighbor-info',
    ]);
    const shows = readShowFile(s.lines);
    expect(shows.hostname).toBe('SW-DC-CX');
    expect(shows.outputs.map((o) => o.command)).toEqual(d.commands?.map((c) => c.command));
  });
});
