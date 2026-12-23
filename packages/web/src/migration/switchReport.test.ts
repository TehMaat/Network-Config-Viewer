import {
  analyzeText,
  buildModel,
  convertSwitch,
  emptySwitchPlan,
  modelHints,
  PORT_FIELDS,
  portId,
  splitLines,
  SWITCH_REASONS,
  verifySwitch,
  type RackFile,
  type SwitchReasonCode,
} from '@ncv/core';
import i18next from 'i18next';
import { describe, expect, it } from 'vitest';
import en from '../i18n/en.json';
import it_ from '../i18n/it.json';
import { switchReasonText, switchReportHtml, switchReportSheets } from './switchReport';

// The two switches of a branch of the samples, synthetic like all of them, on one stack.
import ACC from '../../../../samples/tplink/sw-br7-acc-t2600g-52ts.txt?raw';
import DMZ from '../../../../samples/tplink/sw-br7-dmz-tl-sg3428xmp.txt?raw';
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

describe('report of the conversion of a switch (#96)', () => {
  it('has a text for every reason and every field, in both languages', async () => {
    for (const language of ['it', 'en'] as const) {
      const t = await translator(language);
      for (const code of Object.keys(SWITCH_REASONS) as SwitchReasonCode[]) {
        const text = switchReasonText({ code, names: ['sfp'] }, t);
        expect(text).not.toContain('switchMigration');
        expect(text).not.toContain('{{');
      }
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
