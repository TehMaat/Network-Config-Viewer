import { expect, test, type Browser, type Page } from '@playwright/test';
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { codeAt, stepAt } from '../../server/src/totp';
import { fakeApi } from '../../server/test/fake-api';
import { netbox, TOKEN_V2 } from '../../server/test/fake-netbox';
import { gotoApp, loadFiles, samplePath } from './helpers';
import { addDevice, address, switchBr1 } from './live';

// The server for a team (#104): HTTPS, first access, roles and a session that ends while someone
// works. It needs a server of its own, just started and with only the administrator "anna":
//   NCV_TEAM_URL=https://localhost:8443 NCV_TEAM_PASSWORD=<of anna> npx playwright test team
const URL_TEAM = process.env.NCV_TEAM_URL;
const DOCS_IMG = fileURLToPath(new URL('../../../docs/img/', import.meta.url));

test.skip(!URL_TEAM, 'only with a server for a team');
// One story, on a server that remembers it: it cannot start again from the beginning.
test.describe.configure({ mode: 'serial', retries: 0 });
// The certificate of the tests is made on the spot.
test.use({ baseURL: URL_TEAM, ignoreHTTPSErrors: true });

interface Person {
  name: string;
  password: string;
  secret: string;
  /** The last code used: the next one must come after it. */
  step: number;
}
const people = new Map<string, Person>();
const own = (name: string) => `parola segreta di prova ${name.length}`;
const CLIENT = 'Cliente del team';

/** A code not used yet: the server accepts also the one that is about to come. */
async function nextCode(person: Person): Promise<string> {
  await expect.poll(() => stepAt(Date.now()) + 1, { timeout: 60_000 }).toBeGreaterThan(person.step);
  person.step = Math.max(stepAt(Date.now()), person.step + 1);
  return codeAt(person.secret, person.step);
}

async function typeLogin(page: Page, name: string, password: string) {
  await page.getByTestId('input-login-name').fill(name);
  await page.getByTestId('input-login-password').fill(password);
  await page.getByTestId('btn-login').click();
}

async function login(page: Page, name: string) {
  const person = people.get(name)!;
  await gotoApp(page);
  await typeLogin(page, name, person.password);
  await page.getByTestId('input-login-code').fill(await nextCode(person));
  await page.getByTestId('btn-login').click();
  await expect(page.getByTestId('user-menu')).toBeVisible();
}

/** The first access: a password of their own, then the phone. */
async function firstAccess(page: Page, name: string, given: string) {
  await gotoApp(page);
  await typeLogin(page, name, given);
  const password = own(name);
  await expect(page.getByTestId('first-access')).toHaveAttribute('data-step', 'password');
  await page.getByTestId('input-new-password').fill(password);
  await page.getByTestId('input-repeat-password').fill(password);
  await page.getByTestId('btn-password').click();
  await expect(page.getByTestId('first-access')).toHaveAttribute('data-step', 'code');
  await expect(page.getByTestId('totp-qr')).toBeVisible();
  const secret = (await page.getByTestId('totp-secret').innerText()).replace(/\s/g, '');
  const person = { name, password, secret, step: 0 };
  people.set(name, person);
  await page.getByTestId('input-login-code').fill(await nextCode(person));
  await page.getByTestId('btn-code').click();
  await expect(page.getByTestId('user-menu')).toBeVisible();
}

/** Someone else, with a browser of their own. */
async function other(browser: Browser) {
  const context = await browser.newContext({ baseURL: URL_TEAM, ignoreHTTPSErrors: true });
  return { context, page: await context.newPage() };
}

const openClient = async (page: Page) => {
  await page.locator(`[data-testid="client-card"][data-client="${CLIENT}"]`).click();
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]').first()).toBeVisible();
};

test('the administrator makes the first access and prepares the server', async ({ page }) => {
  await gotoApp(page);
  // Nothing of the archive without an access.
  await expect(page.getByTestId('login')).toBeVisible();
  await expect(page.getByTestId('empty-state')).toHaveCount(0);
  expect((await page.request.get('/api/clients')).status()).toBe(401);
  await typeLogin(page, 'anna', 'sbagliata');
  await expect(page.getByTestId('session-error')).toHaveAttribute('data-error', 'wrong-login');

  await firstAccess(page, 'anna', process.env.NCV_TEAM_PASSWORD!);
  await expect(page.getByTestId('user-menu')).toHaveAttribute('data-role', 'admin');

  await page.getByTestId('btn-start-new').click();
  await page.getByTestId('input-client-name').fill(CLIENT);
  await page.getByTestId('btn-client-confirm').click();
  await expect(page.getByTestId('client-menu')).toHaveAttribute('data-client', CLIENT);
  await loadFiles(page, [samplePath('cisco-ios/sw-hq-core-c9300-iosxe-17.12-stack.txt')], 1);
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(1);

  await page.getByTestId('user-menu').click();
  await page.getByTestId('btn-users').click();
  for (const [name, role] of [
    ['elio', 'editor'],
    ['vera', 'viewer'],
  ] as const) {
    await page.getByTestId('input-user-name').fill(name);
    await page.getByTestId('select-new-role').selectOption(role);
    await page.getByTestId('btn-user-add').click();
    await expect(page.locator(`[data-testid="user-row"][data-user="${name}"]`)).toHaveAttribute(
      'data-role',
      role,
    );
    const given = await page.getByTestId('given-password').locator('code').innerText();
    people.set(name, { name, password: given, secret: '', step: 0 });
  }
  // The same name twice.
  await page.getByTestId('input-user-name').fill('Elio');
  await page.getByTestId('btn-user-add').click();
  await expect(page.getByTestId('session-error')).toHaveAttribute('data-error', 'user-exists');
});

test('an editor works, also after the session has ended', async ({ page, context }) => {
  await firstAccess(page, 'elio', people.get('elio')!.password);
  await openClient(page);
  await page.getByTestId('client-menu').click();
  await expect(page.getByTestId('btn-client-rename')).toBeVisible();
  await expect(page.getByTestId('btn-client-delete')).toHaveCount(0);
  await expect(page.getByTestId('btn-client-access')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // The session ends while a node is being added: the page asks for the access and goes on.
  await page.getByTestId('nav-map').click();
  await page.getByTestId('btn-map-add-node').click();
  await page.getByTestId('input-external-label').fill('NAS del team');
  await context.clearCookies();
  await page.getByTestId('btn-external-save').click();
  await expect(page.getByTestId('session-expired')).toBeVisible();
  const elio = people.get('elio')!;
  await expect(page.getByTestId('input-login-name')).toHaveValue('elio');
  await page.getByTestId('input-login-password').fill(elio.password);
  await page.getByTestId('btn-login').click();
  await page.getByTestId('input-login-code').fill(await nextCode(elio));
  await page.getByTestId('btn-login').click();
  await expect(page.getByTestId('session-expired')).toBeHidden();
  await expect(page.getByTestId('map-save-state')).toHaveAttribute('data-state', 'saved');
  await expect(
    page.locator('[data-testid="map-external"]').filter({ hasText: 'NAS del team' }),
  ).toBeVisible();

  await page.getByTestId('user-menu').click();
  await page.getByTestId('btn-logout').click();
  await expect(page.getByTestId('login')).toBeVisible();
  expect((await page.request.get('/api/clients')).status()).toBe(401);
});

test('a viewer sees everything and changes nothing', async ({ page }) => {
  await firstAccess(page, 'vera', people.get('vera')!.password);
  await expect(page.getByTestId('btn-start-new')).toHaveCount(0);
  await expect(page.getByTestId('btn-start-import')).toHaveCount(0);
  await openClient(page);
  await expect(page.getByTestId('read-only')).toBeVisible();
  for (const id of ['btn-add', 'btn-add-compact', 'btn-remove']) {
    await expect(page.getByTestId(id)).toHaveCount(0);
  }
  await page.getByTestId('client-menu').click();
  await expect(page.getByTestId('btn-client-export')).toBeVisible();
  for (const id of [
    'btn-client-rename',
    'btn-client-new',
    'btn-client-delete',
    'btn-client-devices',
  ]) {
    await expect(page.getByTestId(id)).toHaveCount(0);
  }
  await page.keyboard.press('Escape');

  // What they try stays in the page, and says so.
  const changes: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET') changes.push(`${r.method()} ${r.url()}`);
  });
  await page.getByTestId('nav-rack').click();
  await expect(page.getByTestId('btn-rack-new')).toBeVisible();
  await expect(page.getByTestId('btn-rack-import')).toHaveCount(0);
  await page.getByTestId('nav-map').click();
  await expect(
    page.locator('[data-testid="map-external"]').filter({ hasText: 'NAS del team' }),
  ).toBeVisible();
  await page.getByTestId('btn-map-add-node').click();
  await page.getByTestId('input-external-label').fill('Prova di Vera');
  await page.getByTestId('btn-external-save').click();
  await expect(
    page.locator('[data-testid="map-external"]').filter({ hasText: 'Prova di Vera' }),
  ).toBeVisible();
  await expect(page.getByTestId('map-save-state')).toHaveAttribute('data-state', 'readonly');
  await page.reload();
  await page.getByTestId('nav-map').click();
  await expect(page.locator('[data-testid="map-external"]')).toHaveCount(1);
  expect(changes).toEqual([]);
});

/** The page asks what the others are doing now, without waiting for the next time. */
const look = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const node = (page: Page, label: string) =>
  page.locator('[data-testid="map-external"]').filter({ hasText: label });

async function addNode(page: Page, label: string) {
  await page.getByTestId('btn-map-add-node').click();
  await page.getByTestId('input-external-label').fill(label);
  await page.getByTestId('btn-external-save').click();
}
async function renameNode(page: Page, from: string, to: string) {
  await node(page, from).click();
  await page.getByTestId('btn-external-edit').click();
  await page.getByTestId('input-external-label').fill(to);
  await page.getByTestId('btn-external-save').click();
}

test('two people work on the same client', async ({ page, browser }) => {
  // Two accesses with new codes, and two pages.
  test.slow();
  const anna = page;
  await login(anna, 'anna');
  const { context, page: elio } = await other(browser);
  await login(elio, 'elio');
  for (const p of [anna, elio]) {
    await openClient(p);
    await p.getByTestId('nav-map').click();
    await expect(node(p, 'NAS del team')).toBeVisible();
  }
  await look(anna);
  await expect(anna.getByTestId('others')).toContainText('elio');

  // What one adds comes to the other, and is not lost with what they add.
  await addNode(anna, 'Nodo di Anna');
  await expect(anna.getByTestId('map-save-state')).toHaveAttribute('data-state', 'saved');
  await addNode(elio, 'Nodo di Elio');
  await expect(node(elio, 'Nodo di Anna')).toBeVisible();
  await expect(elio.getByTestId('news')).toContainText('anna');
  await expect(elio.getByTestId('map-save-state')).toHaveAttribute('data-state', 'saved');
  await look(anna);
  await expect(node(anna, 'Nodo di Elio')).toBeVisible();
  await expect(node(anna, 'Nodo di Anna')).toBeVisible();

  // The same node with two names: who comes second chooses.
  await renameNode(anna, 'NAS del team', 'NAS secondo Anna');
  await expect(anna.getByTestId('map-save-state')).toHaveAttribute('data-state', 'saved');
  await renameNode(elio, 'NAS del team', 'NAS secondo Elio');
  await expect(elio.getByTestId('conflict')).toContainText('anna');
  await expect(elio.getByTestId('conflict-item')).toHaveCount(1);
  await elio.getByTestId('btn-conflict-mine').click();
  await expect(elio.getByTestId('conflict')).toHaveCount(0);
  await expect(elio.getByTestId('map-save-state')).toHaveAttribute('data-state', 'saved');
  await look(anna);
  await expect(node(anna, 'NAS secondo Elio')).toBeVisible();
  await expect(node(anna, 'Nodo di Anna')).toBeVisible();

  // New files are told, and read when the other wants.
  await loadFiles(elio, [samplePath('cisco-ios/sw-hq-acc2-c9200-iosxe-17.9.txt')], 2);
  await expect(elio.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(2);
  await look(anna);
  await expect(anna.getByTestId('files-changed')).toContainText('elio');
  await anna.getByTestId('btn-files-reload').click();
  await expect(anna.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(2);
  await expect(anna.getByTestId('files-changed')).toHaveCount(0);

  await anna.getByTestId('client-menu').click();
  await anna.getByTestId('btn-client-history').click();
  const entries = anna.getByTestId('history-entry');
  await expect(entries.first()).toHaveAttribute('data-action', 'file-added');
  await expect(entries.first()).toHaveAttribute('data-by', 'elio');
  await expect(entries.last()).toHaveAttribute('data-action', 'created');
  await expect(entries.last()).toHaveAttribute('data-by', 'anna');
  await context.close();
});

test('an editor reads a device, and its password is saved for the others', async ({
  page,
  browser,
}) => {
  test.slow();
  const device = await switchBr1();
  await login(page, 'elio');
  await openClient(page);
  await addDevice(page, 'Switch BR1', device);
  await page.getByTestId('input-live-user').fill(device.user);
  await page.getByTestId('input-live-password').fill(device.password);
  await page.getByTestId('check-live-save').check();
  await page.getByTestId('btn-live-read').click();
  await page.getByTestId('btn-live-confirm').click();
  const row = page.getByTestId('live-device');
  await expect(row).toHaveAttribute('data-progress', 'done');
  await expect(row.getByTestId('live-saved')).toContainText(device.user);

  // Someone else reads it without knowing the password.
  const { context, page: anna } = await other(browser);
  await login(anna, 'anna');
  await openClient(anna);
  await anna.getByTestId('client-menu').click();
  await anna.getByTestId('btn-client-devices').click();
  const theirs = anna.getByTestId('live-device');
  await expect(theirs.getByTestId('live-saved')).toBeVisible();
  await anna.getByTestId('btn-live-read').click();
  await expect(theirs).toHaveAttribute('data-progress', 'done');
  expect(device.passwords).toEqual([device.password, device.password]);
  await anna.keyboard.press('Escape');
  await anna.getByTestId('client-menu').click();
  await anna.getByTestId('btn-client-history').click();
  const read = anna.locator('[data-testid="history-entry"][data-action="file-read"]');
  await expect(read).toHaveCount(2);
  await expect(read.first()).toHaveAttribute('data-by', 'anna');
  await context.close();
  await device.close();
});

test('the token of NetBox is saved, for the tenant it was used with', async ({ page }) => {
  test.slow();
  const fake = await fakeApi(netbox(), { host: '0.0.0.0' });
  await login(page, 'elio');
  await openClient(page);
  await page.getByTestId('nav-rack').click();
  await page.getByTestId('btn-rack-import').click();
  await page.getByTestId('btn-netbox-import').click();
  await page.getByTestId('input-netbox-host').fill(address());
  await page.getByTestId('input-netbox-port').fill(String(fake.port));
  await page.getByTestId('input-netbox-token').fill(TOKEN_V2);
  await page.getByTestId('input-netbox-tenant').fill('Altra Azienda');
  await page.getByTestId('check-netbox-save').check();
  await page.getByTestId('btn-netbox-read').click();
  await page.getByTestId('btn-netbox-trust').click();
  await expect(page.getByTestId('netbox-site')).toHaveCount(1);
  await page.getByTestId('btn-netbox-cancel').click();

  // The next time the token is not needed, as long as what is read is the same.
  await page.getByTestId('btn-rack-import').click();
  await page.getByTestId('btn-netbox-import').click();
  await expect(page.getByTestId('netbox-saved')).toBeVisible();
  await page.getByTestId('btn-netbox-read').click();
  await expect(page.getByTestId('netbox-site')).toHaveCount(1);
  await page.getByTestId('input-netbox-tenant').fill('Esempio Rete');
  await expect(page.getByTestId('netbox-saved')).toHaveCount(0);
  await page.getByTestId('input-netbox-tenant').fill('Altra Azienda');
  await page.getByTestId('btn-netbox-forget').click();
  await expect(page.getByTestId('netbox-saved')).toHaveCount(0);
  await fake.close();
});

test('the survey of the sockets opens on the phone from its code', async ({ page, browser }) => {
  test.slow();
  await login(page, 'elio');
  await openClient(page);
  await expect(page.getByTestId('nav-survey')).toHaveCount(0);
  await page.getByTestId('nav-rack').click();
  await page.getByTestId('btn-rack-new').click();
  await page.getByTestId('rack-new-name').fill('Armadio');
  await page.getByTestId('btn-rack-create').click();
  await page.getByTestId('rack-add-label').fill('PP-T');
  await page.getByTestId('btn-rack-add').click();
  await expect(page.getByTestId('rack-save-state')).toHaveAttribute('data-state', 'saved');
  await page.getByTestId('btn-rack-survey').click();
  await expect(page.getByTestId('survey-qr')).toBeVisible();
  const link = await page.getByTestId('survey-qr-dialog').getByRole('link').innerText();
  expect(link).toMatch(/^https:.*\/#survey=[\w-]+$/);

  // On the phone: first the login, then the survey of that client. A viewer follows no device.
  const { context, page: phone } = await other(browser);
  await phone.setViewportSize({ width: 390, height: 780 });
  const vera = people.get('vera')!;
  await phone.goto(link, { waitUntil: 'commit' });
  await typeLogin(phone, 'vera', vera.password);
  await phone.getByTestId('input-login-code').fill(await nextCode(vera));
  await phone.getByTestId('btn-login').click();
  await expect(phone.getByTestId('survey-card')).toHaveAttribute('data-n', '1');
  await expect(phone.getByTestId('btn-assist')).toHaveCount(0);
  await expect(phone.getByTestId('rack-save-state')).toHaveAttribute('data-state', 'readonly');
  await context.close();
  await page.getByTestId('btn-survey-here').click();
  await expect(page.getByTestId('btn-assist')).toBeVisible();
});

test('the administrator reserves a client and closes a user out', async ({ page, browser }) => {
  await login(page, 'anna');
  const vera = await other(browser);
  await login(vera.page, 'vera');
  await expect(vera.page.getByTestId('client-card')).toHaveCount(1);

  await openClient(page);
  await page.getByTestId('client-menu').click();
  await page.getByTestId('btn-client-access').click();
  await page.getByTestId('access-some').click();
  await page.locator('[data-testid="access-user"][data-user="elio"]').click();
  await page.getByTestId('btn-access-save').click();
  await expect(page.getByTestId('access-dialog')).toHaveCount(0);
  await vera.page.reload();
  await expect(vera.page.getByTestId('user-menu')).toBeVisible();
  await expect(vera.page.getByTestId('empty-state')).toHaveAttribute('data-archive', 'yes');
  await expect(vera.page.getByTestId('client-card')).toHaveCount(0);

  await page.getByTestId('user-menu').click();
  await page.getByTestId('btn-users').click();
  const row = page.locator('[data-testid="user-row"][data-user="vera"]');
  await row.getByTestId('btn-user-remove').click();
  await page.getByTestId('btn-user-confirm').click();
  await expect(row).toHaveCount(0);
  // Out at once, not at the next access.
  expect((await vera.page.request.get('/api/clients')).status()).toBe(401);
  await vera.context.close();
});

test('a deleted client comes back from the copy of the archive', async ({ page }) => {
  await login(page, 'anna');
  await openClient(page);
  await page.getByTestId('client-menu').click();
  await page.getByTestId('btn-backup').click();
  const downloading = page.waitForEvent('download');
  await page.getByTestId('btn-backup-download').click();
  const copy = await (await downloading).path();
  await page.keyboard.press('Escape');

  await page.getByTestId('client-menu').click();
  await page.getByTestId('btn-client-delete').click();
  await page.getByTestId('btn-client-delete-confirm').click();
  await expect(page.getByTestId('clients-start')).toBeVisible();
  await expect(page.getByTestId('client-card')).toHaveCount(0);

  await page.getByTestId('btn-start-backup').click();
  await page.getByTestId('input-restore').setInputFiles(samplePath('README.md'));
  await expect(page.getByTestId('restore-error')).toHaveAttribute('data-error', 'invalid-backup');
  await page.getByTestId('input-restore').setInputFiles(copy);
  await expect(page.getByTestId('restore-restored')).toContainText(CLIENT);
  await expect(page.locator('[data-testid="history-entry"][data-action="deleted"]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await openClient(page);
  await page.getByTestId('nav-map').click();
  await expect(node(page, 'NAS secondo Elio')).toBeVisible();
});

test.describe('screenshots', () => {
  test.skip(!process.env.NCV_SCREENSHOTS, 'only when updating the documentation');
  const style = '[data-testid="app-version"] { display: none !important; }';
  for (const [lang, locale] of [
    ['it', 'it-IT'],
    ['en', 'en-US'],
  ] as const) {
    for (const theme of ['light', 'dark'] as const) {
      test(`first access and users, ${lang} ${theme}`, async ({ browser }) => {
        const context = await browser.newContext({
          baseURL: URL_TEAM,
          ignoreHTTPSErrors: true,
          deviceScaleFactor: 2,
          viewport: { width: 1200, height: 760 },
          colorScheme: theme,
          locale,
        });
        const page = await context.newPage();
        // The same synthetic secret every time, and users with fixed dates.
        const info = (pending: string[], name = 'mario') => ({
          mode: 'server',
          user: { id: '1', name, role: 'admin' },
          pending,
        });
        const secret = 'ESEMPIOESEMPIOESEMPIOESEMPIO2345';
        let pending = ['code'];
        await page.route('**/api/session', (r) => r.fulfill({ json: info(pending) }));
        await page.route('**/api/session/code', (r) =>
          r.fulfill({
            json: {
              secret,
              uri: `otpauth://totp/Network%20Config%20Viewer:mario?secret=${secret}`,
            },
          }),
        );
        await gotoApp(page);
        await expect(page.getByTestId('totp-qr')).toBeVisible();
        const path = (name: string) => `${DOCS_IMG}screenshot/${lang}/${name}-${theme}.png`;
        await page.screenshot({ path: path('team-access'), style });

        pending = [];
        const user = (id: string, name: string, role: string, extra: object) => ({
          id,
          name,
          role,
          createdAt: '2026-12-01T08:00:00Z',
          ...extra,
        });
        await page.route('**/api/clients', (r) => r.fulfill({ json: { clients: [] } }));
        await page.route('**/api/users', (r) =>
          r.fulfill({
            json: {
              users: [
                user('1', 'mario', 'admin', { lastLoginAt: '2026-12-24T08:12:00Z' }),
                user('2', 'lucia', 'editor', { lastLoginAt: '2026-12-23T14:40:00Z' }),
                user('3', 'paolo', 'editor', { pending: true }),
                user('4', 'giulia', 'viewer', { lastLoginAt: '2026-12-18T10:05:00Z' }),
              ],
            },
          }),
        );
        await page.reload();
        await page.getByTestId('user-menu').click();
        await page.getByTestId('btn-users').click();
        await expect(page.getByTestId('user-row')).toHaveCount(4);
        await page.waitForTimeout(400);
        await page.screenshot({ path: path('team-users'), style });

        // Two people on the client of the samples: what happened, and a choice to make.
        const names = ['sw-hq-core-c9300-iosxe-17.12-stack.txt', 'sw-hq-acc2-c9200-iosxe-17.9.txt'];
        const id = '00000000-0000-4000-8000-000000000001';
        const day = '2026-12-24T';
        const summary = {
          id,
          name: 'Azienda Esempio',
          createdAt: `${day}07:50:00Z`,
          updatedAt: `${day}09:40:00Z`,
        };
        const files = names.map((file, i) => ({
          id: `00000000-0000-4000-8000-00000000001${i}`,
          path: [file],
          size: statSync(samplePath(`cisco-ios/${file}`)).size,
          sha256: `${i}`.repeat(64),
          addedAt: `${day}08:0${i}:00Z`,
          overrides: {},
        }));
        const externals = (label: string) => ({
          json: { format: 'ncv-map', version: 1, externals: [{ id: 'nas', label }] },
          headers: { etag: `"${label.length}"` },
        });
        let theirs = false;
        await page.route('**/api/clients', (r) =>
          r.fulfill({ json: { clients: [{ ...summary, files: 2, size: 1 }] } }),
        );
        await page.route(`**/api/clients/${id}`, (r) => r.fulfill({ json: { ...summary, files } }));
        await page.route(`**/api/clients/${id}/files/*`, (r) => {
          const at = files.findIndex((f) => r.request().url().endsWith(f.id));
          return r.fulfill({ path: samplePath(`cisco-ios/${names[at]}`) });
        });
        for (const [url, format, etag] of [
          ['racks', 'ncv-rack', '"r"'],
          ['migrations', 'ncv-migration', '"m"'],
        ] as const) {
          await page.route(`**/api/clients/${id}/${url}`, (r) =>
            r.fulfill({ json: { format, version: 1 }, headers: { etag } }),
          );
        }
        await page.route(`**/api/clients/${id}/map`, (r) => {
          if (r.request().method() === 'GET') {
            return r.fulfill(externals(theirs ? 'NAS (rack B)' : 'NAS'));
          }
          theirs = true;
          return r.fulfill({ status: 409, json: { error: 'changed', by: 'lucia' } });
        });
        await page.route(`**/api/clients/${id}/state`, (r) =>
          r.fulfill({
            json: { tags: { map: '3', rack: 'r', migration: 'm' }, by: {}, others: ['lucia'] },
          }),
        );
        const entry = (at: string, by: string, action: string, what: string[]) => ({
          at: `${day}${at}:00Z`,
          by,
          action,
          what,
        });
        await page.route(`**/api/clients/${id}/history`, (r) =>
          r.fulfill({
            json: {
              entries: [
                entry('09:40', 'lucia', 'map', ['externals', 'links']),
                entry('09:12', 'paolo', 'rack', ['Rack A', 'Rack B']),
                entry('08:55', 'lucia', 'file-corrected', [names[1]!]),
                entry('08:01', 'mario', 'file-added', [names[1]!]),
                entry('08:00', 'mario', 'file-added', [names[0]!]),
                entry('07:50', 'mario', 'created', ['Azienda Esempio']),
              ],
            },
          }),
        );
        await page.reload();
        await page.getByTestId('client-card').click();
        await expect(page.getByTestId('file-item')).toHaveCount(2);
        await expect(page.getByTestId('others')).toBeVisible();
        await page.getByTestId('client-menu').click();
        await page.getByTestId('btn-client-history').click();
        await expect(page.getByTestId('history-entry')).toHaveCount(6);
        await page.waitForTimeout(400);
        await page.screenshot({ path: path('team-history'), style });
        await page.keyboard.press('Escape');

        await page.getByTestId('nav-map').click();
        await renameNode(page, 'NAS', lang === 'it' ? 'NAS dei backup' : 'Backup NAS');
        await expect(page.getByTestId('conflict')).toBeVisible();
        await page.waitForTimeout(400);
        await page.screenshot({ path: path('team-conflict'), style });
        await context.close();
      });
    }
  }
});
