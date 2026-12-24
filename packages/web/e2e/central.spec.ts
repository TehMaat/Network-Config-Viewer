import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { loadFiles, openApp, openConfigTab, sampleBytes, samplePath, selectFile } from './helpers';

// Aruba Central (#120): the answers of its API about the access points with AOS 10 of a site, shown
// as JSON and read as its Wi-Fi, with the ports of the switch they are on.

const SITE = 'stabilimento_api.txt';
const path = samplePath(`aruba-central/${SITE}`);

test('reads the access points of a site, and keeps the original file', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [path], 1);
  await selectFile(page, SITE);
  await expect(page.getByTestId('field-os')).toContainText('Aruba Central');
  await expect(page.getByTestId('field-hostname')).toContainText('Stabilimento');

  await page.getByTestId('tab-wifi').click();
  // It has no ports and no routes of its own.
  await expect(page.getByTestId('tab-ports')).toHaveCount(0);
  await expect(page.getByTestId('tab-routing')).toHaveCount(0);
  const wifi = page.getByTestId('view-wifi');
  await expect(wifi).toContainText('nel tunnel verso un gateway');
  const points = wifi.getByTestId('row-access-points');
  await expect(points).toHaveCount(3);
  const first = points.filter({ hasText: 'AP-ST-01' });
  await expect(first).toContainText('SW-ST-ACC1 1/1/15');
  await expect(first).toContainText('AZIENDA, PRODUZIONE, OSPITI');
  await expect(first).toContainText('acceso');
  await expect(points.filter({ hasText: 'AP-ST-03' })).toContainText('non collegato');
  await expect(wifi).toContainText('TABLET-LINEA-3');

  await openConfigTab(page);
  await expect(page.getByTestId('rendered-alert')).toContainText('API di Aruba Central');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('btn-download').click(),
  ]);
  expect(download.suggestedFilename()).toBe(SITE);
  expect(readFileSync(await download.path())).toEqual(sampleBytes(`aruba-central/${SITE}`));
});
