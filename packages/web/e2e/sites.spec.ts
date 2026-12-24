import { expect, test, type Page } from '@playwright/test';
import { loadFiles, openApp, samplePath } from './helpers';

// The sites of a client (#56): on the map of the client they are shown or hidden, open or
// closed into one node; every site has its page, with its map, racks, hardware and problems,
// where the hardware is assigned by hand.

const FILES = [
  'fortigate/fgt-hq-100f-fortios-7.2-vdom.conf',
  'cisco-ios/sw-hq-core-c9300-iosxe-17.12-stack.txt',
  'cisco-ios/sw-hq-acc1-c3850-iosxe-16.12-stack.txt',
  'fortigate/fgt-br1-60f-fortios-7.0.conf',
  'cisco-ios/sw-br1-acc-c2960x-ios-15.2-stack.txt',
  'fortigate/fgt-br2-60f-fortios-7.4.conf',
  'show/fgt-hq_sessione.txt',
  'show/fgt-br1_sessione.txt',
];

async function openFiles(page: Page) {
  await openApp(page);
  await loadFiles(page, FILES.map(samplePath), FILES.length);
}

async function openMap(page: Page) {
  await page.getByTestId('nav-map').click();
  await expect(page.getByTestId('map-canvas')).toBeVisible();
}

const device = (page: Page, name: string) =>
  page.locator(`[data-testid="map-device"][data-device="${name}"]`);
const siteNode = (page: Page, name: string) =>
  page.locator(`[data-testid="map-site-node"][data-site="${name}"]`);
const filterRow = (page: Page, test: string, name: string) =>
  page.locator(`[data-testid="${test}"][data-site="${name}"]`);
// "Filiale 1" is not "Filiale 10".
const header = (page: Page, name: string) =>
  page.getByTestId('site-header').filter({ hasText: new RegExp(`${name}(?!\\d)`) });
const hwRow = (page: Page, name: string) =>
  page.getByTestId('row-site-hardware').filter({ hasText: name });

test('hides a site and closes another into one node, and opens them for a problem', async ({
  page,
}) => {
  await openFiles(page);
  await openMap(page);
  await expect(page.getByTestId('map-device')).toHaveCount(6);
  await expect(page.getByTestId('btn-map-sites-filter')).toHaveText('Siti: 3 di 3');

  // Filiale 2 hidden: its FortiGate goes, and its tunnels to the Sede are counted.
  await page.getByTestId('btn-map-sites-filter').click();
  await filterRow(page, 'map-site-shown', 'Filiale 2').click();
  await expect(device(page, 'FGT-BR2')).toHaveCount(0);
  await expect(page.getByTestId('map-device')).toHaveCount(5);
  await expect(page.getByTestId('map-hidden-links')).toContainText('verso siti nascosti');
  await expect(page.getByTestId('btn-map-sites-filter')).toHaveText('Siti: 2 di 3');

  // The Sede closed: one node with its three devices, the tunnels of Filiale 1 go to it.
  await filterRow(page, 'map-site-close', 'Sede').click();
  await page.keyboard.press('Escape');
  await expect(siteNode(page, 'Sede')).toBeVisible();
  await expect(siteNode(page, 'Sede')).toContainText('3 apparati');
  await expect(device(page, 'FGT-HQ')).toHaveCount(0);
  await expect(page.locator('[data-testid="map-site"][data-site="Sede"]')).toHaveCount(0);
  await expect(page.getByTestId('btn-map-sites-filter')).toHaveText('Siti: 2 di 3, 1 chiusi');

  // The node of the site has its panel: what it holds, and how to open it.
  await siteNode(page, 'Sede').click();
  const panel = page.getByTestId('map-site-panel');
  await expect(panel).toHaveAttribute('data-site', 'Sede');
  await expect(panel.getByTestId('map-site-panel-device')).toHaveCount(3);
  await page.getByTestId('btn-site-node-expand').click();
  await expect(device(page, 'FGT-HQ')).toBeVisible();

  // Closed again with the button on its box; the choice stays after a reload of the map.
  await page
    .locator('[data-testid="map-site"][data-site="Sede"]')
    .getByTestId('map-site-box-close')
    .click();
  await expect(siteNode(page, 'Sede')).toBeVisible();
  const saved = await page.evaluate(() => localStorage.getItem('ncv.map.sites'));
  expect(saved).toContain('sede');
  expect(saved).toContain('filiale-2');

  // A link of the closed site chosen in the list opens the site on the map.
  // The list is virtual: filtered first, so the row is drawn and stays where it is.
  const lag = 'lag:fgt-hq/office/lag-core|sw-hq-core/default/port-channel1';
  await page.getByTestId('filter-links').fill('lag-core');
  await page.locator(`[data-testid="row-links"][data-id="${lag}"]`).click();
  await expect(device(page, 'FGT-HQ')).toBeVisible();
  await expect(page.getByTestId('map-link-panel')).toHaveAttribute('data-kind', 'lag');

  // Everything back.
  await page.getByTestId('btn-map-sites-filter').click();
  await page.getByTestId('btn-sites-show-all').click();
  await page.getByTestId('btn-sites-open-all').click();
  await expect(page.getByTestId('map-device')).toHaveCount(6);
  await expect(page.getByTestId('map-hidden-links')).toHaveCount(0);
});

test('closes every site: the sites around the Internet, with the links between them', async ({
  page,
}) => {
  await openFiles(page);
  await openMap(page);
  await page.getByTestId('btn-map-sites-filter').click();
  await page.getByTestId('btn-sites-close-all').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('map-site-node')).toHaveCount(3);
  await expect(page.getByTestId('map-device')).toHaveCount(0);
  await expect(page.locator('.react-flow__edge')).not.toHaveCount(0);
  // A double click opens the page of the site.
  await siteNode(page, 'Filiale 1').dblclick();
  await expect(page.getByTestId('site-view')).toHaveAttribute('data-site', 'Filiale 1');
});

/** How far the drawing is from being whole and in the middle of the map, in pixels. */
const offCentre = (page: Page) =>
  page.evaluate(() => {
    const pane = document.querySelector('.react-flow')!.getBoundingClientRect();
    const boxes = [...document.querySelectorAll('.react-flow__node')].map((n) =>
      n.getBoundingClientRect(),
    );
    const left = Math.min(...boxes.map((b) => b.left)) - pane.left;
    const right = pane.right - Math.max(...boxes.map((b) => b.right));
    const top = Math.min(...boxes.map((b) => b.top)) - pane.top;
    const bottom = pane.bottom - Math.max(...boxes.map((b) => b.bottom));
    return Math.max(Math.abs(left - right), Math.abs(top - bottom), -left, -right, -top, -bottom);
  });

test.describe('on a fine screen', () => {
  // The whole example at a double resolution and on a slow computer: there the fit was made on
  // the nodes of the drawing before almost every time (#121).
  test.use({ deviceScaleFactor: 2, locale: 'en-US' });

  test('shows the whole drawing after closing and opening sites', async ({ page, browserName }) => {
    if (browserName === 'chromium') {
      const devtools = await page.context().newCDPSession(page);
      await devtools.send('Emulation.setCPUThrottlingRate', { rate: 3 });
    }
    await openApp(page);
    await page.getByTestId('client-import-input').setInputFiles(samplePath('cliente-esempio.zip'));
    await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(83);
    await openMap(page);
    await expect(page.getByTestId('map-device')).toHaveCount(51);
    await expect.poll(() => offCentre(page)).toBeLessThan(5);
    for (let turn = 0; turn < 3; turn++) {
      await page.getByTestId('btn-map-sites-filter').click();
      await page.getByTestId('btn-sites-close-all').click();
      await filterRow(page, 'map-site-close', 'Sede').click();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('map-site-node')).toHaveCount(18);
      await expect.poll(() => offCentre(page), { timeout: 3_000 }).toBeLessThan(5);
      await page.getByTestId('btn-map-sites-filter').click();
      await page.getByTestId('btn-sites-open-all').click();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('map-device')).toHaveCount(51);
      await expect.poll(() => offCentre(page), { timeout: 3_000 }).toBeLessThan(5);
    }
  });
});

test('opens the page of a site from the list, with its map and its problems', async ({ page }) => {
  await openFiles(page);
  await header(page, 'Filiale 1').click();
  const view = page.getByTestId('site-view');
  await expect(view).toHaveAttribute('data-site', 'Filiale 1');
  await expect(header(page, 'Filiale 1')).toHaveAttribute('data-active', 'yes');
  await expect(page.getByTestId('site-title')).toHaveText('Filiale 1');
  await expect(page.getByTestId('site-summary')).toContainText('2 apparati');

  // The map of the site: its devices, and the Sede it talks to as one node.
  await page.locator('[data-testid="site-tab"][data-tab="map"]').click();
  await expect(page.getByTestId('map-view')).toHaveAttribute('data-site', 'filiale-1');
  await expect(page.getByTestId('map-device')).toHaveCount(2);
  await expect(device(page, 'FGT-BR1')).toBeVisible();
  await expect(siteNode(page, 'Sede')).toBeVisible();
  // Filiale 2 through the ADVPN shortcut; the map of the Sede has no node for itself.
  await expect(page.getByTestId('map-site-node')).toHaveCount(2);
  // The list of the links has only what touches the site.
  const rows = page.getByTestId('row-links');
  await expect(rows).not.toHaveCount(0);
  for (const text of await rows.allTextContents()) expect(text).toMatch(/BR1/);

  // The node of the Sede opens its page.
  await siteNode(page, 'Sede').click();
  await page.getByTestId('btn-site-node-page').click();
  await expect(view).toHaveAttribute('data-site', 'Sede');

  // The problems of the site open the map on them.
  await page.locator('[data-testid="site-tab"][data-tab="problems"]').click();
  const problem = page.getByTestId('site-problems').getByTestId('row-problems').first();
  await expect(problem).toBeVisible();
  await problem.click();
  await expect(page.getByTestId('map-view')).toHaveAttribute('data-site', 'sede');
  await expect(page.locator('[data-testid="map-panel"] [data-testid$="-panel"]')).toBeVisible();
});

test('assigns the hardware of a site by hand, and finds the devices left in a rack', async ({
  page,
}) => {
  await openFiles(page);
  // A rack of the Sede with its FortiGate in it.
  await header(page, 'Sede').click();
  await page.locator('[data-testid="site-tab"][data-tab="rack"]').click();
  await expect(page.getByTestId('rack-sites')).toBeHidden();
  await page.getByTestId('btn-rack-new').click();
  await page.getByTestId('rack-new-name').fill('CED');
  await page.getByTestId('btn-rack-create').click();
  await page.locator('[data-testid="rack-to-place-device"][data-name="FGT-HQ"]').click();
  await page.getByTestId('btn-rack-add').click();
  await expect(page.locator('[data-testid="rack-item"][data-name="FGT-HQ"]')).toBeVisible();

  // The hardware of the Sede: its devices, with the rack, and the UPS added to the rack.
  await page.locator('[data-testid="site-tab"][data-tab="hardware"]').click();
  await expect(page.getByTestId('row-site-hardware')).toHaveCount(3);
  await expect(hwRow(page, 'FGT-HQ')).toContainText('CED · U');

  // A node without a configuration added in the site.
  await page.getByTestId('btn-hw-add').click();
  await expect(page.getByTestId('input-external-site')).toHaveValue('Sede');
  await page.getByTestId('input-external-label').fill('NAS-HQ');
  await page.getByTestId('btn-external-save').click();
  await expect(hwRow(page, 'NAS-HQ')).toContainText('aggiunto a mano');

  // Two devices moved to Filiale 1 together.
  await page.locator('[data-testid="hw-select"][data-name="FGT-HQ"]').click();
  await page.locator('[data-testid="hw-select"][data-name="SW-HQ-ACC1"]').click();
  await expect(page.getByTestId('hw-move')).toContainText('2 scelti');
  await page.getByTestId('input-hw-move').fill('Filiale 1');
  await page.getByTestId('btn-hw-move').click();
  await expect(hwRow(page, 'FGT-HQ')).toHaveCount(0);
  await expect(hwRow(page, 'SW-HQ-ACC1')).toHaveCount(0);

  // FGT-HQ is still in the rack of the Sede: both pages say so.
  const warning = page.locator('[data-testid="hw-other-site"][data-device="FGT-HQ"]');
  await expect(warning).toContainText('ora sta in Filiale 1');
  await header(page, 'Filiale 1').click();
  await page.locator('[data-testid="site-tab"][data-tab="hardware"]').click();
  await expect(hwRow(page, 'FGT-HQ')).toBeVisible();
  await expect(hwRow(page, 'SW-HQ-ACC1')).toBeVisible();
  await expect(warning).toContainText('ancora nel rack CED di Sede');

  // Put back in the Sede from the warning: it goes away.
  await warning.getByTestId('btn-hw-back').click();
  await expect(hwRow(page, 'FGT-HQ')).toHaveCount(0);
  await expect(warning).toHaveCount(0);

  // SW-HQ-ACC1 back too, then into the rack of the Sede, then moved again: taken out of it.
  await header(page, 'Sede').click();
  await page.locator('[data-testid="site-tab"][data-tab="rack"]').click();
  const rackProblem = page.locator('[data-testid="rack-problem"][data-kind="other-site"]');
  await expect(rackProblem).toHaveCount(0);
  await page.locator('[data-testid="site-tab"][data-tab="hardware"]').click();
  await page.locator('[data-testid="hw-select"][data-name="FGT-HQ"]').click();
  await page.getByTestId('input-hw-move').fill('Filiale 2');
  await page.getByTestId('btn-hw-move').click();
  await warning.getByTestId('btn-hw-unrack').click();
  await expect(warning).toHaveCount(0);
  await page.locator('[data-testid="site-tab"][data-tab="rack"]').click();
  await expect(page.locator('[data-testid="rack-item"][data-name="FGT-HQ"]')).toHaveCount(0);
});
