import { expect, test, type Page } from '@playwright/test';
import { makeTar } from '../../core/test/helpers';
import { loadFiles, openApp, sampleBytes, samplePath, selectFile } from './helpers';

// Sophos Firewall (#54): the Entities.xml of the export, with zones, rules in their groups,
// NAT linked to the rules, the VPN zone, and the exact place of a rule in the XML.

const XML = 'sophos/fw-br6-sfos-20.0-Entities.xml';

async function lookUp(page: Page, flow: { source: string; destination: string; port: string }) {
  if (await page.getByTestId('flow-open').isVisible()) await page.getByTestId('flow-open').click();
  await page.getByTestId('flow-source').fill(flow.source);
  await page.getByTestId('flow-destination').fill(flow.destination);
  await page.getByTestId('flow-port').fill(flow.port);
  await page.getByTestId('flow-run').click();
}

async function openFirewall(page: Page) {
  await openApp(page);
  await loadFiles(page, [samplePath(XML)], 1);
  await selectFile(page, 'fw-br6-sfos-20.0-Entities.xml');
}

test('reads the Entities.xml: rules in their groups, NAT with names and linked rules', async ({
  page,
}) => {
  await openFirewall(page);
  await expect(page.getByTestId('count-policies')).toHaveAttribute('data-value', '11');
  await expect(page.getByTestId('count-natRules')).toHaveAttribute('data-value', '4');

  await page.getByTestId('tab-policies').click();
  const ssh = page.locator('[data-testid="row-policies"][data-id="10"]');
  await expect(ssh).toContainText('Amministratori-SSH');
  await expect(ssh).toContainText('Server DMZ');
  await ssh.click();
  // The source of the rule: its element in the XML, selected.
  await page.getByTestId('policy-source').click();
  await expect(page.getByTestId('file-title')).toHaveText('fw-br6-sfos-20.0-Entities.xml');
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString() ?? ''))
    .toMatch(/^<FirewallRule[^]*Amministratori-SSH[^]*<\/FirewallRule>$/);

  await page.getByTestId('tab-nat').click();
  const guests = page.locator('[data-testid="row-nat"][data-id="1"]');
  await expect(guests).toContainText('NAT-Ospiti');
  await guests.click();
  await expect(page.getByTestId('nat-linked')).toContainText('Ospiti-verso-Internet');
});

test('the flow lookup applies the DNAT first and the rule matches the original address', async ({
  page,
}) => {
  await openFirewall(page);
  await page.getByTestId('tab-policies').click();

  await lookUp(page, { source: '198.51.100.200', destination: '192.0.2.83', port: '443' });
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'accept');
  await expect(page.getByTestId('flow-nat-destination')).toHaveAttribute(
    'data-value',
    '10.26.30.10',
  );
  await expect(page.getByTestId('flow-result')).toContainText('Internet-verso-web');

  // Nothing accepts SSH from the Internet to the DMZ: dropped.
  await lookUp(page, { source: '198.51.100.200', destination: '10.26.30.10', port: '22' });
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'deny');
});

test('reads the Entities.xml in the tar of the export', async ({ page }) => {
  await openApp(page);
  const tar = makeTar([{ name: 'Entities.xml', data: sampleBytes(XML) }]);
  await loadFiles(
    page,
    [{ name: 'API-ESEMPIO.tar', mimeType: 'application/x-tar', buffer: Buffer.from(tar) }],
    1,
  );
  await selectFile(page, 'Entities.xml');
  await expect(page.getByTestId('count-policies')).toHaveAttribute('data-value', '11');
});
