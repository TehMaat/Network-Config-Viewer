// The encryption of the archive (#139). It closes the whole archive, so these tests have one of
// their own: the app of the server under test, with the archive of a server made here.

import { expect, test, type Page } from '@playwright/test';
import type { FastifyInstance } from 'fastify';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../../server/src/app';
import { gotoApp, loadFiles, sampleBytes, samplePath } from './helpers';

const PASSWORD = 'graffetta batteria cavallo';
const FILE = 'fortigate/fgt-br1-60f-fortios-7.0.conf';

/** The archive, its server that can start again, and what sends the calls to it. */
class Private {
  private app: FastifyInstance | null = null;
  private api = 0;
  private front: Server | null = null;
  url = '';

  constructor(
    private readonly site: URL,
    readonly dataDir = mkdtempSync(join(tmpdir(), 'ncv-enc-')),
  ) {}

  async start() {
    this.app = await buildApp({ dataDir: this.dataDir });
    await this.app.listen({ host: '127.0.0.1', port: 0 });
    this.api = (this.app.server.address() as AddressInfo).port;
    if (this.front) return;
    this.front = createServer((request, response) => {
      const ours = request.url!.startsWith('/api/');
      const call = httpRequest(
        {
          host: ours ? '127.0.0.1' : this.site.hostname,
          port: ours ? this.api : this.site.port,
          method: request.method,
          path: request.url,
          headers: request.headers,
        },
        (answer) => {
          response.writeHead(answer.statusCode!, answer.headers);
          answer.pipe(response);
        },
      );
      call.on('error', () => response.destroy());
      request.pipe(call);
    });
    await new Promise<void>((resolve) => this.front!.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.front.address() as AddressInfo).port}/`;
  }

  /** As after an update of the container. */
  async restart() {
    await this.app?.close();
    await this.start();
  }

  async stop() {
    this.front?.closeAllConnections();
    this.front?.close();
    await this.app?.close();
    rmSync(this.dataDir, { recursive: true, force: true });
  }

  /** Is this text in any file of the disk? */
  has(text: string) {
    return (readdirSync(this.dataDir, { recursive: true }) as string[])
      .map((name) => join(this.dataDir, name))
      .some((path) => statSync(path).isFile() && readFileSync(path).includes(text));
  }
}

const servers: Private[] = [];
async function archive(baseURL: string | undefined) {
  const server = new Private(new URL(baseURL!));
  servers.push(server);
  await server.start();
  return server;
}
test.afterEach(async () => {
  while (servers.length > 0) await servers.pop()!.stop();
});

const newClient = async (page: Page, name: string) => {
  await page.getByTestId('btn-start-new').click();
  await page.getByTestId('input-client-name').fill(name);
  await page.getByTestId('btn-client-confirm').click();
  await expect(page.getByTestId('client-menu')).toHaveAttribute('data-client', name);
};

/** Turns the encryption on, and gives the recovery key. */
async function encrypt(page: Page) {
  await page.getByTestId('client-menu').click();
  await page.getByTestId('btn-encryption').click();
  await expect(page.getByTestId('btn-encrypt')).toBeDisabled();
  await page.getByTestId('input-archive-password').fill(PASSWORD);
  await page.getByTestId('input-archive-again').fill(PASSWORD);
  await page.getByTestId('check-aware').check();
  await page.getByTestId('btn-encrypt').click();
  const key = (await page.getByTestId('recovery-value').innerText()).trim();
  expect(key).toMatch(/^([a-z2-9]{5}-){7}[a-z2-9]{5}$/);
  // It cannot be lost by closing the window.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('recovery-value')).toBeVisible();
  await page.getByTestId('check-recovery').check();
  await page.getByTestId('btn-recovery-done').click();
  await expect(page.getByTestId('encryption-dialog')).toHaveAttribute('data-state', 'open');
  await expect(page.getByTestId('btn-encryption-off')).toBeVisible();
  return key;
}

test('encrypts the archive, which opens with the password after a restart', async ({
  page,
  baseURL,
}) => {
  const server = await archive(baseURL);
  await gotoApp(page, server.url);
  await newClient(page, 'Cliente Cifrato');
  await loadFiles(page, [samplePath(FILE)], 1);
  await expect.poll(() => server.has('FGT-BR1')).toBe(true);

  await gotoApp(page, server.url);
  const recovery = await encrypt(page);
  expect(server.has('FGT-BR1')).toBe(false);
  expect(server.has('Cliente Cifrato')).toBe(false);
  await page.keyboard.press('Escape');

  // After a restart: not even the names of the clients.
  await server.restart();
  await gotoApp(page, server.url);
  await expect(page.getByTestId('archive-closed')).toBeVisible();
  await expect(page.getByText('Cliente Cifrato')).toHaveCount(0);
  await page.getByTestId('input-archive-secret').fill('non è questa');
  await page.getByTestId('btn-archive-open').click();
  await expect(page.getByTestId('encryption-error')).toHaveAttribute(
    'data-error',
    'wrong-password',
  );
  await page.getByTestId('input-archive-secret').fill(PASSWORD);
  await page.getByTestId('btn-archive-open').click();
  await expect(page.getByTestId('client-menu')).toHaveAttribute('data-client', 'Cliente Cifrato');
  await expect(page.getByTestId('file-item')).toHaveCount(1);

  // A restart while someone works: the page stays, and goes on once the archive is open.
  await server.restart();
  await loadFiles(page, [samplePath('cisco-ios/sw-hq-core-c9300-iosxe-17.12-stack.txt')], 2);
  await expect(page.getByTestId('archive-closed')).toBeVisible();
  await page.getByTestId('input-archive-secret').fill(recovery);
  await page.getByTestId('btn-archive-open').click();
  await expect(page.getByTestId('archive-closed')).toHaveCount(0);
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(2);
});

test('restores an encrypted copy in another archive, with its password', async ({
  page,
  baseURL,
}) => {
  const first = await archive(baseURL);
  await gotoApp(page, first.url);
  await newClient(page, 'Cliente Cifrato');
  await loadFiles(page, [samplePath(FILE)], 1);
  await expect.poll(() => first.has('FGT-BR1')).toBe(true);
  await gotoApp(page, first.url);
  await encrypt(page);

  // Another password from now on.
  await page.getByTestId('btn-encryption-password').click();
  await page.getByTestId('input-archive-secret').fill(PASSWORD);
  await page.getByTestId('input-archive-password').fill('una nuova parola segreta');
  await page.getByTestId('input-archive-again').fill('una nuova parola segreta');
  await page.getByTestId('btn-encryption-confirm').click();
  await expect(page.getByTestId('encryption-changed')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByTestId('client-menu').click();
  await page.getByTestId('btn-backup').click();
  const download = page.waitForEvent('download');
  await page.getByTestId('btn-backup-download').click();
  const copy = await (await download).path();

  const second = await archive(baseURL);
  await gotoApp(page, second.url);
  await page.getByTestId('btn-start-backup').click();
  await page.getByTestId('input-restore').setInputFiles({
    name: 'copia.tar.gz',
    mimeType: 'application/gzip',
    buffer: readFileSync(copy),
  });
  await expect(page.getByTestId('backup-locked')).toBeVisible();
  await page.getByTestId('input-archive-secret').fill(PASSWORD);
  await page.getByTestId('btn-restore-locked').click();
  await expect(page.getByTestId('restore-error')).toHaveAttribute('data-error', 'wrong-password');
  await page.getByTestId('input-archive-secret').fill('una nuova parola segreta');
  await page.getByTestId('btn-restore-locked').click();
  await expect(page.getByTestId('restore-restored')).toContainText('Cliente Cifrato');
  const files = (readdirSync(second.dataDir, { recursive: true }) as string[])
    .map((name) => join(second.dataDir, name))
    .filter((path) => statSync(path).isFile());
  expect(files.some((path) => readFileSync(path).equals(sampleBytes(FILE)))).toBe(true);
});

test('removes the encryption with the password', async ({ page, baseURL }) => {
  const server = await archive(baseURL);
  await gotoApp(page, server.url);
  await newClient(page, 'Cliente Cifrato');
  await gotoApp(page, server.url);
  await encrypt(page);
  expect(server.has('Cliente Cifrato')).toBe(false);
  await page.getByTestId('btn-encryption-off').click();
  await page.getByTestId('input-archive-secret').fill(PASSWORD);
  await page.getByTestId('btn-encryption-confirm').click();
  await expect(page.getByTestId('btn-encrypt')).toBeVisible();
  expect(server.has('Cliente Cifrato')).toBe(true);
});

test('who is not an administrator waits, and goes on when the archive is open', async ({
  page,
}) => {
  let state = 'closed';
  await page.route('**/api/session', (r) =>
    r.fulfill({
      json: { mode: 'server', user: { id: 'u1', name: 'elio', role: 'editor' }, pending: [] },
    }),
  );
  await page.route('**/api/encryption', (r) => r.fulfill({ json: { state } }));
  await gotoApp(page);
  await expect(page.getByTestId('archive-closed')).toHaveAttribute('data-role', 'other');
  await expect(page.getByTestId('input-archive-secret')).toHaveCount(0);
  state = 'open';
  await expect(page.getByTestId('empty-state')).toBeVisible();
});
