import { describe, expect, it } from 'vitest';
import { checklistPdf, textWidth, wrapText, type PdfColumn } from './pdf';

const columns: PdfColumn[] = [
  { header: 'Presa', width: 1, bold: true },
  { header: 'Note', width: 3 },
];
const page = (n: number, of: number) => `${n}/${of}`;

describe('PDF of a list to print (#100)', () => {
  it('measures the text as Helvetica', () => {
    expect(textWidth('Aa 1', 1000)).toBe(667 + 556 + 278 + 556);
    expect(textWidth('Aa', 1000, true)).toBe(722 + 556);
    expect(textWidth('è', 10)).toBe(textWidth('e', 10));
  });

  it('breaks the lines at the words, and a long word where it has to', () => {
    expect(wrapText('uno due tre', textWidth('uno due', 10), 10)).toEqual(['uno due', 'tre']);
    expect(wrapText('', 100, 10)).toEqual(['']);
    const parts = wrapText('GigabitEthernet1/0/30', 40, 10);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join('')).toBe('GigabitEthernet1/0/30');
    expect(parts.every((x) => textWidth(x, 10) <= 40)).toBe(true);
  });

  it('writes a file whose objects are where it says', async () => {
    const rows = Array.from({ length: 70 }, (_, i) => [`PP-A · ${i + 1}`, 'Caffè (€) \\ 中']);
    const blob = checklistPdf(
      'Rilievo è',
      'oggi',
      columns,
      [
        { title: 'Rack 1', rows: ['Prese', ...rows] },
        { title: 'Rack 2', rows: rows.slice(0, 3) },
      ],
      page,
    );
    expect(blob.type).toBe('application/pdf');
    const file = await blob.text();
    expect([...file].every((c) => c === '\n' || (c >= ' ' && c <= '~'))).toBe(true);
    // Two pages for the first rack, one for the second.
    expect(file).toContain('/Count 3');
    const at = Number(/startxref\n(\d+)/.exec(file)![1]);
    expect(file.slice(at, at + 4)).toBe('xref');
    const offsets = [...file.slice(at).matchAll(/^(\d{10}) 00000 n /gm)].map((m) => Number(m[1]));
    offsets.forEach((o, i) => expect(file.slice(o).startsWith(`${i + 1} 0 obj\n`)).toBe(true));
    for (const m of file.matchAll(/<< \/Length (\d+) >>\nstream\n([^]*?)\nendstream/g))
      expect(m[2]!.length).toBe(Number(m[1]));
    // In WinAnsi: è, the euro, and a question mark for what is not in it.
    expect(file).toContain('43616666e8');
    expect(file).toContain('288029205c203f');
  });
});
