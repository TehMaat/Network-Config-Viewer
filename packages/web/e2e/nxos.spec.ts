import { expect, test, type Page } from '@playwright/test';
import { loadFiles, openApp, samplePath, selectFile } from './helpers';

// Cisco Nexus (#77): the two switches of a vPC pair, side by side, with the state of "show vpc"
// and what the two do not have in the same way.

const NX1 = 'sw-dc-nx1-n93180-nxos-10.3.txt';
const NX2 = 'sw-dc-nx2-n93180-nxos-10.3.txt';

async function openPair(page: Page) {
  await openApp(page);
  await loadFiles(
    page,
    [
      samplePath(`cisco-nxos/${NX1}`),
      samplePath(`cisco-nxos/${NX2}`),
      samplePath('show/sw-dc-nx1_sessione.txt'),
      samplePath('show/sw-dc-nx2_sessione.txt'),
    ],
    4,
  );
  await selectFile(page, NX1);
}

test('the vPC pair in the summary, with its state and its problems', async ({ page }) => {
  await openPair(page);
  await expect(page.getByTestId('field-os')).toContainText('Cisco NX-OS');
  const pair = page.getByTestId('pair');
  await expect(pair).toHaveAttribute('data-domain', '40');
  await expect(pair.getByTestId('pair-peer')).toContainText('SW-DC-NX2');
  await expect(pair.getByTestId('pair-peer')).toContainText('peer adjacency formed ok');
  await expect(pair.getByTestId('pair-role')).toContainText('primary');
  await expect(pair.getByTestId('pair-keepalive')).toContainText('10.40.99.12');
  await expect(pair.getByTestId('pair-lag')).toHaveCount(4);
  await expect(pair.locator('[data-testid="pair-lag"][data-id="10"]')).toContainText('HV-DC-03');
  // A server on one switch only.
  await expect(pair.locator('[data-testid="pair-lag"][data-id="30"]')).toContainText('manca');

  const problems = page.getByTestId('summary-problems');
  for (const code of ['pair-lag-one-side', 'pair-lag-vlans', 'pair-virtual-ip'])
    await expect(problems.locator(`[data-code="${code}"]`)).toBeVisible();

  await pair.getByTestId('pair-open').click();
  await expect(page.getByTestId('pair').getByTestId('pair-peer')).toContainText('SW-DC-NX1');
});

test('ports, virtual gateways and the peer-link on the map', async ({ page }) => {
  await openPair(page);
  await page.getByTestId('tab-ports').click();
  await expect(page.getByTestId('port-panel')).toHaveCount(1);
  await page.locator('[data-testid="port"][data-name="Ethernet1/1"]').click();
  const detail = page.getByTestId('port-detail');
  await expect(detail).toContainText('Port-channel10');
  await expect(detail.getByTestId('port-live-status')).toContainText('connected');
  await page.getByTestId('filter-ports').fill('Vlan200');
  await page.locator('[data-testid="row-ports"][data-id="Vlan200"]').click();
  await expect(detail).toContainText('10.40.200.1 (HSRP 200, priorità 110)');

  await page.getByTestId('tab-vlans').click();
  await expect(page.locator('[data-testid="row-vlans"][data-id="200"]')).toContainText(
    'VIP 10.40.200.1',
  );

  await page.getByTestId('nav-map').click();
  await expect(page.getByTestId('map-device')).toHaveCount(2);
  await page.locator('[data-testid="row-problems"][data-id^="pair-lag-vlans|"]').click();
  await expect(page.getByTestId('map-problems').or(page.locator('main')).first()).toContainText(
    'vPC 11',
  );
});
