import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildModel,
  correlate,
  hasMacTable,
  loadFiles,
  lookupFirewall,
  managedSwitchModel,
  managedSwitchState,
  modelHints,
  portLive,
  readShowFile,
  readUnifiBackup,
  renderUnifiApi,
  renderUnifiBackup,
  splitLines,
  type DeviceModel,
} from '../src';
import { readSample } from './helpers';

// A UniFi network read with the API of its application (#114): the same branch 11 of the backup,
// with the policies the application makes and the state of the ports and of the clients.

const API = 'unifi-api/ucg-br11_api.txt';
const raw = readSample(API);
const text = new TextDecoder().decode(raw);

function read(rendered: string) {
  const lines = splitLines(rendered);
  const analysis = analyzeText(rendered);
  const model = buildModel(lines, analysis.tree, modelHints(analysis.detection))!;
  return { lines, detection: analysis.detection, model };
}
const api = read(renderUnifiApi(text)!);
const backup = read(
  renderUnifiBackup(readUnifiBackup(readSample('ubiquiti/ucg-br11-network-9.0_backup.unf'))),
);
const { state, outputs } = readShowFile(api.lines);

/** What does not depend on where it was read. */
const plain = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value, (key, v: unknown) =>
      ['src', 'defaults', 'unverified'].includes(key) ? undefined : v,
    ),
  );
/** An answer of the application, as the server writes it. */
const answer = (path: string, docs: unknown, site = 'Sede') =>
  `CTRL (${site}) # GET /api/s/${path}\n${JSON.stringify({ meta: { rc: 'ok' }, data: docs })}\n`;

describe('the answers of a UniFi application', () => {
  it('are shown in the form of the backup, and the file stays as it is', () => {
    const { texts } = loadFiles([{ name: 'UCG-BR11.txt', bytes: raw }]);
    expect(texts[0]!.rendered).toBe('unifi-api');
    expect(texts[0]!.bytes).toEqual(raw);
    expect(texts[0]!.decoded.text).toBe(renderUnifiApi(text));
    // Unix or Windows line ends, the same text.
    expect(renderUnifiApi(text.replaceAll('\n', '\r\n'))).toBe(renderUnifiApi(text));
  });

  it('are recognised, with their version and the name of the gateway', () => {
    const { detection } = api;
    expect(detection.kind.value).toBe('config');
    expect(detection.os?.value).toBe('unifi');
    expect(detection.version?.value).toBe('9.0.114');
    expect(detection.hostname?.value).toBe('UCG-BR11');
    expect(detection.commands?.map((c) => c.command)).toEqual(['GET stat/device', 'GET stat/sta']);
  });

  it('give the same model as the backup', () => {
    for (const part of ['interfaces', 'managedSwitches', 'wireless', 'location', 'mac'] as const) {
      expect(plain(api.model[part]), part).toEqual(plain(backup.model[part]));
    }
    const [a, b] = [api.model.contexts[0]!, backup.model.contexts[0]!];
    for (const part of ['routing', 'ipsec', 'natRules', 'zones', 'addressGroups'] as const) {
      expect(plain(a[part]), part).toEqual(plain(b[part]));
    }
    expect(api.model.coverage.unknown).toBe(backup.model.coverage.unknown);
    expect(api.model.coverage.ignored).toBeGreaterThan(backup.model.coverage.ignored);
  });

  it('have the policies the application makes, and not those the app supposes', () => {
    const { policies } = api.model.contexts[0]!;
    const made = policies.filter((p) => p.section === 'predefined' && !p.natRule);
    expect(made.length).toBeGreaterThan(60);
    expect(made.every((p) => p.src.length === 1 && !p.defaults)).toBe(true);
    // Their numbers are the same for every pair of zones: each has one of its own.
    expect(new Set(policies.map((p) => p.id)).size).toBe(policies.length);
    const flow = (m: DeviceModel, source: string, destination: string, port: number) =>
      lookupFirewall(m, 'default', { source, destination, protocol: 6, port }).verdict;
    for (const [source, destination, port] of [
      ['10.32.10.101', '10.32.30.10', 443],
      ['10.32.30.10', '10.32.10.101', 22],
      ['10.32.20.32', '10.32.10.101', 80],
      ['10.32.20.32', '198.51.100.7', 443],
      ['10.32.10.101', '10.10.5.5', 3389],
    ] as const) {
      const both = [api.model, backup.model].map((m) => flow(m, source, destination, port));
      expect(both[0], `${source} ${destination}`).toBe(both[1]);
    }
  });

  it('point to the lines of what was read', () => {
    const [first, last] = api.model.managedSwitches![0]!.src[0]!;
    const doc = api.lines.slice(first - 1, last).join('\n');
    expect(doc).toContain('"name": "USW-BR11-CORE"');
    // The configuration does not change with the counters.
    expect(doc).not.toContain('rx_bytes');
    const port = state.switchPorts.find((p) => p.name === 'Port 9')!;
    const [from, to] = port.src[0]!;
    const seen = JSON.parse(
      api.lines
        .slice(from - 1, to)
        .join('\n')
        .replace(/,$/, ''),
    ) as object;
    expect(seen).toMatchObject({ port_idx: 9, up: true });
  });
});

describe('the state of a UniFi network', () => {
  it('has the ports of the gateway', () => {
    expect(outputs.every((o) => o.read)).toBe(true);
    expect(state.serials).toEqual(['ESEMPIOUCG11']);
    expect(state.ports.map((p) => `${p.name} ${p.status} ${p.speed ?? '-'}`)).toEqual([
      'Port 1 up 2500',
      'Port 2 down -',
      'Port 3 down -',
      'Port 4 down -',
      'Port 5 up 1000',
    ]);
    expect(state.neighbors).toMatchObject([
      { local: 'Port 1', device: 'USW-BR11-CORE', port: 'Port 25' },
    ]);
  });

  it('has the ports of every switch, with who is on them', () => {
    const sw = api.model.managedSwitches!.find((s) => s.name === 'USW-BR11-CORE')!;
    const own = managedSwitchState(state, sw)!;
    const model = managedSwitchModel(api.model, sw);
    const live = (name: string) =>
      portLive(
        model.interfaces.find((i) => i.name === name)!,
        own,
      );
    expect(live('Port 9')).toMatchObject({
      status: { status: 'up', speed: '1000', duplex: 'full' },
      poe: { oper: 'on', watts: 9.87 },
      neighbors: [{ device: 'AP-BR11-01' }],
    });
    expect(live('Port 11').macs).toMatchObject([
      { mac: '02:00:5e:11:10:11', vlan: 30, arp: [{ ip: '10.32.30.10' }] },
    ]);
    expect(live('Port 4')).toMatchObject({ status: { status: 'down' }, macs: [], noMac: true });
    expect(hasMacTable(own)).toBe(true);
    expect(own.commands.map((c) => c.id)).toEqual(['GET stat/device', 'GET stat/sta']);
    expect(own.managedSwitches).toMatchObject([{ status: 'up' }]);
    // Nothing of the other switch.
    expect(own.ports).toHaveLength(26);
  });

  it('has the access points and their clients', () => {
    expect(state.accessPoints).toMatchObject([
      { name: 'AP-BR11-01', ip: '10.32.99.11', clients: 2, channels: ['6', '44'] },
      { name: 'AP-BR11-02', clients: 1, channels: ['11', '100'] },
    ]);
    expect(state.wifiClients).toHaveLength(3);
    expect(state.wifiClients[0]).toMatchObject({
      name: 'portatile-01',
      ip: '10.32.10.131',
      network: 'BR11-Uffici',
      accessPoint: 'AP-BR11-01',
      signal: '-54 dBm',
    });
  });

  it('makes the cables certain, without drawing an access point twice', () => {
    const { links, externals } = correlate([
      { hostname: 'UCG-BR11', file: 'api', model: api.model, state },
    ]);
    const cables = links.filter((l) => l.kind === 'cable');
    const between = cables.find((l) =>
      [l.a.node, l.b.node].every((n) => /^usw-br11-(core|mag)$/.test(n)),
    )!;
    expect(between.sources.map((s) => s.kind)).toEqual(
      expect.arrayContaining(['lldp', 'controller']),
    );
    expect(externals.filter((e) => /AP-BR11/i.test(e.label))).toHaveLength(2);
    expect(cables.filter((l) => l.b.node.startsWith('ap:'))).toHaveLength(2);
  });
});

describe('a controller without a gateway, with more sites', () => {
  const sw = (site: string, n: number, more: object = {}) => ({
    _id: `d${n}`,
    site_id: `s-${site}`,
    mac: `02:00:5e:13:00:0${n}`,
    serial: `ESEMPIO130${n}`,
    type: 'usw',
    model: 'SCONOSCIUTO',
    name: `SW-${n}`,
    state: 1,
    ...more,
  });
  const ports = [1, 2, 3].map((n) => ({ port_idx: n, up: n === 2, speed: 1000, port_poe: false }));
  const log = [
    answer('default/stat/sysinfo', [{ version: '9.3.45' }]),
    answer('default/stat/device', [sw('a', 1, { port_table: ports })]),
    answer('default/rest/networkconf', [
      { _id: 'n1', name: 'Uffici', purpose: 'corporate', site_id: 's-a' },
    ]),
    answer('k3x9/stat/device', [sw('b', 2, { state: 0 })], 'Magazzino (vecchio)'),
    answer(
      'k3x9/stat/sta',
      [{ mac: '02:00:5e:13:10:01', is_wired: true, sw_mac: '02:00:5e:13:00:02', sw_port: 7 }],
      'Magazzino (vecchio)',
    ),
    'CTRL (Sede) # GET /api/s/default/rest/routing\nnon è JSON\n',
  ].join('');
  const site = read(renderUnifiApi(log)!);
  const live = readShowFile(site.lines).state;

  it('is read all the same', () => {
    expect(site.detection.hostname?.value).toBe('CTRL');
    expect(site.model.contexts.map((c) => c.name)).toEqual(['Sede', 'Magazzino (vecchio)']);
    const [first, second] = site.model.managedSwitches!;
    // An unknown model: the ports are those the switch says it has.
    expect(first!.ports.map((p) => p.name)).toEqual(['Port 1', 'Port 2', 'Port 3']);
    expect(second!.context).toBe('Magazzino (vecchio)');
    expect(live.managedSwitches.map((s) => s.status)).toEqual(['up', 'down']);
    expect(live.ports).toEqual([]);
    // Without a table of addresses, the clients say where they are.
    expect(live.switchMacs).toMatchObject([{ switch: 'ESEMPIO1302', port: 'Port 7' }]);
  });

  it('is not taken for something else', () => {
    expect(renderUnifiApi('CTRL (Sede) # GET /api/s/default/stat/device\n<html>\n')).toBeNull();
    const { texts } = loadFiles([
      { name: 'a.txt', bytes: new TextEncoder().encode('CTRL (Sede) # GET /api/v2/monitor/x\n{}') },
    ]);
    expect(texts[0]!.rendered).toBeUndefined();
  });
});
