// A small writer of PDF (#100): A4 pages with text and tables in Helvetica, which every reader
// has. Enough for a list to print, without a library and without asking anything of the network.

/** Widths of Helvetica from the space to the tilde, in thousandths of the size. */
const REGULAR = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
  611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
  222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667,
  611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556,
  278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];
/** What WinAnsi has between 0x80 and 0x9f, where Latin-1 has nothing. */
const WINDOWS: Record<string, number> = {
  '€': 0x80,
  '…': 0x85,
  '‘': 0x91,
  '’': 0x92,
  '“': 0x93,
  '”': 0x94,
  '•': 0x95,
  '–': 0x96,
  '—': 0x97,
};
const WIDE: Record<string, number> = { '…': 1000, '—': 1000, '–': 556, '€': 556, '·': 278 };

/** The code of a character in WinAnsi; what it does not have is a question mark. */
function codeOf(char: string): number {
  const code = char.codePointAt(0)!;
  if ((code >= 0x20 && code < 0x7f) || (code >= 0xa0 && code <= 0xff)) return code;
  return WINDOWS[char] ?? 0x3f;
}

export function textWidth(text: string, size: number, bold = false): number {
  const widths = bold ? BOLD : REGULAR;
  let sum = 0;
  for (const char of text) {
    // An accented letter is as wide as the plain one.
    const plain = char.normalize('NFD').charCodeAt(0);
    sum += WIDE[char] ?? widths[plain - 32] ?? 556;
  }
  return (sum * size) / 1000;
}

/** The text on lines no wider than `width`: a word that is too long is cut. */
export function wrapText(text: string, width: number, size: number, bold = false): string[] {
  const lines: string[] = [];
  let line = '';
  for (let word of text.split(/\s+/).filter(Boolean)) {
    const joined = line ? `${line} ${word}` : word;
    if (textWidth(joined, size, bold) <= width) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    while (textWidth(word, size, bold) > width && word.length > 1) {
      let n = word.length - 1;
      while (n > 1 && textWidth(word.slice(0, n), size, bold) > width) n--;
      lines.push(word.slice(0, n));
      word = word.slice(n);
    }
    line = word;
  }
  if (line || lines.length === 0) lines.push(line);
  return lines;
}

export interface PdfColumn {
  header: string;
  /** The share of the page it takes, with the others. */
  width: number;
  bold?: boolean;
}

export interface PdfTable {
  title: string;
  /** A row of text alone is a heading between the others. */
  rows: (string[] | string)[];
}

const PAGE = { width: 595.28, height: 841.89, margin: 36 };
const SIZE = 9;
const LINE = 11.5;
const PAD = 4;
const BOX = 9;

const hex = (text: string) =>
  [...text].map((c) => codeOf(c).toString(16).padStart(2, '0')).join('');
const num = (n: number) => String(Math.round(n * 100) / 100);

/**
 * A list to print and to tick by hand: every table starts on its own page, with its columns again
 * on every page, and every row has an empty box before it.
 */
export function checklistPdf(
  title: string,
  subtitle: string,
  columns: readonly PdfColumn[],
  tables: readonly PdfTable[],
  pageText: (page: number, pages: number) => string,
): Blob {
  const pages: string[][] = [];
  let out: string[] = [];
  let y = 0;
  const left = PAGE.margin;
  const inner = PAGE.width - PAGE.margin * 2;
  const boxed = BOX + PAD * 2;
  const total = columns.reduce((n, c) => n + c.width, 0);
  const widths = columns.map((c) => ((inner - boxed) * c.width) / total);
  const text = (x: number, at: number, value: string, size: number, bold = false) =>
    out.push(`BT /${bold ? 'B' : 'F'} ${size} Tf ${num(x)} ${num(at)} Td <${hex(value)}> Tj ET`);
  const line = (at: number, grey: number) =>
    out.push(`${grey} G 0.5 w ${num(left)} ${num(at)} m ${num(left + inner)} ${num(at)} l S 0 G`);
  const fill = (at: number, height: number) =>
    out.push(`0.92 g ${num(left)} ${num(at)} ${num(inner)} ${num(height)} re f 0 g`);

  const open = (name: string) => {
    out = [];
    pages.push(out);
    y = PAGE.height - PAGE.margin;
    for (const l of wrapText(title, inner, 14, true)) {
      text(left, y - 12, l, 14, true);
      y -= 17;
    }
    text(left, y - 9, subtitle, 8);
    y -= 20;
    for (const l of wrapText(name, inner, 11, true)) {
      text(left, y - 9, l, 11, true);
      y -= 15;
    }
    y -= 3;
    const heads = columns.map((c, i) => wrapText(c.header, widths[i]! - PAD, SIZE, true));
    const height = Math.max(...heads.map((h) => h.length)) * LINE + PAD;
    fill(y - height, height);
    let x = left + boxed;
    heads.forEach((h, i) => {
      h.forEach((l, n) => text(x, y - PAD - 5 - n * LINE, l, SIZE, true));
      x += widths[i]!;
    });
    y -= height;
  };
  const bottom = PAGE.margin + 16;

  for (const table of tables) {
    open(table.title);
    table.rows.forEach((row, at) => {
      if (typeof row === 'string') {
        // A heading is not left alone at the end of a page.
        if (y - LINE * 4 < bottom) open(table.title);
        text(left, y - LINE - PAD, row, SIZE, true);
        y -= LINE + PAD * 2;
        line(y, 0.75);
        return;
      }
      const cells = columns.map((c, i) =>
        wrapText(row[i] ?? '', widths[i]! - PAD, SIZE, c.bold ?? false),
      );
      const height = Math.max(...cells.map((c) => c.length)) * LINE + PAD;
      if (y - height < bottom) open(table.title);
      out.push(
        `0.4 G 0.8 w ${num(left + PAD)} ${num(y - PAD / 2 - BOX - 1)} ${BOX} ${BOX} re S 0 G`,
      );
      let x = left + boxed;
      cells.forEach((cell, i) => {
        cell.forEach((l, n) => text(x, y - PAD - 5.5 - n * LINE, l, SIZE, columns[i]!.bold));
        x += widths[i]!;
      });
      y -= height;
      if (at < table.rows.length) line(y, 0.85);
    });
  }
  if (pages.length === 0) open('');
  pages.forEach((page, i) => {
    out = page;
    const label = pageText(i + 1, pages.length);
    text(PAGE.width - PAGE.margin - textWidth(label, 8), PAGE.margin, label, 8);
  });

  const font = (name: string) =>
    `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${6 + i * 2} 0 R`).join(' ')}] >>`,
    font('Helvetica'),
    font('Helvetica-Bold'),
    `<< /Title <feff${[...Array(title.length).keys()]
      .map((i) => title.charCodeAt(i).toString(16).padStart(4, '0'))
      .join('')}> /Producer (Network Config Viewer) >>`,
    ...pages.flatMap((page, i) => {
      const content = page.join('\n');
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Resources << /Font << /F 3 0 R /B 4 0 R >> >> /Contents ${7 + i * 2} 0 R >>`,
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      ];
    }),
  ];
  // Everything is ASCII: the characters are the bytes, and the offsets are right.
  let file = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = file.length;
    file += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const start = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)
    .join(
      '',
    )}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return new Blob([file], { type: 'application/pdf' });
}
