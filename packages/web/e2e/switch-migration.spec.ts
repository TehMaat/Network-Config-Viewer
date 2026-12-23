import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileItem, loadFiles, openApp, samplePath, selectFile } from './helpers';

// The conversion of a switch to a Catalyst or to an Aruba CX (#96): the new switch and its
// members, where every port goes in the table and on the fronts, every element with its state,
// the configuration read again port by port, and the choices kept in the client.

const view = (page: Page) => page.getByTestId('switch-migration-view');
const row = (page: Page, id: string) =>
  page.locator(`[data-testid="row-switch-ports"][data-id="${id}"]`);
const from = (page: Page, id: string) =>
  page.locator(`[data-testid="switch-front-source"][data-port="${id}"]`);
const to = (page: Page, name: string) =>
  page.locator(`[data-testid="switch-front-target"][data-front-target="${name}"]`);

async function openMigration(page: Page) {
  await page.getByTestId('tab-migration').click();
  await expect(view(page)).toBeVisible();
}

async function chooseModel(page: Page, n: number, key: string) {
  const model = page.getByTestId('switch-model').nth(n);
  await model.click();
  await model.fill(key);
  await page.getByRole('option', { name: `(${key})` }).click();
}

test('converts a Catalyst to an Aruba CX, with the ports moved by hand', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath('cisco-ios/sw-hq-acc2-c9200-iosxe-17.9.txt')], 1);
  await openMigration(page);
  await expect(page.getByTestId('switch-no-model')).toBeVisible();
  await expect(page.getByTestId('migration-save-state')).toHaveAttribute('data-state', 'tab');
  await page.getByTestId('switch-os').click();
  await page.getByRole('option', { name: 'Aruba AOS-CX' }).click();
  await chooseModel(page, 0, 'JL661A');

  // The same number, on the front and in the table.
  const port = (n: number) => `sw-hq-acc2|GigabitEthernet1/0/${n}`;
  await expect(from(page, port(5))).toHaveAttribute('data-target', '1/1/5');
  await expect(row(page, port(5)).getByTestId('switch-port-target')).toHaveValue('1/1/5');

  // Dragged on another one: the two are swapped.
  const a = (await from(page, port(5)).boundingBox())!;
  const b = (await to(page, '1/1/9').boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(from(page, port(5))).toHaveAttribute('data-target', '1/1/9');
  await expect(from(page, port(9))).toHaveAttribute('data-target', '1/1/5');

  // Clicked first one and then the other, the first with the keyboard.
  await from(page, port(1)).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('switch-fronts-help')).toContainText('GigabitEthernet1/0/1');
  await to(page, '1/1/47').click();
  await expect(from(page, port(1))).toHaveAttribute('data-target', '1/1/47');

  // From the table; and one that stays out.
  await row(page, port(2)).getByTestId('switch-port-target').click();
  await page.getByRole('option', { name: '1/1/46', exact: true }).click();
  await expect(from(page, port(2))).toHaveAttribute('data-target', '1/1/46');
  await row(page, port(3)).getByTestId('switch-port-skip').click();
  await expect(from(page, port(3))).toHaveAttribute('data-target', '');
  await expect(row(page, port(3))).toContainText('Scelta tua');
  await page.getByTestId('switch-port-filter').getByText('Scelte a mano').click();
  // Only what was moved, swapped or left out.
  await expect(row(page, port(5))).toBeVisible();
  await expect(row(page, port(12))).toHaveCount(0);

  await page.getByTestId('migration-section').getByText('Configurazione').click();
  await expect(page.getByTestId('migration-config')).toContainText('interface 1/1/47');
  await expect(page.getByTestId('migration-propose')).toBeDisabled();
  const conf = page.waitForEvent('download');
  await page.getByTestId('migration-download').click();
  expect((await conf).suggestedFilename()).toBe('SW-HQ-ACC2.txt');

  await page.getByTestId('migration-section').getByText('Verifica').click();
  await expect(page.getByTestId('switch-reread')).toContainText('righe capite');
  await expect(page.getByTestId('switch-verify-summary')).toContainText(', 0 diverse.');

  const html = page.waitForEvent('download');
  await page.getByTestId('migration-report-html').click();
  expect(readFileSync(await (await html).path(), 'utf8')).toContain(
    'Conversione di SW-HQ-ACC2 verso SW-HQ-ACC2',
  );
  const xlsx = page.waitForEvent('download');
  await page.getByTestId('migration-report-xlsx').click();
  expect((await xlsx).suggestedFilename()).toBe('SW-HQ-ACC2-migrazione.xlsx');

  // All back to the proposal.
  await page.getByTestId('migration-section').getByText('Porte').click();
  await page.getByTestId('switch-port-reset').click();
  await expect(from(page, port(5))).toHaveAttribute('data-target', '1/1/5');
});

test('puts a vPC pair on a stack of Catalyst, or makes a VSX pair of it', async ({ page }) => {
  await openApp(page);
  await loadFiles(
    page,
    [
      samplePath('cisco-nxos/sw-dc-nx1-n93180-nxos-10.3.txt'),
      samplePath('cisco-nxos/sw-dc-nx2-n93180-nxos-10.3.txt'),
    ],
    2,
  );
  await selectFile(page, 'sw-dc-nx1-n93180-nxos-10.3.txt');
  await openMigration(page);
  await expect(page.getByTestId('switch-pair-hint')).toContainText('SW-DC-NX2');

  // Alone, on a CX that makes VSX: the role comes from the other half.
  await page.getByTestId('switch-os').click();
  await page.getByRole('option', { name: 'Aruba AOS-CX' }).click();
  await chooseModel(page, 0, 'JL704C');
  await page.getByTestId('migration-section').getByText('Configurazione').click();
  const config = page.getByTestId('migration-config');
  await expect(config).toContainText('role primary');
  await expect(config).toContainText('interface lag 10 multi-chassis');

  // The two on a stack: another system, its modules, and the other half with it.
  await page.getByTestId('switch-os').click();
  await page.getByRole('option', { name: 'Cisco IOS-XE' }).click();
  await chooseModel(page, 0, 'C9300X-48HX');
  await expect(page.getByTestId('switch-module')).toHaveValue(/C9300X-NM/);
  await page.getByTestId('switch-add-member').click();
  await expect(page.getByTestId('switch-member')).toHaveCount(2);
  await page.getByTestId('switch-pair-add').click();
  await expect(page.getByTestId('switch-pair-hint')).toHaveCount(0);
  await page.getByTestId('migration-section').getByText('Porte').click();
  await expect(from(page, 'sw-dc-nx2|Ethernet1/1')).toHaveAttribute(
    'data-target',
    'TenGigabitEthernet2/0/1',
  );
  // The peer-link is not needed any more.
  await expect(from(page, 'sw-dc-nx1|Ethernet1/53')).toHaveAttribute('data-target', '');
  await page.getByTestId('migration-section').getByText('Elementi').click();
  const items = page.locator('[data-testid="row-switch-items"]');
  await page.getByTestId('migration-kind-filter').click();
  await page.getByRole('option', { name: 'Coppia', exact: true }).click();
  await expect(items).toHaveCount(2);
  await expect(items.first()).toContainText('I due switch della coppia sono uno solo');
  // The lines of the other switch open in its own file.
  await items.nth(1).getByTestId('btn-source').click();
  await expect(page.getByTestId('file-title')).toHaveText('sw-dc-nx2-n93180-nxos-10.3.txt');
});

test('keeps the choices in the example client and saves a proposed version', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('btn-start-import').click();
  await page.getByTestId('client-import-input').setInputFiles(samplePath('cliente-esempio.zip'));
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(77);
  await selectFile(page, 'sw-br7-acc-t2600g-52ts.txt');
  await openMigration(page);
  await expect(page.getByTestId('migration-save-state')).toHaveAttribute('data-state', 'saved');
  await expect(page.getByTestId('switch-hostname')).toHaveValue('SW-BR7-CORE');
  await expect(page.getByTestId('switch-member')).toHaveCount(2);
  await expect(page.getByTestId('switch-issue')).toHaveAttribute('data-code', 'stack-links');
  await expect(from(page, 'sw-br7-acc|GigabitEthernet1/0/44')).toHaveAttribute(
    'data-target',
    '2/1/47',
  );
  // The cable between the two switches, known from the map.
  await expect(from(page, 'sw-br7-dmz|GigabitEthernet1/0/24')).toHaveAttribute('data-target', '');

  const saved = page.waitForResponse(
    (r) => r.request().method() === 'PUT' && r.url().endsWith('/migrations'),
  );
  await page.getByTestId('switch-version').click();
  await page.getByRole('option', { name: '10.16', exact: true }).click();
  expect((await saved).ok()).toBe(true);

  await page.getByTestId('migration-section').getByText('Configurazione').click();
  await page.getByTestId('migration-propose').click();
  const proposal = fileItem(page, 'SW-BR7-CORE.txt');
  await expect(proposal).toHaveAttribute('data-saved', 'yes');
  await expect(proposal.getByTestId('version-badge')).toHaveText('proposta');
  await expect(
    fileItem(page, 'sw-br7-acc-t2600g-52ts.txt').getByTestId('version-badge'),
  ).toHaveText('attuale');
});

test('converts a FortiSwitch from the configuration of its FortiGate', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath('fortigate/fgt-campus-200f-fortios-7.6.conf')], 1);
  await page.getByTestId('tab-fortiswitch').click();
  await page.getByTestId('table-managed-switches').getByText('FSW-CAMPUS-01').click();
  await openMigration(page);
  await chooseModel(page, 0, 'C9300-48P');
  await page.getByTestId('migration-section').getByText('Verifica').click();
  await expect(page.getByTestId('switch-verify-summary')).toContainText(', 0 diverse.');
});

// The place of the new switch in the rack and the cables of the sockets (#98).
test('plans the cabling of the new switch from the rack', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('btn-start-import').click();
  await page.getByTestId('client-import-input').setInputFiles(samplePath('cliente-esempio.zip'));
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(77);
  await page.getByTestId('nav-rack').click();
  await page.locator('[data-testid="rack-site"][data-site="Filiale 7"]').click();
  await page.locator('[data-testid="rack-item"][data-id="i32"]').getByText('SW-BR7-ACC').click();
  await page.getByTestId('btn-rack-plan').click();

  await expect(page.getByTestId('cabling-section')).toBeVisible();
  await expect(page.getByTestId('cabling-crossings')).toHaveText('Incroci: 136 oggi, 3 dopo');
  await expect(page.getByTestId('cabling-lengths')).toContainText('32 × 0,5');
  await expect(page.getByTestId('cabling-cable')).toHaveCount(33);
  await expect(page.getByTestId('cabling-unit').first()).toHaveValue('U10');

  // A socket dragged onto the port of another one: the two are swapped.
  const socket = (port: string) =>
    page.locator(`[data-testid="cabling-socket"][data-source="sw-br7-acc|${port}"]`);
  const port = (name: string) =>
    page.locator(`[data-testid="cabling-port"][data-front-target="${name}"]`);
  await expect(port('1/1/1')).toHaveAttribute('data-source', 'sw-br7-acc|GigabitEthernet1/0/13');
  await expect(port('1/1/3')).toHaveAttribute('data-source', 'sw-br7-acc|GigabitEthernet1/0/20');
  await socket('GigabitEthernet1/0/13').scrollIntoViewIfNeeded();
  const a = (await socket('GigabitEthernet1/0/13').boundingBox())!;
  const b = (await port('1/1/3').boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(port('1/1/3')).toHaveAttribute('data-source', 'sw-br7-acc|GigabitEthernet1/0/13');
  await expect(port('1/1/1')).toHaveAttribute('data-source', 'sw-br7-acc|GigabitEthernet1/0/20');

  // From the panel of the socket, with the configuration of its new port.
  await socket('GigabitEthernet1/0/13').click();
  const detail = page.getByTestId('cabling-detail');
  await expect(detail).toContainText('PDL-701');
  await expect(page.getByTestId('cabling-config')).toContainText('interface 1/1/3');
  await page.getByTestId('cabling-target').click();
  await page.getByRole('option', { name: '1/1/30', exact: true }).click();
  await expect(port('1/1/30')).toHaveAttribute('data-source', 'sw-br7-acc|GigabitEthernet1/0/13');
  await expect(page.getByTestId('cabling-config')).toContainText('interface 1/1/30');

  // Today the cables go to the two old switches.
  await page.getByTestId('cabling-when').getByText('Oggi').click();
  await expect(page.getByTestId('cabling-port')).toHaveCount(0);
  await expect(page.getByTestId('cabling-cable')).toHaveCount(33);

  // Another unit, and the ports by VLAN.
  await page.getByTestId('cabling-when').getByText('Dopo la migrazione').click();
  await page.getByTestId('cabling-unit').first().click();
  await page.getByRole('option', { name: 'U3', exact: true }).click();
  await expect(page.getByTestId('cabling-unit').first()).toHaveValue('U3');
  await expect(page.getByTestId('cabling-lengths')).toContainText('30 × 0,5');
  await page.getByTestId('cabling-place-reset').click();
  await expect(page.getByTestId('cabling-unit').first()).toHaveValue('U10');
  await page.getByTestId('cabling-strategy').getByText('Per VLAN').click();
  await expect(page.getByTestId('cabling-crossings')).not.toHaveText('Incroci: 136 oggi, 3 dopo');
  await page.getByTestId('cabling-reset').click();
  await expect(page.getByTestId('cabling-reset')).toHaveCount(0);
  await page.getByTestId('migration-section').getByText('Verifica').click();
  await expect(page.getByTestId('switch-verify-summary')).toContainText(', 0 diverse.');
});

test('says that a switch without sockets has no cabling to plan', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath('cisco-ios/sw-hq-acc2-c9200-iosxe-17.9.txt')], 1);
  await openMigration(page);
  await chooseModel(page, 0, 'C9300-48P');
  await page.getByTestId('migration-section').getByText('Cablaggio').click();
  await expect(page.getByTestId('cabling-none')).toBeVisible();
});
