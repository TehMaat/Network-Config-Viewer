import { expect, test, type Page } from '@playwright/test';
import { clientFiles, loadFiles, openApp, samplePath, selectFile } from './helpers';

// Ubiquiti EdgeRouter (#63): the configuration as "show configuration commands", with rulesets
// per interface (in and local), rules for the answers, a port forward and a VPN bound to vti0;
// an older version as config.boot; the shows of EdgeOS; a flow whose answers are dropped.

const CONFIG = 'ubiquiti/er-br10-er4-edgeos-2.0.txt';
const NAME = 'er-br10-er4-edgeos-2.0.txt';

async function lookUp(page: Page, flow: { source: string; destination: string; port: string }) {
  if (await page.getByTestId('flow-open').isVisible()) await page.getByTestId('flow-open').click();
  await page.getByTestId('flow-source').fill(flow.source);
  await page.getByTestId('flow-destination').fill(flow.destination);
  await page.getByTestId('flow-port').fill(flow.port);
  await page.getByTestId('flow-run').click();
}

async function openRouter(page: Page) {
  await openApp(page);
  await loadFiles(page, [samplePath(CONFIG)], 1);
  await selectFile(page, NAME);
}

test('reads the commands: rulesets of the interfaces, port forward and NAT', async ({ page }) => {
  await openRouter(page);
  await expect(page.getByTestId('field-os')).toContainText('EdgeOS');
  await expect(page.getByTestId('count-policies')).toHaveAttribute('data-value', '28');
  await expect(page.getByTestId('count-natRules')).toHaveAttribute('data-value', '3');

  await page.getByTestId('tab-policies').click();
  const rule = page.locator('[data-testid="row-policies"][data-id="21"]');
  await expect(rule).toContainText('WAN_IN');
  await rule.click();
  await page.getByTestId('policy-source').click();
  await expect(page.getByTestId('file-title')).toHaveText(NAME);
});

test('the flow lookup follows the port forward, the rules of the answers and the local ones', async ({
  page,
}) => {
  await openRouter(page);
  await page.getByTestId('tab-policies').click();

  await lookUp(page, { source: '198.51.100.200', destination: '192.0.2.146', port: '8443' });
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'accept');
  await expect(page.getByTestId('flow-nat-destination')).toHaveAttribute(
    'data-value',
    '10.31.30.10',
  );
  await expect(page.getByTestId('flow-result')).toContainText('port-forward 1');

  // The guests towards the offices: the rule towards the private networks drops it.
  await lookUp(page, { source: '10.31.20.30', destination: '10.31.10.20', port: '445' });
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'deny');
  await expect(page.getByTestId('flow-result')).toContainText('GUEST_IN 20');

  // The guests towards the router in SSH: the default-action of the local rules.
  await lookUp(page, { source: '10.31.20.30', destination: '10.31.20.1', port: '22' });
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'deny');
  await expect(page.getByTestId('flow-result')).toContainText('GUEST_LOCAL default-action');
});

test('reads config.boot and the shows of EdgeOS', async ({ page }) => {
  await openApp(page);
  await loadFiles(
    page,
    [
      samplePath('versioni/er-br10-er4-edgeos-2.0_2025-09-15.boot'),
      samplePath('show/er-br10_sessione.txt'),
    ],
    2,
  );
  await selectFile(page, 'er-br10-er4-edgeos-2.0_2025-09-15.boot');
  await expect(page.getByTestId('field-os')).toContainText('EdgeOS');
  await expect(page.getByTestId('field-version')).toContainText('2.0.9-hotfix.6');
  await expect(page.getByTestId('count-policies')).toHaveAttribute('data-value', '26');

  await selectFile(page, 'er-br10_sessione.txt');
  await expect(page.getByTestId('field-os')).toContainText('EdgeOS');
  await expect(page.getByTestId('field-commands')).toContainText('show vpn ipsec sa');
});

test('across the sites: the offices reach the DMZ, but its rules drop the answers', async ({
  page,
}) => {
  const files = clientFiles().map(samplePath);
  await openApp(page);
  await loadFiles(page, files, files.length);
  await page.getByTestId('nav-map').click();
  await page.getByTestId('path-open').click();
  await page.getByTestId('flow-source').fill('10.31.10.20');
  await page.getByTestId('flow-destination').fill('10.31.30.10');
  await page.getByTestId('flow-port').fill('443');
  await page.getByTestId('flow-run').click();

  const group = page.getByTestId('path-group');
  await expect(group).toHaveAttribute('data-outcome', 'one-way');
  const back = page.getByTestId('path-back');
  // The way there may start on the router or on the switch in front of it: both have a way back.
  const blocked = back.locator('[data-testid="path-note"][data-code="reply-blocked"]');
  await expect(blocked.first()).toContainText('DMZ_IN');
});
