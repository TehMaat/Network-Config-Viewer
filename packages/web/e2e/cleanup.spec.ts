import { expect, test, type Page } from '@playwright/test';
import { loadFiles, openApp, samplePath } from './helpers';

// Cleanup report of a device (#20, part 2): rules never used or that can go, objects not
// used or duplicated, broken groups.

const DC = 'fortigate/fgt-dc-120g-fortios-8.0-vdom.conf';
const HQ = 'fortigate/fgt-hq-100f-fortios-7.2-vdom.conf';
const CORE = 'cisco-ios/sw-hq-core-c9300-iosxe-17.12-stack.txt';

const rows = (page: Page) => page.locator('[data-testid="row-cleanup"]');

test('reports the policies and objects of a FortiGate to clean, and opens them', async ({
  page,
}) => {
  await openApp(page);
  await loadFiles(page, [samplePath(DC)], 1);
  await page.getByTestId('tab-cleanup').click();
  await expect(page.getByTestId('table-cleanup')).toHaveAttribute('data-rows', '9');

  // Only the errors: the deny policy that the policy before it hides.
  await page.getByTestId('cleanup-severity').getByText('Errore (1)').click();
  await expect(rows(page)).toHaveCount(1);
  await rows(page).first().click();
  const detail = page.getByTestId('cleanup-detail');
  await expect(detail).toHaveAttribute('data-code', 'policy-shadowed');
  await expect(page.getByTestId('cleanup-why')).toContainText('2 · Server-verso-Internet');

  // The policy opens in its view, in its VDOM, with the mark on it.
  await page.getByTestId('cleanup-open-policy').click();
  await expect(page.getByTestId('vdom-select')).toHaveValue('CORE');
  await expect(page.getByTestId('policy-detail')).toHaveAttribute('data-id', '3');
  await expect(page.getByTestId('policy-cleanup')).toContainText('azione diversa');
  await expect(
    page.locator('[data-testid="row-policies"][data-id="4"] [data-cleanup="policy-redundant"]'),
  ).toBeVisible();

  // Back to the report: all the findings, filtered by problem.
  await page.getByTestId('tab-cleanup').click();
  await page.getByTestId('cleanup-code').click();
  await page.getByRole('option', { name: 'Oggetto duplicato' }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText('SRV-DNS-PRIMARIO');
});

test('marks the shadowed policy of the head office in the policies', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath(HQ)], 1);
  await page.getByTestId('tab-policies').click();
  const row = page.locator('[data-testid="row-policies"][data-id="8"]');
  await expect(row.locator('[data-cleanup="policy-shadowed"]')).toContainText(
    'oscurata dalla 4 · Filiali-verso-Sede',
  );
  // "Only with warnings" keeps the policies the cleanup marks.
  await page.getByTestId('policy-only-warnings').click();
  await expect(row).toBeVisible();
});

test('reports the ACLs and object groups of a switch to clean', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath(CORE)], 1);
  await page.getByTestId('tab-cleanup').click();
  await expect(page.getByTestId('table-cleanup')).toHaveAttribute('data-rows', '5');
  await rows(page).filter({ hasText: 'ACL-VECCHIA-DMZ' }).click();
  await expect(page.getByTestId('cleanup-detail')).toHaveAttribute('data-code', 'acl-unused');
  await page.getByTestId('cleanup-open-acl').click();
  await expect(page.getByTestId('acl-detail')).toHaveAttribute('data-acl', 'ACL-VECCHIA-DMZ');

  // The duplicated entry of the VTY access list is marked in the ACL.
  await page.locator('[data-testid="row-acls"][data-id="MGMT-ACCESS"]').click();
  await expect(
    page.locator('[data-testid="row-acl-entries"] [data-cleanup="acl-entry-shadowed"]'),
  ).toHaveCount(1);
});
