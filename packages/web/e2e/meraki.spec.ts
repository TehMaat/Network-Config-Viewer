import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { loadFiles, openApp, openConfigTab, sampleBytes, samplePath, selectFile } from './helpers';

// Cisco Meraki (#118): the answers of the Dashboard API about a network, shown as JSON and read as
// its firewall with its switches and access points, and how they are now.

const HUB = 'filiale-14_api.txt';
const SPOKE = 'filiale-15_api.txt';
const path = (name: string) => samplePath(`meraki/${name}`);

async function lookUp(page: Page, flow: { source: string; destination: string; port: string }) {
  if (await page.getByTestId('flow-open').isVisible()) await page.getByTestId('flow-open').click();
  await page.getByTestId('flow-source').fill(flow.source);
  await page.getByTestId('flow-destination').fill(flow.destination);
  await page.getByTestId('flow-port').fill(flow.port);
  await page.getByTestId('flow-run').click();
}

test('reads the answers: the firewall, its rules, its VPN and the original file', async ({
  page,
}) => {
  await openApp(page);
  await loadFiles(page, [path(HUB), path(SPOKE)], 2);
  await selectFile(page, HUB);
  await expect(page.getByTestId('field-os')).toContainText('Cisco Meraki');
  await expect(page.getByTestId('field-hostname')).toContainText('MX-BR14');

  await page.getByTestId('tab-policies').click();
  await expect(page.getByTestId('view-policies')).toContainText('tre elenchi di regole');
  const verdict = page.getByTestId('flow-verdict');
  await lookUp(page, { source: '10.35.10.21', destination: '10.36.10.21', port: '445' });
  await expect(verdict).toHaveAttribute('data-verdict', 'deny');
  await expect(page.getByTestId('flow-result')).toContainText('Niente condivisioni');
  await lookUp(page, { source: '10.35.10.21', destination: '198.51.100.99', port: '443' });
  await expect(verdict).toHaveAttribute('data-verdict', 'accept');

  // The other side of an AutoVPN is a network, not an address; the rest is up to the Dashboard.
  await page.getByTestId('tab-vpn').click();
  const tunnel = page.getByTestId('row-tunnels').filter({ hasText: 'AutoVPN Filiale 15' });
  await expect(tunnel.getByTestId('tunnel-live')).toHaveText('1 su, 0 giù');
  await tunnel.click();
  const detail = page.getByTestId('tunnel-detail');
  await expect(detail).toContainText('Filiale 15');
  await expect(detail).toContainText('La cifratura e le chiavi le sceglie la Dashboard');
  await expect(detail).toContainText('MX-BR15');

  await openConfigTab(page);
  await expect(page.getByTestId('rendered-alert')).toContainText('API di Meraki');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('btn-download').click(),
  ]);
  expect(download.suggestedFilename()).toBe(HUB);
  expect(readFileSync(await download.path())).toEqual(sampleBytes(`meraki/${HUB}`));
});

test('the switches and the access points, with how they are now', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [path(HUB)], 1);
  await selectFile(page, HUB);
  await expect(page.getByTestId('tab-fortiswitch')).toHaveText('Switch Meraki');
  await page.getByTestId('tab-fortiswitch').click();
  await expect(page.getByTestId('view-fortiswitch')).toContainText('Uno stack è uno switch solo');
  const switches = page.getByTestId('view-fortiswitch').getByTestId('row-managed-switches');
  await expect(switches).toHaveCount(2);
  await expect(page.getByTestId('managed-status')).toHaveText(['collegato', 'collegato']);

  await page.getByTestId('tab-wifi').click();
  await expect(page.getByTestId('view-wifi').getByTestId('row-access-points')).toHaveCount(2);

  await page.locator('[data-testid="managed-item"][data-device="SW-BR14-CORE"]').click();
  await expect(page.getByTestId('managed-switch-view')).toContainText('rete Meraki di MX-BR14');
  await page.getByTestId('tab-ports').click();
  await page.locator('[data-testid="port"][data-name="Port 1/5"]').click();
  await expect(page.getByTestId('port-macs')).toContainText('02:00:5e:14:01:01');
});
