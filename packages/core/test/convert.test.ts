import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildModel,
  convertToFortigate,
  emptyPlan,
  fortimanagerScripts,
  modelHints,
  PSK_PLACEHOLDER,
  splitLines,
  isConvertible,
  policyKey,
  verifyConversion,
  writeFortios,
  type ConversionResult,
  type DeviceModel,
  type MigrationPlan,
} from '../src';
import { modelCode, quote } from '../src/generate/fortios';
import { readSampleText, SAMPLES_DIR, sampleClient, sampleModel } from './helpers';

// The conversion of every firewall of the samples to a FortiGate 100F (#69), in a compact form
// that can be read and checked by hand. After a deliberate change, rewrite it with
// NCV_UPDATE_EXPECTED=1 npx vitest run test/convert.test.ts and review the diff.
const EXPECTED = join(SAMPLES_DIR, 'expected-conversion.json');
const update = process.env.NCV_UPDATE_EXPECTED === '1';

const firewalls = (): DeviceModel[] =>
  sampleClient()
    .map((c) => c.model)
    .filter(isConvertible)
    .sort((a, b) => (a.hostname ?? '').localeCompare(b.hostname ?? ''));

const plan = (extra: Partial<MigrationPlan> = {}): MigrationPlan => ({
  ...emptyPlan(),
  target: { model: 'FG-100F', version: '7.4' },
  ...extra,
});

function summary(r: ConversionResult, model: DeviceModel) {
  const v = verifyConversion(model, r);
  const counts: Record<string, Record<string, number>> = {};
  for (const i of r.items) {
    counts[i.kind] ??= {};
    counts[i.kind]![i.status] = (counts[i.kind]![i.status] ?? 0) + 1;
  }
  return {
    os: model.os,
    interfaces: Object.fromEntries(
      r.interfaces.flatMap((i) => {
        const t = r.interfaceMap[i.name] ?? r.interfaceMap[i.l3];
        return t ? [[i.name, t]] : [];
      }),
    ),
    items: counts,
    policies: Object.keys(r.policyOrigin).length,
    vips:
      v.model?.contexts[0]?.vips.map((x) => `${x.name}: ${x.extip} → ${x.mappedip.join(',')}`) ??
      [],
    pools: v.model?.contexts[0]?.ippools.map((x) => `${x.name}: ${x.startip}-${x.endip}`) ?? [],
    reread: { unknown: v.reread.unknownLines.length, missing: v.reread.missing.length },
    verification: v.summary,
  };
}

describe('conversion of the samples', () => {
  const models = firewalls();
  it('covers all the kinds of source and FortiOS', () => {
    expect(new Set(models.map((m) => m.os))).toEqual(
      new Set([
        'fortios',
        'asa',
        'gaia',
        'sfos',
        'junos',
        'pfsense',
        'opnsense',
        'unifi',
        'omada',
        'meraki',
      ]),
    );
  });

  const actual: Record<string, ReturnType<typeof summary>> = {};
  for (const model of models) {
    it(`converts ${model.hostname}, reads it again and gives the same answers`, () => {
      const r = convertToFortigate(model, plan());
      const s = summary(r, model);
      actual[model.hostname!] = s;
      expect(s.reread).toEqual({ unknown: 0, missing: 0 });
      // Every difference is explained by an item to review or not carried.
      expect(s.verification.different).toBe(0);
    });
  }

  it('matches the expected results', () => {
    if (update) writeFileSync(EXPECTED, `${JSON.stringify(actual, null, 2)}\n`);
    const expected = JSON.parse(readFileSync(EXPECTED, 'utf8'));
    expect(actual).toEqual(expected);
  });
});

describe('conversion of a Cisco ASA', () => {
  const asa = () => firewalls().find((m) => m.os === 'asa')!;

  it('proposes the WAN on wan1, management on mgmt and the rest on the numbered ports', () => {
    const r = convertToFortigate(asa(), plan());
    expect(r.interfaceMap['outside']).toBe('wan1');
    expect(r.interfaceMap['management']).toBe('mgmt');
    expect(r.interfaceMap['dmz']).toBe('dmz');
    expect(r.interfaceMap['inside']).toBe('inside');
    expect(r.config).toContain('set interface "port1"\n        set vlanid 10');
  });

  it('turns static NAT into a VIP and an IP pool, and the identity NAT into a policy without NAT', () => {
    const r = convertToFortigate(asa(), plan());
    expect(r.config).toMatch(
      /edit "VIP-10\.24\.30\.10"[\s\S]*?set extip 192\.0\.2\.51[\s\S]*?set mappedip "10\.24\.30\.10"[\s\S]*?set extintf "wan1"/,
    );
    expect(r.config).toContain('edit "POOL-192.0.2.51"');
    // INSIDE_IN #5: to the head office without NAT first, then to the rest with the interface.
    const ids = r.items.find((i) => i.source === 'INSIDE_IN#5')!.target.map(Number);
    expect(ids).toHaveLength(2);
    const block = (id: number) => r.config.split(`    edit ${id}\n`)[1]!.split('    next')[0]!;
    expect(block(ids[0]!)).toContain('set dstaddr "LAN-HQ"');
    expect(block(ids[0]!)).not.toContain('set nat enable');
    expect(block(ids[1]!)).toContain('set nat enable');
  });

  it('leaves out the rules and objects the user chose, and says so', () => {
    const model = asa();
    const key = policyKey(model.contexts[0]!.policies.find((p) => p.id === 6)!);
    const r = convertToFortigate(
      model,
      plan({ skip: { policies: [key], objects: ['LAN-VECCHIA'] } }),
    );
    expect(r.items.find((i) => i.source === key)!.status).toBe('skipped');
    expect(Object.values(r.policyOrigin)).not.toContain(key);
    expect(r.items.find((i) => i.source === 'LAN-VECCHIA')!.status).toBe('skipped');
    expect(r.config).not.toContain('"LAN-VECCHIA"');
  });

  it('marks the rules of an interface not carried, and never writes it', () => {
    const r = convertToFortigate(
      asa(),
      plan({ interfaces: { 'GigabitEthernet1/3': { skip: true } } }),
    );
    expect(r.interfaceMap['dmz']).toBeUndefined();
    const dmzRules = r.items.filter((i) => i.source.startsWith('DMZ_IN#'));
    expect(dmzRules.every((i) => i.status === 'unsupported')).toBe(true);
    expect(dmzRules[0]!.reasons.map((x) => x.code)).toContain('interface-skipped');
    const v = verifyConversion(asa(), r);
    expect(v.reread.missing).toEqual([]);
  });

  it('works with ports written by hand, and says when they are not enough', () => {
    const r = convertToFortigate(asa(), {
      ...emptyPlan(),
      target: { ports: ['port1', 'port2'], version: '7.0', hostname: 'FGT-NUOVO' },
    });
    expect(r.target.hostname).toBe('FGT-NUOVO');
    expect(r.config).toContain('set hostname "FGT-NUOVO"');
    expect(r.config.startsWith('#config-version=FGVM64-7.0.0-FW')).toBe(true);
    const noPort = r.items.filter(
      (i) => i.kind === 'interface' && i.reasons.some((x) => x.code === 'no-port'),
    );
    expect(noPort.length).toBeGreaterThan(0);
    expect(verifyConversion(asa(), r).reread.missing).toEqual([]);
  });
});

describe('conversion of zones and NAT of other vendors', () => {
  it('keeps the security zones of Junos as zones, with the tunnel of st0 in its zone', () => {
    const junos = firewalls().find((m) => m.os === 'junos')!;
    const r = convertToFortigate(junos, plan());
    expect(r.config).toMatch(/edit "trust"\n\s+set intrazone deny\n\s+set interface "port1"/);
    expect(r.config).toMatch(/edit "vpn"\n\s+set intrazone deny\n\s+set interface "VPN-SEDE"/);
    expect(r.interfaceMap['st0.0']).toBe('VPN-SEDE');
    expect(r.items.filter((i) => i.reasons.some((x) => x.code === 'vpn'))).toEqual([]);
    // The route of the source through st0.0 goes through the tunnel.
    expect(r.config).toMatch(
      /set dst 10\.10\.0\.0 255\.255\.0\.0\n(\s+set distance \d+\n)?\s+set device "VPN-SEDE"/,
    );
    // Destination NAT with a new port: a VIP with port forwarding.
    expect(r.config).toMatch(
      /set extip 192\.0\.2\.99[\s\S]*?set portforward enable\n\s+set extport 443\n\s+set mappedport 8443/,
    );
  });

  it('expands an interface group of OPNsense used next to its interfaces', () => {
    const opn = firewalls().find((m) => m.os === 'opnsense')!;
    const r = convertToFortigate(opn, plan());
    const zone = r.items.find((i) => i.kind === 'zone' && i.source === 'INTERNE')!;
    expect(zone.reasons.map((x) => x.code)).toContain('zone-expanded');
    expect(r.config).not.toContain('edit "INTERNE"');
  });

  it('flattens an inline layer of Check Point into the rules it holds', () => {
    const cp = firewalls().find((m) => m.os === 'gaia')!;
    const r = convertToFortigate(cp, plan());
    const inner = r.items.filter((i) => i.reasons.some((x) => x.code === 'inline-layer'));
    expect(inner.length).toBeGreaterThanOrEqual(3);
    expect(r.config).toContain('"Ospiti-cleanup"');
  });

  it('does not need the rules for the answers of UniFi, and turns the rules for the gateway into admin access', () => {
    const unifi = firewalls().find((m) => m.hostname === 'UCG-BR11')!;
    const r = convertToFortigate(unifi, plan());
    const codes = r.items
      .filter((i) => i.kind === 'policy')
      .flatMap((i) => i.reasons.map((x) => x.code));
    expect(codes).toContain('reply-only');
    expect(codes).not.toContain('local-rule');
    expect(codes).toContain('local-in-deny');
    expect(codes).toContain('allowaccess');
    expect(r.items.find((i) => i.source.includes('#20000'))!.reasons.map((x) => x.code)).toContain(
      'vip-only',
    );
  });
});

describe('FortiOS writer', () => {
  it('writes the model code of the header and quotes names', () => {
    expect(modelCode('FG-100F')).toBe('FG100F');
    expect(modelCode('FG-60F')).toBe('FGT60F');
    expect(modelCode(undefined)).toBe('FGVM64');
    expect(quote('a "b" \\ c')).toBe(`"a 'b' ' c"`);
  });

  it('writes nothing for the empty sections', () => {
    const text = writeFortios({
      modelCode: 'FG100F',
      version: '7.4',
      hostname: 'FGT',
      interfaces: [],
      zones: [],
      addresses: [],
      addressGroups: [],
      services: [],
      serviceGroups: [],
      vips: [],
      ippools: [],
      policies: [],
      routes: [],
    });
    expect(text).toBe(
      '#config-version=FG100F-7.4.0-FW-build0001-000000:opmode=0:vdom=0:user=admin\n#conf_file_ver=1\n#buildno=0001\n#global_vdom=1\nconfig system global\n    set alias "FGT"\n    set hostname "FGT"\nend\n',
    );
  });
});

describe('tunnels, admin access and central NAT (#71)', () => {
  const asa = () => firewalls().find((m) => m.os === 'asa')!;

  it('turns a crypto map into a tunnel on its WAN, with a placeholder for the key', () => {
    const r = convertToFortigate(asa(), plan());
    const vpn = r.items.find((i) => i.kind === 'vpn')!;
    expect(vpn.status).toBe('review');
    expect(vpn.reasons.map((x) => x.code)).toEqual(['tunnel', 'vpn-psk']);
    const name = vpn.target[0]!;
    expect(r.config).toMatch(
      new RegExp(
        `edit "${name}"\\n\\s+set interface "wan1"[\\s\\S]*?set remote-gw 203\\.0\\.113\\.2`,
      ),
    );
    expect(r.config).toContain(`set psksecret "${PSK_PLACEHOLDER}"`);
    // No key of the source in the file.
    expect(r.config).not.toMatch(/ESEMPIO|SINTETICO/);
    // The networks behind the peer get a route through the tunnel.
    expect(r.config).toMatch(
      new RegExp(`set dst 10\\.10\\.0\\.0 255\\.255\\.0\\.0\\n\\s+set device "${name}"`),
    );
    expect(r.tunnels).toEqual([
      {
        source: 'OUTSIDE_MAP 10',
        target: name,
        local: 'GigabitEthernet1/1',
        policyBased: true,
        remote: ['10.10.0.0/16'],
      },
    ]);
  });

  it('turns the rules for the firewall into admin access and local-in policies', () => {
    const udm = firewalls().find((m) => m.hostname === 'UDM-BR12')!;
    const r = convertToFortigate(udm, plan());
    const codes = r.items.flatMap((i) => i.reasons.map((x) => x.code));
    expect(codes).toContain('allowaccess');
    expect(codes).toContain('local-in-deny');
    expect(r.config).toContain('config firewall local-in-policy');
    // Admin access from Internet is a choice: on the WAN only ping.
    const wan = r.config.split('edit "wan1"\n')[1]!.split('    next')[0]!;
    expect(wan).toMatch(/set allowaccess ping\n/);
  });

  it('writes the source NAT in the central table when chosen, and verifies it the same', () => {
    const model = asa();
    const r = convertToFortigate(model, plan({ options: { centralNat: true } }));
    expect(r.options).toEqual({ centralNat: true });
    expect(r.config).toMatch(/config system settings\n\s+set central-nat enable/);
    expect(r.config).toContain('config firewall central-snat-map');
    expect(r.config).not.toContain('set nat enable');
    const v = verifyConversion(model, r);
    expect(v.reread).toMatchObject({ unknownLines: [], missing: [] });
    expect(v.summary.different).toBe(0);
  });
});

describe('FortiGate to FortiGate (#71)', () => {
  const REL = 'fortigate/fgt-hq-100f-fortios-7.2-vdom.conf';
  const office = () => {
    const model = sampleModel(REL);
    return {
      model,
      r: convertToFortigate(model, plan({ context: 'OFFICE' }), readSampleText(REL)),
    };
  };

  it('converts one VDOM, keeping its NAT, tunnels and routing', () => {
    const { model, r } = office();
    expect(r.source.context).toBe('OFFICE');
    expect(r.config).toContain('edit "VIP-MAIL-SMTP"');
    expect(r.config).toMatch(/edit "POOL-GUEST"\n\s+set startip 203\.0\.113\.4/);
    expect(r.config).toContain('set poolname "POOL-GUEST"');
    expect(r.config).toContain('config router bgp');
    expect(r.tunnels.map((t) => t.source)).toContain('VPN-DC');
    const v = verifyConversion(model, r);
    expect(v.reread).toMatchObject({ unknownLines: [], missing: [] });
    expect(v.summary.different).toBe(0);
  });

  it('lists what is not carried: other VDOMs, HA, profiles and sections not written', () => {
    const { r } = office();
    const other = r.items.filter((i) => i.kind === 'other');
    expect(other.find((i) => i.source === 'vdom')!.reasons[0]).toEqual({
      code: 'vdom',
      names: ['root', 'DMZ'],
    });
    expect(other.map((i) => i.source)).toEqual(
      expect.arrayContaining(['feature:ha', 'section:system ha', 'section:router route-map']),
    );
    // Sections of the other VDOMs are not listed.
    expect(r.items.filter((i) => i.source === 'section:firewall policy')).toEqual([]);
    const profiles = r.items.find((i) =>
      i.reasons.some((x) => x.code === 'not-carried' && x.names?.length),
    )!;
    expect(profiles.kind).toBe('policy');
    expect(profiles.status).toBe('review');
  });

  it('writes the scripts of FortiManager: objects and policies apart from the device', () => {
    const { r } = office();
    const s = fortimanagerScripts(r.config);
    expect(s.policyPackage.startsWith('config firewall address\n')).toBe(true);
    expect(s.policyPackage).toContain('config firewall policy');
    expect(s.policyPackage).not.toContain('config system');
    expect(s.policyPackage).not.toContain('#config-version');
    expect(s.deviceDatabase).toContain('config system interface');
    expect(s.deviceDatabase).toContain('config vpn ipsec phase1-interface');
    expect(s.deviceDatabase).toContain('config router bgp');
    expect(s.deviceDatabase).not.toContain('config firewall policy');
    // Together they are the configuration, without its header.
    const lines = (t: string) => t.split('\n').filter((l) => l && !l.startsWith('#')).length;
    expect(lines(s.policyPackage) + lines(s.deviceDatabase)).toBe(lines(r.config));
  });
});

describe('CLI templates of FortiManager (#71)', () => {
  const TEMPLATE = `config system interface
    edit "port1"
        set ip $(lan_ip) 255.255.255.0
        set allowaccess ping https
    next
end
config router static
    edit 1
        set gateway $(wan_gw)
        set device "wan1"
    next
end
`;

  it('recognises a template and marks its variables', () => {
    const lines = splitLines(TEMPLATE);
    const analysis = analyzeText(TEMPLATE);
    expect(analysis.detection.os?.value).toBe('fortios');
    expect(analysis.detection.template?.value).toBe(true);
    expect(analysis.detection.os?.evidence.rule).toBe('fortios.fmg-template');
    const model = buildModel(lines, analysis.tree, modelHints(analysis.detection))!;
    expect(model.template).toEqual({ variables: ['lan_ip', 'wan_gw'] });
    expect(
      model.warnings.filter((w) => w.code === 'fmg-template-variable').map((w) => w.line),
    ).toEqual([3, 9]);
    expect(model.interfaces.find((i) => i.name === 'port1')).toBeDefined();
  });
});
