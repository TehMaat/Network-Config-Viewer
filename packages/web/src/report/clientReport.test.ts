import {
  correlate,
  findSecrets,
  splitLines,
  withManagedSwitches,
  type MapEdits,
  type RackFile,
} from '@ncv/core';
import i18next from 'i18next';
import { describe, expect, it } from 'vitest';
import { readSampleText, sampleClient, sampleFiles } from '../../../core/test/helpers';
import en from '../i18n/en.json';
import it_ from '../i18n/it.json';
import { clientReport, drawRack } from './make';
import { DEFAULT_SECTIONS, REPORT_SECTIONS, type ReportSection } from './sections';

// The whole client of the samples, synthetic like all of them, with its racks and its map.
import RACKS from '../../../../samples/rack-esempio.json';
import MAP from '../../../../samples/mappa-esempio.json';

const inputs = sampleClient();
const infra = correlate(inputs, MAP as unknown as MapEdits);
const devices = new Map(withManagedSwitches(inputs).map((i) => [i.hostname.toLowerCase(), i]));
const input = (key: string) => devices.get(key);

async function i18n(language: 'it' | 'en') {
  const instance = i18next.createInstance();
  await instance.init({
    lng: language,
    resources: { it: { translation: it_ }, en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  return instance;
}

async function report(
  sections: readonly ReportSection[] = DEFAULT_SECTIONS,
  sites: readonly string[] = infra.sites.map((s) => s.name),
  language: 'it' | 'en' = 'it',
  client = 'Esempio Rete Srl',
) {
  const instance = await i18n(language);
  const modelOf = (key: string) => input(key)?.model ?? null;
  return clientReport(
    {
      client,
      infra,
      edits: MAP as unknown as MapEdits,
      racks: RACKS as unknown as RackFile,
      modelOf,
      stateOf: (key) => input(key)?.state ?? null,
      dateOf: (key) => (key === 'sw-hq-core' ? '22/10/2025' : undefined),
      drawRack: (rack, look) => drawRack(rack, look, modelOf, instance),
    },
    {
      sections: new Set(sections),
      sites: new Set(infra.sites.filter((s) => sites.includes(s.name)).map((s) => s.id)),
    },
    instance.t,
    { date: '25/12/2026', version: '1.2.3', language },
  );
}

const headings = (html: string, level: 2 | 3 | 4) =>
  [...html.matchAll(new RegExp(`<h${level}>(.*?)</h${level}>`, 'g'))].map((m) => m[1]!);

describe('the report of a client', () => {
  it('has a chapter for every section asked for, in both languages', async () => {
    expect(headings(await report(REPORT_SECTIONS), 2)).toEqual([
      'Indice',
      'Mappa',
      'Siti e hardware',
      'Collegamenti e VPN',
      'Rack e prese',
      'Apparati',
      'Problemi',
    ]);
    const english = await report(DEFAULT_SECTIONS, undefined, 'en');
    expect(headings(english, 2)).toEqual([
      'Contents',
      'Map',
      'Sites and hardware',
      'Links and VPN',
      'Racks and sockets',
      'Devices',
    ]);
    expect(english).toContain('<html lang="en">');
    // No key of a missing text, and no value left out of one.
    for (const html of [english, await report(REPORT_SECTIONS)]) {
      expect(html).not.toMatch(/>(?:report|map|site|rack|problems|export|ports)\.[a-z]/);
      expect(html).not.toMatch(/\{\{|undefined|\[object/);
    }
  });

  it('stands on its own: no script, nothing asked to another site, every link in the page', async () => {
    const html = await report(REPORT_SECTIONS);
    expect(html).not.toMatch(/<script|<link|<img|<iframe|@import|url\((?!#)|\son[a-z]+=/i);
    expect(html).not.toMatch(/\s(?:src|href)="(?!#)/);
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!);
    expect(new Set(ids).size).toBe(ids.length);
    for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) expect(ids).toContain(id);
    for (const [, id] of html.matchAll(/url\(#([^)]+)\)/g)) expect(ids).toContain(id);
  });

  it('has no secret of the configurations', async () => {
    const html = await report(REPORT_SECTIONS);
    const secrets = new Set<string>();
    for (const path of sampleFiles()) {
      const lines = splitLines(readSampleText(path));
      for (const s of findSecrets(lines)) secrets.add(lines[s.line - 1]!.slice(s.from, s.to));
    }
    const long = [...secrets].filter((s) => s.length >= 6);
    expect(long.length).toBeGreaterThan(50);
    expect(long.filter((s) => html.includes(s))).toEqual([]);
  });

  it('has the devices with the tables of their Excel files, without the empty columns', async () => {
    const html = await report(['devices'], ['Sede']);
    expect(headings(html, 3).sort()).toEqual([
      'FGT-HQ',
      'SW-HQ-ACC1',
      'SW-HQ-ACC2',
      'SW-HQ-ACC3',
      'SW-HQ-CORE',
    ]);
    // The firewalls first.
    expect(headings(html, 3)[0]).toBe('FGT-HQ');
    expect(html).toContain('configurazione del 22/10/2025');
    const names = headings(html, 4);
    expect(names).toContain('Porte');
    expect(names).not.toContain('ACL');
    expect(names).not.toContain('MAC');
    expect(names.some((n) => n.startsWith('Policy'))).toBe(false);
  });

  it('has the rules, and what the shows say, only when they are asked for', async () => {
    const rules = headings(await report(['rules'], ['Sede']), 4);
    expect(rules).toContain('ACL');
    expect(rules.some((n) => n.startsWith('Policy'))).toBe(true);
    expect(rules).not.toContain('Porte');
    const live = headings(await report(['live'], ['Sede']), 4);
    expect(live).toContain('MAC');
    expect(live).not.toContain('Porte');
  });

  it('draws the whole network, and every site with the others it talks to', async () => {
    const html = await report(['map']);
    const drawn = infra.sites.filter((s) => s.devices.length > 0);
    expect(html.match(/<svg/g)).toHaveLength(drawn.length + 1);
    // One site: only its drawing, with the devices of the others as one node.
    const one = await report(['map'], ['Filiale 2']);
    expect(one.match(/<svg/g)).toHaveLength(1);
    expect(one).toContain('FGT-BR2');
    expect(one).toContain('>Sede<');
    expect(one).not.toContain('SW-HQ-CORE');
  });

  it('draws the racks with their fronts, and lists the sockets surveyed', async () => {
    const html = await report(['racks'], ['Sede']);
    const racks = (RACKS as unknown as RackFile).racks!.filter((r) => r.site === 'Sede');
    expect(headings(html, 3)).toEqual(racks.map((r) => `${r.name} · Sede`));
    expect(html.match(/class="rack"/g)).toHaveLength(racks.length);
    expect(html).toContain('ncv-port-box');
    expect(html).toContain('<th>Presa</th>');
    expect(html).not.toMatch(/data-testid|tabindex/);
  });

  it('keeps the sites that are not chosen out', async () => {
    const html = await report(
      REPORT_SECTIONS.filter((s) => s !== 'map' && s !== 'links'),
      ['Filiale 2'],
    );
    expect(headings(html, 3)).toEqual(expect.arrayContaining(['FGT-BR2', 'SW-BR2-ACC']));
    expect(headings(html, 3)).not.toContain('SW-HQ-CORE');
  });

  it('writes names as text, never as HTML', async () => {
    const html = await report(['sites'], undefined, 'it', '<b onclick="x()">R&D</b>');
    expect(html).not.toContain('<b onclick');
    expect(html).toContain('&#60;b onclick');
  });
});
