import { expect, test, type Page } from '@playwright/test';
import { gzipSync } from 'fflate';
import { makeTar } from '../../core/test/helpers';
import { loadFiles, openApp, sampleBytes, samplePath, selectFile } from './helpers';

// Check Point (#49): the Gaia configuration of the gateway, its policy in the JSON files of
// ShowPolicyPackage put together, layers and inline layer, NAT, and the exact place in the JSON.

const GAIA = 'checkpoint/fw-br5-gaia-r81.20.txt';
const PACKAGE = 'checkpoint/show_package-2026-11-30_09-15-02';
const POLICY = [
  'Network-SMC_User.json',
  'Ospiti-SMC_User.json',
  'Standard_NAT-SMC_User.json',
  'Standard_gateway_objects.json',
  'Standard_objects.json',
].map((name) => `${PACKAGE}/${name}`);

async function lookUp(page: Page, flow: { source: string; destination: string; port: string }) {
  if (await page.getByTestId('flow-open').isVisible()) await page.getByTestId('flow-open').click();
  await page.getByTestId('flow-source').fill(flow.source);
  await page.getByTestId('flow-destination').fill(flow.destination);
  await page.getByTestId('flow-port').fill(flow.port);
  await page.getByTestId('flow-run').click();
}

async function openGateway(page: Page) {
  await openApp(page);
  await loadFiles(page, [GAIA, ...POLICY].map(samplePath), 6);
  await selectFile(page, 'fw-br5-gaia-r81.20.txt');
  await expect(page.getByTestId('summary-policy-file')).toHaveCount(5);
}

test('joins the policy files to the gateway and shows layers, sections and NAT', async ({
  page,
}) => {
  await openGateway(page);
  await expect(page.getByTestId('tab-nat')).toBeVisible();
  await expect(page.getByTestId('count-natRules')).toHaveAttribute('data-value', '4');

  await page.getByTestId('tab-policies').click();
  // The rule that opens the inline layer, and the first rule of that layer.
  const guests = page.locator('[data-testid="row-policies"][data-id="6"]');
  await expect(guests).toContainText('apre il layer Ospiti');
  await expect(guests).toContainText('Internet e server');
  const inner = page.locator('[data-testid="row-policies"][data-id="7"]');
  await expect(inner).toContainText('6.1');
  await inner.click();
  await expect(page.getByTestId('policy-detail')).toContainText('Ospiti 6.1 · Ospiti-niente-LAN');

  // The source of the rule is in a JSON file on one line: it opens there, at the rule.
  await page.getByTestId('policy-source').click();
  await expect(page.getByTestId('file-title')).toHaveText('Ospiti-SMC_User.json');
  await expect(page.getByTestId('policy-device')).toHaveAttribute(
    'data-device',
    'fw-br5-gaia-r81.20.txt',
  );
  const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '');
  expect(selected).toMatch(/^\{"uid":".*"name":"Ospiti-niente-LAN".*\}$/);
});

test('follows the layers, the inline layer and the NAT in the flow lookup', async ({ page }) => {
  await openGateway(page);
  await page.getByTestId('tab-policies').click();

  // The guests to the Internet on SSH: the inline layer has no rule, its cleanup drops it.
  await lookUp(page, { source: '10.25.20.30', destination: '198.51.100.80', port: '22' });
  await expect(page.getByTestId('flow-result')).toHaveAttribute('data-decision', 'layer-cleanup');
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'deny');
  await expect(page.getByTestId('flow-result')).toContainText('Ospiti');

  // The web server published with the static NAT of its object.
  await lookUp(page, { source: '198.51.100.20', destination: '192.0.2.68', port: '443' });
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'accept');
  await expect(page.getByTestId('flow-nat-destination')).toHaveAttribute(
    'data-value',
    '10.25.30.10',
  );
});

test('a policy file without its gateway says what is missing', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath(POLICY[0]!)], 1);
  await expect(page.getByTestId('policy-panel')).toBeVisible();
  await expect(page.getByTestId('policy-device')).toHaveAttribute('data-device', '');
});

test('reads the policy from the tar.gz of ShowPolicyPackage', async ({ page }) => {
  const tar = makeTar(
    POLICY.map((rel) => ({ name: rel.replace('checkpoint/', ''), data: sampleBytes(rel) })),
  );
  await openApp(page);
  await loadFiles(
    page,
    [
      { name: 'fw-br5-gaia-r81.20.txt', mimeType: 'text/plain', buffer: sampleBytes(GAIA) },
      {
        name: 'show_package.tar.gz',
        mimeType: 'application/gzip',
        buffer: Buffer.from(gzipSync(tar)),
      },
    ],
    6,
  );
  await selectFile(page, 'fw-br5-gaia-r81.20.txt');
  await expect(page.getByTestId('summary-policy-file')).toHaveCount(5);
  await expect(page.getByTestId('count-policies')).toHaveAttribute('data-value', '12');
});
