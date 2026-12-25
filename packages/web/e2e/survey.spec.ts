import { expect, test, type Page } from '@playwright/test';
import { openApp, samplePath } from './helpers';
import { addDevice, setPort, switchBr1 } from './live';

// The survey of the sockets from the phone (#127): one socket at a time, and the port that changes
// when a cable is unplugged, from a switch that answers on this machine.

const PHONE = { width: 390, height: 780 };

async function exampleClient(page: Page) {
  await openApp(page);
  await page.getByTestId('btn-start-import').click();
  await page.getByTestId('client-import-input').setInputFiles(samplePath('cliente-esempio.zip'));
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(83);
}

const card = (page: Page) => page.getByTestId('survey-card');
const socket = (page: Page, n: number) =>
  page.locator(`[data-testid="survey-socket"][data-n="${n}"]`);
const change = (page: Page, name: string) =>
  page.locator(`[data-testid="survey-change"][data-port="${name}"]`);
const racksSaved = (page: Page) =>
  page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith('/racks'));

/** The patch panel of the first branch. */
async function openPanel(page: Page) {
  await expect(page.getByTestId('survey-view')).toBeVisible();
  await page.getByTestId('survey-panel').click();
  await page.getByRole('option', { name: /^PP-F1/ }).click();
  await expect(card(page)).toHaveAttribute('data-n', '5');
}

test('surveys the sockets one at a time on a phone, the same of the racks', async ({ page }) => {
  await exampleClient(page);
  await page.getByTestId('nav-rack').click();
  // Alone on this computer there is no code to frame: the page opens here.
  await page.getByTestId('btn-rack-survey').click();
  await expect(page).toHaveURL(/#survey=[\w-]+$/);
  await page.setViewportSize(PHONE);
  await openPanel(page);
  await expect(page.getByTestId('survey-progress')).toHaveAttribute('data-done', '4');
  // Nothing goes out of the screen.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  // The proposal of the description, confirmed: on to the next one.
  let saved = racksSaved(page);
  await page.getByTestId('btn-survey-proposal').first().click();
  await saved;
  await expect(socket(page, 5)).toHaveAttribute('data-status', 'linked');
  await expect(card(page)).toHaveAttribute('data-n', '6');
  // Free, and back to it with its name changed.
  await page.getByTestId('btn-survey-free').click();
  await expect(card(page)).toHaveAttribute('data-n', '7');
  await expect(page.getByTestId('survey-progress')).toHaveAttribute('data-done', '6');
  await page.getByTestId('survey-last').click();
  await expect(card(page)).toHaveAttribute('data-status', 'free');
  // The answer to this change, not to the one before, that can still be on its way.
  saved = page.waitForResponse(
    (r) =>
      r.request().method() === 'PUT' &&
      r.url().endsWith('/racks') &&
      !!r.request().postData()?.includes('SALA-1'),
  );
  await page.getByTestId('survey-label').fill('SALA-1');
  await saved;

  // Loaded again, the phone finds the same page; the racks have the same sockets.
  await page.reload();
  await openPanelAt(page, 7);
  await expect(socket(page, 6)).toHaveAttribute('data-status', 'free');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByTestId('nav-rack').click();
  await expect(page).not.toHaveURL(/survey/);
  await page.locator('[data-testid="rack-site"][data-site="Filiale 1"]').click();
  const inRack = page.locator('[data-testid="rack-item"][data-name="PP-F1"]');
  await expect(inRack.locator('[data-testid="rack-socket"][data-n="5"]')).toHaveAttribute(
    'data-state',
    'linked',
  );
  await inRack.locator('[data-testid="rack-socket"][data-n="6"]').click();
  await expect(page.getByTestId('rack-socket-panel').getByRole('textbox').first()).toHaveValue(
    'SALA-1',
  );
});

async function openPanelAt(page: Page, n: number) {
  await expect(page.getByTestId('survey-view')).toBeVisible();
  await page.getByTestId('survey-panel').click();
  await page.getByRole('option', { name: /^PP-F1/ }).click();
  await expect(card(page)).toHaveAttribute('data-n', String(n));
}

test('proposes the port that goes down when the cable is unplugged', async ({ page }) => {
  test.slow();
  const device = await switchBr1();
  await exampleClient(page);
  await addDevice(page, 'SW-BR1-ACC', device);
  await page.keyboard.press('Escape');
  await page.getByTestId('nav-survey').click();
  await page.setViewportSize(PHONE);
  await openPanel(page);

  // The switch of the rack is already chosen; its key is confirmed before the password goes.
  await page.getByTestId('btn-assist').click();
  const listed = page.locator('[data-testid="assist-device"][data-name="SW-BR1-ACC"]');
  await expect(listed.getByRole('checkbox')).toBeChecked();
  await page.getByTestId('btn-assist-start').click();
  await expect(page.getByTestId('assist-missing')).toBeVisible();
  await page.getByTestId('input-assist-user').fill(device.user);
  await page.getByTestId('input-assist-password').fill(device.password);
  await page.getByTestId('btn-assist-start').click();
  await expect(listed.getByTestId('live-error')).toHaveAttribute('data-error', 'host-key-new');
  expect(device.passwords).toEqual([]);
  await page.getByTestId('btn-assist-confirm').click();
  await expect(page.getByTestId('assist-dialog')).toHaveCount(0);
  await expect(page.getByTestId('assist-watched')).toHaveAttribute('data-state', 'watching');
  await expect(page.getByTestId('survey-changes')).toHaveAttribute('data-count', '0');

  // One port changes: it is the one of the socket.
  setPort(device, 'Gi1/0/5', false);
  const five = change(page, 'GigabitEthernet1/0/5');
  await expect(five).toHaveAttribute('data-likely', 'true', { timeout: 15_000 });
  await expect(five).toHaveAttribute('data-up', 'false');
  await five.getByTestId('btn-survey-this').click();
  await expect(socket(page, 5)).toHaveAttribute('data-status', 'linked');
  await expect(card(page)).toHaveAttribute('data-n', '6');

  // The cable goes back in its place, which says nothing of the next socket; then two change.
  setPort(device, 'Gi1/0/5', true);
  await page.waitForTimeout(4000);
  await expect(page.getByTestId('survey-changes')).toHaveAttribute('data-count', '0');
  setPort(device, 'Gi1/0/7', false);
  setPort(device, 'Gi1/0/8', false);
  await expect(page.getByTestId('survey-changes')).toHaveAttribute('data-count', '2', {
    timeout: 15_000,
  });
  await expect(change(page, 'GigabitEthernet1/0/7')).toHaveAttribute('data-likely', 'false');
  setPort(device, 'Gi1/0/7', true);
  await expect(change(page, 'GigabitEthernet1/0/7')).toHaveAttribute('data-likely', 'true', {
    timeout: 15_000,
  });

  // The password was sent once: every reading is in the same session.
  expect(device.passwords).toEqual([device.password]);

  // The server leaves a device when the page does not ask, as with the phone locked: back on the
  // page, it is followed again by itself.
  const asked = await page.waitForRequest((r) => r.url().includes('/watches/'));
  await page.request.delete(asked.url().split('?')[0]!, { headers: { 'x-ncv-request': '1' } });
  await expect.poll(() => device.passwords.length, { timeout: 15_000 }).toBe(2);
  await expect(page.getByTestId('assist-watched')).toHaveAttribute('data-state', 'watching');
  await page.getByTestId('btn-assist-stop').click();
  await expect(page.getByTestId('btn-assist')).toBeVisible();
  await device.close();
});

test('a refused password is not tried again', async ({ page }) => {
  const device = await switchBr1();
  await exampleClient(page);
  await addDevice(page, 'SW-BR1-ACC', device);
  await page.keyboard.press('Escape');
  await page.getByTestId('nav-survey').click();
  await openPanel(page);
  await page.getByTestId('btn-assist').click();
  await page.getByTestId('input-assist-user').fill(device.user);
  await page.getByTestId('input-assist-password').fill('sbagliata');
  await page.getByTestId('btn-assist-start').click();
  await page.getByTestId('btn-assist-confirm').click();
  await expect(page.getByTestId('live-error')).toHaveAttribute('data-error', 'login-refused');
  await page.waitForTimeout(7000);
  expect(device.passwords).toEqual(['sbagliata']);
  await expect(page.getByTestId('assist-device')).toHaveAttribute('data-state', 'failed');
  await device.close();
});
