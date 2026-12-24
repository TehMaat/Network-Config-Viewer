import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildModel,
  correlate,
  loadFiles,
  modelHints,
  readShowFile,
  renderCentralApi,
  splitLines,
  ssidsOf,
} from '../src';
import { readSample, sampleModel } from './helpers';

// The access points with AOS 10 of a site of Aruba Central (#120): the plant, with three of them on
// the ports of its access switch, one of which is off.

const raw = readSample('aruba-central/stabilimento_api.txt');
const text = new TextDecoder().decode(raw);

function read(rendered: string) {
  const lines = splitLines(rendered);
  const analysis = analyzeText(rendered);
  const model = buildModel(lines, analysis.tree, modelHints(analysis.detection))!;
  return { lines, detection: analysis.detection, model, ...readShowFile(lines) };
}
const { lines, detection, model, state, outputs } = read(renderCentralApi(text)!);
const wireless = model.wireless!;

const BASE = '/network-monitoring/v1';
const answer = (path: string, body: unknown) =>
  `Sede # GET ${BASE}/${path}\n${JSON.stringify(body)}\n`;
/** A site with one access point, "AP-1", that sends these networks. */
const site = (wlans: object[], topology?: object, more = '') =>
  read(
    renderCentralApi(
      answer('aps?limit=1000&filter=siteId%20eq%20%27' + '7%27', {
        items: [{ serialNumber: 'S1', deviceName: 'AP-1', status: 'ONLINE', siteName: 'Sede 7' }],
      }) +
        (topology ? answer('topology/7', topology) : '') +
        answer('aps/S1/wlans?limit=1000', { items: wlans }) +
        more,
    )!,
  );

describe('the answers of Aruba Central', () => {
  it('are shown in order, and the file stays as it is', () => {
    const { texts } = loadFiles([{ name: 'Stabilimento.txt', bytes: raw }]);
    expect(texts[0]!.rendered).toBe('central-api');
    expect(texts[0]!.bytes).toEqual(raw);
    expect(texts[0]!.decoded.text).toBe(renderCentralApi(text));
    expect(renderCentralApi(text.replaceAll('\n', '\r\n'))).toBe(renderCentralApi(text));
    expect(renderCentralApi(`Sede # GET ${BASE}/topology/7\nnon JSON\n`)).toBeNull();
  });

  it('are recognised, with the name of the site', () => {
    expect(detection).toMatchObject({
      kind: { value: 'config' },
      vendor: { value: 'hpe' },
      os: { value: 'aruba-central' },
      hostname: { value: 'Stabilimento' },
    });
    expect(outputs.map((o) => [o.command, o.read])).toEqual([
      ['GET site/aps', true],
      ['GET site/clients', true],
    ]);
    expect(model.coverage.unknownLines).toEqual([]);
  });
});

describe('the access points of a site', () => {
  it('have their switch and their networks', () => {
    expect(wireless.accessPoints).toMatchObject([
      {
        name: 'AP-ST-01',
        serial: 'CNSTAP0001',
        model: 'AP-635',
        version: '10.7.2.0',
        ip: '10.50.99.41',
        uplink: { device: 'SW-ST-ACC1', port: '1/1/15', localPort: 'eth0' },
        ssids: ['AZIENDA', 'PRODUZIONE', 'OSPITI'],
      },
      { name: 'AP-ST-02', uplink: { port: '1/1/16' }, ssids: ['PRODUZIONE', 'OSPITI'] },
      { name: 'AP-ST-03', uplink: { port: '1/1/17' }, ssids: [] },
    ]);
    const [from] = wireless.accessPoints[0]!.src[0]!;
    expect(lines[from]).toContain('CNSTAP0001');
    expect(ssidsOf(model, wireless.accessPoints[1]!).map((s) => s.ssid)).toEqual([
      'PRODUZIONE',
      'OSPITI',
    ]);
  });

  it('have networks on the switch, or in a tunnel to a gateway', () => {
    expect(wireless.ssids).toMatchObject([
      { ssid: 'AZIENDA', security: 'wpa3 enterprise', vlanId: 10, localBridging: true },
      { ssid: 'PRODUZIONE', security: 'wpa2 personal', vlanId: 30, band: '2.4GHz, 5GHz' },
      { ssid: 'OSPITI', security: 'captive', vlanId: 200, localBridging: false },
    ]);
  });

  it('say which are on, and who is on them', () => {
    expect(state.accessPoints.map((a) => [a.name, a.clients])).toEqual([
      ['AP-ST-01', 3],
      ['AP-ST-02', 1],
    ]);
    // Not the printer, which is on a cable.
    expect(state.wifiClients.map((c) => [c.name, c.network, c.accessPoint])).toEqual([
      ['NB-ST-01', 'AZIENDA', 'AP-ST-01'],
      ['TABLET-LINEA-1', 'PRODUZIONE', 'AP-ST-01'],
      ['telefono-ospite', 'OSPITI', 'AP-ST-01'],
      ['TABLET-LINEA-3', 'PRODUZIONE', 'AP-ST-02'],
    ]);
  });

  it('are on the map with the ports they are on, and the VLANs these lack', () => {
    const plant = { hostname: 'Stabilimento', file: '1', model, state };
    const sw = sampleModel('aruba-cx/sw-st-acc1-6300m-aoscx-10.13.txt');
    const both = correlate([plant, { hostname: 'SW-ST-ACC1', file: '2', model: sw }]);
    expect(both.devices.map((d) => [d.hostname, d.type])).toContainEqual([
      'Stabilimento',
      'wireless',
    ]);
    expect(both.externals.filter((e) => e.kind === 'ap-group')).toEqual([]);
    const cables = both.links.filter((l) => l.kind === 'cable');
    expect(cables.map((l) => [l.a.interface, l.b.interface].sort())).toEqual([
      ['1/1/15', 'AP-ST-01'],
      ['1/1/16', 'AP-ST-02'],
      ['1/1/17', 'AP-ST-03'],
    ]);
    // The guests are in a tunnel: their VLAN is not on the switch, and it is no problem.
    expect(both.problems.filter((p) => p.code === 'wifi-vlans')).toEqual([]);

    const port = sw.interfaces.find((i) => i.name === '1/1/16')!;
    const less = {
      ...sw,
      interfaces: sw.interfaces.map((i) =>
        i === port
          ? {
              ...i,
              switchport: {
                ...i.switchport!,
                allowed: { all: false, ranges: [{ from: 10, to: 10 }] },
              },
            }
          : i,
      ),
    };
    const { problems } = correlate([plant, { hostname: 'SW-ST-ACC1', file: '2', model: less }]);
    expect(problems.filter((p) => p.code === 'wifi-vlans')).toMatchObject([
      {
        devices: ['sw-st-acc1', 'stabilimento'],
        values: { ap: 'AP-ST-02', vlans: '30 (PRODUZIONE)' },
      },
    ]);
  });

  it('are on the map also when nobody has read their switch', () => {
    const topology = {
      devices: [
        { serial: 'S1', name: 'AP-1', type: 'Access Point' },
        { serial: 'S2', name: 'AP-2', type: 'Access Point' },
        {
          serial: 'tpd_02005e000001',
          mac: '02:00:5e:00:00:01',
          name: 'switch-altro',
          type: 'Third Party',
        },
      ],
      links: [
        // A mesh is not a cable.
        { from: 'S2', to: 'S1', fromPortList: [], toPortList: [] },
        {
          from: 'S1',
          to: 'tpd_02005e000001',
          fromPortList: [{ name: 'eth0' }],
          toPortList: [{ name: '7' }],
        },
      ],
    };
    const { model: own } = site([], topology);
    expect(own.wireless!.accessPoints[0]!.uplink).toMatchObject({
      mac: '02:00:5e:00:00:01',
      port: '7',
      localPort: 'eth0',
    });
    const { externals, links } = correlate([{ hostname: 'Sede 7', file: '1', model: own }]);
    expect(externals).toMatchObject([{ kind: 'neighbor', label: 'switch-altro' }]);
    expect(links).toHaveLength(1);
  });

  it('can say little', () => {
    const { model: own, detection: found } = site([
      { wlanName: 'A', securityLevel: 'Open', vlan: '10,20', status: 'ENABLED' },
      { wlanName: 'B', status: 'DISABLED' },
      { securityLevel: 'Open' },
    ]);
    expect(found.hostname?.value).toBe('Sede 7');
    expect(own.wireless!.ssids).toMatchObject([
      { ssid: 'A', security: 'open', vlanId: 10, otherVlans: [20], localBridging: true },
      { ssid: 'B', disabled: true },
    ]);
    expect(own.wireless!.accessPoints).toMatchObject([{ name: 'AP-1' }]);
  });
});
