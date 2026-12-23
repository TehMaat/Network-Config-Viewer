// The files of the sockets (#94) as tables: a CSV is read by the core, an Excel file by ExcelJS,
// loaded only when one is chosen. Everything stays in the browser.

import { decodeBytes, parseCsv, type ImportTable, type TableRow } from '@ncv/core';
import type { CellValue } from 'exceljs';
import { loadExcel } from '../export/xlsx';

/** Far more than the sockets of a large client, and small enough to open in the browser. */
export const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
/** Columns read of a sheet: the template has nine, NetBox about thirty. */
const MAX_COLUMNS = 200;

export type ImportFileError = 'too-large' | 'unreadable';

export class SocketFileError extends Error {
  constructor(
    readonly kind: ImportFileError,
    readonly file: string,
  ) {
    super(kind);
  }
}

/** The text of a cell, as the sheet shows it; a date is written like 2025-01-31. */
function cellText(value: CellValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value !== 'object') return String(value);
  if ('richText' in value) return value.richText.map((part) => part.text).join('');
  if ('text' in value) return cellText(value.text as CellValue);
  if ('result' in value) return cellText(value.result as CellValue);
  return '';
}

const isZip = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b;

/** The tables of a file: one for a CSV, one for every sheet of an Excel file with something. */
export async function readTables(file: File): Promise<ImportTable[]> {
  if (file.size > MAX_IMPORT_BYTES) throw new SocketFileError('too-large', file.name);
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (!isZip(bytes)) {
    const decoded = decodeBytes(bytes);
    if (!decoded.ok) throw new SocketFileError('unreadable', file.name);
    return [{ file: file.name, rows: parseCsv(decoded.value.text) }];
  }
  const { Workbook } = await loadExcel();
  const workbook = new Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch {
    throw new SocketFileError('unreadable', file.name);
  }
  // Another kind of zip, like an exported client, has no sheets.
  if (workbook.worksheets.length === 0) throw new SocketFileError('unreadable', file.name);
  return workbook.worksheets.flatMap((sheet) => {
    const rows: TableRow[] = [];
    const columns = Math.min(sheet.columnCount, MAX_COLUMNS);
    sheet.eachRow((row, line) => {
      // A merged cell has the value of the whole group: a panel written once for its sockets.
      const cells = Array.from({ length: columns }, (_, i) => cellText(row.getCell(i + 1).value));
      if (cells.some((c) => c.trim() !== '')) rows.push({ line, cells });
    });
    return rows.length > 0 ? [{ file: file.name, sheet: sheet.name, rows }] : [];
  });
}
