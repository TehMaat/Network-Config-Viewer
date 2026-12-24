import { expect, test, type Page } from '@playwright/test';
import { clientFiles, loadFiles, openApp, samplePath } from './helpers';

// The policy lookup across the sites (#30): a flow followed from one device to the next, there
// and back, on the client of the samples, with the way lit on the map.

const FILES = clientFiles().map(samplePath);
/** The state of the second branch: without it, its dynamic routes are not known (#112). */
const BR2_STATE = samplePath('show/fgt-br2_api.txt');

async function openClient(page: Page, nav: 'nav-map' | 'nav-vpn', files = FILES) {
  await openApp(page);
  await loadFiles(page, files, files.length);
  await page.getByTestId(nav).click();
}

async function tryFlow(
  page: Page,
  flow: { source: string; destination: string; port: string; protocol?: string; start?: string },
) {
  await page.getByTestId('path-open').click();
  await page.getByTestId('flow-source').fill(flow.source);
  await page.getByTestId('flow-destination').fill(flow.destination);
  if (flow.protocol) {
    await page.getByTestId('flow-protocol').click();
    await page.getByRole('option', { name: flow.protocol, exact: true }).click();
  }
  await page.getByTestId('flow-port').fill(flow.port);
  if (flow.start) {
    await page.getByTestId('path-start').click();
    await page.getByRole('option', { name: flow.start, exact: true }).click();
  }
  await page.getByTestId('flow-run').click();
}

const route = (page: Page, index: number) =>
  page.locator(`[data-testid="path-route"][data-index="${index}"]`);
const hops = (way: ReturnType<Page['locator']>) => way.getByTestId('path-hop');
const activeDevices = (page: Page) => page.locator('[data-testid="map-device"].ncv-map-active');

test('follows a flow from a branch to a server of the head office and lights it on the map', async ({
  page,
}) => {
  await openClient(page, 'nav-map');
  await tryFlow(page, { source: '10.21.10.5', destination: '10.10.100.25', port: '443' });

  await expect(page.getByTestId('path-summary')).toHaveText('2 strade, a partire da FGT-BR1.');
  // One way on each tunnel of the overlay, both certain: there and back.
  const group = page.getByTestId('path-group');
  await expect(group).toHaveCount(1);
  await expect(group).toHaveAttribute('data-outcome', 'both-ways');
  await expect(group).toHaveAttribute('data-certain', 'true');
  await expect(page.getByTestId('path-route')).toHaveCount(2);

  const first = route(page, 0);
  const forward = first.getByTestId('path-forward');
  await expect(hops(forward)).toHaveCount(2);
  await expect(hops(forward).nth(0)).toHaveAttribute('data-device', 'fgt-br1');
  await expect(hops(forward).nth(1)).toHaveAttribute('data-device', 'fgt-hq');
  await expect(hops(forward).nth(1)).toContainText('OFFICE');
  await expect(forward.getByTestId('path-link')).toHaveAttribute('data-kind', 'ipsec');
  await expect(forward.getByTestId('path-end')).toHaveAttribute('data-end', 'delivered');
  const back = first.getByTestId('path-back');
  await expect(back.getByTestId('path-note').first()).toHaveAttribute('data-code', 'session');
  await expect(back.getByTestId('path-end')).toHaveAttribute('data-end', 'delivered');

  // The first way is lit on the map: its two devices, the others dimmed.
  await expect(first).toHaveAttribute('data-selected', 'true');
  await expect(activeDevices(page)).toHaveCount(2);
  await expect(page.locator('[data-testid="map-device"][data-device="FGT-BR1"]')).toHaveClass(
    /ncv-map-active/,
  );
  await route(page, 1).getByTestId('path-route-show').click();
  await expect(route(page, 1)).toHaveAttribute('data-selected', 'true');
  await expect(first).toHaveAttribute('data-selected', 'false');

  // The detail of a device: its own lookup, with the policy that decides.
  await hops(forward).nth(1).getByTestId('path-hop-detail').click();
  await expect(hops(forward).nth(1).getByTestId('flow-result')).toHaveAttribute(
    'data-decision',
    'policy',
  );

  // Closed, nothing is lit any longer.
  await page.getByTestId('flow-close').click();
  await expect(page.getByTestId('path-panel')).toHaveCount(0);
  await expect(activeDevices(page)).toHaveCount(0);
});

test('finds a flow that arrives but whose answer the core switch drops', async ({ page }) => {
  await openClient(page, 'nav-map');
  await tryFlow(page, {
    source: '10.10.10.5',
    destination: '10.10.70.20',
    port: '443',
    start: 'FGT-HQ · OFFICE',
  });
  await expect(page.getByTestId('path-group')).toHaveAttribute('data-outcome', 'one-way');
  const r = route(page, 0);
  await expect(hops(r.getByTestId('path-forward')).nth(1)).toHaveAttribute(
    'data-device',
    'sw-hq-core',
  );
  await expect(r.getByTestId('path-forward').getByTestId('path-end')).toHaveAttribute(
    'data-end',
    'delivered',
  );
  const back = r.getByTestId('path-back');
  await expect(hops(back)).toHaveCount(1);
  await expect(hops(back).first()).toHaveAttribute('data-result', 'no');
  await expect(back.getByTestId('path-end')).toHaveAttribute('data-end', 'blocked');
  await expect(back).toContainText('ACL-OSPITI-IN');
});

test('says why a flow cannot be followed to the end', async ({ page }) => {
  await openClient(page, 'nav-map');
  // The campus learns its routes with BGP: without the routing table the way is not known.
  await tryFlow(page, { source: '10.30.10.5', destination: '10.10.100.25', port: '443' });
  const group = page.getByTestId('path-group');
  await expect(group).toHaveAttribute('data-outcome', 'stopped');
  await expect(group).toHaveAttribute('data-certain', 'false');
  await expect(page.getByTestId('path-end')).toHaveAttribute('data-end', 'dynamic-route');
  await expect(page.getByTestId('path-end')).toContainText('wan1');
});

test('opens the map on a way from the VPN of the client', async ({ page }) => {
  await openClient(
    page,
    'nav-vpn',
    FILES.filter((f) => f !== BR2_STATE),
  );
  await expect(page.getByTestId('vpn-view')).toBeVisible();
  // From a branch to the other: the ADVPN shortcut or through the hub.
  await tryFlow(page, { source: '10.21.10.5', destination: '10.22.10.9', port: '443' });
  await expect(page.getByTestId('path-route')).toHaveCount(2);
  await expect(page.getByTestId('path-group')).toHaveAttribute('data-certain', 'false');
  const shortcut = route(page, 0);
  await expect(shortcut.getByTestId('path-link').first()).toHaveAttribute('data-kind', 'shortcut');
  await expect(shortcut.getByTestId('path-note').first()).toHaveAttribute('data-code', 'rpf-maybe');
  // The way through the hub, on the map.
  await route(page, 1).getByTestId('path-route-show').click();
  await expect(page.getByTestId('map-view')).toBeVisible();
  await expect(activeDevices(page)).toHaveCount(3);
  // With the state of the second branch its routes are known, and the answer is certain.
  await loadFiles(page, [BR2_STATE], FILES.length);
  await page.getByTestId('nav-vpn').click();
  await tryFlow(page, { source: '10.21.10.5', destination: '10.22.10.9', port: '443' });
  await expect(page.getByTestId('path-group')).toHaveAttribute('data-certain', 'true');
  await expect(page.locator('[data-testid="path-note"][data-code="rpf-maybe"]')).toHaveCount(0);
});
