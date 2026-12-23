import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileItem, loadFiles, openApp, samplePath, selectFile } from './helpers';

// The conversion of a firewall to a FortiGate (#69): the FortiGate and its ports, where every
// interface goes, every element with its state and why, the rules not to carry, the
// configuration to download or to save in the client as a proposed version, its verification
// and the reports. The loaded configuration never changes.

const ASA = 'cisco-asa/fw-br4-asa5508-9.16.txt';

const view = (page: Page) => page.getByTestId('migration-view');
const iface = (page: Page, name: string) =>
  page.locator(`[data-testid="migration-interface"][data-name="${name}"]`);

async function openMigration(page: Page) {
  await page.getByTestId('tab-migration').click();
  await expect(view(page)).toBeVisible();
}

test('converts an ASA to a FortiGate 100F, with the ports, the rules and the verification', async ({
  page,
}) => {
  await openApp(page);
  await loadFiles(page, [samplePath(ASA)], 1);
  await openMigration(page);
  await expect(page.getByTestId('migration-no-model')).toBeVisible();
  await expect(page.getByTestId('migration-save-state')).toHaveAttribute('data-state', 'tab');

  await page.getByTestId('migration-model').click();
  await page.getByRole('option', { name: 'FortiGate 100F', exact: true }).click();
  await expect(page.getByTestId('migration-count-translated')).toContainText('Tradotto');

  // The WAN on wan1, the trunk on port1 with its VLANs, management on mgmt.
  await expect(iface(page, 'GigabitEthernet1/1').getByTestId('migration-port')).toHaveValue('wan1');
  await expect(iface(page, 'GigabitEthernet1/2').getByTestId('migration-port')).toHaveValue(
    'port1',
  );
  await expect(iface(page, 'Management1/1').getByTestId('migration-port')).toHaveValue('mgmt');
  // The DMZ on another port: the configuration follows.
  await iface(page, 'GigabitEthernet1/3').getByTestId('migration-port').click();
  await page.getByRole('option', { name: 'port5', exact: true }).click();

  await page.getByTestId('migration-section').getByText('Configurazione').click();
  const config = page.getByTestId('migration-config');
  await expect(config).toContainText('#config-version=FG100F-7.4.0');
  await expect(config).toContainText('edit "port5"');
  await expect(config).toContainText('set extip 192.0.2.51');

  // A rule left out: not in the configuration, and marked as such.
  await page.getByTestId('migration-section').getByText('Elementi').click();
  const table = page.getByTestId('table-migration-items');
  await page.getByTestId('migration-kind-filter').click();
  await page.getByRole('option', { name: 'Regola', exact: true }).click();
  const rule = page
    .locator('[data-testid="row-migration-items"]')
    .filter({ hasText: 'DMZ_IN #19' });
  await rule.getByTestId('migration-skip-item').click();
  await page.getByTestId('migration-status-filter').getByText('Non portato').click();
  await expect(table.locator('[data-testid="row-migration-items"]')).toContainText(['DMZ_IN #19']);

  // The verification: read again with every line understood, the same answers.
  await page.getByTestId('migration-section').getByText('Verifica').click();
  await page.getByTestId('migration-verify').click();
  await expect(page.getByTestId('migration-reread')).toContainText('nessun nome mancante');
  await expect(page.getByTestId('migration-verify-summary')).toContainText(', 0 diversi,');

  // The reports and the configuration as files.
  const html = page.waitForEvent('download');
  await page.getByTestId('migration-report-html').click();
  const page_ = readFileSync(await (await html).path(), 'utf8');
  expect(page_).toContain('Conversione di FW-BR4 verso FW-BR4');
  expect(page_).toContain('Verifica');
  await page.getByTestId('migration-section').getByText('Configurazione').click();
  const conf = page.waitForEvent('download');
  await page.getByTestId('migration-download').click();
  expect((await conf).suggestedFilename()).toBe('FW-BR4.conf');
  // Without a client the configuration cannot be a version.
  await expect(page.getByTestId('migration-propose')).toBeDisabled();

  // The original is untouched.
  await page.getByTestId('tab-config').click();
  await expect(page.getByTestId('config-editor')).toContainText('hostname FW-BR4');
});

test('keeps the choices in the example client, saves a proposed version and tries it across the sites', async ({
  page,
}) => {
  await openApp(page);
  await page.getByTestId('btn-start-import').click();
  await page.getByTestId('client-import-input').setInputFiles(samplePath('cliente-esempio.zip'));
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(54);
  await selectFile(page, 'fw-br4-asa5508-9.16.txt');
  await openMigration(page);
  await expect(page.getByTestId('migration-save-state')).toHaveAttribute('data-state', 'saved');
  await expect(page.getByTestId('migration-model')).toHaveValue('FortiGate 100F');
  await expect(page.getByTestId('migration-hostname')).toHaveValue('FGT-BR4');
  await expect(iface(page, 'GigabitEthernet1/3').getByTestId('migration-port')).toHaveValue('dmz');

  // A change is written in the client.
  const saved = page.waitForResponse(
    (r) => r.request().method() === 'PUT' && r.url().endsWith('/migrations'),
  );
  await page.getByTestId('migration-version').click();
  await page.getByRole('option', { name: '7.6', exact: true }).click();
  expect((await saved).ok()).toBe(true);

  await page.getByTestId('migration-section').getByText('Configurazione').click();
  await expect(page.getByTestId('migration-config')).toContainText('set hostname "FGT-BR4"');
  await page.getByTestId('migration-propose').click();
  // A version of FW-BR4, proposed: the ASA stays the current configuration.
  const proposal = fileItem(page, 'FGT-BR4.conf');
  await expect(proposal).toHaveAttribute('data-saved', 'yes');
  await expect(proposal.getByTestId('version-badge')).toHaveText('proposta');
  await expect(fileItem(page, 'fw-br4-asa5508-9.16.txt').getByTestId('version-badge')).toHaveText(
    'attuale',
  );

  // The lookup across the sites with the proposal in place of the ASA (#72): the map stays on
  // the current version, the lookup follows the flow through the FortiGate.
  await page.getByTestId('nav-map').click();
  await page.getByTestId('path-open').click();
  const choice = page.locator('[data-testid="path-version"][data-device="fw-br4"]');
  await expect(choice).toHaveValue('Versione attuale');
  await choice.click();
  await page.getByRole('option', { name: 'Proposta: FGT-BR4.conf' }).click();
  await page.getByTestId('flow-source').fill('10.24.10.20');
  await page.getByTestId('flow-destination').fill('10.10.10.5');
  await page.getByTestId('flow-port').fill('445');
  await page.getByTestId('flow-run').click();
  const forward = page.getByTestId('path-route').first().getByTestId('path-forward');
  const first = forward.getByTestId('path-hop').first();
  await expect(first).toHaveAttribute('data-device', 'fw-br4');
  await expect(first.getByTestId('path-hop-proposed')).toHaveText('proposta');
  await expect(forward.getByTestId('path-hop-device')).toContainText(['FW-BR4', 'FGT-HQ']);
  // The tunnel still has the placeholder of the key: it cannot come up as it is.
  await expect(
    forward.locator('[data-testid="path-note"][data-code="psk-placeholder"]'),
  ).toContainText('CHANGE-ME');
  await expect(page.getByTestId('path-group').first()).toHaveAttribute('data-certain', 'false');
  // The way is lit on the map of the current versions, the tunnel to the head office included.
  await expect(
    page.locator(
      '[data-testid="map-edge-label"][data-link="ipsec:fgt-hq/office/wan1|fw-br4/default/gigabitethernet1/1"]',
    ),
  ).toHaveClass(/ncv-map-active/);

  // Back to the current version: the ASA, without the badge.
  await choice.click();
  await page.getByRole('option', { name: 'Versione attuale' }).click();
  await expect(page.getByTestId('path-result')).toHaveCount(0);
  await page.getByTestId('flow-run').click();
  await expect(
    page.getByTestId('path-route').first().getByTestId('path-hop').first(),
  ).toHaveAttribute('data-device', 'fw-br4');
  await expect(page.getByTestId('path-hop-proposed')).toHaveCount(0);
});

test('refreshes a FortiGate one VDOM at a time, with central NAT and the FortiManager scripts', async ({
  page,
}) => {
  await openApp(page);
  await loadFiles(page, [samplePath('fortigate/fgt-hq-100f-fortios-7.2-vdom.conf')], 1);
  await openMigration(page);
  await page.getByTestId('migration-context').click();
  await page.getByRole('option', { name: 'OFFICE', exact: true }).click();
  await page.getByTestId('migration-model').click();
  await page.getByRole('option', { name: 'FortiGate 200F', exact: true }).click();
  await expect(page.getByTestId('migration-count-translated')).toContainText('Tradotto');

  // The tunnels are carried, with a placeholder for the key; what is not carried is listed.
  await page.getByTestId('migration-section').getByText('Elementi').click();
  const rows = page.locator('[data-testid="row-migration-items"]');
  await page.getByTestId('migration-kind-filter').click();
  await page.getByRole('option', { name: 'VPN', exact: true }).click();
  await expect(rows.filter({ hasText: 'VPN-DC' }).first()).toContainText('CHANGE-ME');
  await page.getByTestId('migration-kind-filter').click();
  await page.getByRole('option', { name: 'Altro', exact: true }).click();
  await expect(rows.filter({ hasText: 'Le VDOM si convertono una alla volta' })).toContainText(
    'root, DMZ',
  );

  // Central NAT: the source NAT in its own table.
  await page.getByTestId('migration-central-nat').click();
  await page.getByTestId('migration-section').getByText('Configurazione').click();
  const config = page.getByTestId('migration-config');
  await expect(config).toContainText('set central-nat enable');
  await expect(config).toContainText('config firewall central-snat-map');
  await expect(config).toContainText('set psksecret "CHANGE-ME"');

  // The scripts of FortiManager: the policies apart from the device.
  const output = page.getByTestId('migration-output');
  await output.getByText('FortiManager: Policy Package').click();
  await expect(config).toContainText('config firewall policy');
  await expect(config).not.toContainText('config system interface');
  const script = page.waitForEvent('download');
  await page.getByTestId('migration-download').click();
  expect((await script).suggestedFilename()).toMatch(/-fmg-policy-package\.txt$/);
  await output.getByText('FortiManager: Device Database').click();
  await expect(config).toContainText('config vpn ipsec phase1-interface');
  await expect(config).not.toContainText('config firewall policy');

  // The verification follows central NAT and the tunnels.
  await page.getByTestId('migration-section').getByText('Verifica').click();
  await page.getByTestId('migration-verify').click();
  await expect(page.getByTestId('migration-reread')).toContainText('nessun nome mancante');
  await expect(page.getByTestId('migration-verify-summary')).toContainText(', 0 diversi,');
});
