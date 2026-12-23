import { expect, test, type Page } from '@playwright/test';
import { loadFiles, openApp, samplePath, selectFile } from './helpers';

// Ubiquiti EdgeSwitch is read (#91): the two switches of branch 10, behind its EdgeRouter.

const ACC = 'sw-br10-acc-es-24-250w.txt';
const DMZ = 'sw-br10-dmz-es-8-150w_sessione.txt';

async function openBranch(page: Page) {
  await openApp(page);
  await loadFiles(
    page,
    [
      samplePath('ubiquiti/er-br10-er4-edgeos-2.0.txt'),
      samplePath('show/er-br10_sessione.txt'),
      ...[ACC, DMZ].map((f) => samplePath(`ubiquiti/${f}`)),
      samplePath('show/sw-br10-acc_sessione.txt'),
    ],
    5,
  );
}

test('ports of an EdgeSwitch, those it does not write too', async ({ page }) => {
  await openBranch(page);
  await selectFile(page, ACC);
  await expect(page.getByTestId('field-vendor')).toContainText('Ubiquiti');
  await expect(page.getByTestId('field-os')).toContainText('Ubiquiti EdgeSwitch');
  await expect(page.getByTestId('field-model')).toContainText('ES-24-250W');
  await page.getByTestId('tab-ports').click();
  await expect(page.getByTestId('port-panel')).toHaveCount(1);
  const detail = page.getByTestId('port-detail');
  const port = (name: string) => page.locator(`[data-testid="port"][data-name="${name}"]`);
  await port('0/1').click();
  await expect(detail).toContainText('Postazione con telefono');
  await expect(detail).toContainText('guest-vlan: VLAN 20');
  await expect(detail.getByTestId('port-live-status')).toContainText('Up');
  await expect(detail.getByTestId('port-live')).toContainText('00:00:5e:00:53:b1');
  // Nothing of this port is in the file.
  await port('0/20').click();
  await expect(detail).toContainText('0/20');
  await expect(detail.getByTestId('port-live-status')).toContainText('Down');

  // The session log with the whole configuration.
  await selectFile(page, DMZ);
  await expect(page.getByTestId('field-model')).toContainText('ES-8-150W');
  await expect(page.getByTestId('summary-management')).toContainText('10.31.10.3');
});

test('the EdgeSwitches on the map, behind their router', async ({ page }) => {
  await openBranch(page);
  await page.getByTestId('nav-map').click();
  await expect(page.getByTestId('map-device')).toHaveCount(3);
  await expect(page.getByTestId('site-header')).toHaveText(['Filiale 10']);
  await expect(page.getByTestId('row-problems')).toHaveCount(0);
});
