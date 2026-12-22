import {
  analyzeText,
  buildModel,
  convertToFortigate,
  emptyPlan,
  modelHints,
  splitLines,
  verifyConversion,
} from '@ncv/core';
import i18next from 'i18next';
import { describe, expect, it } from 'vitest';
import en from '../i18n/en.json';
import it_ from '../i18n/it.json';
import { reasonText, reportHtml, reportSheets } from './report';

// The ASA of the samples, synthetic like all of them.
import SAMPLE from '../../../../samples/cisco-asa/fw-br4-asa5508-9.16.txt?raw';

async function translator(language: 'it' | 'en') {
  const instance = i18next.createInstance();
  await instance.init({
    lng: language,
    resources: { it: { translation: it_ }, en: { translation: en } },
  });
  return instance.t;
}

function conversion() {
  const text = SAMPLE;
  const analysis = analyzeText(text);
  const model = buildModel(splitLines(text), analysis.tree, modelHints(analysis.detection))!;
  const plan = emptyPlan();
  plan.target.model = 'FG-100F';
  const result = convertToFortigate(model, plan);
  return { result, report: verifyConversion(model, result) };
}

describe('report of a conversion (#69)', () => {
  it('explains every reason in both languages', async () => {
    for (const language of ['it', 'en'] as const) {
      const t = await translator(language);
      const { result } = conversion();
      for (const item of result.items)
        for (const r of item.reasons) expect(reasonText(r, t)).not.toContain('migration.reason');
    }
  });

  it('writes the Excel sheets and a page of HTML with every element, escaped', async () => {
    const t = await translator('it');
    const { result, report } = conversion();
    const sheets = reportSheets(result, report, t);
    expect(sheets.map((s) => s.name)).toEqual(['Riepilogo', 'Interfacce', 'Elementi', 'Verifica']);
    expect(sheets[2]!.rows).toHaveLength(result.items.length);
    const html = reportHtml(result, report, t, {
      date: '22/12/2026',
      version: '0.23.0',
      language: 'it',
    });
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('Conversione di FW-BR4 verso FW-BR4');
    expect(html).not.toContain('<script');
    expect(html.match(/<tr class="(translated|review|unsupported|skipped)">/g)).toHaveLength(
      result.items.length,
    );
  });
});
