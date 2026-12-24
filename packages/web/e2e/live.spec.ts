import { expect, test } from '@playwright/test';
import { loadFiles, openApp, samplePath } from './helpers';
import { fakeDevice } from '../../server/test/fake-device';
import { BRANDS } from '../../server/test/brands';
import { fakeApi } from '../../server/test/fake-api';
import { admin, fortigate, fortimanager, TOKEN } from '../../server/test/fake-fortinet';
import { reader, unifiConsole } from '../../server/test/fake-unifi';
import { application, OMADA_ID, omadaController } from '../../server/test/fake-omada';
import { addDevice, address, row, switchBr1 } from './live';

// The devices read over SSH (#108), from a switch that answers on this machine.

test('reads a switch, and what it says is its current state', async ({ page }) => {
  const device = await switchBr1();
  const name = `Lettura ${Date.now()}`;
  await openApp(page);
  await page.getByTestId('btn-start-new').click();
  await page.getByTestId('input-client-name').fill(name);
  await page.getByTestId('btn-client-confirm').click();
  await expect(page.getByTestId('btn-start-devices')).toBeVisible();
  await loadFiles(page, [samplePath('cisco-ios/sw-br1-acc-c2960x-ios-15.2-stack.txt')], 1);
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(1);

  // The one already loaded is proposed, with its address; here it answers at another one.
  await page.getByTestId('client-menu').click();
  await page.getByTestId('btn-client-devices').click();
  await page.getByTestId('btn-live-suggest').click();
  const sw = row(page, 'SW-BR1-ACC');
  await expect(sw).toContainText('10.21.99.2');
  await sw.getByTestId('btn-live-edit').click();
  await page.getByTestId('input-device-host').fill(device.address);
  await page.getByTestId('input-device-port').fill(String(device.port));
  await page.getByTestId('btn-device-save').click();

  // Without a password nothing starts; then the key of the host is confirmed first.
  await sw.getByTestId('btn-live-read').click();
  await expect(page.getByTestId('live-missing')).toBeVisible();
  await page.getByTestId('input-live-user').fill(device.user);
  await page.getByTestId('input-live-password').fill(device.password);
  await expect(page.getByTestId('check-live-save')).toHaveCount(0);
  await sw.getByTestId('btn-live-read').click();
  await expect(sw.getByTestId('live-error')).toHaveAttribute('data-error', 'host-key-new');
  await expect(sw).toContainText(device.fingerprint);
  expect(device.passwords).toEqual([]);
  await sw.getByTestId('btn-live-confirm').click();
  await expect(sw).toHaveAttribute('data-progress', 'done');
  await expect(sw.getByTestId('live-refused')).toBeVisible();
  expect(device.passwords).toEqual([device.password]);

  // Read again, with a device less on the first port: one more version of the switch, and the
  // state is only the one of the last reading.
  const macs = device.outputs['show mac address-table']!;
  expect(macs).toContain('0000.5e00.5341');
  device.outputs['show mac address-table'] = macs.replace(/^.*0000\.5e00\.5341.*\n/m, '');
  await sw.getByTestId('btn-live-read').click();
  await expect.poll(() => device.passwords.length).toBe(2);
  await expect(sw).toHaveAttribute('data-progress', 'done');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('read-devices')).toHaveCount(0);

  // The reading is the current configuration, with its state: kept in the client.
  await page.reload();
  const current = page.locator('[data-testid="file-item"][data-file-name^="SW-BR1-ACC_"]');
  await expect(current.first()).toBeVisible();
  await current.first().click();
  await expect(page.getByTestId('file-title')).toHaveText(
    /^SW-BR1-ACC_\d{4}-\d\d-\d\d_\d{4}\.txt$/,
  );
  await page.getByTestId('tab-ports').click();
  await page.locator('[data-testid="port"][data-name="GigabitEthernet1/0/1"]').click();
  await expect(page.getByTestId('port-macs')).toContainText('00:00:5e:00:53:40');
  await expect(page.getByTestId('port-macs')).not.toContainText('00:00:5e:00:53:41');
  await page.getByTestId('client-menu').click();
  await page.getByTestId('btn-client-devices').click();
  await expect(row(page, 'SW-BR1-ACC')).toHaveAttribute('data-progress', 'none');
  await device.close();
});

test('a refused password is not tried on the other devices', async ({ page }) => {
  const [first, second] = await Promise.all([switchBr1(), switchBr1()]);
  await openApp(page);
  await page.getByTestId('btn-start-new').click();
  await page.getByTestId('input-client-name').fill(`Rifiuto ${Date.now()}`);
  await page.getByTestId('btn-client-confirm').click();
  await addDevice(page, 'SW 1', first);
  await page.keyboard.press('Escape');
  await addDevice(page, 'SW 2', second);
  await page.getByTestId('input-live-user').fill(first.user);
  await page.getByTestId('input-live-password').fill('sbagliata');
  await page.getByTestId('btn-live-read-all').click();
  await page.getByTestId('btn-live-confirm-all').click();
  const error = (name: string) => row(page, name).getByTestId('live-error');
  await expect(error('SW 1')).toHaveAttribute('data-error', 'login-refused');
  await expect(error('SW 2')).toHaveAttribute('data-error', 'not-tried');
  expect(first.passwords).toEqual(['sbagliata']);
  expect(second.passwords).toEqual([]);
  await Promise.all([first.close(), second.close()]);
});

test('a reading can be stopped', async ({ page }) => {
  const device = await switchBr1({ hangAt: 'show version' });
  await openApp(page);
  await page.getByTestId('btn-start-new').click();
  await page.getByTestId('input-client-name').fill(`Fermata ${Date.now()}`);
  await page.getByTestId('btn-client-confirm').click();
  await addDevice(page, 'SW 1', device);
  await page.getByTestId('input-live-user').fill(device.user);
  await page.getByTestId('input-live-password').fill(device.password);
  await page.getByTestId('btn-live-read').click();
  await page.getByTestId('btn-live-confirm').click();
  await expect(row(page, 'SW 1')).toContainText('show version');
  await page.getByTestId('btn-live-stop').click();
  await expect(row(page, 'SW 1').getByTestId('live-error')).toHaveAttribute(
    'data-error',
    'stopped',
  );
  await device.close();
});

test('reads a FortiGate with more VDOMs, and the state of each one', async ({ page }) => {
  const { options } = BRANDS.find((b) => b.name === 'FGT-HQ')!;
  const device = await fakeDevice({ ...options, host: '0.0.0.0' });
  await openApp(page);
  await page.getByTestId('btn-start-new').click();
  await page.getByTestId('input-client-name').fill(`VDOM ${Date.now()}`);
  await page.getByTestId('btn-client-confirm').click();
  await addDevice(page, 'Firewall', { address: address(), port: device.port }, [
    'forti',
    'FortiGate',
  ]);
  const fw = row(page, 'Firewall');
  await page.getByTestId('input-live-user').fill(device.user);
  await page.getByTestId('input-live-password').fill(device.password);
  await fw.getByTestId('btn-live-read').click();
  await fw.getByTestId('btn-live-confirm').click();
  await expect(fw).toHaveAttribute('data-progress', 'done');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('read-devices')).toHaveCount(0);
  await page.locator('[data-testid="file-item"][data-file-name^="FGT-HQ_"]').click();
  await page.getByTestId('tab-policies').click();
  await expect(page.getByTestId('vdom-select')).toBeVisible();
  await device.close();
});

test('reads a FortiGate with the token of its API', async ({ page }) => {
  const device = await fakeApi(fortigate(), { host: '0.0.0.0' });
  await openApp(page);
  await page.getByTestId('btn-start-new').click();
  await page.getByTestId('input-client-name').fill(`API ${Date.now()}`);
  await page.getByTestId('btn-client-confirm').click();
  await page.getByTestId('client-menu').click();
  await page.getByTestId('btn-client-devices').click();
  await page.getByTestId('btn-live-add').click();
  await expect(page.getByTestId('input-device-token')).toHaveCount(0);
  await expect(page.getByTestId('input-device-port')).toHaveValue('22');
  await page.getByTestId('select-device-kind').fill('forti');
  await page.getByRole('option', { name: 'FortiGate (API)' }).click();
  // The port follows the system.
  await expect(page.getByTestId('input-device-port')).toHaveValue('443');
  await page.getByTestId('input-device-name').fill('FGT-BR2');
  await page.getByTestId('input-device-host').fill(address());
  await page.getByTestId('input-device-port').fill(String(device.port));
  await page.getByTestId('btn-device-save').click();
  const fw = row(page, 'FGT-BR2');
  // User and password are of no use here.
  await expect(page.getByTestId('input-live-user')).toHaveCount(0);
  await fw.getByTestId('btn-live-read').click();
  await expect(page.getByTestId('live-missing')).toContainText('FGT-BR2');
  await fw.getByTestId('btn-live-edit').click();
  await page.getByTestId('input-device-token').fill(TOKEN);
  await page.getByTestId('btn-device-save').click();
  await fw.getByTestId('btn-live-read').click();
  await expect(fw.getByTestId('live-error')).toHaveAttribute('data-error', 'host-key-new');
  await expect(fw).toContainText(device.fingerprint);
  expect(device.asked).toEqual([]);
  await fw.getByTestId('btn-live-confirm').click();
  await expect(fw).toHaveAttribute('data-progress', 'done');
  await expect(fw.getByTestId('live-refused')).toHaveCount(0);
  await page.keyboard.press('Escape');
  // The configuration and its state, in one file.
  await page.locator('[data-testid="file-item"][data-file-name^="FGT-BR2_"]').click();
  await page.getByTestId('tab-vpn').click();
  await expect(page.getByTestId('view-vpn')).toContainText('HUB-WAN1');
  await device.close();
});

test('reads a FortiManager, and the configurations it has', async ({ page }) => {
  const device = await fakeApi(fortimanager(), { host: '0.0.0.0' });
  await openApp(page);
  await page.getByTestId('btn-start-new').click();
  await page.getByTestId('input-client-name').fill(`FMG ${Date.now()}`);
  await page.getByTestId('btn-client-confirm').click();
  await addDevice(page, 'Manager', { address: address(), port: device.port }, [
    'fortiman',
    'FortiManager (API)',
  ]);
  const fmg = row(page, 'Manager');
  await page.getByTestId('input-live-user').fill(admin.user);
  await page.getByTestId('input-live-password').fill(admin.password);
  await fmg.getByTestId('btn-live-read').click();
  await fmg.getByTestId('btn-live-confirm').click();
  await expect(fmg).toHaveAttribute('data-progress', 'done');
  await expect(fmg.getByTestId('live-refused')).toContainText('FGT-HQ');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-testid="file-item"][data-file-name^="FGT-BR1_"]')).toBeVisible();
  await expect(page.locator('[data-testid="file-item"][data-file-name^="FGT-BR2_"]')).toBeVisible();
  await page.locator('[data-testid="file-item"][data-file-name^="FMG-HQ_"]').click();
  await page.getByTestId('tab-manager').click();
  await expect(page.getByTestId('manager-packages')).toHaveAttribute('data-count', '2');
  await device.close();
});

test('reads a UniFi controller, with the state of its switches', async ({ page }) => {
  const device = await fakeApi(unifiConsole(), { host: '0.0.0.0' });
  await openApp(page);
  await page.getByTestId('btn-start-new').click();
  await page.getByTestId('input-client-name').fill(`UniFi ${Date.now()}`);
  await page.getByTestId('btn-client-confirm').click();
  await page.getByTestId('client-menu').click();
  await page.getByTestId('btn-client-devices').click();
  await page.getByTestId('btn-live-add').click();
  const kind = page.getByTestId('select-device-kind');
  // The cloud is always in the same place, and needs its key.
  await kind.fill('UniFi (');
  await page.getByRole('option', { name: 'UniFi (dal cloud)' }).click();
  await expect(page.getByTestId('input-device-host')).toHaveCount(0);
  await expect(page.getByTestId('input-device-console')).toBeVisible();
  await kind.fill('UniFi (');
  await page.getByRole('option', { name: 'UniFi (API del controller)' }).click();
  await expect(page.getByTestId('input-device-console')).toHaveCount(0);
  await page.getByTestId('input-device-name').fill('Controller');
  await page.getByTestId('input-device-host').fill(address());
  await page.getByTestId('input-device-port').fill(String(device.port));
  await page.getByTestId('input-device-site').fill('Altra sede');
  await page.getByTestId('btn-device-save').click();
  const controller = row(page, 'Controller');
  await page.getByTestId('input-live-user').fill(reader.user);
  await page.getByTestId('input-live-password').fill(reader.password);
  await controller.getByTestId('btn-live-read').click();
  await controller.getByTestId('btn-live-confirm').click();
  // The site is not there: it says which ones are.
  await expect(controller.getByTestId('live-error')).toHaveAttribute(
    'data-error',
    'site-not-found',
  );
  await expect(controller.getByTestId('live-choices')).toContainText('Filiale 11');
  await controller.getByTestId('btn-live-edit').click();
  await page.getByTestId('input-device-site').fill('Filiale 11');
  await page.getByTestId('btn-device-save').click();
  await controller.getByTestId('btn-live-read').click();
  await expect(controller).toHaveAttribute('data-progress', 'done');
  await page.keyboard.press('Escape');

  // One file, with the gateway, its switches and access points, and how they are now.
  await page.locator('[data-testid="file-item"][data-file-name^="UCG-BR11_"]').click();
  await page.getByTestId('tab-wifi').click();
  await expect(page.getByTestId('ap-status')).toHaveText(['acceso', 'acceso']);
  await page.getByTestId('tab-fortiswitch').click();
  await expect(page.getByTestId('managed-status')).toHaveText(['collegato', 'collegato']);
  await page.getByRole('cell', { name: 'USW-BR11-CORE' }).first().click();
  await expect(page.getByText('collegato', { exact: true })).toBeVisible();
  await page.getByTestId('tab-ports').click();
  await page.locator('[data-testid="port"][data-name="Port 11"]').click();
  await expect(page.getByTestId('port-macs')).toContainText('02:00:5e:11:10:11');
  await device.close();
});

test('reads an Omada controller, with the application of that controller alone', async ({
  page,
}) => {
  const device = await fakeApi(omadaController(), { host: '0.0.0.0' });
  await openApp(page);
  await page.getByTestId('btn-start-new').click();
  await page.getByTestId('input-client-name').fill(`Omada ${Date.now()}`);
  await page.getByTestId('btn-client-confirm').click();
  await page.getByTestId('client-menu').click();
  await page.getByTestId('btn-client-devices').click();
  await page.getByTestId('btn-live-add').click();
  const kind = page.getByTestId('select-device-kind');
  // In the cloud there are many controllers at the same address: the ID says which.
  await kind.fill('Omada');
  await page.getByRole('option', { name: 'TP-Link Omada (dal cloud)' }).click();
  await expect(page.getByTestId('input-device-host')).toHaveCount(0);
  await expect(page.getByTestId('select-device-region')).toHaveValue('Europa');
  await page.getByTestId('input-device-name').fill('Controller');
  await page.getByTestId('btn-device-save').click();
  await expect(page.getByText("Scrivi l'Omada ID")).toBeVisible();
  await page.getByTestId('input-device-console').fill(OMADA_ID);
  await page.getByTestId('btn-device-save').click();
  const controller = row(page, 'Controller');
  await expect(controller).toContainText('euw1-omada-northbound.tplinkcloud.com');

  await controller.getByTestId('btn-live-edit').click();
  await kind.fill('Omada');
  await page.getByRole('option', { name: 'TP-Link Omada (API del controller)' }).click();
  await expect(page.getByTestId('input-device-console')).toHaveCount(0);
  await page.getByTestId('input-device-host').fill(address());
  await page.getByTestId('input-device-port').fill(String(device.port));
  await page.getByTestId('btn-device-save').click();
  // Nobody is asked for a user and a password, which would not get in.
  await expect(page.getByTestId('input-live-user')).toHaveCount(0);
  await controller.getByTestId('btn-live-read').click();
  await expect(page.getByTestId('live-missing')).toContainText('Client ID');

  await controller.getByTestId('btn-live-edit').click();
  await page.getByTestId('input-device-client').fill(application.user);
  await page.getByTestId('btn-device-save').click();
  await expect(page.getByText('Servono tutti e due.')).toBeVisible();
  await page.getByTestId('input-device-token').fill(application.password);
  await page.getByTestId('btn-device-save').click();
  await controller.getByTestId('btn-live-read').click();
  await controller.getByTestId('btn-live-confirm').click();
  await expect(controller).toHaveAttribute('data-progress', 'done');
  await page.keyboard.press('Escape');

  await page.locator('[data-testid="file-item"][data-file-name^="ER-BR13_"]').click();
  await expect(page.getByTestId('field-os')).toContainText('TP-Link Omada');
  await page.getByTestId('tab-fortiswitch').click();
  await expect(page.getByTestId('managed-status')).toHaveText(['collegato', 'collegato']);
  await device.close();
});

// The Dashboard is always at its own addresses: here only what is asked before going there.
test('asks for the key of the Dashboard of Meraki, its organization and its network', async ({
  page,
}) => {
  await openApp(page);
  await page.getByTestId('btn-start-new').click();
  await page.getByTestId('input-client-name').fill(`Meraki ${Date.now()}`);
  await page.getByTestId('btn-client-confirm').click();
  await page.getByTestId('client-menu').click();
  await page.getByTestId('btn-client-devices').click();
  await page.getByTestId('btn-live-add').click();
  await page.getByTestId('select-device-kind').fill('Meraki');
  await page.getByRole('option', { name: 'Cisco Meraki (Dashboard API)' }).click();
  await expect(page.getByTestId('input-device-host')).toHaveCount(0);
  await expect(page.getByTestId('check-device-old')).toHaveCount(0);
  await page.getByTestId('select-device-region').click();
  await page.getByRole('option', { name: 'Canada' }).click();
  await page.getByTestId('input-device-name').fill('Dashboard');
  await page.getByTestId('input-device-console').fill('Azienda Esempio');
  await page.getByTestId('input-device-site').fill('Filiale 14');
  await page.getByTestId('btn-device-save').click();
  const meraki = row(page, 'Dashboard');
  await expect(meraki).toContainText('api.meraki.ca');
  await expect(meraki).toContainText('Azienda Esempio, Filiale 14');
  // Only a key gets in.
  await expect(page.getByTestId('input-live-user')).toHaveCount(0);
  await meraki.getByTestId('btn-live-read').click();
  await expect(page.getByTestId('live-missing')).toContainText('Dashboard');
  // What was chosen is still there.
  await meraki.getByTestId('btn-live-edit').click();
  await expect(page.getByTestId('select-device-region')).toHaveValue('Canada');
});

test('asks for the client of Aruba Central, its region and its site', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('btn-start-new').click();
  await page.getByTestId('input-client-name').fill(`Central ${Date.now()}`);
  await page.getByTestId('btn-client-confirm').click();
  await page.getByTestId('client-menu').click();
  await page.getByTestId('btn-client-devices').click();
  await page.getByTestId('btn-live-add').click();
  await page.getByTestId('select-device-kind').fill('Central');
  await page.getByRole('option', { name: 'Aruba Central (HPE GreenLake)' }).click();
  await expect(page.getByTestId('input-device-host')).toHaveCount(0);
  await expect(page.getByTestId('input-device-console')).toHaveCount(0);
  await expect(page.getByTestId('check-device-old')).toHaveCount(0);
  await page.getByTestId('select-device-region').click();
  await page.getByRole('option', { name: 'Regno Unito' }).click();
  await page.getByTestId('input-device-name').fill('Central');
  await page.getByTestId('input-device-site').fill('Stabilimento');
  // The secret does not go without its client.
  await page.getByTestId('input-device-token').fill('segreto-di-esempio');
  await page.getByTestId('btn-device-save').click();
  await expect(page.getByTestId('device-form')).toContainText('Servono tutti e due');
  await page.getByTestId('input-device-token').fill('');
  await page.getByTestId('btn-device-save').click();
  const central = row(page, 'Central');
  await expect(central).toContainText('gb1.api.central.arubanetworks.com');
  await expect(central).toContainText('Stabilimento');
  // The user and the password of the others are not for it.
  await expect(page.getByTestId('input-live-user')).toHaveCount(0);
  await central.getByTestId('btn-live-read').click();
  await expect(page.getByTestId('live-missing')).toContainText('Client ID');
  // What was chosen is still there.
  await central.getByTestId('btn-live-edit').click();
  await expect(page.getByTestId('select-device-region')).toHaveValue('Regno Unito (UK)');
});
