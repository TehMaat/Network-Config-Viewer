import { expect, test } from '@playwright/test';
import { loadFiles, openApp, samplePath, selectFile } from './helpers';

// HPE Aruba switches (#64) and session logs with the configuration (#66): the AOS-CX switch of
// the datacenter, taken in one SSH session with "show running-config" and other commands. It is
// an HPE Aruba switch, not a Cisco one; its configuration is on the lines of "show
// running-config"; without a reader it is on the map with its name, in the site of its SNMP
// location, and it can be moved to another site.

const SESSION = 'show/sw-dc-cx_sessione.txt';
const NAME = 'sw-dc-cx_sessione.txt';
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
  await expect(page.getByTestId('detection-session')).toContainText('107');
});

test('puts the switch without a reader on the map and moves it to another site', async ({
  page,
}) => {
  await openApp(page);
  await loadFiles(page, [DC_FIREWALL, SESSION].map(samplePath), 2);
  await page.getByTestId('nav-map').click();
  await expect(page.getByTestId('map-canvas')).toBeVisible();
  const site = (name: string) => page.locator(`[data-testid="map-site"][data-site="${name}"]`);
  await expect(site('Datacenter')).toBeVisible();

  const device = page.locator('[data-testid="map-device"][data-device="SW-DC-CX"]');
  await expect(device).toBeVisible();
  await device.click();
  await expect(page.getByTestId('map-node-panel')).toHaveAttribute('data-node', 'sw-dc-cx');
  await expect(page.getByTestId('map-node-unread')).toContainText('Aruba AOS-CX');

  await page.getByTestId('input-device-site').fill('Magazzino');
  await page.getByTestId('btn-device-site').click();
  await expect(site('Magazzino')).toBeVisible();
  await expect(page.getByTestId('site-header')).toHaveText(['Datacenter', 'Magazzino']);
});
