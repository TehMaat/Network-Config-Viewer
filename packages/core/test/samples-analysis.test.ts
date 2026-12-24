import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  cleanupReport,
  withHits,
  compareModels,
  correlate,
  hostKey,
  isCertain,
  isFirewall,
  lookupFirewall,
  lookupPath,
  lookupSwitch,
  type Flow,
  type FirewallLookup,
  type FlowPath,
  type PathLookup,
  type PathOptions,
  type SwitchLookup,
  type CleanupReport,
  type FindingHits,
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
  ['versioni/er-br10-er4-edgeos-2.0_2025-09-15.boot', 'ubiquiti/er-br10-er4-edgeos-2.0.txt'],
];

const CASES: Case[] = [
  {
    name: 'Uffici della filiale 14 verso le condivisioni della 15: le regole della VPN (Meraki)',
    device: 'MX-BR14',
    flow: tcp('10.35.10.21', '10.36.10.21', 445),
  },
  {
    name: 'Ospiti della filiale 14 verso i server: dipende dall’SSID, poi la ACL degli switch (Meraki)',
    device: 'MX-BR14',
    flow: tcp('10.35.30.15', '10.35.40.10', 443),
  },
  {
    name: 'Telefoni della filiale 14 verso Internet: un nome che non si sa, poi il divieto (Meraki)',
    device: 'MX-BR14',
    flow: tcp('10.35.20.21', '198.51.100.99', 443),
  },
  {
    name: 'Da Internet al portale della filiale 14, sull’indirizzo comune dei due firewall (Meraki)',
    device: 'MX-BR14',
    flow: tcp('198.51.100.200', '192.0.2.210', 443),
  },
  {
    name: 'Uffici della filiale 13 verso i server in SSH: la Switch ACL (Omada)',
    device: 'ER-BR13',
    flow: tcp('10.34.10.101', '10.34.40.10', 22),
  },
  {
    name: 'Ospiti della filiale 13 verso gli uffici: dipende dall’SSID, poi l’isolamento (Omada)',
    device: 'ER-BR13',
    flow: tcp('10.34.30.111', '10.34.10.101', 80),
  },
  {
    name: 'Da Internet al portale della filiale 13, con la porta cambiata dal port forward (Omada)',
    device: 'ER-BR13',
    flow: tcp('198.51.100.200', '192.0.2.194', 8443),
  },
  {
    name: 'Da Internet al web della DMZ della filiale 4: un-NAT dell’indirizzo pubblico (ASA)',
    device: 'FW-BR4',
    flow: tcp('198.51.100.200', '192.0.2.51', 443),
  },
  {
    name: 'Uffici della filiale 4 verso Internet, con il PAT sull’interfaccia (ASA)',
    device: 'FW-BR4',
    flow: tcp('10.24.10.20', '198.51.100.80', 443),
  },
  {
    name: 'Uffici della filiale 4 verso la sede, senza NAT (ASA)',
    device: 'FW-BR4',
    flow: tcp('10.24.10.20', '10.10.10.5', 445),
  },
  {
    name: 'Ospiti della filiale 4 verso il web della DMZ: la regola che lo permette è oscurata (ASA)',
    device: 'FW-BR4',
    flow: tcp('10.24.20.30', '10.24.30.10', 80),
  },
  {
    name: 'Da Internet al web della filiale 5: NAT statico dell’oggetto (Check Point)',
    device: 'fw-br5',
    flow: tcp('198.51.100.200', '192.0.2.68', 443),
  },
  {
    name: 'Uffici della filiale 5 verso la sede, nella community VPN (Check Point)',
    device: 'fw-br5',
    flow: tcp('10.25.10.20', '10.10.10.5', 445),
  },
  {
    name: 'Ospiti della filiale 5 verso Internet in HTTPS: layer in linea Ospiti (Check Point)',
    device: 'fw-br5',
    flow: tcp('10.25.20.30', '198.51.100.80', 443),
  },
  {
    name: 'Ospiti della filiale 5 verso Internet in SSH: la cleanup del layer Ospiti (Check Point)',
    device: 'fw-br5',
    flow: tcp('10.25.20.30', '198.51.100.80', 22),
  },
  {
    name: 'Da Internet al web della filiale 6: DNAT, poi la regola sulla destinazione originale (Sophos)',
    device: 'FW-BR6',
    flow: tcp('198.51.100.200', '192.0.2.83', 443),
  },
  {
    name: 'Uffici della filiale 6 verso la sede, nella zona VPN e senza NAT (Sophos)',
    device: 'FW-BR6',
    flow: tcp('10.26.10.20', '10.10.10.5', 445),
  },
  {
    name: 'Ospiti della filiale 6 verso Internet: il NAT legato alla regola (Sophos)',
    device: 'FW-BR6',
    flow: tcp('10.26.20.30', '198.51.100.80', 443),
  },
  {
    name: 'Uffici della filiale 6 verso Internet: MASQ sull’indirizzo di Port2 (Sophos)',
    device: 'FW-BR6',
    flow: tcp('10.26.10.20', '198.51.100.80', 443),
  },
  {
    name: 'Da Internet al web della filiale 7: destination NAT con la porta, poi la policy sulla porta nuova (Junos)',
    device: 'FW-BR7',
    flow: tcp('198.51.100.200', '192.0.2.99', 443),
  },
  {
    name: 'Da Internet all’FTP della filiale 7: static NAT, ma la policy è disattivata (Junos)',
    device: 'FW-BR7',
    flow: tcp('198.51.100.200', '192.0.2.100', 21),
  },
  {
    name: 'Uffici della filiale 7 verso la sede, nella zona vpn e senza NAT (Junos)',
    device: 'FW-BR7',
    flow: tcp('10.27.10.20', '10.10.10.5', 445),
  },
  {
    name: 'Uffici della filiale 7 verso Internet: source NAT sull’interfaccia (Junos)',
    device: 'FW-BR7',
    flow: tcp('10.27.10.20', '198.51.100.80', 443),
  },
  {
    name: 'Server FTP della filiale 7 verso Internet: esce con l’indirizzo dello static NAT (Junos)',
    device: 'FW-BR7',
    flow: tcp('10.27.30.20', '198.51.100.80', 443),
  },
  {
    name: 'Ospiti della filiale 7 verso gli uffici: la policy globale li blocca (Junos)',
    device: 'FW-BR7',
    flow: tcp('10.27.20.30', '10.27.10.20', 445),
  },
  {
    name: 'Da Internet al web della filiale 8: port forward con la porta, poi la regola sulla porta nuova (pfSense)',
    device: 'fw-br8',
    flow: tcp('198.51.100.200', '192.0.2.115', 443),
  },
  {
    name: 'Da Internet all’FTP della filiale 8: NAT 1:1, ma la regola è disattivata (pfSense)',
    device: 'fw-br8',
    flow: tcp('198.51.100.200', '192.0.2.116', 21),
  },
  {
    name: 'Uffici della filiale 8 verso la sede, nell’interfaccia IPsec e senza NAT (pfSense)',
    device: 'fw-br8',
    flow: tcp('10.28.10.20', '10.10.10.5', 445),
  },
  {
    name: 'Uffici della filiale 8 verso Internet: NAT in uscita automatico sull’indirizzo WAN (pfSense)',
    device: 'fw-br8',
    flow: tcp('10.28.10.20', '198.51.100.80', 443),
  },
  {
    name: 'Server FTP della filiale 8 verso Internet: esce con l’indirizzo del NAT 1:1 (pfSense)',
    device: 'fw-br8',
    flow: tcp('10.28.30.20', '198.51.100.80', 443),
  },
  {
    name: 'Ospiti della filiale 8 verso Internet: la regola manuale del NAT in uscita (pfSense)',
    device: 'fw-br8',
    flow: tcp('10.28.20.30', '198.51.100.80', 443),
  },
  {
    name: 'Ospiti della filiale 8 verso la posta di Internet: la regola floating li blocca (pfSense)',
    device: 'fw-br8',
    flow: tcp('10.28.20.30', '198.51.100.80', 25),
  },
  {
    name: 'Da Internet al web della filiale 9: port forward sull’indirizzo WAN, il blocco geoip resta incerto (OPNsense)',
    device: 'fw-br9',
    flow: tcp('198.51.100.200', '192.0.2.130', 443),
  },
  {
    name: 'Uffici della filiale 9 verso la sede, nel tunnel di swanctl (OPNsense)',
    device: 'fw-br9',
    flow: tcp('10.29.10.20', '10.10.10.5', 445),
  },
  {
    name: 'Ospiti della filiale 9 verso gli uffici: fuori dalle reti private, quindi negato (OPNsense)',
    device: 'fw-br9',
    flow: tcp('10.29.20.30', '10.29.10.20', 443),
  },
  {
    name: 'Ospiti della filiale 9 verso un DNS esterno: la regola floating senza quick (OPNsense)',
    device: 'fw-br9',
    flow: { source: '10.29.20.30', destination: '198.51.100.53', protocol: 17, port: 53 },
  },
  {
    name: 'Ping dalla DMZ agli uffici della filiale 9: la regola del gruppo di interfacce (OPNsense)',
    device: 'fw-br9',
    flow: { source: '10.29.30.10', destination: '10.29.10.20', protocol: 1, port: 8 },
  },
  {
    name: 'Da Internet al web della filiale 10: port forward con la porta cambiata (EdgeOS)',
    device: 'ER-BR10',
    flow: tcp('198.51.100.200', '192.0.2.146', 8443),
  },
  {
    name: 'Posta da Internet al relay della filiale 10: NAT di destinazione scritto a mano (EdgeOS)',
    device: 'ER-BR10',
    flow: tcp('198.51.100.200', '192.0.2.147', 25),
  },
  {
    name: 'Uffici della filiale 10 verso la sede, nella VTI (EdgeOS)',
    device: 'ER-BR10',
    flow: tcp('10.31.10.20', '10.10.10.5', 445),
  },
  {
    name: 'Ospiti della filiale 10 verso gli uffici: la regola verso le reti private (EdgeOS)',
    device: 'ER-BR10',
    flow: tcp('10.31.20.30', '10.31.10.20', 443),
  },
  {
    name: 'Ospiti della filiale 10 verso il DNS del router: le regole local (EdgeOS)',
    device: 'ER-BR10',
    flow: { source: '10.31.20.30', destination: '10.31.20.1', protocol: 17, port: 53 },
  },
  {
    name: 'Ospiti della filiale 10 verso l’SSH del router: la default-action delle regole local (EdgeOS)',
    device: 'ER-BR10',
    flow: tcp('10.31.20.30', '10.31.20.1', 22),
  },
  {
    name: 'IKE dalla sede al router della filiale 10 (EdgeOS)',
    device: 'ER-BR10',
    flow: { source: '203.0.113.2', destination: '192.0.2.146', protocol: 17, port: 500 },
  },
  {
    name: 'Risposta del web della DMZ agli uffici della filiale 10: le regole vedono anche le risposte (EdgeOS)',
    device: 'ER-BR10',
    flow: tcp('10.31.30.10', '10.31.10.20', 51000, { sourcePort: 443, reply: true }),
  },
  {
    name: 'Ospiti della sede verso Internet: la policy route li manda su wan2',
    device: 'FGT-HQ',
    context: 'OFFICE',
    flow: tcp('10.10.50.20', '198.51.100.80', 443),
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

// Flows followed across the sites (#30), there and back.
interface PathCase {
  name: string;
  flow: Flow;
  start?: PathOptions['start'];
}

const PATHS: PathCase[] = [
  {
    name: 'Sede verso la filiale 4, nel tunnel verso l’ASA',
    flow: tcp('10.10.10.20', '10.24.10.20', 445),
    start: { device: 'fgt-hq', context: 'OFFICE' },
  },
  {
    name: 'Sede verso la filiale 5, nel tunnel verso la community di Check Point',
    flow: tcp('10.10.10.20', '10.25.10.20', 445),
    start: { device: 'fgt-hq', context: 'OFFICE' },
  },
  {
    name: 'Sede verso la filiale 6, nel tunnel della zona VPN di Sophos',
    flow: tcp('10.10.10.20', '10.26.10.20', 445),
    start: { device: 'fgt-hq', context: 'OFFICE' },
  },
  {
    name: 'Sede verso la filiale 7, nel tunnel legato a st0.0 dell’SRX',
    flow: tcp('10.10.10.20', '10.27.10.20', 445),
    start: { device: 'fgt-hq', context: 'OFFICE' },
  },
  {
    name: 'Sede verso la filiale 8, nell’interfaccia IPsec di pfSense',
    flow: tcp('10.10.10.20', '10.28.10.20', 445),
    start: { device: 'fgt-hq', context: 'OFFICE' },
  },
  {
    name: 'Sede verso la filiale 9, nel tunnel swanctl di OPNsense',
    flow: tcp('10.10.10.20', '10.29.10.20', 445),
    start: { device: 'fgt-hq', context: 'OFFICE' },
  },
  {
    name: 'Sede verso la filiale 10, nella VTI dell’EdgeRouter',
    flow: tcp('10.10.10.20', '10.31.10.20', 445),
    start: { device: 'fgt-hq', context: 'OFFICE' },
  },
  {
    name: 'Da Internet al web della filiale 10, con la porta cambiata dal port forward',
    flow: tcp('198.51.100.200', '192.0.2.146', 8443),
  },
  {
    name: 'Uffici della filiale 10 verso il web della DMZ: passa, ma la regola della DMZ ferma le risposte',
    flow: tcp('10.31.10.20', '10.31.30.10', 443),
  },
  {
    name: 'Da Internet al web della filiale 8, con la porta cambiata dal port forward',
    flow: tcp('198.51.100.200', '192.0.2.115', 443),
  },
  {
    name: 'Da Internet al web della filiale 7, con la porta cambiata dal destination NAT',
    flow: tcp('198.51.100.200', '192.0.2.99', 443),
  },
  {
    name: 'Filiale 1 verso il server di posta della sede, sui due tunnel dell’overlay',
    flow: tcp('10.21.10.5', '10.10.100.25', 443),
  },
  {
    name: 'Sede verso la filiale 1: la stessa rete anche sulla porta dmz della filiale 2',
    flow: tcp('10.10.10.5', '10.21.10.9', 445),
  },
  {
    name: 'Sede verso il DNS del datacenter, nel tunnel statico e tra le VDOM',
    flow: { source: '10.10.10.5', destination: '10.40.100.53', protocol: 17, port: 53 },
    start: { device: 'fgt-hq', context: 'OFFICE' },
  },
  {
    name: 'Assistenza dalla sede al Wi-Fi ospiti del centro stella: passa ma non torna',
    flow: tcp('10.10.10.5', '10.10.70.20', 443),
    start: { device: 'fgt-hq', context: 'OFFICE' },
  },
  {
    name: 'Filiale 1 verso la filiale 2: scorciatoia ADVPN o passaggio dall’hub',
    flow: tcp('10.21.10.5', '10.22.10.9', 443),
  },
  {
    name: 'Ospiti del centro stella verso il DNS del datacenter: passa il centro stella, non la sede',
    flow: { source: '10.10.70.20', destination: '10.40.100.53', protocol: 17, port: 53 },
  },
  {
    name: 'Campus verso il server della sede, senza la tabella di routing',
    flow: tcp('10.30.10.5', '10.10.100.25', 443),
  },
  {
    name: 'Posta da Internet al server della sede, tramite il VIP',
    flow: tcp('198.51.100.200', '203.0.113.3', 25),
  },
  {
    name: 'Filiale 1 verso Internet',
    flow: tcp('10.21.10.5', '198.51.100.80', 443),
  },
];

function wayText(p: FlowPath): string[] {
  const hops = p.hops.map((h) => {
    const where = h.context && !['root', 'default'].includes(h.context) ? `/${h.context}` : '';
    const d = h.firewall?.decision;
    const decision = d
      ? d.kind === 'policy'
        ? ` policy ${d.policy.label ?? d.policy.id}`
        : ` ${d.kind}`
      : h.switch
        ? ` ${h.switch.decision.kind}`
        : '';
    const link = h.link ? ` via ${h.link.kind}${h.link.verified ? ' verified' : ''}` : '';
    const notes = h.notes.length > 0 ? ` [${h.notes.map((n) => n.code).join(', ')}]` : '';
    return `${h.hostname}${where} ${h.flow.ingress ?? '-'} > ${h.egress ?? '-'}: ${h.result}${decision}${link}${notes}`;
  });
  const e = p.end;
  const detail =
    'interface' in e ? ` ${e.interface}` : 'interfaces' in e ? ` ${e.interfaces.join(', ')}` : '';
  return [
    ...hops,
    `= ${e.kind}${detail}${'candidates' in e ? ` (${e.candidates.join(', ')})` : ''}`,
  ];
}

function pathSummary(r: PathLookup) {
  return {
    starts: r.starts.map((s) => `${s.device}/${s.context} (${s.how})`),
    ...(r.truncated ? { truncated: true } : {}),
    routes: r.routes.map((x) => ({
      outcome: `${x.outcome}${x.certain ? '' : ' (maybe)'}`,
      forward: wayText(x.forward),
      ...(x.back.length > 0 ? { back: x.back.map(wayText) } : {}),
    })),
  };
}

function firewallSummary(r: FirewallLookup) {
  const d = r.decision;
  return {
    verdict: r.verdict,
    certain: isCertain(r),
    decision: d.kind === 'policy' ? `policy ${d.policy.label ?? d.policy.id}` : d.kind,
    ingress: `${r.ingress.interfaces.join(', ')} (${r.ingress.how})`,
    ...(r.vip ? { vip: `${r.vip.vip.name} → ${r.vip.destination}` } : {}),
    ...(r.nat?.destination
      ? {
          unNat: `${r.nat.destination.rule.order} → ${r.nat.destination.destination}${r.nat.destination.identity ? ' (identity)' : ''}`,
        }
      : {}),
    ...(r.nat?.source
      ? {
          sourceNat: `${r.nat.source.rule.order} → ${r.nat.source.address ?? '-'}${r.nat.source.identity ? ' (identity)' : ''}`,
        }
      : {}),
    egress: `${r.egress.interfaces.join(', ')} (${r.egress.how})`,
    steps: r.steps.map((s) => `${s.policy.label ?? s.policy.id} ${s.result}`),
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

/** "count 0 · period 630 days · weak", in a few words. */
function hitsText(h: FindingHits): string {
  return [
    `count ${h.count}`,
    h.lastHit ? `last ${h.lastHit}` : '',
    h.idle !== undefined ? `idle ${h.idle}` : '',
    h.period !== undefined ? `period ${h.period}` : '',
    h.weak ? 'weak' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

function cleanupSummary(r: CleanupReport) {
  return {
    notJudged: r.notJudged,
    findings: r.findings.map((f) => {
      const s = f.subject;
      const subject =
        s.kind === 'policy'
          ? `policy ${s.label ?? s.id}`
          : s.kind === 'acl-entry'
            ? `${s.acl} ${s.text}`
            : `${s.kind} ${s.name}`;
      const related = f.related.map((x) =>
        x.kind === 'policy'
          ? (x.label ?? x.id)
          : x.kind === 'acl-entry'
            ? (x.id ?? x.text)
            : x.name,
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
      const result = isFirewall(device.model)
        ? firewallSummary(
            lookupFirewall(
              device.model,
              c.context ?? device.model.contexts[0]!.name,
              c.flow,
              device.state,
            ),
          )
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
      if (
        !/^(fortigate|fortimanager|cisco-ios|cisco-sb|cisco-asa|sophos|juniper|pfsense|opnsense|ubiquiti|omada|meraki)\//.test(
          rel,
        )
      )
        continue;
      const model = sampleModel(rel);
      cleanup[rel] = cleanupSummary(cleanupReport(model, readSampleText(rel).split(/\r?\n/)));
    }
    // A Check Point gateway with the policy of its JSON files (#49).
    const gateway = client.find((d) => d.hostname === 'fw-br5')!;
    cleanup['checkpoint/fw-br5-gaia-r81.20.txt'] = cleanupSummary(cleanupReport(gateway.model));
    // What the hit counters of the shows add to the report (#44).
    const hits: Record<string, unknown> = {};
    for (const device of client) {
      if (!device.state?.policyHits.length && !device.state?.aclHits.length) continue;
      const report = withHits(
        cleanupReport(device.model, readSampleText(device.file).split(/\r?\n/)),
        device.model,
        device.state,
      )!;
      hits[device.file] = cleanupSummary({
        notJudged: 0,
        findings: report.findings.filter((f) => f.hits),
      }).findings.map(
        (line, i) => `${line} · ${hitsText(report.findings.filter((f) => f.hits)[i]!.hits!)}`,
      );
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
    // Flows across the sites, on the whole client (#30).
    const infra = correlate(client);
    const deviceOf = (key: string) => {
      const d = client.find((x) => hostKey(x.hostname) === key);
      return d ? { model: d.model, state: d.state ?? null } : null;
    };
    const paths: Record<string, unknown> = {};
    for (const c of PATHS) {
      const r = lookupPath(infra, deviceOf, c.flow, c.start ? { start: c.start } : {});
      paths[c.name] = { flow: c.flow, ...(c.start ? { start: c.start } : {}), ...pathSummary(r) };
    }
    const summary = { lookups, paths, cleanup, hits, compare };
    if (update) writeFileSync(EXPECTED, `${JSON.stringify(summary, null, 2)}\n`);
    const expected = JSON.parse(readFileSync(EXPECTED, 'utf8')) as unknown;
    expect(summary).toEqual(expected);
  });
});
