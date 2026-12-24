import { expect, test } from '@playwright/test';
import { loadFiles, openApp, samplePath, selectFile } from './helpers';

// An ADOM of a FortiManager (#112): its packages are read as policies, but it is not a firewall.
const FMG = 'fortimanager/fmg-hq_root.txt';
const BR2 = 'fortigate/fgt-br2-60f-fortios-7.4.conf';

test('shows the packages, the templates and what changes on each device', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [FMG, BR2].map(samplePath), 2);
  await selectFile(page, 'fmg-hq_root.txt');
  await expect(page.getByTestId('count-policies')).toHaveAttribute('data-value', '8');
  await expect(page.getByTestId('count-managedDevices')).toHaveAttribute('data-value', '3');
  // Neither ports nor routes.
  for (const tab of ['interfaces', 'routing', 'vpn'])
    await expect(page.getByTestId(`tab-${tab}`)).toHaveCount(0);

  await page.getByTestId('tab-manager').click();
  await expect(page.getByTestId('manager-devices')).toHaveAttribute('data-count', '3');
  await expect(page.getByTestId('manager-config-status')).toHaveCount(3);
  await expect(page.getByTestId('manager-values')).toContainText('10.21.0.0/16');
  await expect(page.getByTestId('manager-interfaces')).toContainText('FGT-HQ (OFFICE): DATA');
  await page.getByTestId('row-manager-templates').filter({ hasText: 'SYSLOG' }).first().click();
  await expect(page.getByTestId('manager-template-text')).toContainText('set source-ip $(mgmt_ip)');

  // From a package to its policies; each rule leads to its own characters in the file.
  await page.getByTestId('manager-open-package').filter({ hasText: 'Filiali/Standard' }).click();
  await expect(page.getByTestId('vdom-select')).toHaveValue('Filiali/Standard');
  await expect(page.getByTestId('row-policies')).toHaveCount(5);
  await expect(page.locator('[data-warning="policy-no-log"]')).toHaveCount(1);
  await expect(page.getByTestId('flow-open')).toHaveCount(0);

  await page.getByTestId('tab-cleanup').click();
  await expect(page.getByTestId('view-cleanup')).toContainText('SRV-FAX');
  await expect(page.getByTestId('view-cleanup')).not.toContainText('SRV-SYSLOG');

  // The device already loaded opens from the list.
  await page.getByTestId('tab-manager').click();
  await page.getByTestId('manager-open-device').click();
  await expect(page.getByTestId('file-title')).toHaveText('fgt-br2-60f-fortios-7.4.conf');

  await page.getByTestId('nav-map').click();
  await expect(page.locator('[data-testid="map-device"][data-device="FGT-BR2"]')).toBeVisible();
  await expect(page.locator('[data-testid="map-device"][data-device="FMG-HQ"]')).toHaveCount(0);
});
