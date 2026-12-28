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
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(83);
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
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(83);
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

// The patch list, the check with the shows of the new switch, and the racks brought up to date (#100).
test('gives the patch list, checks the cables after the change and updates the racks', async ({
  page,
  context,
}) => {
  await openApp(page);
  await page.getByTestId('btn-start-import').click();
  await page.getByTestId('client-import-input').setInputFiles(samplePath('cliente-esempio.zip'));
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(83);
  await selectFile(page, 'sw-br7-acc-t2600g-52ts.txt');
  await openMigration(page);
  const section = page.getByTestId('migration-section');
  await section.getByText('Patch list').click();
  await expect(page.getByTestId('patch-count')).toHaveText('41 cavi');
  const first = page.locator('[data-testid="row-switch-patch"]').first();
  await expect(first).toContainText('PDL-701');
  await expect(first).toContainText('1/1/1');

  const save = async (id: string) => {
    const download = page.waitForEvent('download');
    await page.getByTestId(id).click();
    const file = await download;
    return { name: file.suggestedFilename(), path: await file.path() };
  };
  const pdf = await save('patch-pdf');
  expect(pdf.name).toBe('SW-BR7-ACC-patch-list.pdf');
  expect(readFileSync(pdf.path).subarray(0, 8).toString()).toBe('%PDF-1.4');
  expect((await save('patch-xlsx')).name).toBe('SW-BR7-ACC-patch-list.xlsx');

  // The page for the phone keeps its ticks, and hides what is done.
  const html = await save('patch-phone');
  expect(html.name).toBe('SW-BR7-ACC-patch-list.html');
  const body = readFileSync(html.path, 'utf8');
  const phone = await context.newPage();
  await phone.route('**/patch-list.html', (r) => r.fulfill({ contentType: 'text/html', body }));
  await phone.goto('http://phone.example.org/patch-list.html');
  await expect(phone.locator('#count')).toHaveText('0 / 41');
  await expect(phone.locator('#unsaved')).toBeHidden();
  const tick = phone.locator('label.row', { hasText: 'PDL-701' });
  await expect(tick).toContainText('SW-BR7-ACC Gi1/0/13 → 1/1/1');
  await tick.click();
  await expect(phone.locator('#count')).toHaveText('1 / 41');
  await phone.reload();
  await expect(tick.locator('input')).toBeChecked();
  await expect(phone.locator('#count')).toHaveText('1 / 41');
  await phone.getByText('Nascondi i fatti').click();
  await expect(tick).toBeHidden();
  await phone.close();

  // Nothing to check until the shows of the new switch are there.
  await section.getByText('Dopo il cambio').click();
  await expect(page.getByTestId('arrival-none')).toContainText('SW-BR7-CORE');
  await page.getByTestId('file-input').setInputFiles(samplePath('dopo/sw-br7-core_dopo.txt'));
  await expect(page.getByTestId('arrival-count-confirmed')).toHaveText('Arrivato: 11');
  await expect(page.getByTestId('arrival-count-elsewhere')).toHaveText("Su un'altra porta: 1");
  await expect(page.getByTestId('arrival-count-absent')).toHaveText('Non visto: 1');
  await page.getByTestId('arrival-filter').getByText('Da controllare').click();
  const rows = page.locator('[data-testid="row-switch-arrival"]');
  await expect(rows).toHaveCount(6);
  const wrong = rows.filter({ hasText: 'PDL-719' });
  await expect(wrong).toContainText('1/1/37');
  await expect(wrong).toContainText('1/1/38');
  await expect(rows.filter({ hasText: 'PDL-727' })).toContainText('Non visto');
  expect((await save('arrival-xlsx')).name).toBe('SW-BR7-ACC-verifica-cablaggio.xlsx');

  // The racks get the new switch, and the plan stays as it was done.
  const saved = page.waitForResponse(
    (r) => r.request().method() === 'PUT' && r.url().endsWith('/racks'),
  );
  await page.getByTestId('arrival-racks').click();
  await page.getByTestId('arrival-racks-confirm').click();
  expect((await saved).ok()).toBe(true);
  await expect(page.getByTestId('arrival-done')).toBeVisible();
  await expect(page.getByTestId('arrival-racks')).toHaveCount(0);
  await expect(page.getByTestId('arrival-count-confirmed')).toHaveText('Arrivato: 11');
  await expect(rows.filter({ hasText: 'PDL-719' })).toContainText('1/1/38');
  await expect(page.getByTestId('switch-os')).toBeDisabled();
  await section.getByText('Patch list').click();
  await expect(page.getByTestId('patch-count')).toHaveText('41 cavi');
  await expect(first).toContainText('PDL-701');
  await section.getByText('Cablaggio').click();
  await expect(page.getByTestId('cabling-cable')).toHaveCount(33);
  await expect(page.getByTestId('cabling-strategy')).toHaveCount(0);

  await page.getByTestId('nav-rack').click();
  await page.locator('[data-testid="rack-site"][data-site="Filiale 7"]').click();
  await expect(
    page.locator('[data-testid="rack-item"]', { hasText: 'SW-BR7-CORE · 2' }).first(),
  ).toBeVisible();
  await expect(page.locator('[data-testid="rack-item"][data-id="i32"]')).toHaveCount(0);
});

test('converts a Catalyst to a FortiSwitch, and saves it as a proposal', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath('cisco-ios/sw-hq-acc2-c9200-iosxe-17.9.txt')], 1);
  await openMigration(page);
  await page.getByTestId('switch-os').click();
  await page.getByRole('option', { name: 'FortiSwitch', exact: true }).click();
  await expect(page.getByTestId('switch-version')).toHaveValue('7.6');
  await chooseModel(page, 0, 'FS-148F-FPOE');
  await expect(from(page, 'sw-hq-acc2|GigabitEthernet1/0/5')).toHaveAttribute(
    'data-target',
    'port5',
  );
  await page.getByTestId('migration-section').getByText('Configurazione').click();
  await expect(page.getByTestId('migration-config')).toContainText('#config-version=FS148FFP-7.6');
  await expect(page.getByTestId('migration-script')).toHaveCount(0);
  await page.getByTestId('migration-section').getByText('Verifica', { exact: true }).click();
  await expect(page.getByTestId('switch-verify-summary')).toContainText(', 0 diverse.');
});

test('makes the commands for the FortiGate that manages the new switch (#137)', async ({
  page,
}) => {
  await openApp(page);
  await loadFiles(
    page,
    [
      samplePath('aruba-cx/sw-st-core1-8360-aoscx-10.13.txt'),
      samplePath('fortigate/fgt-campus-200f-fortios-7.6.conf'),
    ],
    2,
  );
  await selectFile(page, 'sw-st-core1-8360-aoscx-10.13.txt');
  await openMigration(page);
  await page.getByTestId('switch-os').click();
  await page.getByRole('option', { name: 'FortiSwitch gestito da FortiGate' }).click();
  // The only FortiGate of the client, with its release.
  await expect(page.getByTestId('switch-fortigate')).toHaveValue('FGT-CAMPUS');
  await expect(page.getByTestId('switch-version')).toHaveValue('7.6');
  await chooseModel(page, 0, 'FS-448E-FPOE');
  await expect(page.getByTestId('switch-add-member')).toHaveCount(0);
  const issue = (code: string) => page.locator(`[data-testid="switch-issue"][data-code="${code}"]`);
  await expect(issue('no-serial')).toContainText('CHANGE-ME-SERIAL');
  await expect(issue('gateways-left')).toContainText('10, 20, 30, 40');

  // The serial number as it is read on the label.
  const serial = page.getByTestId('switch-serial');
  await serial.fill('s448eftf-0000 0001');
  await serial.blur();
  await expect(serial).toHaveValue('S448EFTF00000001');
  await expect(issue('no-serial')).toHaveCount(0);

  const config = page.getByTestId('migration-config');
  await page.getByTestId('migration-section').getByText('Comandi').click();
  await expect(page.getByTestId('switch-commands-help')).toContainText('vanno sul FortiGate');
  await expect(config).toContainText('set sn "S448EFTF00000001"');
  await expect(config).toContainText('set allowed-vlans "VL10-DATA" "VL20-VOICE"');
  await expect(config).not.toContainText('config firewall policy');
  // They are not a version of the file of the switch.
  await expect(page.getByTestId('migration-propose')).toHaveCount(0);

  // The gateways too: the policies come from the access lists, and are all off.
  await page.getByTestId('switch-gateways').click();
  await expect(issue('gateways-left')).toHaveCount(0);
  await expect(issue('policies-off')).toContainText('3, tutte spente');
  await expect(config).toContainText('set ip 10.50.30.1 255.255.255.0');
  const text = await config.innerText();
  const policies = text.slice(
    text.indexOf('config firewall policy'),
    text.indexOf('config router'),
  );
  expect(policies.match(/edit 0/g)).toHaveLength(3);
  expect(policies.match(/set status disable/g)).toHaveLength(3);

  await page.getByTestId('migration-section').getByText('Elementi').click();
  await expect(
    page.getByTestId('row-switch-items').filter({ hasText: 'vlan10' }).first(),
  ).toContainText('VL10-DATA, 10.30.10.1/24');
  await page.getByTestId('migration-section').getByText('Verifica', { exact: true }).click();
  await expect(page.getByTestId('switch-reread')).toContainText('righe capite');
  await expect(page.getByTestId('switch-verify-summary')).toContainText(', 0 diversi.');

  // Another system has none of these choices.
  await page.getByTestId('switch-os').click();
  await page.getByRole('option', { name: 'FortiSwitch', exact: true }).click();
  await expect(page.getByTestId('switch-serial')).toHaveCount(0);
});

test('converts a Catalyst to a Meraki: the calls, their script and the check', async ({ page }) => {
  await openApp(page);
  await loadFiles(
    page,
    [
      samplePath('cisco-ios/sw-hq-acc2-c9200-iosxe-17.9.txt'),
      samplePath('meraki/filiale-14_api.txt'),
    ],
    2,
  );
  await selectFile(page, 'sw-hq-acc2-c9200-iosxe-17.9.txt');
  await openMigration(page);
  await page.getByTestId('switch-os').click();
  await page.getByRole('option', { name: 'Meraki MS' }).click();
  // The Dashboard chooses the release.
  await expect(page.getByTestId('switch-version')).toHaveCount(0);
  await chooseModel(page, 0, 'MS250-48FP');
  await expect(from(page, 'sw-hq-acc2|GigabitEthernet1/0/5')).toHaveAttribute(
    'data-target',
    'Port 5',
  );

  await page.getByTestId('migration-section').getByText('Configurazione').click();
  await expect(page.getByTestId('switch-calls-help')).toContainText("L'app non le esegue");
  await expect(page.getByTestId('migration-config')).toContainText(
    'PUT /devices/{serial1}/switch/ports/5',
  );
  // It is not a file of the switch: there is no version to propose.
  await expect(page.getByTestId('migration-propose')).toHaveCount(0);
  const script = page.waitForEvent('download');
  await page.getByTestId('migration-script').click();
  expect((await script).suggestedFilename()).toBe('SW-HQ-ACC2.py');
  expect(readFileSync(await (await script).path(), 'utf8')).toMatch(
    /^#!\/usr\/bin\/env python3[\s\S]*"\/devices\/\{serial1\}\/switch\/ports\/5"/,
  );

  await page.getByTestId('migration-section').getByText('Verifica', { exact: true }).click();
  await expect(page.getByTestId('switch-reread')).toContainText('chiamate capite');
  await expect(page.getByTestId('switch-verify-summary')).toContainText(', 0 diverse.');
  const html = page.waitForEvent('download');
  await page.getByTestId('migration-report-html').click();
  expect(readFileSync(await (await html).path(), 'utf8')).toContain('SW-HQ-ACC2 · Meraki MS<');

  // After the change, the reading of its network has the state of the new switch.
  await page.getByTestId('migration-section').locator('label').last().click();
  await page.getByTestId('arrival-files').click();
  await page
    .getByRole('option', { name: /\(filiale-14_api\.txt\)/ })
    .first()
    .click();
  await expect(page.getByTestId('arrival-section')).toContainText('(filiale-14_api.txt)');
});
