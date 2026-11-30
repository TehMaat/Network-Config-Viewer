import { expect, test, type Page } from '@playwright/test';
import { loadFiles, openApp, samplePath, selectFile } from './helpers';

// Policy lookup of a flow (#20, part 1): the policies of a FortiGate and the ACLs of a switch.

const HQ = 'fortigate/fgt-hq-100f-fortios-7.2-vdom.conf';
const HQ_SESSION = 'show/fgt-hq_sessione.txt';
const CORE = 'cisco-ios/sw-hq-core-c9300-iosxe-17.12-stack.txt';

async function lookUp(
  page: Page,
  flow: { source: string; destination: string; protocol?: string; port?: string },
) {
  if (await page.getByTestId('flow-open').isVisible()) await page.getByTestId('flow-open').click();
  await page.getByTestId('flow-source').fill(flow.source);
  await page.getByTestId('flow-destination').fill(flow.destination);
  if (flow.protocol) {
    await page.getByTestId('flow-protocol').click();
    await page.getByRole('option', { name: flow.protocol, exact: true }).click();
  }
  if (flow.port !== undefined) await page.getByTestId('flow-port').fill(flow.port);
  await page.getByTestId('flow-run').click();
}

const policyRow = (page: Page, id: number) =>
  page.locator(`[data-testid="row-policies"][data-id="${id}"]`);

test('finds the policy of a flow through its VIP, with the reasons of the ones before', async ({
  page,
}) => {
  await openApp(page);
  await loadFiles(page, [samplePath(HQ)], 1);
  await page.getByTestId('tab-policies').click();
  await expect(page.getByTestId('vdom-select')).toHaveValue('OFFICE');

  // The mail arriving from the Internet, to the public address of the VIP.
  await lookUp(page, { source: '198.51.100.200', destination: '203.0.113.3', port: '25' });
  const result = page.getByTestId('flow-result');
  await expect(result).toHaveAttribute('data-decision', 'policy');
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'accept');
  await expect(page.getByTestId('flow-vip')).toHaveAttribute('data-value', 'VIP-MAIL-SMTP');
  await expect(page.getByTestId('flow-ingress-value')).toHaveAttribute('data-value', 'wan1');
  await expect(page.getByTestId('flow-egress-value')).toHaveAttribute('data-value', 'VL100-SRV');
  await expect(page.getByTestId('flow-step')).toHaveCount(6);
  await expect(page.locator('[data-testid="flow-step"][data-id="1"]')).toContainText(
    'entra da wan1',
  );
  // The table marks the policy that decides and dims the ones after it.
  await expect(policyRow(page, 6)).toHaveAttribute('data-state', 'match');
  await expect(policyRow(page, 6).locator('[data-result="decides"]')).toBeVisible();
  await expect(policyRow(page, 7)).toHaveAttribute('data-state', 'dim');

  // A wrong address is refused before any lookup.
  await page.getByTestId('flow-source').fill('10.10.10');
  await page.getByTestId('flow-run').click();
  await expect(page.getByTestId('flow-form')).toContainText('Non è un indirizzo IPv4');

  await page.getByTestId('flow-close').click();
  await expect(page.getByTestId('flow-result')).toHaveCount(0);
  await expect(policyRow(page, 7)).not.toHaveAttribute('data-state', 'dim');
});

test('sends the guests out of the interface of the policy route, where no policy allows them', async ({
  page,
}) => {
  await openApp(page);
  await loadFiles(page, [samplePath(HQ)], 1);
  await page.getByTestId('tab-policies').click();
  await lookUp(page, { source: '10.10.50.20', destination: '93.184.216.34', port: '443' });
  await expect(page.getByTestId('flow-result')).toHaveAttribute('data-decision', 'implicit-deny');
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'deny');
  await expect(page.getByTestId('flow-egress-value')).toHaveAttribute('data-value', 'wan2');
  await expect(page.getByTestId('flow-egress-value-how')).toHaveAttribute(
    'data-how',
    'policy-route',
  );
  await expect(page.locator('[data-testid="flow-step"][data-id="2"]')).toContainText(
    'esce da wan2, non da wan1',
  );
});

test('uses the routing table of the shows, and says when only the config is known', async ({
  page,
}) => {
  await openApp(page);
  await loadFiles(page, [samplePath(HQ)], 1);
  await page.getByTestId('tab-policies').click();
  const flow = { source: '10.10.10.5', destination: '10.21.10.9', port: '445' };
  await lookUp(page, flow);
  // Without shows the route to the branch is the default one: the answer is to be checked.
  await expect(page.getByTestId('flow-egress-value')).toHaveAttribute('data-value', 'wan1');
  await expect(page.getByTestId('flow-uncertain')).toBeVisible();
  await expect(page.locator('[data-note="dynamic-routing"]')).toBeVisible();

  await loadFiles(page, [samplePath(HQ_SESSION)], 2);
  await selectFile(page, 'fgt-hq-100f-fortios-7.2-vdom.conf');
  await page.getByTestId('tab-policies').click();
  await lookUp(page, flow);
  await expect(page.getByTestId('flow-egress-value')).toHaveAttribute(
    'data-value',
    'ADVPN-WAN1, ADVPN-WAN2',
  );
  await expect(page.getByTestId('flow-decision')).toContainText('Sede-verso-Filiali');
  await expect(page.getByTestId('flow-uncertain')).toHaveCount(0);
});

test('follows a flow through the ACLs of a switch and on a single ACL', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath(CORE)], 1);
  await page.getByTestId('tab-acls').click();

  // A guest towards an internal network: the ACL of the guest VLAN blocks it.
  await lookUp(page, { source: '10.10.70.20', destination: '10.10.10.5', port: '443' });
  await expect(page.getByTestId('flow-result')).toHaveAttribute('data-decision', 'acl');
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'deny');
  await expect(page.getByTestId('flow-ingress-value')).toHaveAttribute('data-value', 'Vlan70');
  await expect(page.getByTestId('flow-egress-value-how')).toHaveAttribute('data-how', 'pbr');
  await expect(page.getByTestId('flow-egress-value-how')).toContainText('PBR-OSPITI');
  await page.getByTestId('flow-point').first().getByRole('button').click();
  await expect(page.getByTestId('acl-detail')).toHaveAttribute('data-acl', 'ACL-OSPITI-IN');
  await expect(page.getByTestId('acl-flow')).toHaveAttribute('data-decision', 'entry');
  const entries = page.locator('[data-testid="row-acl-entries"]');
  await expect(entries.nth(1)).toHaveAttribute('data-state', 'match');
  await expect(entries.nth(0)).toContainText('protocollo diverso');
  await expect(entries.nth(3)).toHaveAttribute('data-state', 'dim');

  // The same flow on the ACL of the VTYs: only the management network gets in.
  await page.locator('[data-testid="row-acls"][data-id="MGMT-ACCESS"]').click();
  await expect(page.getByTestId('acl-flow')).toHaveAttribute('data-decision', 'entry');
  await expect(page.getByTestId('acl-flow-verdict')).toHaveAttribute('data-verdict', 'deny');
});
