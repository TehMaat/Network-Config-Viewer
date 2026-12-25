import { expect, test, type Page } from '@playwright/test';
import { fakeApi } from '../../server/test/fake-api';
import { netbox, TOKEN_V2 } from '../../server/test/fake-netbox';
import { loadFiles, openApp, samplePath } from './helpers';
import { address } from './live';

// The racks and the sockets from NetBox (#129), that answers on this machine with invented racks.

async function openRacks(page: Page) {
  await openApp(page);
  await page.getByTestId('btn-start-import').click();
  await page.getByTestId('client-import-input').setInputFiles(samplePath('cliente-esempio.zip'));
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(83);
  await page.getByTestId('nav-rack').click();
}
async function openImport(page: Page) {
  await page.getByTestId('btn-rack-import').click();
  await page.getByTestId('btn-netbox-import').click();
  await expect(page.getByTestId('netbox-access')).toBeVisible();
}
const row = (page: Page, what: 'item' | 'rack' | 'problem' | 'site', name: string) =>
  page.locator(`[data-testid="netbox-${what}"][data-name="${name}"]`);
const count = (page: Page, what: string) =>
  page.locator(`[data-testid="netbox-count"][data-what="${what}"]`);
const error = (page: Page) => page.getByTestId('live-error');

test('racks and sockets from NetBox: what changes, then the racks', async ({ page }) => {
  const fake = await fakeApi(netbox(), { host: '0.0.0.0' });
  await openRacks(page);
  await openImport(page);

  // It says what is missing, then whose certificate it is; the token goes only after that.
  await page.getByTestId('btn-netbox-read').click();
  await expect(page.getByTestId('netbox-access')).toContainText('Serve il token.');
  await page.getByTestId('input-netbox-host').fill(address());
  await page.getByTestId('input-netbox-port').fill(String(fake.port));
  await page.getByTestId('input-netbox-token').fill(TOKEN_V2);
  await page.getByTestId('input-netbox-tenant').fill('Nessuno');
  await page.getByTestId('btn-netbox-read').click();
  await expect(error(page)).toHaveAttribute('data-error', 'host-key-new');
  await expect(error(page)).toContainText(fake.fingerprint);
  expect(fake.asked).toEqual([]);
  await page.getByTestId('btn-netbox-trust').click();
  await expect(error(page)).toHaveAttribute('data-error', 'tenant-not-found');
  await expect(page.getByTestId('live-choices')).toContainText('Altra Azienda, Esempio Rete');
  await page.getByTestId('input-netbox-tenant').fill('Esempio Rete');
  await page.getByTestId('btn-netbox-read').click();

  // The site with another name is known by its devices, and nothing of the other tenant is here.
  await expect(page.getByTestId('netbox-site')).toHaveCount(2);
  const store = row(page, 'site', 'Magazzino Est').getByTestId('select-netbox-site');
  await expect(store).toHaveValue('Filiale 4');
  await expect(count(page, 'racks')).toHaveText('2 rack');
  await expect(row(page, 'rack', 'Magazzino')).toContainText('24 unità');
  await expect(row(page, 'item', 'UPS 1000 VA')).toHaveAttribute('data-status', 'changed');
  await expect(page.locator('[data-testid="netbox-problem"][data-kind="taken"]')).toContainText(
    'KVM-HQ-01',
  );
  await expect(page.locator('[data-testid="sockets-import-problem"]')).toHaveCount(1);
  // The sockets have the port at the other end of the cable, also of the second switch of a stack.
  await expect(
    page.locator('[data-testid="sockets-import-row"]').filter({ hasText: 'SW-BR4-ACC' }).first(),
  ).toBeVisible();

  // A site can be left out, and what is not of the client too.
  await store.click();
  await page.getByRole('option', { name: 'Non importare' }).click();
  await expect(count(page, 'racks')).toHaveText('1 rack');
  await store.click();
  await page.getByRole('option', { name: 'Filiale 4' }).click();
  await expect(count(page, 'racks')).toHaveText('2 rack');
  const items = await count(page, 'items').innerText();
  await page.getByTestId('netbox-others').click();
  await expect(count(page, 'items')).not.toHaveText(items);
  await expect(page.locator('[data-kind="not-client"]').first()).toBeVisible();
  await page.getByTestId('netbox-others').click();
  await expect(count(page, 'items')).toHaveText(items);

  const saved = page.waitForResponse(
    (r) => r.request().method() === 'PUT' && r.url().endsWith('/racks'),
  );
  await page.getByTestId('btn-netbox-confirm').click();
  expect((await saved).status()).toBe(200);
  await page.locator('[data-testid="rack-site"][data-site="Filiale 4"]').click();
  await page.locator('[data-testid="rack-tab"][data-rack="Magazzino"]').click();
  await expect(page.locator('[data-testid="rack-item"][data-name="PP-M1"]')).toBeVisible();

  // Read again, there is nothing else to change; the token was not kept.
  await openImport(page);
  await expect(page.getByTestId('input-netbox-host')).toHaveValue(address());
  await expect(page.getByTestId('input-netbox-tenant')).toHaveValue('Esempio Rete');
  await page.getByTestId('btn-netbox-read').click();
  await expect(page.getByTestId('netbox-access')).toContainText('Serve il token.');
  await page.getByTestId('input-netbox-token').fill(TOKEN_V2);
  await page.getByTestId('btn-netbox-read').click();
  await expect(count(page, 'racks')).toHaveText('0 rack');
  await expect(page.getByTestId('netbox-nothing')).toBeVisible();
  await expect(page.getByTestId('btn-netbox-confirm')).toBeDisabled();
  await page.getByTestId('btn-netbox-cancel').click();

  // It is not one of the devices of the client.
  await page.getByTestId('client-menu').click();
  await page.getByTestId('btn-client-devices').click();
  await expect(page.getByTestId('live-empty')).toBeVisible();
  await fake.close();
});

test('NetBox is of a client: without one there are only the files', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath('cisco-ios/sw-br1-acc-c2960x-ios-15.2-stack.txt')], 1);
  await page.getByTestId('nav-rack').click();
  await expect(page.getByTestId('btn-rack-new')).toBeVisible();
  await expect(page.getByTestId('btn-rack-import')).toHaveCount(0);
});
