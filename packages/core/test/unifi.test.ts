import { createCipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { aes128CbcDecrypt } from '../src/input/aes';
import {
  analyzeText,
  buildModel,
  correlate,
  loadFiles,
  lookupFirewall,
  detect,
  modelHints,
  readBsonStream,
  readShowFile,
  readUnifiBackup,
  renderUnifiBackup,
  splitLines,
  UnifiBackupError,
  type DeviceModel,
  type Flow,
} from '../src';
import { readSample, readSampleText, sampleClient } from './helpers';

// UniFi (#61): the backups of the Network application of branch 11 (Cloud Gateway Max,
// policies between zones) and of branch 12 (Dream Machine Pro, rules of the older versions).

const BR11 = 'ubiquiti/ucg-br11-network-9.0_backup.unf';
const BR12 = 'ubiquiti/udm-br12-network-8.6_autobackup_2025-11-01.unf';

function model(rel: string): DeviceModel {
  const text = renderUnifiBackup(readUnifiBackup(readSample(rel)));
  const analysis = analyzeText(text);
  return buildModel(splitLines(text), analysis.tree, modelHints(analysis.detection))!;
}

const tcp = (source: string, destination: string, port: number, extra: Partial<Flow> = {}) => ({
  source,
  destination,
  protocol: 6,
  port,
  ...extra,
});

describe('UniFi backups', () => {
  it('decrypts AES-128-CBC as Node does', () => {
    for (const length of [16, 32, 160, 4096]) {
      const key = randomBytes(16);
      const iv = randomBytes(16);
      const plain = randomBytes(length);
      const cipher = createCipheriv('aes-128-cbc', key, iv);
      cipher.setAutoPadding(false);
      const data = Buffer.concat([cipher.update(plain), cipher.final()]);
      expect(Buffer.from(aes128CbcDecrypt(data, key, iv))).toEqual(plain);
    }
  });

  it('reads the BSON types of the database', () => {
    // { "i": 5, "s": "ab", "b": true, "n": null }
    const doc = [
      0x1d, 0, 0, 0, 0x10, 0x69, 0, 5, 0, 0, 0, 0x02, 0x73, 0, 3, 0, 0, 0, 0x61, 0x62, 0, 0x08,
      0x62, 0, 1, 0x0a, 0x6e, 0, 0,
    ];
    expect(readBsonStream(new Uint8Array(doc))).toEqual([{ i: 5, s: 'ab', b: true, n: null }]);
  });

  it('shows the database as JSON, one array of documents per collection', () => {
    const backup = readUnifiBackup(readSample(BR11));
    expect(backup.version).toBe('9.0.114');
    expect(backup.collections.map(([name]) => name)).toContain('firewall_policy');
    const text = renderUnifiBackup(backup);
    expect(text.startsWith('{\n  "unifiBackup": {\n    "version": "9.0.114"')).toBe(true);
    // The ObjectIds become their hexadecimal digits.
    expect(text).toContain('"_id": "656000000000000000b11701"');
  });

  it('loads a .unf file as its JSON, with the bytes of the original', () => {
    const bytes = readSample(BR11);
    const result = loadFiles([{ name: 'backup.unf', bytes }]);
    expect(result.issues).toEqual([]);
    expect(result.texts).toHaveLength(1);
    const text = result.texts[0]!;
    expect(text.rendered).toBe('unifi-backup');
    expect(text.bytes).toBe(bytes);
    expect(text.decoded.text).toBe(renderUnifiBackup(readUnifiBackup(bytes)));
  });

  it('tells when a backup cannot be read', () => {
    const bytes = readSample(BR11).slice(0, 2048);
    expect(() => readUnifiBackup(bytes)).toThrow(UnifiBackupError);
    const result = loadFiles([{ name: 'backup.unf', bytes }]);
    expect(result.texts).toEqual([]);
    expect(result.issues.map((i) => i.code)).toEqual(['unifi-unreadable']);
  });
});

describe('UniFi gateway with policies between zones', () => {
  const m = model(BR11);
  const ctx = m.contexts[0]!;

  it('reads the gateway, its networks and its site', () => {
    expect(m).toMatchObject({
      vendor: 'ubiquiti',
      os: 'unifi',
      hostname: 'UCG-BR11',
      model: 'UniFi Cloud Gateway Max',
      version: '9.0.114',
      management: { ip: '10.32.10.1', interface: 'Default' },
      location: { text: 'Filiale 11' },
    });
    expect(m.interfaces.find((i) => i.name === 'Internet 1')).toMatchObject({
      ipv4: [{ ip: '192.0.2.162', prefix: 29 }],
      parent: 'Port 5',
      role: 'wan',
    });
    expect(m.interfaces.find((i) => i.name === 'Ospiti')).toMatchObject({
      kind: 'svi',
      vlanId: 20,
    });
    expect(m.coverage.unknown).toBe(0);
  });

  it('puts the networks in their zones', () => {
    expect(ctx.zones.map((z) => `${z.name}: ${z.interfaces.join(',')}`)).toContain(
      'Internal: Default,Gestione',
    );
    expect(ctx.zones.find((z) => z.name === 'VPN')?.interfaces).toEqual(['VPN-SEDE']);
  });

  it('reads the route-based IPsec tunnel to the main office', () => {
    expect(ctx.ipsec[0]).toMatchObject({
      name: 'VPN-SEDE',
      remoteGw: '203.0.113.2',
      ikeVersion: 2,
      proposals: ['aes256-sha256'],
      dhgrp: [14],
    });
    expect(ctx.routing.statics.find((r) => r.device === 'VPN-SEDE')?.dst).toEqual({
      ip: '10.10.0.0',
      prefix: 16,
    });
  });

  it('judges the flows with the policies, then the defaults between the zones', () => {
    const web = lookupFirewall(m, 'default', tcp('10.32.10.50', '10.32.30.10', 80));
    expect(web.decision).toMatchObject({
      kind: 'policy',
      policy: { name: 'Uffici verso il web dei server' },
    });
    const guests = lookupFirewall(m, 'default', tcp('10.32.20.50', '10.32.10.20', 445));
    expect(guests.verdict).toBe('deny');
    expect(guests.decision).toMatchObject({ policy: { name: 'Block All Traffic' } });
    const servers = lookupFirewall(m, 'default', tcp('10.32.30.10', '10.32.10.20', 445));
    expect(servers.decision).toMatchObject({
      policy: { name: 'Server non aprono verso gli uffici' },
    });
    const hq = lookupFirewall(m, 'default', tcp('10.32.10.50', '10.10.100.20', 443));
    expect(hq.egress.interfaces).toEqual(['VPN-SEDE']);
    expect(hq.verdict).toBe('accept');
  });

  it('lets the port forward in and translates the destination', () => {
    const forwarded = lookupFirewall(m, 'default', tcp('198.51.100.80', '192.0.2.162', 443));
    expect(forwarded.verdict).toBe('accept');
    expect(forwarded.nat?.destination).toMatchObject({ destination: '10.32.30.10', port: 8443 });
    const ssh = lookupFirewall(m, 'default', tcp('198.51.100.80', '10.32.30.10', 22));
    expect(ssh.verdict).toBe('deny');
  });

  it('reads the switches with their ports, and the access points with the SSIDs', () => {
    const core = m.managedSwitches?.find((s) => s.name === 'USW-BR11-CORE');
    expect(core).toMatchObject({
      platform: 'unifi',
      model: 'USW-Pro-24-PoE',
      ip: '10.32.99.2',
      uplink: { mac: '02:00:5e:11:00:01', port: 'Port 1', localPort: 'Port 25' },
    });
    const port = (name: string) => core!.ports.find((p) => p.name === name);
    expect(port('Port 1')).toMatchObject({
      description: 'Ufficio 1',
      switchport: { mode: 'access', accessVlan: 1 },
      poe: { mode: 'auto' },
    });
    expect(port('Port 9')?.switchport).toMatchObject({ mode: 'trunk', nativeVlan: 99 });
    expect(port('Aggregate 23')).toMatchObject({ kind: 'lag', members: ['Port 23', 'Port 24'] });
    expect(port('Port 26')?.shutdown).toBe(true);
    expect(m.wireless?.accessPoints.map((a) => a.name)).toEqual(['AP-BR11-01', 'AP-BR11-02']);
    expect(m.wireless?.ssids.map((s) => `${s.ssid} ${s.security} ${s.vlanId ?? 1}`)).toEqual([
      'BR11-Uffici wpa2-enterprise 1',
      'BR11-Ospiti wpa2-personal 20',
    ]);
  });
});

describe('UniFi gateway with the rules of the older versions', () => {
  const m = model(BR12);

  it('judges the flows with the rulesets of the networks', () => {
    const cams = lookupFirewall(m, 'default', tcp('10.33.40.20', '10.33.10.20', 445));
    expect(cams.decision).toMatchObject({
      policy: { ruleset: 'LAN_IN', name: 'Telecamere solo verso Internet' },
    });
    const guests = lookupFirewall(m, 'default', tcp('10.33.20.20', '10.33.10.20', 445));
    expect(guests.verdict).toBe('deny');
    const out = lookupFirewall(m, 'default', tcp('10.33.10.20', '198.51.100.80', 443));
    expect(out.verdict).toBe('accept');
    const inbound = lookupFirewall(m, 'default', tcp('198.51.100.80', '10.33.10.50', 3389));
    expect(inbound.verdict).toBe('deny');
  });
});

describe('UniFi devices on the map', () => {
  const infra = correlate(sampleClient());

  it('links switches and access points by the uplinks the application saw', () => {
    const cables = infra.links
      .filter((l) =>
        l.sources.some((s) => s.kind === 'controller' && /^u(cg|dm)-/.test(s.device ?? '')),
      )
      .map((l) => `${l.a.node} ${l.a.interface ?? ''} | ${l.b.node} ${l.b.interface ?? ''}`)
      .sort();
    expect(cables).toEqual([
      'ucg-br11 Port 1 | usw-br11-core Port 25',
      'udm-br12 Port 1 | usw-br12-01 Port 1',
      'usw-br11-core Port 10 | ap:ucg-br11:02:00:5e:11:00:05 ',
      'usw-br11-core Port 8 | usw-br11-mag Port 8',
      'usw-br11-core Port 9 | ap:ucg-br11:02:00:5e:11:00:04 ',
      'usw-br12-01 Port 8 | ap:udm-br12:02:00:5e:12:00:03 ',
    ]);
    expect(
      infra.devices.filter((d) => d.managedBy === 'ucg-br11').map((d) => `${d.hostname} ${d.os}`),
    ).toEqual(['USW-BR11-CORE unifi-switch', 'USW-BR11-MAG unifi-switch']);
  });
});

describe('the state of a UniFi gateway (ubios-udapi-server)', () => {
  const lines = splitLines(readSampleText('show/ucg-br11_ubios-udapi-server.state'));

  it('is the state of the gateway, recognised by its fields', () => {
    const d = detect(lines);
    expect(d.kind.value).toBe('show');
    expect(d.vendor?.value).toBe('ubiquiti');
    expect(d.hostname?.value).toBe('UCG-BR11');
  });

  it('reads the ports, the networks and the routes the gateway runs', () => {
    const { state, hostname } = readShowFile(lines);
    expect(hostname).toBe('UCG-BR11');
    expect(state.version).toBe('4.1.13');
    expect(state.ports.map((p) => `${p.name} ${p.status}`)).toEqual([
      'Port 1 up',
      'Port 2 down',
      'Port 3 down',
      'Port 4 disabled',
      'Port 5 up',
    ]);
    expect(state.routes.filter((r) => r.code === 'C').map((r) => r.prefix)).toContain(
      '10.32.30.0/24',
    );
    expect(state.routes.find((r) => r.prefix === '10.32.60.0/24')).toMatchObject({
      code: 'S',
      gateway: '10.32.30.253',
    });
    expect(state.commands.map((c) => c.id)).toEqual(['cat ubios-udapi-server.state']);
  });

  it('joins its gateway, and tells what differs from the backup', () => {
    const infra = correlate(sampleClient());
    const drift = infra.problems
      .filter((p) => p.code.startsWith('unifi-'))
      .map((p) => `${p.code} ${p.values.prefix} ${p.values.detail}`);
    expect(drift).toEqual([
      'unifi-not-applied 10.32.50.0/24 → 10.32.30.254',
      'unifi-not-in-backup 10.32.60.0/24 → 10.32.30.253',
    ]);
  });
});

describe('UniFi Security Gateway', () => {
  it('is read with the EdgeRouter reader, with its model', () => {
    const lines = splitLines(
      [
        'set firewall name WAN_IN rule 3001 action accept',
        "set firewall name WAN_IN rule 3001 description 'allow established/related'",
        'set firewall name WAN_IN rule 3001 state established enable',
        'set interfaces ethernet eth0 address 192.0.2.186/29',
        'set interfaces ethernet eth1 address 10.34.10.1/24',
        'set service dhcp-server shared-network-name net_LAN_eth1_10.34.10.0-24 subnet 10.34.10.0/24 start 10.34.10.6 stop 10.34.10.254',
        'set system host-name USG-BR13',
        '',
      ].join('\n'),
    );
    const d = detect(lines);
    expect(d.os?.value).toBe('edgeos');
    expect(d.model?.value).toBe('UniFi Security Gateway');
    const analysis = analyzeText(lines.join('\n'));
    const m = buildModel(lines, analysis.tree, modelHints(analysis.detection))!;
    expect(m).toMatchObject({
      os: 'edgeos',
      model: 'UniFi Security Gateway',
      hostname: 'USG-BR13',
    });
    expect(m.contexts[0]!.policies.some((p) => p.ruleset === 'WAN_IN')).toBe(true);
  });
});

describe('the routes of the state of a UniFi gateway', () => {
  it('name the interfaces as the backup does, for the lookup', () => {
    const lines = splitLines(readSampleText('show/ucg-br11_ubios-udapi-server.state'));
    const { state } = readShowFile(lines);
    const m = model(BR11);
    const web = lookupFirewall(m, 'default', tcp('10.32.10.50', '10.32.30.10', 80), state);
    expect(web.verdict).toBe('accept');
    const hq = lookupFirewall(m, 'default', tcp('10.32.10.50', '10.10.100.20', 443), state);
    expect(hq.egress.interfaces).toEqual(['VPN-SEDE']);
  });
});
