import { expect, test, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import { openApp, samplePath } from './helpers';

// The sockets of the patch panels from a file (#94): the sheet of an installer, the export of
// NetBox and the Excel template of the app; nothing changes before it is confirmed.

async function openImport(page: Page) {
  await openApp(page);
  await page.getByTestId('btn-start-import').click();
  await page.getByTestId('client-import-input').setInputFiles(samplePath('cliente-esempio.zip'));
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(83);
  await page.getByTestId('nav-rack').click();
  await expect(page.getByTestId('rack-view')).toBeVisible();
  await page.getByTestId('btn-rack-import').click();
  await page.getByTestId('btn-sockets-import').click();
  await expect(page.getByTestId('btn-sockets-confirm')).toBeDisabled();
}

type Files = string[] | { name: string; mimeType: string; buffer: Buffer };

async function choose(page: Page, files: Files) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByTestId('btn-sockets-choose').click(),
  ]);
  await chooser.setFiles(files);
}

const count = (page: Page, status: string) =>
  page.locator(`[data-testid="sockets-import-count"][data-status="${status}"]`);
const racksSaved = (page: Page) =>
  page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith('/racks'));

test('the sheet of an installer: what changes, what does not add up, then the racks', async ({
  page,
}) => {
  await openImport(page);
  await choose(page, [samplePath('prese/prese-filiale-1.csv')]);
  await expect(count(page, 'new')).toHaveAttribute('data-count', '14');
  await expect(count(page, 'changed')).toHaveText('1 cambia');
  await expect(count(page, 'skipped')).toHaveText('2 non importabili');
  // Every reason, with the line of the file.
  const problem = (line: number) =>
    page.locator(`[data-testid="sockets-import-problem"][data-line="${line}"]`);
  await expect(page.getByTestId('sockets-import-problem')).toHaveCount(7);
  await expect(problem(12)).toContainText("L'apparato non ha questa porta: SW-BR1-ACC Gi1/0/60");
  await expect(problem(14)).toHaveAttribute('data-kind', 'port-taken');
  await expect(problem(25)).toContainText('Nessun patch panel «PP-F2» nei rack');
  // The socket that changes, before and after.
  const changed = page.locator('[data-testid="sockets-import-row"][data-status="changed"]');
  await expect(changed).toHaveAttribute('data-n', '4');
  await expect(changed).toContainText('SW-BR1-ACC GigabitEthernet1/0/4');
  await expect(changed).toContainText('SW-BR1-ACC GigabitEthernet2/0/4');

  // What is already there can stay.
  await page.getByTestId('sockets-import-overwrite').click();
  await expect(changed).toHaveCount(0);
  await page.getByTestId('sockets-import-overwrite').click();

  // Nothing is kept without the confirmation.
  await page.getByTestId('btn-sockets-cancel').click();
  await page.locator('[data-testid="rack-site"][data-site="Filiale 1"]').click();
  const socket = (n: number) =>
    page.locator(
      `[data-testid="rack-item"][data-name="PP-F1"] [data-testid="rack-socket"][data-n="${n}"]`,
    );
  await expect(socket(5)).toHaveAttribute('data-state', 'proposed');
  await page.getByTestId('btn-rack-import').click();
  await page.getByTestId('btn-sockets-import').click();
  await choose(page, [samplePath('prese/prese-filiale-1.csv')]);
  await expect(page.getByTestId('btn-sockets-confirm')).toHaveText('Importa 15 prese');
  const saved = racksSaved(page);
  await page.getByTestId('btn-sockets-confirm').click();
  expect((await saved).ok()).toBe(true);
  await expect(page.getByTestId('btn-sockets-confirm')).toHaveCount(0);
  await expect(socket(5)).toHaveAttribute('data-state', 'linked');
  await expect(socket(9)).toHaveAttribute('data-state', 'free');
  await expect(socket(12)).not.toHaveAttribute('data-state', 'linked');
});

test('the export of NetBox: front ports, rear ports and cables together', async ({ page }) => {
  await openImport(page);
  await choose(
    page,
    ['netbox_front ports.csv', 'netbox_rear ports.csv', 'netbox_cables.csv'].map((f) =>
      samplePath(`prese/${f}`),
    ),
  );
  await expect(page.getByTestId('sockets-import-source')).toHaveText([
    'netbox_front ports.csv: front port di NetBox, 24 righe',
    'netbox_rear ports.csv: rear port di NetBox, 24 righe',
    'netbox_cables.csv: cavi di NetBox, 23 righe',
  ]);
  await expect(count(page, 'new')).toHaveText('24 nuove');
  await expect(page.getByTestId('sockets-import-problem')).toHaveCount(1);
  await expect(page.getByTestId('sockets-import-others')).toHaveAttribute('data-count', '2');
  const fifth = page.locator('[data-testid="sockets-import-row"][data-n="5"]');
  await expect(fifth).toContainText('PDL-005');
  await expect(fifth).toContainText('SW-HQ-ACC1 GigabitEthernet1/0/5');
  const saved = racksSaved(page);
  await page.getByTestId('btn-sockets-confirm').click();
  expect((await saved).ok()).toBe(true);
  await page.locator('[data-testid="rack-tab"][data-rack="Piano 1"]').click();
  await expect(
    page.locator(
      '[data-testid="rack-item"][data-name="PP-1A"] [data-testid="rack-socket"][data-state="linked"]',
    ),
  ).toHaveCount(21);
});

test('the Excel template, filled in and read back', async ({ page }) => {
  await openImport(page);
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('btn-sockets-template').click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/-prese\.xlsx$/);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(await file.path());
  const sheet = workbook.getWorksheet('Prese')!;
  expect((sheet.getRow(1).values as string[]).slice(1)).toEqual([
    'Sito',
    'Rack',
    'Patch panel',
    'Presa',
    'Nome',
    'Apparato',
    'Porta',
    'Libera',
    'Nota',
  ]);
  // Seven panels of 24 sockets; the port is text, or Excel makes a day of "1/1/2".
  expect(sheet.rowCount).toBe(169);
  expect(sheet.getCell('G2').numFmt).toBe('@');
  sheet.getCell('E2').value = 'A-101';
  sheet.getCell('F2').value = 'SW-HQ-CORE';
  sheet.getCell('G2').value = { richText: [{ text: 'Gi1/' }, { text: '0/1' }] };
  sheet.getCell('F3').value = 'SW-HQ-CORE';
  // In a sheet of somebody else the column is not text, and the port became a day.
  sheet.getCell('G3').numFmt = 'dd/mm/yyyy';
  sheet.getCell('G3').value = new Date(Date.UTC(2001, 0, 2));
  const xlsx = {
    name: 'prese.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
  };
  await choose(page, xlsx);
  await expect(count(page, 'new')).toHaveText('1 nuova');
  await expect(page.getByTestId('sockets-import-row')).toContainText(
    'SW-HQ-CORE GigabitEthernet1/0/1',
  );
  await expect(page.getByTestId('sockets-import-problem')).toHaveAttribute(
    'data-kind',
    'port-date',
  );

  // Files that are not tables.
  await choose(page, [samplePath('cliente-esempio.zip')]);
  await expect(page.getByTestId('sockets-import-error')).toHaveAttribute('data-kind', 'unreadable');
  await expect(page.getByTestId('btn-sockets-confirm')).toBeDisabled();
});
