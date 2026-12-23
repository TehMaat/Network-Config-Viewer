import { expect, test, type Page } from '@playwright/test';
import { loadFiles, openApp, sampleBytes, samplePath, selectFile } from './helpers';

// HPE Aruba switches (#64) and session logs with the configuration (#66): the AOS-CX switch of
// the datacenter, taken in one SSH session with "show running-config" and other commands. It is
// an HPE Aruba switch, not a Cisco one; its configuration is on the lines of "show
// running-config". A Comware switch (#83) goes in the site of its SNMP location, and it can be
// moved to another site.

const SESSION = 'show/sw-dc-cx_sessione.txt';
const NAME = 'sw-dc-cx_sessione.txt';
const COMWARE = `#
 version 7.1.070, Release 3208P02
#
 sysname SW-DC-DIST
#
 snmp-agent sys-info location Datacenter - rack R3
#
interface Vlan-interface10
 ip address 192.0.2.4 255.255.255.0
#
return
`;
const DC_FIREWALL = 'fortigate/fgt-dc-120g-fortios-8.0-vdom.conf';

test('recognises the AOS-CX switch in a session log, with its configuration lines', async ({
  page,
}) => {
  await openApp(page);
  await loadFiles(page, [samplePath(SESSION)], 1);
  await selectFile(page, NAME);
  await expect(page.getByTestId('field-kind')).toContainText(/Config/i);
  await expect(page.getByTestId('field-vendor')).toContainText('HPE Aruba');
  await expect(page.getByTestId('field-os')).toContainText('Aruba AOS-CX');
  await expect(page.getByTestId('field-model')).toContainText('JL727B');
  await expect(page.getByTestId('detection-session')).toContainText('9');
  await expect(page.getByTestId('detection-session')).toContainText('122');
});

test('puts a Comware switch on the map and moves it to another site', async ({ page }) => {
  await openApp(page);
  await loadFiles(
    page,
    [
      { name: 'fgt-dc.conf', mimeType: 'text/plain', buffer: sampleBytes(DC_FIREWALL) },
      { name: 'sw-dc-dist.txt', mimeType: 'text/plain', buffer: Buffer.from(COMWARE) },
    ],
    2,
  );
  await page.getByTestId('nav-map').click();
  await expect(page.getByTestId('map-canvas')).toBeVisible();
  const site = (name: string) => page.locator(`[data-testid="map-site"][data-site="${name}"]`);
  await expect(site('Datacenter')).toBeVisible();

  const device = page.locator('[data-testid="map-device"][data-device="SW-DC-DIST"]');
  await expect(device).toBeVisible();
  await device.click();
  await expect(page.getByTestId('map-node-panel')).toHaveAttribute('data-node', 'sw-dc-dist');

  await page.getByTestId('input-device-site').fill('Magazzino');
  await page.getByTestId('btn-device-site').click();
  await expect(site('Magazzino')).toBeVisible();
  await expect(page.getByTestId('site-header')).toHaveText(['Datacenter', 'Magazzino']);
});

// AOS-CX is read (#79): the two switches of a VSX pair, side by side, and the switch below them.

const CORE1 = 'sw-st-core1-8360-aoscx-10.13.txt';
const CORE2 = 'sw-st-core2-8360-aoscx-10.13.txt';
const ACC1 = 'sw-st-acc1-6300m-aoscx-10.13.txt';

async function openPair(page: Page) {
  await openApp(page);
  await loadFiles(
    page,
    [
      ...[CORE1, CORE2, ACC1].map((f) => samplePath(`aruba-cx/${f}`)),
      ...['core1', 'core2', 'acc1'].map((n) => samplePath(`show/sw-st-${n}_sessione.txt`)),
    ],
    6,
  );
  await selectFile(page, CORE1);
}

test('the VSX pair in the summary, with its state and its problems', async ({ page }) => {
  await openPair(page);
  const pair = page.getByTestId('pair');
  await expect(pair).toContainText('Coppia VSX');
  await expect(pair).toHaveAttribute('data-domain', '02:01:00:00:50:00');
  await expect(pair.getByTestId('pair-peer')).toContainText('SW-ST-CORE2');
  await expect(pair.getByTestId('pair-peer')).toContainText('In-Sync');
  await expect(pair.getByTestId('pair-role')).toContainText('primary');
  await expect(pair.getByTestId('pair-link')).toContainText('lag256');
  await expect(pair.getByTestId('pair-keepalive')).toContainText('10.50.255.2 · VRF KEEPALIVE');
  await expect(pair.getByTestId('pair-lag')).toHaveCount(2);
  await expect(pair.locator('[data-testid="pair-lag"][data-id="10"]')).toContainText('SW-ST-ACC1');

  // The words are those of VSX, not of a vPC.
  const problems = page.getByTestId('summary-problems');
  await expect(problems.locator('[data-code="pair-lag-mode"]')).toContainText(
    'LAG multi-chassis 11',
  );
  await expect(problems.locator('[data-code="pair-virtual-ip"]')).toBeVisible();
  await expect(problems).not.toContainText('vPC');

  await pair.getByTestId('pair-open').click();
  await expect(page.getByTestId('pair').getByTestId('pair-peer')).toContainText('SW-ST-CORE1');
});

test('ports of an Aruba CX with their real state, and the pair on the map', async ({ page }) => {
  await openPair(page);
  await page.getByTestId('tab-ports').click();
  const detail = page.getByTestId('port-detail');
  await page.getByTestId('filter-ports').fill('vlan10');
  await page.locator('[data-testid="row-ports"][data-id="vlan10"]').click();
  await expect(detail).toContainText('10.50.10.1 (active gateway, MAC 12:00:00:00:50:01)');

  await selectFile(page, ACC1);
  await page.getByTestId('tab-ports').click();
  await expect(page.getByTestId('port-panel')).toHaveCount(1);
  await page.locator('[data-testid="port"][data-name="1/1/1"]').click();
  await expect(detail).toContainText('critical: RUOLO-EMERGENZA (VLAN 10)');
  await expect(detail.getByTestId('port-live-status')).toContainText('up');
  await expect(detail.getByTestId('port-live')).toContainText(/5[.,]2/);

  await page.getByTestId('nav-map').click();
  await expect(page.getByTestId('map-device')).toHaveCount(3);
  await expect(page.getByTestId('site-header')).toHaveText(['Stabilimento']);
});

// ArubaOS-Switch is read (#81): the VLANs list the ports, and the app shows them on the ports.

const STACK = 'sw-br4-acc-2930f-arubaos-16.11-vsf.txt';
const STORE = 'sw-br4-mag-2540-arubaos-16.11.txt';

async function openBranch(page: Page) {
  await openApp(page);
  await loadFiles(
    page,
    [
      samplePath('cisco-asa/fw-br4-asa5508-9.16.txt'),
      ...[STACK, STORE].map((f) => samplePath(`aruba-switch/${f}`)),
      ...['acc', 'mag'].map((n) => samplePath(`show/sw-br4-${n}_sessione.txt`)),
    ],
    5,
  );
}

test('ports of an ArubaOS-Switch stack, with the VLANs that name them', async ({ page }) => {
  await openBranch(page);
  await selectFile(page, STACK);
  await expect(page.getByTestId('field-os')).toContainText('ArubaOS-Switch');
  await expect(page.getByTestId('field-model')).toContainText('JL256A');
  await page.getByTestId('tab-ports').click();
  await expect(page.getByTestId('port-panel')).toHaveCount(2);
  const detail = page.getByTestId('port-detail');
  await page.locator('[data-testid="port"][data-name="1/1"]').click();
  await expect(detail).toContainText('Ufficio 01');
  await expect(detail).toContainText('critical-auth: RUOLO-EMERGENZA (VLAN 10)');
  await expect(detail.getByTestId('port-live-status')).toContainText('up');
  await expect(detail.getByTestId('port-live')).toContainText('TEL-BR4-01');
  await expect(detail.getByTestId('port-live')).toContainText(/3[.,]6/);

  await page.locator('[data-testid="port"][data-name="2/51"]').click();
  await expect(detail).toContainText('Trk1');
  await expect(detail).toContainText('10,40,50,99');
});

test('the two switches of the branch on the map, with the VLAN that is missing', async ({
  page,
}) => {
  await openBranch(page);
  await page.getByTestId('nav-map').click();
  await expect(page.getByTestId('map-device')).toHaveCount(3);
  await expect(page.getByTestId('site-header')).toHaveText(['Filiale 4']);
  const problem = page.getByTestId('row-problems');
  await expect(problem).toHaveCount(1);
  await problem.click();
  const item = page.getByTestId('map-link-problem-list').getByTestId('problem');
  await expect(item).toHaveAttribute('data-code', 'trunk-allowed');
  await expect(item).toContainText('SW-BR4-MAG');
});

// HPE Comware is read (#83): an IRF stack and a switch with the older release, in branch 5.

const IRF = 'sw-br5-core-5130-comware-7.1-irf.txt';
const OLDER = 'sw-br5-mag-5120-comware-5.20.txt';

async function openComware(page: Page) {
  await openApp(page);
  await loadFiles(
    page,
    [
      samplePath('checkpoint/fw-br5-gaia-r81.20.txt'),
      ...[IRF, OLDER].map((f) => samplePath(`hpe-comware/${f}`)),
      ...['core', 'mag'].map((n) => samplePath(`show/sw-br5-${n}_sessione.txt`)),
    ],
    5,
  );
}

test('ports of a Comware stack, with the output of "display"', async ({ page }) => {
  await openComware(page);
  await selectFile(page, IRF);
  await expect(page.getByTestId('field-os')).toContainText('Comware');
  await expect(page.getByTestId('view-summary')).toContainText('2: JG937A (Standby)');
  await page.getByTestId('tab-ports').click();
  await expect(page.getByTestId('port-panel')).toHaveCount(2);
  const detail = page.getByTestId('port-detail');
  await page.locator('[data-testid="port"][data-name="GigabitEthernet1/0/1"]').click();
  await expect(detail).toContainText('Reception, telefono e PC');
  await expect(detail.getByTestId('port-live-status')).toContainText('up');
  await expect(detail.getByTestId('port-live')).toContainText('TEL-BR5-01');
  await expect(detail.getByTestId('port-live')).toContainText(/3[.,]9/);
  await expect(detail.getByTestId('port-live')).toContainText('00:00:5e:00:53:e5');

  await page.locator('[data-testid="port"][data-name="Ten-GigabitEthernet2/0/51"]').click();
  await expect(detail).toContainText('Bridge-Aggregation2');
  await expect(detail).toContainText('10,20,40,50,99');
});

test('the Comware switches on the map, behind their firewall', async ({ page }) => {
  await openComware(page);
  await page.getByTestId('nav-map').click();
  await expect(page.getByTestId('map-device')).toHaveCount(3);
  await expect(page.getByTestId('site-header')).toHaveText(['Filiale 5']);
  const problem = page.getByTestId('row-problems');
  await expect(problem).toHaveCount(1);
  await problem.click();
  const item = page.getByTestId('map-link-problem-list').getByTestId('problem');
  await expect(item).toHaveAttribute('data-code', 'trunk-allowed');
  await expect(item).toContainText('SW-BR5-MAG');
});

// Aruba Instant (#85): a cluster of access points on the IRF stack of branch 5.

const CLUSTER = 'iap-br5-instant-8.10.txt';

async function openInstant(page: Page) {
  await openApp(page);
  await loadFiles(
    page,
    [
      samplePath(`hpe-comware/${IRF}`),
      samplePath('show/sw-br5-core_sessione.txt'),
      samplePath(`aruba-instant/${CLUSTER}`),
      samplePath('show/ap-br5-01_sessione.txt'),
    ],
    4,
  );
}

test('the Wi-Fi of an Aruba Instant cluster', async ({ page }) => {
  await openInstant(page);
  await selectFile(page, CLUSTER);
  await expect(page.getByTestId('field-os')).toContainText('Aruba Instant');
  // The show is of an access point, and goes with the cluster by its name in the prompt.
  await expect(page.getByTestId('summary-show')).toHaveAttribute(
    'data-file',
    'ap-br5-01_sessione.txt',
  );
  await expect(page.getByTestId('count-accessPoints')).toHaveAttribute('data-value', '3');
  await expect(page.locator('[data-warning="mac-table-missing"]')).toHaveCount(0);

  await page.getByTestId('tab-wifi').click();
  const view = page.getByTestId('view-wifi');
  await expect(view).toContainText('BR5-Magazzino');
  await expect(view).toContainText('nome nascosto');
  await expect(view).toContainText('RADIUS-DC (10.40.100.61)');
  await expect(page.getByTestId('ap-status')).toHaveText([
    'acceso, virtual controller',
    'acceso',
    'non è in show aps',
  ]);
  await expect(page.getByTestId('table-wifi-clients')).toHaveAttribute('data-rows', '5');

  await page.getByTestId('tab-acls').click();
  await expect(page.getByTestId('view-acls')).toContainText('SSID BR5-Uffici');
});

test('the access points of a cluster on the map, cabled to their switch', async ({ page }) => {
  await openInstant(page);
  await page.getByTestId('nav-map').click();
  await expect(page.locator('[data-testid="map-device"][data-device="IAP-BR5"]')).toContainText(
    'WiFi',
  );
  await expect(page.getByTestId('map-canvas')).toContainText('Aruba AP (3)');
  const problem = page.getByTestId('row-problems');
  await expect(problem).toHaveCount(1);
  await problem.click();
  const item = page.getByTestId('map-link-problem-list').getByTestId('problem');
  await expect(item).toHaveAttribute('data-code', 'wifi-vlans');
  await expect(item).toContainText('40 (BR5-Magazzino)');
});
