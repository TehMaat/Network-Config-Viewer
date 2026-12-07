import { expect, test, type Page } from '@playwright/test';
import { loadFiles, openApp, samplePath } from './helpers';

// Cisco ASA (#47): nameif and security levels, access lists as rules, NAT, flow lookup.

const BR4 = 'cisco-asa/fw-br4-asa5508-9.16.txt';

async function lookUp(page: Page, flow: { source: string; destination: string; port: string }) {
  if (await page.getByTestId('flow-open').isVisible()) await page.getByTestId('flow-open').click();
  await page.getByTestId('flow-source').fill(flow.source);
  await page.getByTestId('flow-destination').fill(flow.destination);
  await page.getByTestId('flow-port').fill(flow.port);
  await page.getByTestId('flow-run').click();
}

test('shows the interfaces, the rules and the NAT of an ASA', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath(BR4)], 1);
  await expect(page.getByTestId('tab-nat')).toBeVisible();
  await expect(page.getByTestId('count-natRules')).toHaveAttribute('data-value', '5');

  await page.getByTestId('tab-interfaces').click();
  const inside = page.locator('[data-testid="row-interfaces"][data-id="GigabitEthernet1/2.10"]');
  await expect(inside).toContainText('inside');
  await expect(inside).toContainText('100');

  await page.getByTestId('tab-policies').click();
  const first = page.locator('[data-testid="row-policies"][data-id="1"]');
  await expect(first).toContainText('OUTSIDE_IN');
  await first.click();
  await expect(page.getByTestId('policy-detail')).toContainText('1 · OUTSIDE_IN');
  await expect(page.getByTestId('policy-detail')).toContainText(
    'extended permit tcp any object DMZ-WEB01 object-group GRP-WEB',
  );

  await page.getByTestId('tab-nat').click();
  await expect(page.locator('[data-testid="row-nat"]')).toHaveCount(5);
  await page.locator('[data-testid="row-nat"][data-id="1"]').click();
  await expect(page.getByTestId('nat-detail')).toContainText('source static LAN-BR4 LAN-BR4');

  // The addresses written in the rules are not objects of their own.
  await page.getByTestId('tab-objects').click();
  await expect(page.locator('[data-testid="row-objects"][data-id="LAN-BR4"]')).toBeVisible();
  await expect(page.locator('[data-testid="row-objects"][data-id^="host "]')).toHaveCount(0);
});

test('follows the un-NAT of the web server and the security levels', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath(BR4)], 1);
  await page.getByTestId('tab-policies').click();

  // From the Internet to the public address of the web server of the DMZ.
  await lookUp(page, { source: '198.51.100.20', destination: '192.0.2.51', port: '443' });
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'accept');
  await expect(page.getByTestId('flow-nat-destination')).toHaveAttribute(
    'data-value',
    '10.24.30.10',
  );
  await expect(page.getByTestId('flow-egress-value')).toHaveAttribute(
    'data-value',
    'GigabitEthernet1/3',
  );

  // The offices to the Internet: the source becomes the address of outside.
  await lookUp(page, { source: '10.24.10.20', destination: '198.51.100.20', port: '443' });
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'accept');
  await expect(page.getByTestId('flow-nat-source')).toHaveAttribute('data-value', '192.0.2.50');
});
