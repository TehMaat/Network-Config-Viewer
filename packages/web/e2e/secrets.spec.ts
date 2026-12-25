import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { loadFiles, openApp, openConfigTab, samplePath, selectFile } from './helpers';

// Passwords, keys and communities are covered on the screen, and only there (#134).

const SWITCH = 'cisco-ios/sw-hq-acc1-c3850-iosxe-16.12-stack.txt';
const KEY = '08045F4B04090C18210202102F3F2D2B3C';

test('covers the secrets on the screen, until they are asked for', async ({ page }) => {
  await openApp(page);
  await loadFiles(page, [samplePath(SWITCH)], 1);
  await openConfigTab(page);
  const editor = page.getByTestId('config-editor');
  await expect(editor).toContainText('enable secret 9 ••••••••');
  await expect(editor).not.toContainText('$9$');

  // One, with a click, and covered again with another.
  const first = editor.getByTestId('secret').first();
  await first.click();
  await expect(editor).toContainText('enable secret 9 $9$');
  await expect(editor).toContainText('privilege 15 secret 9 ••••••••');
  await first.click();
  await expect(editor).not.toContainText('$9$');

  // All, with the switch.
  await page.getByTestId('switch-secrets').check({ force: true });
  await expect(editor.getByTestId('secret')).toHaveCount(0);
  await expect(editor).toContainText('privilege 15 secret 9 $9$');

  // A new page starts again with everything covered.
  await openApp(page);
  await loadFiles(page, [samplePath('juniper/fw-br7-srx340-junos-22.4.txt')], 1);
  await openConfigTab(page);
  await expect(page.getByTestId('switch-secrets')).not.toBeChecked();
  await expect(editor).toContainText('encrypted-password "••••••••"');
});

test('covers them in the comparison of two versions, and never in the file', async ({
  page,
}, info) => {
  // The same switch, with another key of its RADIUS server.
  const text = readFileSync(samplePath(SWITCH), 'utf8');
  const other = info.outputPath('sw-hq-acc1-altra.txt');
  writeFileSync(other, text.replace(` key 7 ${KEY}`, ' key 7 0A1B2C3D4E5F'));
  await openApp(page);
  await loadFiles(page, [samplePath(SWITCH), other], 2);
  await selectFile(page, 'sw-hq-acc1-altra.txt');
  await page.getByTestId('tab-compare').click();
  await page.getByTestId('compare-mode').getByText('Nel testo').click();
  const diff = page.getByTestId('compare-text');
  const removed = diff.locator('.ncv-diff-text[data-kind="removed"]');
  const added = diff.locator('.ncv-diff-text[data-kind="added"]');
  await expect(removed).toHaveText(' key 7 ••••••••');
  await expect(added).toHaveText(' key 7 ••••••••');
  await added.getByTestId('secret').click();
  await expect(diff).toContainText(/key 7 (?:0A1B2C3D4E5F|08045F4B)/);
  await expect(removed).toHaveText(' key 7 ••••••••');
  await diff.getByTestId('switch-secrets').check({ force: true });
  await expect(diff).toContainText(KEY);
  await expect(diff).toContainText('0A1B2C3D4E5F');

  // The choice goes with the page, and the download is always the original.
  await openConfigTab(page);
  await expect(page.getByTestId('config-editor').getByTestId('secret')).toHaveCount(0);
  await page.getByTestId('switch-secrets').uncheck({ force: true });
  const download = page.waitForEvent('download');
  await page.getByTestId('btn-download').click();
  expect(readFileSync(await (await download).path())).toEqual(readFileSync(other));
});
