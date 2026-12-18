import { expect, test, type Page } from '@playwright/test';
import { loadFiles, openApp, samplePath, selectFile } from './helpers';

// Juniper SRX (#57): the configuration as "display set", with zones, policies by pair of
// zones and global, NAT of the three kinds and a VPN bound to st0.0; the shows of Junos.

const CONFIG = 'juniper/fw-br7-srx340-junos-22.4.txt';
const NAME = 'fw-br7-srx340-junos-22.4.txt';

async function lookUp(page: Page, flow: { source: string; destination: string; port: string }) {
  if (await page.getByTestId('flow-open').isVisible()) await page.getByTestId('flow-open').click();
  await page.getByTestId('flow-source').fill(flow.source);
  await page.getByTestId('flow-destination').fill(flow.destination);
  await page.getByTestId('flow-port').fill(flow.port);
  await page.getByTestId('flow-run').click();
}

async function openFirewall(page: Page) {
  await openApp(page);
  await loadFiles(page, [samplePath(CONFIG)], 1);
  await selectFile(page, NAME);
}

test('reads "display set": policies by pair of zones, NAT and the VPN on st0.0', async ({
  page,
}) => {
  await openFirewall(page);
  await expect(page.getByTestId('count-policies')).toHaveAttribute('data-value', '11');
  await expect(page.getByTestId('count-natRules')).toHaveAttribute('data-value', '4');

  await page.getByTestId('tab-policies').click();
  const global = page.locator('[data-testid="row-policies"][data-id="11"]');
  await expect(global).toContainText('Ospiti-niente-reti-interne');
  await global.click();
  await page.getByTestId('policy-source').click();
  await expect(page.getByTestId('file-title')).toHaveText(NAME);

  await page.getByTestId('tab-nat').click();
  await expect(page.locator('[data-testid="row-nat"][data-id="2"]')).toContainText('DNAT-WEB');
});

test('the flow lookup translates the destination and its port before the policies', async ({
  page,
}) => {
  await openFirewall(page);
  await page.getByTestId('tab-policies').click();

  await lookUp(page, { source: '198.51.100.200', destination: '192.0.2.99', port: '443' });
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'accept');
  await expect(page.getByTestId('flow-nat-destination')).toHaveAttribute(
    'data-value',
    '10.27.30.10',
  );
  await expect(page.getByTestId('flow-nat-destination')).toContainText('8443');
  await expect(page.getByTestId('flow-result')).toContainText('Web-da-Internet');

  // The guests towards the offices: the global policy denies it.
  await lookUp(page, { source: '10.27.20.30', destination: '10.27.10.20', port: '445' });
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'deny');
  await expect(page.getByTestId('flow-result')).toContainText('Ospiti-niente-reti-interne');
});

test('reads the shows of Junos with the prompt user@host', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath('show/fw-br7_sessione.txt')], 1);
  await selectFile(page, 'fw-br7_sessione.txt');
  await expect(page.getByTestId('field-os')).toContainText('Junos');
  await expect(page.getByTestId('field-commands')).toContainText(
    'show security ipsec security-associations detail',
  );
});
