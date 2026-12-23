import { expect, test, type Page } from '@playwright/test';
import { loadFiles, openApp, samplePath, selectFile } from './helpers';

// TP-Link JetStream is read (#89): the two switches of branch 7, behind its firewall.

const ACC = 'sw-br7-acc-t2600g-52ts.txt';
const DMZ = 'sw-br7-dmz-tl-sg3428xmp.txt';

async function openBranch(page: Page) {
  await openApp(page);
  await loadFiles(
    page,
    [
      samplePath('juniper/fw-br7-srx340-junos-22.4.txt'),
      samplePath('show/fw-br7_sessione.txt'),
      ...[ACC, DMZ].map((f) => samplePath(`tplink/${f}`)),
      ...['acc', 'dmz'].map((n) => samplePath(`show/sw-br7-${n}_sessione.txt`)),
    ],
    6,
  );
}

test('ports of a JetStream, with their real state', async ({ page }) => {
  await openBranch(page);
  await selectFile(page, ACC);
  await expect(page.getByTestId('field-vendor')).toContainText('TP-Link');
  await expect(page.getByTestId('field-os')).toContainText('TP-Link JetStream');
  await expect(page.getByTestId('field-model')).toContainText('T2600G-52TS');
  await page.getByTestId('tab-ports').click();
  await expect(page.getByTestId('port-panel')).toHaveCount(1);
  const detail = page.getByTestId('port-detail');
  await page.locator('[data-testid="port"][data-name="GigabitEthernet1/0/1"]').click();
  await expect(detail).toContainText('Reception');
  await expect(detail).toContainText('guest-vlan: VLAN 20');
  await expect(detail.getByTestId('port-live-status')).toContainText('LinkUp');
  await expect(detail.getByTestId('port-live')).toContainText('00:00:5e:00:53:28');

  await selectFile(page, DMZ);
  await page.getByTestId('tab-ports').click();
  await page.locator('[data-testid="port"][data-name="GigabitEthernet1/0/5"]').click();
  await expect(detail).toContainText('Telecamera ingresso');
  await expect(detail.getByTestId('port-live')).toContainText(/4[.,]1/);
});

test('the JetStream switches on the map, with the VLAN that is missing', async ({ page }) => {
  await openBranch(page);
  await page.getByTestId('nav-map').click();
  await expect(page.getByTestId('map-device')).toHaveCount(3);
  await expect(page.getByTestId('site-header')).toHaveText(['Filiale 7']);
  const problem = page.getByTestId('row-problems');
  await expect(problem).toHaveCount(1);
  await problem.click();
  const item = page.getByTestId('map-link-problem-list').getByTestId('problem');
  await expect(item).toHaveAttribute('data-code', 'trunk-allowed');
  await expect(item).toContainText('SW-BR7-DMZ');
});
