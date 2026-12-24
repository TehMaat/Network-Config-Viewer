// What a FortiGate and a FortiManager say with their API (#112): the state in the JSON of the
// FortiGate, and an ADOM read as policies and objects of FortiOS. All the values are invented.
import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildModel,
  cleanupReport,
  commandId,
  modelHints,
  policyHitsOf,
  readShowFile,
  splitLines,
} from '../src';
import { readSampleText } from './helpers';

const model = (text: string, file?: string) => {
  const lines = splitLines(text);
  const { tree, detection } = analyzeText(text);
  const hints = { ...modelHints(detection), ...(file ? { file } : {}) };
  return { lines, detection, model: buildModel(lines, tree, hints) };
};
const answer = (results: unknown) =>
  JSON.stringify({ http_method: 'GET', results, status: 'success', version: 'v7.4.4' });
const state = (...calls: [prompt: string, path: string, results: unknown][]) =>
  readShowFile(
    splitLines(
      calls
        .map(
          ([prompt, path, results]) =>
            `${prompt} # GET /api/v2/monitor/${path}\n${answer(results)}`,
        )
        .join('\n'),
    ),
  ).state;

describe('the API of a FortiGate', () => {
  it('knows its calls, with or without their parameters', () => {
    expect(commandId('GET /api/v2/monitor/router/ipv4?vdom=OFFICE')).toBe(
      'GET /api/v2/monitor/router/ipv4',
    );
    expect(commandId('GET /api/v2/monitor/firewall/policy-lookup')).toBeUndefined();
    expect(commandId('GET /api/v2/cmdb/firewall/policy')).toBeUndefined();
  });

  it('says the state in the terms of the commands', () => {
    const { state } = readShowFile(splitLines(readSampleText('show/fgt-br2_api.txt')));
    expect(state).toMatchObject({
      hostname: 'FGT-BR2',
      version: '7.4.4',
      model: 'FortiGate-60F',
      serials: ['FGT60FTK20000022'],
    });
    expect(state.tunnels.map((t) => `${t.name} ${t.selectorsUp}/${t.selectorsTotal}`)).toEqual([
      'HUB-WAN1 1/1',
      'HUB-WAN2 0/1',
    ]);
    expect(state.bgp.map((b) => `${b.neighbor} ${b.remoteAs} ${b.state}`)).toEqual([
      '10.255.1.254 65000 Established',
      '10.255.2.254 65000 Active',
    ]);
    expect(state.sla.map((s) => `${s.healthCheck} ${s.member} ${s.alive} ${s.slaMap}`)).toEqual([
      'INTERNET wan1 true 1',
      'INTERNET wan2 true 1',
      'HUB HUB-WAN1 true 1',
      'HUB HUB-WAN2 false 0',
    ]);
    expect(state.routes.filter((r) => r.code === 'B')).toHaveLength(5);
    expect(state.ports.filter((p) => p.status === 'up').map((p) => p.name)).toEqual([
      'wan1',
      'wan2',
      'internal1',
    ]);
    // The rule at the end, with number 0, is not one of the configuration.
    expect(state.policyHits.map((h) => [h.policy, h.hits, h.lastHit])).toEqual([
      [1, 402118, '2025-10-29 10:19:55'],
      [2, 88120, '2025-10-29 10:19:48'],
      [3, 5120, '2025-10-29 09:20:00'],
      [4, 0, undefined],
    ]);
  });

  it('keeps the VDOM of every answer', () => {
    const { routes, policyHits } = state(
      ['FGT-HQ (root)', 'firewall/policy?vdom=root', [{ policyid: 1, hit_count: 5 }]],
      ['FGT-HQ (OFFICE)', 'firewall/policy?vdom=OFFICE', [{ policyid: 1, hit_count: 9 }]],
      [
        'FGT-HQ (OFFICE)',
        'router/ipv4?vdom=OFFICE',
        [{ ip_version: 4, type: 'ospf', ip_mask: '10.0.0.0/8', gateway: '192.0.2.1' }],
      ],
    );
    expect(policyHits.map((h) => `${h.context} ${h.hits}`)).toEqual(['root 5', 'OFFICE 9']);
    expect(routes).toMatchObject([{ code: 'O', context: 'OFFICE', gateway: '192.0.2.1' }]);
  });

  it('reads the managed switches, their devices and the neighbours', () => {
    const got = state(
      [
        'FGT-01',
        'switch-controller/managed-switch/status',
        [
          {
            serial: 'S124EP0000000001',
            switch_id: 'SW-1',
            status: 'Connected',
            state: 'Authorized',
          },
          { serial: 'S124EP0000000002', switch_id: 'SW-2', status: 'Disconnected' },
        ],
      ],
      [
        'FGT-01',
        'switch-controller/detected-device',
        [{ mac: '00:00:5E:00:53:0A', switch_id: 'SW-1', port_name: 'port3', vlan_id: 20 }],
      ],
      [
        'FGT-01',
        'network/lldp/neighbors',
        [
          {
            port_name: 'port1',
            system_name: 'SW-CORE',
            port_id: 'Gi1/0/1',
            addresses: [{ type: 'ipv4', address: '192.0.2.9' }],
          },
        ],
      ],
    );
    expect(got.managedSwitches.map((s) => `${s.serial} ${s.name} ${s.status}`)).toEqual([
      'S124EP0000000001 SW-1 up',
      'S124EP0000000002 SW-2 down',
    ]);
    expect(got.switchMacs).toMatchObject([
      { switch: 'S124EP0000000001', mac: '00:00:5e:00:53:0a', port: 'port3', vlan: 20 },
    ]);
    expect(got.neighbors).toMatchObject([
      { local: 'port1', device: 'SW-CORE', port: 'Gi1/0/1', ip: '192.0.2.9' },
    ]);
  });

  it('is a configuration with its state in the same file', () => {
    const config = readSampleText('fortigate/fgt-br2-60f-fortios-7.4.conf');
    const calls = readSampleText('show/fgt-br2_api.txt');
    const at = calls.indexOf('FGT-BR2 # GET /api/v2/monitor/system/interface');
    for (const call of [
      'GET /api/v2/monitor/system/config/backup?destination=file&scope=global',
      'POST /api/v2/monitor/system/config/backup',
    ]) {
      const log = `${calls.slice(0, at)}FGT-BR2 (global) # ${call}\n${config}\n${calls.slice(at)}`;
      const read = model(log);
      expect(read.detection).toMatchObject({
        kind: { value: 'config' },
        os: { value: 'fortios' },
        hostname: { value: 'FGT-BR2' },
      });
      const alone = model(config).model!;
      expect(read.model!.contexts[0]!.policies.map((p) => p.name)).toEqual(
        alone.contexts[0]!.policies.map((p) => p.name),
      );
      const { state } = readShowFile(read.lines);
      expect(policyHitsOf(state, read.model!, 'root').get(1)?.hits).toBe(402118);
    }
  });

  it('takes nothing from an answer cut in the middle, or that is something else', () => {
    const lines = ['FGT-01 # GET /api/v2/monitor/router/ipv4', '{"results":[{"ip_mask":'];
    expect(readShowFile(lines).state.routes).toEqual([]);
    expect(readShowFile([lines[0]!, '{"status":"error"}']).outputs[0]!.read).toBe(false);
  });
});

describe('a FortiManager', () => {
  const SAMPLE = readSampleText('fortimanager/fmg-hq_root.txt');

  it('has a context for every package, with the objects of the ADOM', () => {
    const { model: m } = model(SAMPLE);
    expect(m!.contexts.map((c) => `${c.name} ${c.policies.length}`)).toEqual([
      'Filiali/Standard 5',
      'Sede OFFICE 3',
    ]);
    const [first, second] = m!.contexts;
    expect(first!.addresses).toEqual(second!.addresses);
    expect(second!.natRules).toMatchObject([{ translatedSource: { names: ['POOL-OFFICE'] } }]);
    expect(m!.interfaces).toEqual([]);
    expect(m!.manager!.values.map((v) => `${v.name} ${v.device} ${v.value}`)).toEqual([
      'LAN-LOCALE FGT-BR1 10.21.0.0/16',
      'LAN-LOCALE FGT-BR2 10.22.0.0/16',
    ]);
  });

  it('leads every element to its own characters', () => {
    const text = splitLines(SAMPLE).join('\n');
    const { model: m } = model(SAMPLE, 'f1');
    const of = ({
      src,
    }: {
      src: readonly (readonly [number, number, { from: number; to: number }?])[];
    }) => JSON.parse(text.slice(src[0]![2]!.from, src[0]![2]!.to)) as Record<string, unknown>;
    for (const c of m!.contexts) {
      for (const p of c.policies) expect(of(p)).toMatchObject({ policyid: p.id, name: p.name });
      for (const a of c.addresses) if (!a.builtin) expect(of(a)['name']).toBe(a.name);
    }
    for (const d of m!.manager!.devices) expect(of(d)['sn']).toBe(d.serial);
  });

  it('judges the objects once, with the uses of every package', () => {
    const { model: m, lines } = model(SAMPLE);
    const { findings } = cleanupReport(m!, lines);
    expect(findings.map((f) => `${f.code} ${f.context ?? '-'} ${f.subject.name}`)).toEqual([
      'policy-shadowed Filiali/Standard DNS-verso-DC',
      'policy-no-log Filiali/Standard Ospiti-verso-Portale',
      'object-unused - SRV-FAX',
      'policy-disabled Filiali/Standard Ospiti-verso-Portale',
    ]);
  });

  it('has a name of its own for every ADOM, and is read whatever the names are', () => {
    const odd = 'Pacchetto "nuovo" \\ 1';
    const call = (url: string, data: unknown) =>
      `FMG-01 (Clienti) # get ${url}\n${JSON.stringify({ result: [{ status: { code: 0 }, data }] }, null, 2)}`;
    const text = [
      call('/pm/pkg/adom/Clienti', [
        { name: odd, type: 'pkg' },
        { name: 'Vuoto', type: 'pkg' },
      ]),
      call('/pm/config/adom/Clienti/obj/firewall/address', [
        { name: odd, type: 'ipmask', subnet: ['192.0.2.0', '255.255.255.0'], comment: 'a\nend\nb' },
      ]),
      call(`/pm/config/adom/Clienti/pkg/${odd}/firewall/policy`, [
        {
          policyid: 7,
          name: odd,
          srcaddr: [odd],
          dstaddr: ['all'],
          service: ['ALL'],
          action: 'accept',
        },
      ]),
      'FMG-01 (Clienti) # get /pm/config/adom/Clienti/obj/firewall/vip',
      '{"result":[{"data":[{"name":"cut"',
    ].join('\n');
    const { detection, model: m } = model(text);
    expect(detection.hostname!.value).toBe('FMG-01_Clienti');
    expect(m!.contexts.map((c) => c.name)).toEqual([odd, 'Vuoto']);
    expect(m!.contexts[0]!.policies).toMatchObject([{ id: 7, name: odd, srcaddr: [odd] }]);
    expect(m!.contexts[1]!.policies).toEqual([]);
    expect(m!.contexts[1]!.addresses.find((a) => a.name === odd)).toMatchObject({
      subnet: { ip: '192.0.2.0', prefix: 24 },
    });
    expect(m!.coverage.unknown).toBeGreaterThan(0);
  });
});
