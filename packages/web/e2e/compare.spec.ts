import { expect, test } from '@playwright/test';
import { loadFiles, openApp, samplePath, selectFile } from './helpers';

// Comparison of two versions of the same device (#29): in the meaning and in the text.

const BR1 = 'fortigate/fgt-br1-60f-fortios-7.0.conf';
const BR1_OLD = 'versioni/fgt-br1-60f-fortios-7.0_2025-05-12.conf';
const CORE = 'cisco-ios/sw-hq-core-c9300-iosxe-17.12-stack.txt';

test('compares two versions of a FortiGate in the meaning and in the text', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath(BR1), samplePath(BR1_OLD)], 2);
  await selectFile(page, 'fgt-br1-60f-fortios-7.0.conf');
  await page.getByTestId('tab-compare').click();
  // The older on the left, the current one on the right.
  await expect(page.getByTestId('compare-from')).toContainText('2025-05-12');
  await expect(page.getByTestId('compare-to')).toContainText('fgt-br1-60f-fortios-7.0.conf');
  await expect(page.getByTestId('compare-summary')).toHaveText(
    'Aggiunti: 0 · tolti: 1 · cambiati: 3',
  );
  await page.locator('[data-testid="row-compare"]').filter({ hasText: 'SRV-SYSLOG' }).click();
  const field = page.locator('[data-testid="compare-field"][data-field="subnet"]');
  await expect(field).toContainText('10.40.100.31/32');
  await expect(field).toContainText('10.40.100.30/32');
  await page
    .locator('[data-testid="row-compare"]')
    .filter({ hasText: 'Gestione-verso-DNS' })
    .click();
  await expect(page.getByTestId('compare-detail')).toContainText('posizione nell');

  // The current version opens at the lines of the element.
  await page.getByTestId('compare-open-b').click();
  await expect(page.getByTestId('config-panel')).toBeVisible();

  await page.getByTestId('tab-compare').click();
  await page.getByTestId('compare-mode').getByText('Nel testo').click();
  await expect(page.getByTestId('compare-text-summary')).toContainText('righe aggiunte');
  await expect(page.getByTestId('compare-counter')).toHaveText(/^1 di \d+$/);
  await page.getByTestId('compare-next').click();
  await expect(page.getByTestId('compare-counter')).toHaveText(/^2 di \d+$/);
  await expect(page.locator('.ncv-diff-text[data-kind="added"]').first()).toBeVisible();
  await expect(page.locator('.ncv-diff-text[data-kind="removed"]').first()).toBeVisible();
});

test('shows the comparison only with two versions or more', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath(CORE)], 1);
  await expect(page.getByTestId('tab-summary')).toBeVisible();
  await expect(page.getByTestId('tab-compare')).toHaveCount(0);
});
