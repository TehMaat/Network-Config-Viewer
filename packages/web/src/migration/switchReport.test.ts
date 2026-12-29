import {
  analyzeText,
  ARRIVAL_OUTCOMES,
  buildModel,
  checkArrivals,
  convertSwitch,
  emptySwitchPlan,
  modelHints,
  patchList,
  PORT_FIELDS,
  portId,
  readShowFile,
  splitLines,
  SWITCH_REASONS,
  type SwitchIssueCode,
  verifySwitch,
  type RackFile,
  type SwitchReasonCode,
} from '@ncv/core';
import i18next from 'i18next';
import { describe, expect, it } from 'vitest';
import en from '../i18n/en.json';
import it_ from '../i18n/it.json';
import { arrivalSheets } from './arrivalReport';
import { patchListPage, patchListPdf, patchListSheets } from './patchList';
import { switchReasonText, switchReportHtml, switchReportSheets } from './switchReport';

// The two switches of a branch of the samples, synthetic like all of them, on one stack.
import ACC from '../../../../samples/tplink/sw-br7-acc-t2600g-52ts.txt?raw';
import DMZ from '../../../../samples/tplink/sw-br7-dmz-tl-sg3428xmp.txt?raw';
import AFTER from '../../../../samples/dopo/sw-br7-core_dopo.txt?raw';
import RACKS from '../../../../samples/rack-esempio.json';

async function translator(language: 'it' | 'en') {
  const instance = i18next.createInstance();
  await instance.init({
    lng: language,
    resources: { it: { translation: it_ }, en: { translation: en } },
  });
  return instance.t;
}

function conversion(racks?: RackFile) {
  const sources = [ACC, DMZ].map((text) => {
    const analysis = analyzeText(text);
    const model = buildModel(splitLines(text), analysis.tree, modelHints(analysis.detection))!;
    return { key: model.hostname!.toLowerCase(), model };
  });
  const plan = emptySwitchPlan('aos-cx');
  plan.target.members = [{ model: 'JL661A' }, { model: 'JL661A' }];
  const result = convertSwitch({
    sources,
    plan,
    internal: [portId('sw-br7-acc', 'GigabitEthernet1/0/46')],
    ...(racks ? { racks } : {}),
  });
  return { result, verification: verifySwitch(result, sources) };
}

const ISSUES = Object.keys({
  'source-missing': 1,
  'stack-mixed': 1,
  'stack-size': 1,
  'no-stack': 1,
  'stack-links': 1,
  'vsx-model': 1,
  'no-module': 1,
  'layer3-check': 1,
  'layer3-limit': 1,
  'no-gateway': 1,
  'acl-limit': 1,
  'acl-vlan': 1,
  'software-routing': 1,
  'advanced-license': 1,
  'no-fortigate': 1,
  'fortigate-missing': 1,
  'fortigate-old': 1,
  'no-fortilink': 1,
  'no-serial': 1,
  'serial-format': 1,
  'serial-model': 1,
  'serial-used': 1,
  'name-cut': 1,
  'name-used': 1,
  'vlan-elsewhere': 1,
  'gateways-left': 1,
  'policies-off': 1,
  'open-vlans': 1,
  'fortigate-routes': 1,
} satisfies Record<SwitchIssueCode, 1>);

describe('report of the conversion of a switch (#96)', () => {
  it('has a text for every reason and every field, in both languages', async () => {
    for (const language of ['it', 'en'] as const) {
      const t = await translator(language);
      for (const code of Object.keys(SWITCH_REASONS) as SwitchReasonCode[]) {
        const text = switchReasonText({ code, names: ['sfp'] }, t);
        expect(text).not.toContain('switchMigration');
        expect(text).not.toContain('{{');
      }
      for (const code of ISSUES)
        expect(t(`switchMigration.issue.${code}`, { names: 'x' })).not.toMatch(
          /switchMigration|{{/,
        );
      for (const f of PORT_FIELDS)
        expect(t(`switchMigration.verify.field.${f}`)).not.toContain('switchMigration');
    }
  });

  it('writes the Excel sheets, with the ports as text, and a page of HTML', async () => {
    const t = await translator('it');
    const { result, verification } = conversion();
    const sheets = switchReportSheets(result, verification, t, 'it');
    expect(sheets.map((s) => s.name)).toEqual([
      'Riepilogo',
      'Porte',
      'Elementi',
      'Verifica',
      'Altri elementi',
    ]);
    const [, ports, items, checked] = sheets;
    expect(ports!.rows).toHaveLength(result.ports.length);
    expect(ports!.rows.length + items!.rows.length).toBe(result.items.length);
    expect(checked!.rows).toHaveLength(verification.ports.length);
    expect(ports!.text).toEqual([1, 3]);
    expect(ports!.rows.find((r) => r[1] === 'GigabitEthernet1/0/46')).toEqual([
      'SW-BR7-ACC',
      'GigabitEthernet1/0/46',
      'SW-BR7-DMZ Gi1/0/24',
      '',
      'Non portato',
      'Collegamento interno al nuovo switch: non serve più',
    ]);
    const html = switchReportHtml(result, verification, t, {
      date: '23/12/2026',
      version: '0.35.0',
      language: 'it',
    });
    expect(html).toContain(
      '<title>Conversione di SW-BR7-ACC + SW-BR7-DMZ verso SW-BR7-ACC</title>',
    );
    expect(html).not.toMatch(/<script|switchMigration\.|migration\./);
  });

  it('adds the cables of the sockets when a rack has them (#98)', async () => {
    const t = await translator('en');
    const { result, verification } = conversion(RACKS as unknown as RackFile);
    const sheets = switchReportSheets(result, verification, t, 'en');
    expect(sheets.map((s) => s.name)).toEqual([
      'Summary',
      'Ports',
      'Cabling',
      'Elements',
      'Verification',
      'Other elements',
    ]);
    expect(sheets[0]!.rows.at(-1)![1]).toMatch(/^Crossings: 136 today, \d+ after · \d+ × 0\.5/);
    expect(sheets[2]!.rows[0]).toEqual([
      'PP-7A · 1',
      'PDL-701',
      'SW-BR7-ACC',
      'GigabitEthernet1/0/13',
      '0.5\u00a0m',
      '1/1/13',
      '0.5\u00a0m',
    ]);
  });
});

describe('patch list and check after the change (#100)', () => {
  const meta = { date: '2026-12-23', version: '0.0.0', language: 'it' };
  const { result } = conversion(RACKS as RackFile);
  const groups = patchList(result, RACKS as RackFile);

  it('has a sheet of Excel for every rack', async () => {
    const [sheet, ...rest] = patchListSheets(groups, await translator('it'), 'it');
    expect(rest).toEqual([]);
    expect(sheet!.name).toBe('Rack filiale');
    expect(sheet!.rows).toHaveLength(groups[0]!.rows.length);
    expect(sheet!.columns).toHaveLength(sheet!.rows[0]!.length);
    expect(sheet!.rows[0]!.slice(1, 7)).toEqual([
      'Presa',
      'PP-7A · 1',
      'PDL-701',
      'SW-BR7-ACC',
      'GigabitEthernet1/0/13',
      '1/1/13',
    ]);
  });

  it('writes a page for the phone with nothing of other sites, and safe texts', async () => {
    for (const language of ['it', 'en'] as const) {
      const t = await translator(language);
      const evil = [
        {
          rows: [{ ...groups[0]!.rows[0]!, label: '<img src=x onerror=alert(1)>', id: 'a"><b>|1' }],
        },
      ];
      const page = patchListPage(evil, 'A & B', '"list"', t, meta);
      expect(page).not.toContain('<img');
      expect(page).toContain('data-id="a&#34;&#62;&#60;b&#62;|1&#62;1/1/13"');
      expect(page).toContain('data-list="&#34;list&#34;"');
      expect(page).not.toMatch(/https?:/);
      expect(page).not.toContain('switchMigration.');
      const all = patchListPage(groups, 'x', 'x', t, meta);
      expect(all.match(/data-id="/g)).toHaveLength(groups[0]!.rows.length);
      expect(patchListPdf(groups, 'x', t, meta).size).toBeGreaterThan(1000);
    }
  });

  it('has a text for every outcome, in both languages', async () => {
    const report = checkArrivals(result, new Map(), readShowFile(splitLines(AFTER)).state);
    for (const language of ['it', 'en'] as const) {
      const t = await translator(language);
      for (const o of ARRIVAL_OUTCOMES)
        for (const kind of ['outcome', 'outcomeHelp'])
          expect(t(`switchMigration.arrival.${kind}.${o}`)).not.toContain('switchMigration');
      const [cables, extra] = arrivalSheets(result, report, t);
      expect(cables!.rows).toHaveLength(report.arrivals.length);
      expect(extra!.rows).toHaveLength(report.extra.length);
    }
  });
});
