import { expect, type Page } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SAMPLES_DIR = fileURLToPath(new URL('../../../samples', import.meta.url));

export const samplePath = (rel: string) => join(SAMPLES_DIR, rel);
export const sampleBytes = (rel: string) => readFileSync(samplePath(rel));

/** Every configuration, file of shows and policy of the samples: the whole example client. */
export const clientFiles = (): string[] =>
  [
    'fortigate',
    'fortiswitch',
    'fortimanager',
    'cisco-ios',
    'cisco-sb',
    'cisco-asa',
    'cisco-nxos',
    'aruba-cx',
    'aruba-switch',
    'hpe-comware',
    'aruba-instant',
    'tplink',
    'checkpoint',
    'sophos',
    'juniper',
    'pfsense',
    'opnsense',
    'ubiquiti',
    'show',
  ].flatMap((dir) =>
    readdirSync(join(SAMPLES_DIR, dir), { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => relative(SAMPLES_DIR, join(f.parentPath, f.name))),
  );

export interface Expected {
  kind: string;
  vendor?: string;
  os?: string;
  version?: string;
  build?: string;
  model?: string;
  hostname?: string;
  stack?: number;
  vdoms?: string[];
  commands?: string[];
}

export const expectedDetections = (): Record<string, Expected> =>
  JSON.parse(readFileSync(join(SAMPLES_DIR, 'expected.json'), 'utf8')) as Record<string, Expected>;

/** Paths on disk, or files built in the test. */
export type Upload = string[] | { name: string; mimeType: string; buffer: Buffer }[];

/**
 * Loads the app. Firefox and WebKit move a page with Cross-Origin-Opener-Policy to another
 * process, and their automation can lose that first navigation and wait forever (Mozilla bug
 * 1706353, WebKit bug 233391; Chromium is not affected). The tests wait only for the
 * navigation to start; if it is lost, the page is loaded again, now without a change of
 * process. Every check of the tests stays as it is.
 */
export async function gotoApp(page: Page, url = '/') {
  try {
    return await page.goto(url, { waitUntil: 'commit', timeout: 15_000 });
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('Timeout')) throw error;
    return page.goto(url, { waitUntil: 'commit' });
  }
}

/** Loads the app and waits until it knows whether the archive of the clients is there. */
export async function openApp(page: Page) {
  await gotoApp(page);
  const start = page.getByTestId('empty-state');
  await expect(start).toBeVisible();
  await expect(start).not.toHaveAttribute('data-archive', 'checking');
}

/**
 * Loads files through the hidden file input and waits until the worker has finished; a timeout
 * for many files, where reading them is not what the test measures.
 */
export async function loadFiles(
  page: Page,
  files: Upload,
  expectedItems: number,
  timeout?: number,
) {
  const options = timeout ? { timeout } : undefined;
  await page.getByTestId('file-input').setInputFiles(files);
  await expect(page.getByTestId('file-item')).toHaveCount(expectedItems, options);
  await expect(page.getByTestId('processing')).toHaveCount(0, options);
}

export function fileItem(page: Page, name: string) {
  return page.locator(`[data-testid="file-item"][data-file-name="${name}"]`);
}

export async function selectFile(page: Page, name: string) {
  await fileItem(page, name).click();
  await expect(page.getByTestId('file-title')).toHaveText(name);
}

export const field = (page: Page, name: string) => page.getByTestId(`field-${name}`);

/** Devices read by a driver open on their summary: the text is in the "Config" tab. */
export async function openConfigTab(page: Page) {
  const tab = page.getByTestId('tab-config');
  if ((await tab.count()) > 0) await tab.click();
  await expect(page.getByTestId('config-editor')).toBeVisible();
}
