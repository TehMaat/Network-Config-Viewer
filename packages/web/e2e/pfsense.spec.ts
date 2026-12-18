import { expect, test, type Page } from '@playwright/test';
import { loadFiles, openApp, sampleBytes, samplePath, selectFile } from './helpers';

// pfSense and OPNsense (#60): the config.xml with the rules of each interface, the floating
// ones and those of the groups, the NAT of the three kinds and IPsec; the shell of FreeBSD.

const PFSENSE = 'pfsense/fw-br8-pfsense-2.7-config.xml';
const PFSENSE_NAME = 'fw-br8-pfsense-2.7-config.xml';
const OPNSENSE = 'opnsense/fw-br9-opnsense-25.1-config.xml';
const OPNSENSE_NAME = 'fw-br9-opnsense-25.1-config.xml';

async function lookUp(page: Page, flow: { source: string; destination: string; port: string }) {
  if (await page.getByTestId('flow-open').isVisible()) await page.getByTestId('flow-open').click();
  await page.getByTestId('flow-source').fill(flow.source);
  await page.getByTestId('flow-destination').fill(flow.destination);
  await page.getByTestId('flow-port').fill(flow.port);
  await page.getByTestId('flow-run').click();
}

test('reads the config.xml of pfSense: interfaces, rules of each interface and NAT', async ({
  page,
}) => {
  await openApp(page);
  await loadFiles(page, [samplePath(PFSENSE)], 1);
  await selectFile(page, PFSENSE_NAME);
  await expect(page.getByTestId('field-os')).toContainText('pfSense');
  await expect(page.getByTestId('count-policies')).toHaveAttribute('data-value', '16');
  await expect(page.getByTestId('count-natRules')).toHaveAttribute('data-value', '7');

  await page.getByTestId('tab-interfaces').click();
  await expect(page.locator('[data-testid="row-interfaces"][data-id="igb1.20"]')).toContainText(
    'OSPITI',
  );
  await expect(page.getByTestId('table-interfaces')).not.toContainText('Security level');

  await page.getByTestId('tab-policies').click();
  const floating = page.locator('[data-testid="row-policies"][data-id="3"]');
  await expect(floating).toContainText('Floating');
  await expect(floating).toContainText('Niente posta diretta da ospiti e DMZ');

  // The port forward changes the port: the rule is on the new one.
  await lookUp(page, { source: '198.51.100.200', destination: '192.0.2.115', port: '443' });
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'accept');
  await expect(page.getByTestId('flow-nat-destination')).toHaveAttribute(
    'data-value',
    '10.28.30.10',
  );
  await expect(page.getByTestId('flow-nat-destination')).toContainText('8443');
  await expect(page.getByTestId('flow-result')).toContainText('NAT Web pubblico della filiale');
});

test('reads OPNsense with its shows: the swanctl tunnel is up', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath(OPNSENSE), samplePath('show/fw-br9_sessione.txt')], 2);
  await selectFile(page, OPNSENSE_NAME);
  await expect(page.getByTestId('field-os')).toContainText('OPNsense');

  await page.getByTestId('tab-vpn').click();
  await expect(page.getByTestId('tunnel-live')).toHaveText(['1 su, 0 giù']);

  await page.getByTestId('tab-policies').click();
  // The floating rule without quick comes after the rules of the interfaces.
  await lookUp(page, { source: '10.29.20.30', destination: '198.51.100.53', port: '53' });
  await expect(page.getByTestId('flow-verdict')).toHaveAttribute('data-verdict', 'deny');
});

test('reads the shell of pfSense and recognises an encrypted backup', async ({ page }) => {
  await openApp(page);
  await loadFiles(
    page,
    [
      {
        name: 'fw-br8_sessione.txt',
        mimeType: 'text/plain',
        buffer: sampleBytes('show/fw-br8_sessione.txt'),
      },
      {
        name: 'config-fw-test.xml',
        mimeType: 'text/xml',
        buffer: Buffer.from(
          '---- BEGIN config.xml ----\nVTJGc2RHVmtYMStFU0VNUElPIFNJTlRFVElDTw==\n---- END config.xml ----\n',
        ),
      },
    ],
    2,
  );
  await selectFile(page, 'fw-br8_sessione.txt');
  await expect(page.getByTestId('field-os')).toContainText('pfSense');
  await expect(page.getByTestId('field-commands')).toContainText('swanctl --list-sas');

  await selectFile(page, 'config-fw-test.xml');
  await expect(page.getByTestId('encrypted-alert')).toContainText('backup di pfSense');
});
