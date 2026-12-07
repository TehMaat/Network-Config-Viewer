import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { loadFiles, openApp, samplePath } from './helpers';

// The racks of the client (#31): for every site one rack or more, with the devices of the
// client and generic items in their units, never on top of each other; the fronts drawn from
// the ports of the configurations, a click on a port opening the device on that port; items
// moved by dragging; everything kept in the client (rack.json), or in the tab without a client.
// And the rack as a PNG and an SVG. With #43 the fronts of the models in the NetBox
// devicetype-library have every port of the model.

const HQ = 'fortigate/fgt-hq-100f-fortios-7.2-vdom.conf';
const CORE = 'cisco-ios/sw-hq-core-c9300-iosxe-17.12-stack.txt';
const UH = 40;

/** A name that no other test uses, also when the browsers run side by side. */
function uniqueName(label: string): string {
  const info = test.info();
  return `${label} ${info.project.name} ${info.workerIndex}-${Date.now()}`;
}

async function exampleClient(page: Page) {
  await openApp(page);
  await page.getByTestId('btn-start-import').click();
  await page.getByTestId('client-import-input').setInputFiles(samplePath('cliente-esempio.zip'));
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(30);
}

async function openRacks(page: Page) {
  await page.getByTestId('nav-rack').click();
  await expect(page.getByTestId('rack-view')).toBeVisible();
}

const site = (page: Page, name: string) =>
  page.locator(`[data-testid="rack-site"][data-site="${name}"]`);
const tab = (page: Page, name: string) =>
  page.locator(`[data-testid="rack-tab"][data-rack="${name}"]`);
const item = (page: Page, name: string) =>
  page.locator(`[data-testid="rack-item"][data-name="${name}"]`);

/** The racks of the client are written when the server has answered. */
const racksSaved = (page: Page) =>
  page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith('/racks'));

test('shows the racks of the example client, with the fronts from the configurations', async ({
  page,
}) => {
  await exampleClient(page);
  await expect(page.getByTestId('nav-rack')).toContainText('3 rack per sito');
  await openRacks(page);
  await expect(page.getByTestId('rack-summary')).toHaveText('3 rack · 29 elementi');
  await expect(page.getByTestId('rack-save-state')).toHaveAttribute('data-state', 'saved');
  // The first rack of the first site with racks: the CED of the main site.
  await expect(site(page, 'Sede')).toHaveAttribute('data-active', 'yes');
  await expect(page.getByTestId('rack-tab')).toHaveText(['CED', 'Piano 1']);
  await expect(page.getByTestId('rack-drawing')).toHaveAttribute('data-rack', 'CED');

  // The three members of the core stack, one per unit, each with its own ports.
  for (const [member, unit] of [
    [1, 22],
    [2, 21],
    [3, 20],
  ]) {
    await expect(item(page, `SW-HQ-CORE · ${member}`)).toHaveAttribute('data-unit', String(unit));
  }
  const second = item(page, 'SW-HQ-CORE · 2').getByTestId('rack-port');
  expect(await second.count()).toBeGreaterThan(48);
  await expect(second.first()).toHaveAttribute('data-name', /^GigabitEthernet2\//);
  // The FortiGate with its physical ports; the patch panel with its 24 sockets.
  await expect(
    item(page, 'FGT-HQ').locator('[data-testid="rack-port"][data-name="wan1"]'),
  ).toHaveCount(1);
  await expect(item(page, 'PP-A').locator('.ncv-rack-socket')).toHaveCount(24);
  await expect(item(page, 'Passacavi')).toHaveCount(2);

  // The detail of an item.
  await item(page, 'FGT-HQ').locator('.ncv-rack-name').click();
  const panel = page.getByTestId('rack-item-panel');
  await expect(panel.getByTestId('rack-item-name')).toHaveText('FGT-HQ');
  await expect(panel.getByTestId('rack-item-position')).toHaveText('U18 · 1U');
  await expect(panel.getByTestId('btn-rack-open-device')).toHaveText('Apri FGT-HQ');

  // The front of the model from the NetBox devicetype-library (#43): every port of a 100F,
  // also those the configuration does not have, the SFP cages and the console apart.
  await expect(panel.getByTestId('rack-item-type')).toHaveText('Fortinet FortiGate 100F');
  const port13 = item(page, 'FGT-HQ').locator('[data-testid="rack-port"][data-name="port13"]');
  await expect(port13).toHaveAttribute('data-medium', 'sfp');
  await expect(port13).toHaveAttribute('data-known', 'no');
  // A click on a port the configuration does not have chooses the item, and opens nothing.
  await page.getByTestId('btn-rack-item-close').click();
  await expect(panel).toHaveCount(0);
  await port13.click();
  await expect(panel.getByTestId('rack-item-name')).toHaveText('FGT-HQ');
  await expect(
    item(page, 'FGT-HQ').locator('[data-testid="rack-port"][data-name="x1"]'),
  ).toHaveAttribute('data-medium', 'sfp');
  await expect(item(page, 'FGT-HQ').getByTestId('rack-console')).toHaveCount(1);
  await expect(item(page, 'SW-HQ-CORE · 1').getByTestId('rack-console')).toHaveCount(2);

  // A device that is not among the configurations keeps its place, and the page says so.
  await tab(page, 'Piano 1').click();
  await expect(
    page.locator('[data-testid="rack-problem"][data-kind="missing-device"]'),
  ).toContainText('SW-HQ-MAG');
  await item(page, 'SW-HQ-MAG').click();
  await expect(page.getByTestId('rack-item-missing')).toBeVisible();
  await expect(page.getByTestId('btn-rack-open-device')).toHaveCount(0);

  // A model the library does not have keeps the front from the configuration.
  await item(page, 'SW-HQ-ACC3 · 1').locator('.ncv-rack-name').click();
  await expect(page.getByTestId('rack-item-type')).toContainText('NetBox devicetype-library');
  await expect(item(page, 'SW-HQ-ACC3 · 1').getByTestId('rack-console')).toHaveCount(0);

  // The rack of a branch.
  await site(page, 'Filiale 1').click();
  await expect(page.getByTestId('rack-tab')).toHaveText(['Rack filiale']);
  await expect(item(page, 'FGT-BR1')).toHaveAttribute('data-unit', '5');
});

test('a click on a port opens the device on that port', async ({ page }) => {
  await exampleClient(page);
  await openRacks(page);
  const port = item(page, 'SW-HQ-CORE · 2').getByTestId('rack-port').nth(4);
  const name = (await port.getAttribute('data-name'))!;
  await port.click();
  await expect(page.getByTestId('file-title')).toHaveText('sw-hq-core-c9300-iosxe-17.12-stack.txt');
  await expect(page.getByTestId('view-ports')).toBeVisible();
  await expect(page.getByTestId('port-detail')).toHaveAttribute('data-name', name);

  // A FortiGate opens on its interface; the rack opens where it was.
  await openRacks(page);
  await expect(page.getByTestId('rack-drawing')).toHaveAttribute('data-rack', 'CED');
  await item(page, 'FGT-HQ').locator('[data-testid="rack-port"][data-name="wan1"]').click();
  await expect(page.getByTestId('file-title')).toHaveText('fgt-hq-100f-fortios-7.2-vdom.conf');
  await expect(page.getByTestId('interface-detail')).toHaveAttribute('data-name', 'wan1');
});

test('composes a rack: items only in free units, moved by dragging, kept in the client', async ({
  page,
  request,
}) => {
  await exampleClient(page);
  await openRacks(page);
  // A site without racks.
  await site(page, 'Campus').click();
  await expect(page.getByTestId('rack-empty')).toBeVisible();
  await page.getByTestId('btn-rack-new').click();
  await page.getByTestId('rack-new-name').fill('Armadio campus');
  await page.getByTestId('rack-new-units').fill('12');
  const created = racksSaved(page);
  await page.getByTestId('btn-rack-create').click();
  const response = await created;
  expect(response.ok()).toBe(true);
  // The client imported: other tests import the same example side by side.
  const racksUrl = new URL(response.url()).pathname;
  await expect(page.getByTestId('rack-tab')).toHaveText(['Armadio campus']);
  await expect(page.getByTestId('rack-slot')).toHaveCount(12);

  // A FortiSwitch managed by the FortiGate of the site, from the devices still to place: one
  // unit, from the table of the models, at the top.
  const toPlace = page.locator('[data-testid="rack-to-place-device"][data-name="FSW-CAMPUS-01"]');
  await toPlace.click();
  await expect(page.getByTestId('rack-add-height')).toHaveValue('1');
  await expect(page.getByTestId('rack-add-unit')).toHaveValue('12');
  await page.getByTestId('btn-rack-add').click();
  await expect(item(page, 'FSW-CAMPUS-01')).toHaveAttribute('data-unit', '12');
  await expect(item(page, 'FSW-CAMPUS-01')).toHaveAttribute('data-selected', 'yes');
  await page.getByTestId('btn-rack-item-close').click();
  await expect(toPlace).toHaveCount(0);

  // A patch panel in the unit clicked in the drawing.
  await page.locator('[data-testid="rack-slot"][data-unit="10"]').click();
  await expect(page.getByTestId('rack-add-unit')).toHaveValue('10');
  await page.getByTestId('rack-add-label').fill('PP-C');
  await page.getByTestId('btn-rack-add').click();
  await expect(item(page, 'PP-C')).toHaveAttribute('data-unit', '10');
  await page.getByTestId('btn-rack-item-close').click();

  // Never on top of another item, nor out of the rack.
  await page.getByTestId('rack-add-unit').fill('12');
  await expect(page.getByTestId('rack-add-no-room')).toBeVisible();
  await expect(page.getByTestId('btn-rack-add')).toBeDisabled();
  await page.getByTestId('rack-add-unit').fill('11');
  await page.getByTestId('rack-add-height').fill('2');
  await expect(page.getByTestId('btn-rack-add')).toBeDisabled();

  // Dragged up by a unit; dragged onto the switch, it stays where it was.
  const drag = async (name: string, units: number) => {
    const box = (await item(page, name).boundingBox())!;
    const x = box.x + box.width - 30;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - (units * UH) / 2, { steps: 4 });
    await page.mouse.move(x, y - units * UH, { steps: 4 });
    await page.mouse.up();
  };
  await drag('PP-C', 1);
  await expect(item(page, 'PP-C')).toHaveAttribute('data-unit', '11');
  await drag('PP-C', 1);
  await expect(item(page, 'PP-C')).toHaveAttribute('data-unit', '11');
  // With the keyboard: down a unit.
  await item(page, 'PP-C').focus();
  await page.keyboard.press('ArrowDown');
  await expect(item(page, 'PP-C')).toHaveAttribute('data-unit', '10');

  // A click on the port of the managed switch opens its page on that port.
  const port = item(page, 'FSW-CAMPUS-01').getByTestId('rack-port').first();
  const portName = (await port.getAttribute('data-name'))!;
  await port.click();
  await expect(page.getByTestId('managed-switch-view')).toBeVisible();
  await expect(page.getByTestId('port-detail')).toHaveAttribute('data-name', portName);

  // In the client, after a reload.
  await openRacks(page);
  await expect(page.getByTestId('rack-save-state')).toHaveAttribute('data-state', 'saved');
  await page.reload();
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(30);
  await openRacks(page);
  await site(page, 'Campus').click();
  await expect(item(page, 'FSW-CAMPUS-01')).toHaveAttribute('data-unit', '12');
  await expect(item(page, 'PP-C')).toHaveAttribute('data-unit', '10');

  // In rack.json, readable by hand, with the devices by hostname.
  const file = (await (await request.get(racksUrl)).json()) as {
    racks: { name: string; site: string; units: number; items: unknown[] }[];
  };
  const campus = file.racks.find((r) => r.site === 'Campus')!;
  expect(campus.name).toBe('Armadio campus');
  expect(campus.units).toBe(12);
  expect(campus.items).toEqual([
    { id: expect.any(String), kind: 'device', unit: 12, height: 1, device: 'FSW-CAMPUS-01' },
    { id: expect.any(String), kind: 'patch-panel', unit: 10, height: 1, ports: 24, label: 'PP-C' },
  ]);

  // Removed, with its items.
  await page.getByTestId('btn-rack-remove').click();
  await page.getByTestId('btn-rack-remove-confirm').click();
  await expect(page.getByTestId('rack-empty')).toBeVisible();
});

test('exports the rack as a PNG and an SVG', async ({ page }) => {
  await exampleClient(page);
  await openRacks(page);
  const download = async (kind: string) => {
    await page.getByTestId('btn-rack-export').click();
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId(`btn-rack-export-${kind}`).click(),
    ]);
    // WebKit writes the spaces of the name as underscores.
    const name = file.suggestedFilename().replace(/_/g, ' ');
    return { name, bytes: readFileSync(await file.path()) };
  };
  const png = await download('png');
  expect(png.name).toBe('Esempio Rete Srl-rack-CED.png');
  expect(png.bytes.subarray(0, 8)).toEqual(
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  const svg = await download('svg');
  expect(svg.name).toBe('Esempio Rete Srl-rack-CED.svg');
  const text = svg.bytes.toString('utf8');
  expect(text).toMatch(/^<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  expect(text).toContain('SW-HQ-CORE');
  await expect(page.getByTestId('rack-export-error')).toHaveCount(0);
});

test('without a client the racks stay in the tab and go with the files into a client', async ({
  page,
  request,
}) => {
  await openApp(page);
  await loadFiles(page, [HQ, CORE].map(samplePath), 2);
  await openRacks(page);
  await expect(page.getByTestId('rack-save-state')).toHaveAttribute('data-state', 'tab');
  await page.getByTestId('btn-rack-new').click();
  await page.getByTestId('rack-new-name').fill('CED');
  await page.getByTestId('btn-rack-create').click();
  await page.locator('[data-testid="rack-to-place-device"][data-name="FGT-HQ"]').click();
  await page.getByTestId('btn-rack-add').click();
  await expect(item(page, 'FGT-HQ')).toHaveAttribute('data-unit', '24');

  const name = uniqueName('Rack');
  await page.getByTestId('btn-save-to-client').click();
  await page.getByTestId('input-client-name').fill(name);
  await page.getByTestId('btn-client-confirm').click();
  await expect(page.getByTestId('client-menu')).toHaveAttribute('data-client', name);
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(2);
  await openRacks(page);
  await expect(page.getByTestId('rack-save-state')).toHaveAttribute('data-state', 'saved');
  await expect(item(page, 'FGT-HQ')).toHaveAttribute('data-unit', '24');

  const { clients } = (await (await request.get('/api/clients')).json()) as {
    clients: { id: string; name: string }[];
  };
  const id = clients.find((c) => c.name === name)!.id;
  const file = (await (await request.get(`/api/clients/${id}/racks`)).json()) as {
    racks: { name: string; items: { device?: string }[] }[];
  };
  expect(file.racks.map((r) => r.name)).toEqual(['CED']);
  expect(file.racks[0]!.items.map((i) => i.device)).toEqual(['FGT-HQ']);
});
