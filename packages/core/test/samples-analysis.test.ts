import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  cleanupReport,
  compareModels,
  isCertain,
  lookupFirewall,
  lookupSwitch,
  type Flow,
  type FirewallLookup,
  type SwitchLookup,
  type CleanupReport,
} from '../src';
import { SAMPLES_DIR, readSampleText, sampleClient, sampleFiles, sampleModel } from './helpers';

// The flows to try on the samples and their cleanup reports (#20), with the answers expected in a compact form that can
// be read and checked by hand. After a deliberate change of the lookup or of a sample, rewrite
// it with NCV_UPDATE_EXPECTED=1 npx vitest run test/samples-analysis.test.ts and review the diff.
const EXPECTED = join(SAMPLES_DIR, 'expected-analysis.json');
const update = process.env.NCV_UPDATE_EXPECTED === '1';

interface Case {
  name: string;
  device: string;
  context?: string;
  flow: Flow;
}

const tcp = (source: string, destination: string, port: number, extra: Partial<Flow> = {}) => ({
  source,
  destination,
  protocol: 6,
  port,
  ...extra,
});

const VERSIONS: [string, string][] = [
  ['versioni/fgt-br1-60f-fortios-7.0_2025-05-12.conf', 'fortigate/fgt-br1-60f-fortios-7.0.conf'],
  [
    'versioni/sw-hq-core-c9300-iosxe-17.12-stack_2025-06-30.txt',
    'cisco-ios/sw-hq-core-c9300-iosxe-17.12-stack.txt',
  ],
];

const CASES: Case[] = [
  {
    name: 'Ospiti della sede verso Internet: la policy route li manda su wan2',
    device: 'FGT-HQ',
    context: 'OFFICE',
    flow: tcp('10.10.50.20', '93.184.216.34', 443),
  },
  {
    name: 'Posta da Internet al server della sede, tramite il VIP',
    device: 'FGT-HQ',
    context: 'OFFICE',
    flow: tcp('198.51.100.200', '203.0.113.3', 25),
  },
  {
    name: 'Sede verso la filiale 1, con la tabella di routing degli show',
    device: 'FGT-HQ',
    context: 'OFFICE',
    flow: tcp('10.10.10.5', '10.21.10.9', 445),
  },
  {
    name: 'Stampa dalla filiale 1 verso la sede',
    device: 'FGT-HQ',
    context: 'OFFICE',
    flow: tcp('10.21.10.5', '10.10.10.9', 9100),
  },
  {
    name: 'Assistenza remota da Internet verso la rete di gestione',
    device: 'FGT-HQ',
    context: 'OFFICE',
    flow: tcp('198.51.100.50', '10.10.99.10', 22),
  },
  {
    name: 'Sede verso il server web della DMZ, nella VDOM DMZ',
    device: 'FGT-HQ',
    context: 'DMZ',
    flow: tcp('10.10.10.5', '172.16.10.10', 443),
  },
  {
    name: 'Filiale 1 verso il server di posta della sede, sull’overlay SD-WAN',
    device: 'FGT-BR1',
    flow: tcp('10.21.10.5', '10.10.100.25', 443),
  },
  {
    name: 'Campus verso la filiale 1, senza la tabella di routing',
    device: 'FGT-CAMPUS',
    flow: tcp('10.30.10.5', '10.21.10.9', 443),
  },
  {
    name: 'Ospiti del centro stella verso il DNS del datacenter',
    device: 'SW-HQ-CORE',
    flow: { source: '10.10.70.20', destination: '10.40.100.53', protocol: 17, port: 53 },
  },
  {
    name: 'Ospiti del centro stella verso una rete interna',
    device: 'SW-HQ-CORE',
    flow: tcp('10.10.70.20', '10.10.10.5', 443),
  },
  {
    name: 'Server della sede verso un PC, dalla porta del server',
    device: 'SW-HQ-CORE',
    flow: tcp('10.10.100.20', '10.10.10.5', 3389, {
      sourcePort: 51000,
      ingress: 'GigabitEthernet1/0/1',
    }),
  },
];

function firewallSummary(r: FirewallLookup) {
  const d = r.decision;
  return {
    verdict: r.verdict,
    certain: isCertain(r),
    decision: d.kind === 'policy' ? `policy ${d.policy.id}` : d.kind,
    ingress: `${r.ingress.interfaces.join(', ')} (${r.ingress.how})`,
    ...(r.vip ? { vip: `${r.vip.vip.name} → ${r.vip.destination}` } : {}),
    egress: `${r.egress.interfaces.join(', ')} (${r.egress.how})`,
    steps: r.steps.map((s) => `${s.policy.id} ${s.result}`),
    notes: r.notes.map((n) => n.code),
  };
}

function switchSummary(r: SwitchLookup) {
  return {
    verdict: r.verdict,
    certain: r.certain,
    decision: r.decision.kind,
    ingress: `${r.ingress.interfaces.join(', ')} (${r.ingress.how})`,
    egress: `${r.egress.interfaces.join(', ')} (${r.egress.how})`,
    acls: r.points.map((p) => {
      const d = p.lookup?.decision;
      const by = d?.kind === 'entry' ? `entry ${d.entry.seq}` : (d?.kind ?? 'missing');
      return `${p.interface} ${p.direction} ${p.name}: ${p.lookup?.verdict ?? '-'} (${by})`;
    }),
    notes: r.notes.map((n) => n.code),
  };
}

function cleanupSummary(r: CleanupReport) {
  return {
    notJudged: r.notJudged,
    findings: r.findings.map((f) => {
      const s = f.subject;
      const subject =
        s.kind === 'policy'
          ? `policy ${s.id}`
          : s.kind === 'acl-entry'
            ? `${s.acl} ${s.text}`
            : `${s.kind} ${s.name}`;
      const related = f.related.map((x) =>
        x.kind === 'policy' ? x.id : x.kind === 'acl-entry' ? (x.id ?? x.text) : x.name,
      );
      return [
        f.severity,
        f.code,
        f.context ? `(${f.context})` : '',
        subject,
        related.length > 0 ? `← ${related.join(', ')}` : '',
        f.names ? `[${f.names.join(', ')}]` : '',
      ]
        .filter((x) => x)
        .join(' ');
    }),
  };
}

describe('Analyses of the samples', () => {
  it('gives the expected answers', () => {
    const client = sampleClient();
    const lookups: Record<string, unknown> = {};
    for (const c of CASES) {
      const device = client.find((d) => d.hostname === c.device);
      if (!device) throw new Error(`no device ${c.device}`);
      const result =
        device.model.vendor === 'fortinet'
          ? firewallSummary(lookupFirewall(device.model, c.context ?? 'root', c.flow, device.state))
          : switchSummary(lookupSwitch(device.model, c.flow, device.state));
      lookups[c.name] = {
        device: c.device,
        ...(c.context ? { context: c.context } : {}),
        flow: c.flow,
        result,
      };
    }
    const cleanup: Record<string, unknown> = {};
    for (const rel of sampleFiles()) {
      if (!/^(fortigate|cisco-ios|cisco-sb)\//.test(rel)) continue;
      const model = sampleModel(rel);
      cleanup[rel] = cleanupSummary(cleanupReport(model, readSampleText(rel).split(/\r?\n/)));
    }
    // The previous versions of the samples against the current ones (#29).
    const compare: Record<string, string[]> = {};
    for (const [before, after] of VERSIONS) {
      const r = compareModels(sampleModel(before), sampleModel(after));
      compare[`${before} → ${after}`] = r.changes.map(
        (c) =>
          `${c.kind} ${c.section}${c.context && c.context !== 'root' && c.context !== 'default' ? ` (${c.context})` : ''} ${c.key}${c.fields.map((f) => ` · ${f.field}: ${f.before || '—'} → ${f.after || '—'}`).join('')}`,
      );
    }
    const summary = { lookups, cleanup, compare };
    if (update) writeFileSync(EXPECTED, `${JSON.stringify(summary, null, 2)}\n`);
    const expected = JSON.parse(readFileSync(EXPECTED, 'utf8')) as unknown;
    expect(summary).toEqual(expected);
  });
});
