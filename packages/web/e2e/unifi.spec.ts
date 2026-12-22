import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { loadFiles, openApp, openConfigTab, sampleBytes, samplePath, selectFile } from './helpers';

// UniFi gateways (#61): the backup of the Network application, encrypted, shown as JSON and read
// as the gateway with its switches and access points; the state of ubios-udapi-server taken on
// the gateway, joined to it, with what differs from the backup among its problems.

const BACKUP = 'ubiquiti/ucg-br11-network-9.0_backup.unf';
const NAME = 'ucg-br11-network-9.0_backup.unf';
const LEGACY = 'ubiquiti/udm-br12-network-8.6_autobackup_2025-11-01.unf';
const STATE = 'show/ucg-br11_ubios-udapi-server.state';

async function lookUp(page: Page, flow: { source: string; destination: string; port: string }) {
  if (await page.getByTestId('flow-open').isVisible()) await page.getByTestId('flow-open').click();
  await page.getByTestId('flow-source').fill(flow.source);
  await page.getByTestId('flow-destination').fill(flow.destination);
  await page.getByTestId('flow-port').fill(flow.port);
  await page.getByTestId('flow-run').click();
}

test('reads the backup: the gateway, its policies between zones and the original file', async ({
  page,
}) => {
  await openApp(page);
  await loadFiles(page, [samplePath(BACKUP)], 1);
  await selectFile(page, NAME);
  await expect(page.getByTestId('field-os')).toContainText('UniFi');
  await expect(page.getByTestId('field-hostname')).toContainText('UCG-BR11');

  await page.getByTestId('tab-policies').click();
  await expect(page.getByTestId('view-policies')).toContainText('coppia di zone');
  await lookUp(page, { source: '10.32.10.50', destination: '10.32.30.10', port: '80' });
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'accept');
  await expect(page.getByTestId('flow-result')).toContainText('Uffici verso il web dei server');
  await lookUp(page, { source: '198.51.100.80', destination: '192.0.2.162', port: '443' });
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'accept');
  await expect(page.getByTestId('flow-nat-destination')).toHaveAttribute(
    'data-value',
    '10.32.30.10',
  );

  // The configuration is the database of the backup as JSON; the download is the backup itself.
  await openConfigTab(page);
  await expect(page.getByTestId('rendered-alert')).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('btn-download').click(),
  ]);
  expect(download.suggestedFilename()).toBe(NAME);
  expect(readFileSync(await download.path())).toEqual(sampleBytes(BACKUP));
});

test('the switches and the access points of the backup', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath(BACKUP)], 1);
  await selectFile(page, NAME);
  await page.getByTestId('tab-fortiswitch').click();
  const switches = page.getByTestId('view-fortiswitch').getByTestId('row-managed-switches');
  await expect(switches).toHaveCount(2);
  // The uplink of the core switch, from the controller: port 1 of the gateway.
  await expect(switches.first()).toContainText('USW-BR11-CORE');
  await expect(switches.first()).toContainText('UCG-BR11');

  await page.getByTestId('tab-wifi').click();
  const wifi = page.getByTestId('view-wifi');
  await expect(wifi.getByTestId('row-ssids').filter({ hasText: 'BR11-Uffici' })).toContainText(
    'RADIUS-SEDE',
  );
  await expect(wifi.getByTestId('row-access-points')).toHaveCount(2);
  // The keys of the networks are in the backup only, never in the views.
  await expect(wifi).not.toContainText('x_passphrase');

  await page.locator('[data-testid="managed-item"][data-device="USW-BR11-CORE"]').click();
  await expect(page.getByTestId('managed-switch-view')).toBeVisible();
});

test('the state of the gateway joins its backup and tells what differs', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath(BACKUP), samplePath(STATE)], 2);
  await selectFile(page, 'ucg-br11_ubios-udapi-server.state');
  await expect(page.getByTestId('field-commands')).toContainText('cat ubios-udapi-server.state');

  await selectFile(page, NAME);
  const summary = page.getByTestId('summary-problems');
  await expect(summary.locator('[data-code="unifi-not-applied"]')).toContainText('10.32.50.0/24');
  await expect(summary.locator('[data-code="unifi-not-in-backup"]')).toContainText('10.32.60.0/24');
});

test('the rules of the versions before the zones', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath(LEGACY)], 1);
  await selectFile(page, 'udm-br12-network-8.6_autobackup_2025-11-01.unf');
  await expect(page.getByTestId('field-hostname')).toContainText('UDM-BR12');
  await page.getByTestId('tab-policies').click();
  await lookUp(page, { source: '10.33.40.20', destination: '10.33.10.20', port: '445' });
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'deny');
  await expect(page.getByTestId('flow-result')).toContainText('Telecamere solo verso Internet');
});
