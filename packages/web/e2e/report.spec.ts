import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { loadFiles, openApp, samplePath } from './helpers';

// The report of a client (#135): chosen in a window, made in the page, one file of HTML.

const FILES = [
  'fortigate/fgt-br1-60f-fortios-7.0.conf',
  'cisco-ios/sw-hq-core-c9300-iosxe-17.12-stack.txt',
  'show/sw-hq-core_sessione.txt',
];

async function createClient(page: Page, name: string) {
  await page.getByTestId('btn-start-new').click();
  await page.getByTestId('input-client-name').fill(name);
  await page.getByTestId('btn-client-confirm').click();
  await expect(page.getByTestId('client-menu')).toHaveAttribute('data-client', name);
}

async function openReport(page: Page) {
  await page.getByTestId('client-menu').click();
  await page.getByTestId('btn-client-report').click();
}

test('makes the report of the client, with the sites and the sections chosen', async ({
  page,
  baseURL,
}) => {
  const info = test.info();
  const name = `Report ${info.project.name} ${info.workerIndex}-${Date.now()}`;
  const origin = new URL(baseURL!).origin;
  const foreign: string[] = [];
  await openApp(page);
  await createClient(page, name);

  // Without devices there is nothing to report.
  await openReport(page);
  await expect(page.getByText('Il cliente non ha ancora apparati')).toBeVisible();
  await page.keyboard.press('Escape');

  await loadFiles(page, FILES.map(samplePath), FILES.length);
  await openReport(page);
  await expect(page.getByTestId('report-section-map')).toBeChecked();
  await expect(page.getByTestId('report-section-problems')).not.toBeChecked();
  const create = page.getByTestId('btn-report-create');
  await page.getByTestId('report-no-sites').click();
  await expect(create).toBeDisabled();
  await page.locator('[data-testid="report-site"][data-site="Sede"]').check();
  await page.getByTestId('report-section-live').check();
  await page.getByTestId('report-section-rules').uncheck();
  const [file] = await Promise.all([page.waitForEvent('download'), create.click()]);
  // WebKit writes the spaces of a name as underscores.
  expect(file.suggestedFilename().replace(/_/g, ' ')).toMatch(/^Report .*-report\.html$/);
  await expect(page.getByTestId('report-dialog')).toHaveCount(0);

  // The file opens on its own, without asking anything to anyone.
  const html = readFileSync(await file.path(), 'utf8');
  const other = await page.context().newPage();
  other.on('request', (r) => {
    if (!r.url().startsWith(origin)) foreign.push(r.url());
  });
  await other.setContent(html);
  await expect(other.getByRole('heading', { level: 1 })).toHaveText(`Rete di ${name}`);
  await expect(other.getByRole('heading', { level: 3, name: 'SW-HQ-CORE' })).toBeVisible();
  await expect(other.getByRole('heading', { level: 3, name: 'FGT-BR1' })).toHaveCount(0);
  await expect(other.getByRole('heading', { level: 4, name: 'MAC' })).toBeVisible();
  await expect(other.getByRole('heading', { level: 4, name: 'ACL' })).toHaveCount(0);
  await expect(other.locator('figure svg').first()).toBeVisible();
  expect(foreign).toEqual([]);
});
