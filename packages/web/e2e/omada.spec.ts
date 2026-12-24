import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { loadFiles, openApp, openConfigTab, sampleBytes, samplePath, selectFile } from './helpers';

// TP-Link Omada (#116): the answers of the API of its controller, shown as JSON and read as the
// gateway with its switches and access points, and how they are now.

const ANSWERS = 'omada/er-br13_api.txt';
const NAME = 'er-br13_api.txt';

async function lookUp(page: Page, flow: { source: string; destination: string; port: string }) {
  if (await page.getByTestId('flow-open').isVisible()) await page.getByTestId('flow-open').click();
  await page.getByTestId('flow-source').fill(flow.source);
  await page.getByTestId('flow-destination').fill(flow.destination);
  await page.getByTestId('flow-port').fill(flow.port);
  await page.getByTestId('flow-run').click();
}

test('reads the answers: the gateway, its three lists of rules and the original file', async ({
  page,
}) => {
  await openApp(page);
  await loadFiles(page, [samplePath(ANSWERS)], 1);
  await selectFile(page, NAME);
  await expect(page.getByTestId('field-os')).toContainText('TP-Link Omada');
  await expect(page.getByTestId('field-hostname')).toContainText('ER-BR13');

  await page.getByTestId('tab-policies').click();
  await expect(page.getByTestId('view-policies')).toContainText('tre elenchi di regole');
  const verdict = page.getByTestId('flow-verdict');
  await lookUp(page, { source: '10.34.10.101', destination: '10.34.40.10', port: '443' });
  await expect(verdict).toHaveAttribute('data-verdict', 'accept');
  await lookUp(page, { source: '10.34.10.101', destination: '10.34.40.10', port: '22' });
  await expect(verdict).toHaveAttribute('data-verdict', 'deny');
  await expect(page.getByTestId('flow-result')).toContainText('Uffici, il resto dei server');
  // A rule of some access points only: nothing is said for certain.
  await lookUp(page, { source: '10.34.30.111', destination: '10.34.10.101', port: '80' });
  await expect(page.getByTestId('flow-result')).toContainText('vale solo in quei punti della rete');

  await openConfigTab(page);
  await expect(page.getByTestId('rendered-alert')).toContainText('API di Omada');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('btn-download').click(),
  ]);
  expect(download.suggestedFilename()).toBe(NAME);
  expect(readFileSync(await download.path())).toEqual(sampleBytes(ANSWERS));
});

test('the switches and the access points, with how they are now', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath(ANSWERS)], 1);
  await selectFile(page, NAME);
  await expect(page.getByTestId('tab-fortiswitch')).toHaveText('Switch Omada');
  await page.getByTestId('tab-fortiswitch').click();
  const switches = page.getByTestId('view-fortiswitch').getByTestId('row-managed-switches');
  await expect(switches).toHaveCount(2);
  const core = switches.filter({ hasText: 'SW-BR13-CORE' }).first();
  await expect(core).toContainText('ER-BR13');
  await expect(core.getByTestId('managed-status')).toHaveText('collegato');

  await page.getByTestId('tab-wifi').click();
  await expect(page.getByTestId('view-wifi').getByTestId('row-access-points')).toHaveCount(2);
  await expect(page.getByTestId('ap-status').first()).toHaveText('acceso');

  await page.locator('[data-testid="managed-item"][data-device="SW-BR13-CORE"]').click();
  await expect(page.getByTestId('managed-switch-view')).toContainText('controller Omada');
  await page.getByTestId('tab-ports').click();
  await page.locator('[data-testid="port"][data-name="Port 3"]').click();
  await expect(page.getByText('telefono-br13-01').first()).toBeVisible();
  await expect(page.getByTestId('port-macs')).toBeVisible();
});
