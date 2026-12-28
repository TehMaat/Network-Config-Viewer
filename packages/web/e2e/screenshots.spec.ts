import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadFiles, openApp, samplePath, selectFile } from './helpers';
import { addDevice, address, setPort, switchBr1 } from './live';
import { fakeApi } from '../../server/test/fake-api';
import { netbox, TOKEN_V2 } from '../../server/test/fake-netbox';

// Screenshots for the documentation, made only from the synthetic samples: the example client
// of samples/, imported in an empty archive. They empty the archive of the server, so they run
// alone and one at a time: NCV_SCREENSHOTS=1 npm run test:e2e -- screenshots
const DOCS_IMG = fileURLToPath(new URL('../../../docs/img/', import.meta.url));

test.skip(!process.env.NCV_SCREENSHOTS, 'only when updating the documentation');

// The number of the version changes with every release (#13): it is left out of the
// screenshots, which then change only when what they show changes.
const style = '[data-testid="app-version"] { display: none !important; }';
test.describe.configure({ mode: 'serial' });
test.use({ deviceScaleFactor: 2, viewport: { width: 1440, height: 900 } });

/** Empties the archive, then imports the example client and waits for all its files. */
async function exampleClient(page: Page, request: APIRequestContext) {
  const { clients } = (await (await request.get('/api/clients')).json()) as {
    clients: { id: string }[];
  };
  for (const client of clients) {
    await request.delete(`/api/clients/${client.id}`, { headers: { 'x-ncv-request': '1' } });
  }
  await openApp(page);
  await page.getByTestId('client-import-input').setInputFiles(samplePath('cliente-esempio.zip'));
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(83);
}

// Every screenshot in Italian and in English (docs/img/screenshot/<lang>/), in the light theme
// and in the dark one: <name>-light.png and <name>-dark.png (common standard, readme.md).
for (const [lang, locale, colorScheme] of [
  ['it', 'it-IT', 'light'],
  ['it', 'it-IT', 'dark'],
  ['en', 'en-US', 'light'],
  ['en', 'en-US', 'dark'],
] as const) {
  const theme = colorScheme;
  test.describe(`${lang} ${colorScheme}`, () => {
    test.use({ colorScheme, locale });

    test('FortiGate policies', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'fgt-hq-100f-fortios-7.2-vdom.conf');
      await page.getByTestId('tab-policies').click();
      await page.getByTestId('policy-ip-search').fill('10.10.100.25');
      await expect(
        page.locator('[data-testid="row-policies"][data-state="match"]').first(),
      ).toBeVisible();
      await page.locator('[data-testid="row-policies"][data-id="6"]').click();
      await expect(page.getByTestId('policy-detail')).toBeVisible();
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/fortigate-${theme}.png`,
        style,
      });
    });

    test('Flow lookup', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'fgt-hq-100f-fortios-7.2-vdom.conf');
      await page.getByTestId('tab-policies').click();
      await page.getByTestId('flow-open').click();
      await page.getByTestId('flow-source').fill('198.51.100.200');
      await page.getByTestId('flow-destination').fill('203.0.113.3');
      await page.getByTestId('flow-port').fill('25');
      await page.getByTestId('flow-run').click();
      await expect(page.getByTestId('flow-result')).toHaveAttribute('data-decision', 'policy');
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/flow-lookup-${theme}.png`,
        style,
      });
    });

    test('Conversion to FortiGate', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'fw-br4-asa5508-9.16.txt');
      await page.getByTestId('tab-migration').click();
      await expect(page.getByTestId('migration-save-state')).toHaveAttribute('data-state', 'saved');
      await page.getByTestId('migration-section').locator('label').nth(1).click();
      await expect(page.getByTestId('table-migration-items')).toBeVisible();
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/migration-${theme}.png`,
        style,
      });
    });

    test('Conversion of two switches to a stack', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'sw-br7-acc-t2600g-52ts.txt');
      await page.getByTestId('tab-migration').click();
      await expect(page.getByTestId('migration-save-state')).toHaveAttribute('data-state', 'saved');
      // The fronts, and the first rows of the table under them.
      await page.getByTestId('row-switch-ports').nth(5).scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/switch-migration-${theme}.png`,
        style,
      });
    });

    test('Calls of the conversion to a Meraki', async ({ page }) => {
      await openApp(page);
      await loadFiles(page, [samplePath('cisco-ios/sw-hq-acc2-c9200-iosxe-17.9.txt')], 1);
      await page.getByTestId('tab-migration').click();
      await page.getByTestId('switch-os').click();
      await page.getByRole('option', { name: 'Meraki MS' }).click();
      const model = page.getByTestId('switch-model');
      await model.click();
      await model.fill('MS250-48FP');
      await page.getByRole('option', { name: '(MS250-48FP)' }).click();
      await page
        .getByTestId('migration-section')
        .getByText(lang === 'it' ? 'Configurazione' : 'Configuration')
        .click();
      await expect(page.getByTestId('migration-config')).toBeVisible();
      // The mark of the chosen section slides to its place.
      await page.waitForTimeout(500);
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/switch-meraki-${theme}.png`,
        style,
      });
    });

    test('Commands for the FortiGate of a managed switch', async ({ page }) => {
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
      await page.getByTestId('tab-migration').click();
      await page.getByTestId('switch-os').click();
      await page.getByRole('option', { name: /^FortiSwitch .*FortiGate$/ }).click();
      await page.getByTestId('switch-gateways').click();
      const model = page.getByTestId('switch-model');
      await model.click();
      await model.fill('FS-448E-FPOE');
      await page.getByRole('option', { name: '(FS-448E-FPOE)' }).click();
      await page
        .getByTestId('migration-section')
        .getByText(lang === 'it' ? 'Comandi' : 'Commands')
        .click();
      await expect(page.getByTestId('migration-config')).toBeVisible();
      // The mark of the chosen section slides to its place.
      await page.waitForTimeout(500);
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/switch-fortilink-${theme}.png`,
        style,
      });
    });

    test('Cabling of the new switches in the rack', async ({ page, request }) => {
      await page.setViewportSize({ width: 1440, height: 1280 });
      await exampleClient(page, request);
      await selectFile(page, 'sw-br7-acc-t2600g-52ts.txt');
      await page.getByTestId('tab-migration').click();
      await expect(page.getByTestId('migration-save-state')).toHaveAttribute('data-state', 'saved');
      await page.getByTestId('migration-section').locator('label').nth(1).click();
      await page
        .locator('[data-testid="cabling-socket"][data-source$="|GigabitEthernet1/0/44"]')
        .click();
      await expect(page.getByTestId('cabling-config')).toBeVisible();
      // Away from the sockets, or the title of one is on the picture.
      await page.mouse.move(2, 2);
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/switch-cabling-${theme}.png`,
        style,
      });
    });

    test('Patch list on the phone', async ({ page, context, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'sw-br7-acc-t2600g-52ts.txt');
      await page.getByTestId('tab-migration').click();
      await page.getByTestId('migration-section').locator('label').nth(2).click();
      const download = page.waitForEvent('download');
      await page.getByTestId('patch-phone').click();
      const body = readFileSync(await (await download).path(), 'utf8');
      const phone = await context.newPage();
      await phone.setViewportSize({ width: 390, height: 780 });
      await phone.route('**/patch-list.html', (r) => r.fulfill({ contentType: 'text/html', body }));
      await phone.goto('http://phone.example.org/patch-list.html');
      await phone.locator('label.row').nth(0).click();
      await phone.locator('label.row').nth(1).click();
      // Without the date and the version, that change every time.
      await phone.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/switch-patch-phone-${theme}.png`,
        style: 'header p { display: none; }',
      });
    });

    test('Check of the cables after the change', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'sw-br7-acc-t2600g-52ts.txt');
      await page.getByTestId('tab-migration').click();
      await expect(page.getByTestId('migration-save-state')).toHaveAttribute('data-state', 'saved');
      await page.getByTestId('migration-section').locator('label').nth(6).click();
      await page.getByTestId('file-input').setInputFiles(samplePath('dopo/sw-br7-core_dopo.txt'));
      await expect(page.getByTestId('arrival-count-confirmed')).toBeVisible();
      await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(84);
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/switch-arrival-${theme}.png`,
        style,
      });
    });

    test('NAT of an ASA', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'fw-br4-asa5508-9.16.txt');
      await page.getByTestId('tab-nat').click();
      await page.locator('[data-testid="row-nat"][data-id="2"]').click();
      await expect(page.getByTestId('nat-detail')).toBeVisible();
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/asa-nat-${theme}.png`, style });
    });

    test('Check Point policy with layers', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'fw-br5-gaia-r81.20.txt');
      await page.getByTestId('tab-policies').click();
      await page.locator('[data-testid="row-policies"][data-id="6"]').click();
      await expect(page.getByTestId('policy-detail')).toBeVisible();
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/checkpoint-${theme}.png`,
        style,
      });
    });

    test('Sophos NAT linked to the rules', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'fw-br6-sfos-20.0-Entities.xml');
      await page.getByTestId('tab-nat').click();
      await page.locator('[data-testid="row-nat"][data-id="1"]').click();
      await expect(page.getByTestId('nat-linked')).toBeVisible();
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/sophos-${theme}.png`, style });
    });

    test('Juniper SRX policies with the destination NAT', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'fw-br7-srx340-junos-22.4.txt');
      await page.getByTestId('tab-policies').click();
      await page.getByTestId('flow-open').click();
      await page.getByTestId('flow-source').fill('198.51.100.200');
      await page.getByTestId('flow-destination').fill('192.0.2.99');
      await page.getByTestId('flow-port').fill('443');
      await page.getByTestId('flow-run').click();
      await expect(page.getByTestId('flow-nat-destination')).toBeVisible();
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/juniper-${theme}.png`, style });
    });

    test('pfSense rules of each interface, with a floating rule', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'fw-br8-pfsense-2.7-config.xml');
      await page.getByTestId('tab-policies').click();
      await page.getByTestId('flow-open').click();
      await page.getByTestId('flow-source').fill('10.28.20.30');
      await page.getByTestId('flow-destination').fill('198.51.100.80');
      await page.getByTestId('flow-port').fill('25');
      await page.getByTestId('flow-run').click();
      await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'deny');
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/pfsense-${theme}.png`, style });
    });

    test('EdgeRouter rulesets, with the local rules of the router', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'er-br10-er4-edgeos-2.0.txt');
      await page.getByTestId('tab-policies').click();
      await page.getByTestId('flow-open').click();
      await page.getByTestId('flow-source').fill('10.31.20.30');
      await page.getByTestId('flow-destination').fill('10.31.20.1');
      await page.getByTestId('flow-port').fill('22');
      await page.getByTestId('flow-run').click();
      await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'deny');
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/edgeos-${theme}.png`, style });
    });

    test('UniFi gateway, with the policies between zones', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'ucg-br11-network-9.0_backup.unf');
      await page.getByTestId('tab-policies').click();
      await page.getByTestId('flow-open').click();
      await page.getByTestId('flow-source').fill('10.32.10.50');
      await page.getByTestId('flow-destination').fill('10.32.30.10');
      await page.getByTestId('flow-port').fill('80');
      await page.getByTestId('flow-run').click();
      await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'accept');
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/unifi-${theme}.png`, style });
    });

    test('Omada gateway, with its three lists of rules', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'er-br13_api.txt');
      await page.getByTestId('tab-policies').click();
      await page.getByTestId('flow-open').click();
      await page.getByTestId('flow-source').fill('10.34.10.101');
      await page.getByTestId('flow-destination').fill('10.34.40.10');
      await page.getByTestId('flow-port').fill('22');
      await page.getByTestId('flow-run').click();
      await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'deny');
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/omada-${theme}.png`, style });
    });

    test('Meraki firewall, with the rules of its VPN', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'filiale-14_api.txt');
      await page.getByTestId('tab-policies').click();
      await page.getByTestId('flow-open').click();
      await page.getByTestId('flow-source').fill('10.35.10.21');
      await page.getByTestId('flow-destination').fill('10.36.10.21');
      await page.getByTestId('flow-port').fill('445');
      await page.getByTestId('flow-run').click();
      await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'deny');
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/meraki-${theme}.png`, style });
    });

    test('Aruba Central site, with its access points', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'stabilimento_api.txt');
      await page.getByTestId('tab-wifi').click();
      await expect(page.getByTestId('view-wifi')).toContainText('AP-ST-03');
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/central-${theme}.png`, style });
    });

    test('Cleanup report', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'fgt-dc-120g-fortios-8.0-vdom.conf');
      await page.getByTestId('tab-cleanup').click();
      await page.locator('[data-testid="row-cleanup"]').first().click();
      await expect(page.getByTestId('cleanup-detail')).toBeVisible();
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/cleanup-${theme}.png`, style });
    });

    test('Version comparison', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'sw-hq-core-c9300-iosxe-17.12-stack.txt');
      await page.getByTestId('tab-compare').click();
      await page
        .locator('[data-testid="row-compare"]')
        .filter({ hasText: 'GigabitEthernet3/0/45' })
        .click();
      await expect(page.getByTestId('compare-detail')).toBeVisible();
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/compare-${theme}.png`, style });
    });

    test('Cisco stack', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'sw-hq-core-c9300-iosxe-17.12-stack.txt');
      await page.getByTestId('tab-ports').click();
      await page.locator('[data-testid="port"][data-name="TenGigabitEthernet1/1/1"]').click();
      await expect(page.getByTestId('port-detail')).toBeVisible();
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/cisco-${theme}.png`, style });
    });

    test('real state of a switch', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'sw-hq-core-c9300-iosxe-17.12-stack.txt');
      await page.getByTestId('tab-ports').click();
      await page.locator('[data-testid="port"][data-name="GigabitEthernet1/0/25"]').click();
      await expect(page.getByTestId('port-macs')).toBeVisible();
      await page.getByTestId('port-detail').scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/status-${theme}.png`, style });
    });

    test('FortiSwitch managed by the FortiGate', async ({ page, request }) => {
      await exampleClient(page, request);
      // A switch of the campus, as a device of its own: its ports with the colours of the VLANs
      // of the FortiGate, and a port with its MAC from the shows of the FortiGate.
      await page.locator('[data-testid="managed-item"][data-device="FSW-CAMPUS-01"]').click();
      await expect(page.getByTestId('managed-switch-view')).toBeVisible();
      await page.locator('[data-testid="port"][data-name="port1"]').click();
      await expect(page.getByTestId('port-macs')).toBeVisible();
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/fortiswitch-${theme}.png`,
        style,
      });
    });

    test('FortiSwitch with its own configuration', async ({ page, request }) => {
      await exampleClient(page, request);
      // The same switch with the configuration taken on it (#41): the file beside the switch of
      // the FortiGate, and the ports the two set differently among its problems.
      await page.locator('[data-testid="managed-item"][data-device="FSW-CAMPUS-01"]').click();
      const view = page.getByTestId('managed-switch-view');
      await view.getByTestId('tab-summary').click();
      await expect(view.getByTestId('managed-own')).toBeVisible();
      await expect(
        view.locator('[data-testid="problem"][data-code="fortiswitch-vlans"]'),
      ).toBeVisible();
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/fortiswitch-own-${theme}.png`,
        style,
      });
    });

    test('vPC pair of two Nexus', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'sw-dc-nx1-n93180-nxos-10.3.txt');
      await expect(page.getByTestId('pair').getByTestId('pair-lag')).toHaveCount(4);
      await page.getByTestId('pair').scrollIntoViewIfNeeded();
      await page.getByTestId('pair').evaluate((e) => e.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/nexus-${theme}.png`, style });
    });

    test('VSX pair of two Aruba CX', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'sw-st-core1-8360-aoscx-10.13.txt');
      await expect(page.getByTestId('pair').getByTestId('pair-lag')).toHaveCount(2);
      await page.getByTestId('pair').evaluate((e) => e.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/vsx-${theme}.png`, style });
    });

    test('ArubaOS-Switch stack', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'sw-br4-acc-2930f-arubaos-16.11-vsf.txt');
      await page.getByTestId('tab-ports').click();
      await page.locator('[data-testid="port"][data-name="1/1"]').click();
      await expect(page.getByTestId('port-live')).toBeVisible();
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/arubaos-${theme}.png`, style });
    });

    test('Comware stack', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'sw-br5-core-5130-comware-7.1-irf.txt');
      await page.getByTestId('tab-ports').click();
      await page.locator('[data-testid="port"][data-name="GigabitEthernet1/0/1"]').click();
      await expect(page.getByTestId('port-live')).toBeVisible();
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/comware-${theme}.png`, style });
    });

    test('Aruba Instant cluster', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'iap-br5-instant-8.10.txt');
      await page.getByTestId('tab-wifi').click();
      await expect(page.getByTestId('ap-status')).toHaveCount(3);
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/instant-${theme}.png`, style });
    });

    test('JetStream switch', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'sw-br7-acc-t2600g-52ts.txt');
      await page.getByTestId('tab-ports').click();
      await page.locator('[data-testid="port"][data-name="GigabitEthernet1/0/1"]').click();
      await expect(page.getByTestId('port-live')).toBeVisible();
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/jetstream-${theme}.png`,
        style,
      });
    });

    test('EdgeSwitch', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'sw-br10-acc-es-24-250w.txt');
      await page.getByTestId('tab-ports').click();
      await page.locator('[data-testid="port"][data-name="0/1"]').click();
      await expect(page.getByTestId('port-live')).toBeVisible();
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/edgeswitch-${theme}.png`,
        style,
      });
    });

    test('linked config', async ({ page, request }) => {
      await exampleClient(page, request);
      await selectFile(page, 'sw-hq-core-c9300-iosxe-17.12-stack.txt');
      await page.getByTestId('tab-ports').click();
      await page.getByTestId('filter-ports').fill('Vlan70');
      await page.locator('[data-testid="row-ports"][data-id="Vlan70"]').click();
      await page.getByTestId('port-source').click();
      await expect(page.locator('.ncv-ref').first()).toBeVisible();
      await expect(page.locator('.ncv-line-unknown').first()).toBeVisible();
      // Syntax highlighting is applied right after scrolling: wait for the coloured tokens.
      await expect(page.locator('.cm-line span:not(.ncv-ref)').first()).toBeVisible();
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/config-${theme}.png`, style });
    });

    test('map of the infrastructure', async ({ page, request }) => {
      await exampleClient(page, request);
      await page.getByTestId('nav-map').click();
      await expect(page.getByTestId('map-device')).toHaveCount(51);
      // A problem of the list: the LAG between the core and an access switch, with the two
      // protocols that do not agree.
      await page.locator('[data-testid="row-problems"][data-id^="lag-mode|"]').click();
      await expect(page.getByTestId('map-link-panel')).toHaveAttribute('data-kind', 'lag');
      // The layout is fitted to the canvas once the nodes have their size.
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/map-${theme}.png`, style });
    });

    test('map changed by hand', async ({ page, request }) => {
      await exampleClient(page, request);
      await page.getByTestId('nav-map').click();
      await expect(page.getByTestId('map-device')).toHaveCount(51);
      // The cable added by hand towards the switch of the old warehouse, no longer there.
      await page.locator('[data-testid="row-problems"]').filter({ hasText: 'SW-HQ-MAG' }).click();
      await expect(page.getByTestId('map-link-manual')).toBeVisible();
      await page.waitForTimeout(500);
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/map-manual-${theme}.png`,
        style,
      });
    });

    test('map with the sites closed', async ({ page, request }) => {
      await exampleClient(page, request);
      await page.getByTestId('nav-map').click();
      await expect(page.getByTestId('map-device')).toHaveCount(51);
      // Every branch closed into one node, the head office open (#56).
      await page.getByTestId('btn-map-sites-filter').click();
      await page.getByTestId('btn-sites-close-all').click();
      await page.locator('[data-testid="map-site-close"][data-site="Sede"]').click();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('map-site-node')).toHaveCount(18);
      await page.locator('[data-testid="map-site-node"][data-site="Datacenter"]').click();
      await expect(page.getByTestId('map-site-panel')).toBeVisible();
      await page.waitForTimeout(500);
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/map-sites-collapsed-${theme}.png`,
        style,
      });
    });

    test('page of a site: map', async ({ page, request }) => {
      await exampleClient(page, request);
      await page
        .getByTestId('site-header')
        .filter({ hasText: /Filiale 1\b/ })
        .click();
      await page.locator('[data-testid="site-tab"][data-tab="map"]').click();
      await expect(page.getByTestId('map-device')).toHaveCount(2);
      await page.locator('[data-testid="map-site-node"][data-site="Sede"]').click();
      await expect(page.getByTestId('map-site-panel')).toBeVisible();
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/site-map-${theme}.png`, style });
    });

    test('page of a site: hardware', async ({ page, request }) => {
      await exampleClient(page, request);
      await page.getByTestId('site-header').filter({ hasText: 'Sede' }).click();
      await page.locator('[data-testid="site-tab"][data-tab="hardware"]').click();
      await expect(page.getByTestId('row-site-hardware')).not.toHaveCount(0);
      await page.locator('[data-testid="hw-select"][data-name="SW-HQ-ACC3"]').click();
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/site-hardware-${theme}.png`,
        style,
      });
    });

    test('flow across the sites', async ({ page, request }) => {
      await exampleClient(page, request);
      await page.getByTestId('nav-map').click();
      await expect(page.getByTestId('map-device')).toHaveCount(51);
      // Branch 1 to the mail server of the head office, on the two tunnels of the overlay.
      await page.getByTestId('path-open').click();
      await page.getByTestId('flow-source').fill('10.21.10.5');
      await page.getByTestId('flow-destination').fill('10.10.100.25');
      await page.getByTestId('flow-port').fill('443');
      await page.getByTestId('flow-run').click();
      await expect(page.getByTestId('path-route')).toHaveCount(2);
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/path-${theme}.png`, style });
    });

    test('flow across the sites with a proposed version', async ({ page, request }) => {
      await exampleClient(page, request);
      // The FortiGate proposed for the ASA of branch 4, saved in the client (#69).
      await selectFile(page, 'fw-br4-asa5508-9.16.txt');
      await page.getByTestId('tab-migration').click();
      await expect(page.getByTestId('migration-save-state')).toHaveAttribute('data-state', 'saved');
      await page.getByTestId('migration-section').locator('label').nth(2).click();
      await page.getByTestId('migration-propose').click();
      await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(83);
      // The lookup across the sites through the proposal (#72).
      await page.getByTestId('nav-map').click();
      await expect(page.getByTestId('map-device')).toHaveCount(51);
      await page.getByTestId('path-open').click();
      await page.locator('[data-testid="path-version"][data-device="fw-br4"]').click();
      await page.getByRole('option').nth(1).click();
      await page.getByTestId('flow-source').fill('10.24.10.20');
      await page.getByTestId('flow-destination').fill('10.10.10.5');
      await page.getByTestId('flow-port').fill('445');
      await page.getByTestId('flow-run').click();
      await expect(page.getByTestId('path-hop-proposed').first()).toBeVisible();
      // The panel scrolled to the way, with the note on the key of the tunnel.
      await page
        .getByTestId('path-route')
        .first()
        .getByTestId('path-back')
        .scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/path-proposal-${theme}.png`,
        style,
      });
    });

    test('VPN of the client', async ({ page, request }) => {
      await exampleClient(page, request);
      await page.getByTestId('nav-vpn').click();
      // The tunnel of branch 2 on WAN2: no phase 1 proposal and no DH group in common.
      await page
        .getByTestId('row-vpn-tunnels')
        .filter({ hasText: 'FGT-BR2' })
        .filter({ hasText: 'HUB-WAN2' })
        .click();
      await expect(page.getByTestId('map-link-comparison')).toHaveText(
        lang === 'it' ? '2 incoerenze' : '2 do not agree',
      );
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/vpn-${theme}.png`, style });
    });

    test('racks of the client', async ({ page, request }) => {
      await exampleClient(page, request);
      await page.getByTestId('nav-rack').click();
      // The server room of the head office, with the FortiGate chosen.
      await page.locator('[data-testid="rack-item"][data-name="FGT-HQ"]').click();
      await expect(page.getByTestId('rack-item-panel')).toBeVisible();
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/rack-${theme}.png`, style });
    });

    test('sockets of a patch panel', async ({ page, request }) => {
      await exampleClient(page, request);
      await page.getByTestId('nav-rack').click();
      // The rack of branch 1: a socket linked to a port with a phone, as the shows see it.
      await page.locator('[data-testid="rack-site"][data-site="Filiale 1"]').click();
      await page
        .locator(
          '[data-testid="rack-item"][data-name="PP-F1"] [data-testid="rack-socket"][data-n="1"]',
        )
        .click();
      await expect(page.getByTestId('rack-port-mac')).toHaveCount(2);
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/sockets-${theme}.png`, style });
    });

    test('survey of the sockets on a phone', async ({ page, request }) => {
      const device = await switchBr1();
      await exampleClient(page, request);
      await addDevice(page, 'SW-BR1-ACC', device);
      await page.keyboard.press('Escape');
      await page.getByTestId('nav-survey').click();
      await page.setViewportSize({ width: 390, height: 900 });
      await page.getByTestId('survey-panel').click();
      await page.getByRole('option', { name: /^PP-F1/ }).click();
      await page.getByTestId('btn-assist').click();
      await page.getByTestId('input-assist-user').fill(device.user);
      await page.getByTestId('input-assist-password').fill(device.password);
      await page.getByTestId('btn-assist-start').click();
      await page.getByTestId('btn-assist-confirm').click();
      await expect(page.getByTestId('assist-watched')).toHaveAttribute('data-state', 'watching');
      // The cable of the socket 5 is unplugged.
      setPort(device, 'Gi1/0/5', false);
      await expect(page.getByTestId('survey-change')).toBeVisible({ timeout: 15_000 });
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/survey-${theme}.png`, style });
      // The page leaves the switch first: until then its server has a session open.
      await page.getByTestId('btn-assist-stop').click();
      await device.close();
    });

    test('sockets from a file', async ({ page, request }) => {
      await exampleClient(page, request);
      await page.getByTestId('nav-rack').click();
      // The sheet of the installer of branch 1: what does not add up, then what changes.
      await page.locator('[data-testid="rack-site"][data-site="Filiale 1"]').click();
      await page.getByTestId('btn-rack-import').click();
      await page.getByTestId('btn-sockets-import').click();
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        page.getByTestId('btn-sockets-choose').click(),
      ]);
      await chooser.setFiles(samplePath('prese/prese-filiale-1.csv'));
      await expect(page.getByTestId('sockets-import-row')).toHaveCount(15);
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/sockets-import-${theme}.png`,
        style,
      });
    });

    test('client report', async ({ page, request }) => {
      await page.setViewportSize({ width: 1200, height: 900 });
      await exampleClient(page, request);
      await page.getByTestId('client-menu').click();
      await page.getByTestId('btn-client-report').click();
      await expect(page.getByTestId('btn-report-create')).toBeVisible();
      // The menu and the window end their move.
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/report-${theme}.png`, style });
    });

    test('racks and sockets from NetBox', async ({ page, request }) => {
      await page.setViewportSize({ width: 1280, height: 1420 });
      const fake = await fakeApi(netbox(), { host: '0.0.0.0' });
      await exampleClient(page, request);
      await page.getByTestId('nav-rack').click();
      await page.getByTestId('btn-rack-import').click();
      await page.getByTestId('btn-netbox-import').click();
      const field = (name: string) => page.getByTestId(`input-netbox-${name}`);
      await field('host').fill(address());
      await field('port').fill(String(fake.port));
      await field('token').fill(TOKEN_V2);
      await field('tenant').fill('Esempio Rete');
      await page.getByTestId('btn-netbox-read').click();
      await page.getByTestId('btn-netbox-trust').click();
      await expect(page.getByTestId('netbox-site')).toHaveCount(2);
      // The address of a real NetBox, not the one of this machine.
      await field('host').fill('netbox.example.org');
      await field('port').fill('443');
      await field('port').blur();
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/netbox-${theme}.png`, style });
      await fake.close();
    });

    test('FortiManager', async ({ page, request }) => {
      await page.setViewportSize({ width: 1280, height: 1330 });
      await exampleClient(page, request);
      await page.locator('[data-testid="file-item"][data-file-name="fmg-hq_root.txt"]').click();
      await page.getByTestId('tab-manager').click();
      await page.getByTestId('row-manager-templates').filter({ hasText: 'SYSLOG' }).first().click();
      await expect(page.getByTestId('manager-template-text')).toBeVisible();
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/fortimanager-${theme}.png`,
        style,
      });
    });

    test('devices to read', async ({ page, request }) => {
      await page.setViewportSize({ width: 1200, height: 1200 });
      await exampleClient(page, request);
      // Made-up answers: a core just read, a switch seen for the first time, a firewall with its
      // password saved.
      const device = (id: string, name: string, host: string, kind: string, known = true) => ({
        id,
        name,
        host,
        port: ['fortimanager', 'unifi-cloud', 'meraki', 'aruba-central'].includes(kind) ? 443 : 22,
        kind,
        ...(known
          ? {
              hostKey:
                kind === 'fortimanager'
                  ? `SHA256:${Array(32).fill('AB').join(':')}`
                  : `SHA256:${'A'.repeat(43)}`,
            }
          : {}),
      });
      const devices = [
        device('fw', 'FGT-HQ', '10.10.99.249', 'fortios'),
        device('fmg', 'FMG-HQ', '10.10.99.20', 'fortimanager'),
        device('acc', 'SW-BR1-ACC', '10.21.99.2', 'cisco-ios', false),
        device('cx', 'SW-ST-CORE1', '10.50.255.1', 'aos-cx'),
        device('core', 'SW-HQ-CORE', '10.10.255.2', 'cisco-ios'),
        {
          ...device('ucg', 'UCG-BR11', 'api.ui.com', 'unifi-cloud', false),
          console: 'Filiale 11',
        },
        {
          ...device('oc', 'ER-BR13', '10.34.10.5', 'omada-api'),
          port: 8043,
          hostKey: `SHA256:${Array(32).fill('CD').join(':')}`,
        },
        {
          ...device('mx', 'Meraki', 'api.meraki.com', 'meraki', false),
          console: 'Azienda Esempio',
        },
        {
          ...device('ac', 'Central', 'de1.api.central.arubanetworks.com', 'aruba-central', false),
          site: 'Stabilimento',
        },
      ];
      await page.route('**/api/clients/*/devices', (r) =>
        r.fulfill({
          json: { format: 'ncv-devices', version: 1, devices },
          headers: { etag: '"1"' },
        }),
      );
      await page.route('**/api/clients/*/credentials', (r) =>
        r.fulfill({
          json: {
            available: true,
            saved: {
              fw: 'lettura',
              fmg: '',
              ucg: '',
              oc: '3f0a7c21e5b8',
              mx: '',
              ac: '7d2b90f4c6a1',
            },
          },
        }),
      );
      await page.route('**/api/clients/*/devices/*/read', (r) => {
        const id = new URL(r.request().url()).pathname.split('/').at(-2)!;
        const first = id === 'acc';
        return r.fulfill({
          status: 202,
          json: {
            id,
            device: id,
            state: first ? 'failed' : 'done',
            done: 12,
            total: 12,
            ...(first
              ? {
                  error: 'host-key-new',
                  hostKey: {
                    type: 'ssh-rsa',
                    fingerprint: 'SHA256:3sEmpi0InVentat0PerGl1ScreenshotDelleD0cs12',
                  },
                }
              : {}),
            ...(id === 'core' ? { refused: ['show power inline'] } : {}),
          },
        });
      });
      await page.reload();
      await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(83);
      await page.getByTestId('client-menu').click();
      await page.getByTestId('btn-client-devices').click();
      const row = (name: string) =>
        page.locator(`[data-testid="live-device"][data-name="${name}"]`);
      await page.getByTestId('input-live-user').fill('lettura');
      await page.getByTestId('input-live-password').fill('inventata');
      for (const name of ['SW-HQ-CORE', 'SW-BR1-ACC']) {
        await row(name).getByTestId('btn-live-read').click();
        await expect(row(name)).toHaveAttribute('data-progress', /done|failed/);
      }
      await expect(page.getByTestId('btn-live-confirm')).toBeVisible();
      await expect(page.getByTestId('live-saved')).toHaveCount(6);
      await page.getByTestId('read-devices').getByRole('paragraph').first().click();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/devices-${theme}.png`, style });
    });

    test('Encryption of the archive', async ({ page, request }) => {
      await exampleClient(page, request);
      await page.getByTestId('client-menu').click();
      await page.getByTestId('btn-encryption').click();
      await expect(page.getByTestId('btn-encrypt')).toBeVisible();
      await page.waitForTimeout(400);
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/encryption-${theme}.png`,
        style,
      });
      // As after a start of the server, without closing the archive of the other screenshots.
      await page.setViewportSize({ width: 1200, height: 620 });
      await page.route('**/api/encryption', (r) => r.fulfill({ json: { state: 'closed' } }));
      await page.reload();
      await expect(page.getByTestId('archive-closed')).toBeVisible();
      await page.screenshot({
        path: `${DOCS_IMG}screenshot/${lang}/encryption-closed-${theme}.png`,
        style,
      });
    });

    test('start page', async ({ page, request }) => {
      await page.setViewportSize({ width: 1200, height: 760 });
      await exampleClient(page, request);
      await page.getByTestId('client-menu').click();
      await page.getByTestId('btn-client-close').click();
      await expect(page.getByTestId('client-card')).toHaveCount(1);
      // The page slides to the middle when the sidebar closes.
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${DOCS_IMG}screenshot/${lang}/start-${theme}.png`, style });
    });
  });
}
