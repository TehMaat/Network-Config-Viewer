// A switch that answers over SSH on this machine (#108), at an address that the app also reaches
// from its container.

import { expect, type Page } from '@playwright/test';
import { networkInterfaces } from 'node:os';
import { fakeDevice, outputsOf, type FakeOptions } from '../../server/test/fake-device';
import { sampleBytes } from './helpers';

export const address = () => {
  const own = Object.values(networkInterfaces())
    .flat()
    .find((a) => a && !a.internal && a.family === 'IPv4');
  if (!own) throw new Error('This machine has no address but its own');
  return own.address;
};

export async function switchBr1(more: Partial<FakeOptions> = {}) {
  const text = (path: string) => sampleBytes(path).toString('latin1');
  const outputs: Record<string, string> = {
    ...outputsOf(text('show/sw-br1-acc_sessione.txt'), 'SW-BR1-ACC'),
    'show running-config': text('cisco-ios/sw-br1-acc-c2960x-ios-15.2-stack.txt'),
  };
  const device = await fakeDevice({
    prompt: 'SW-BR1-ACC',
    outputs,
    noPages: 'terminal length 0',
    host: '0.0.0.0',
    ...more,
  });
  // The outputs can change between two readings.
  return { ...device, outputs, address: address() };
}

/** What the switch says of a port from now on. */
export function setPort(device: { outputs: Record<string, string> }, name: string, up: boolean) {
  const command = 'show interfaces status';
  const line = new RegExp(
    `^(${name.replaceAll('/', '\\/')}\\s.*?)(connected   |notconnect  )`,
    'm',
  );
  expect(device.outputs[command]).toMatch(line);
  device.outputs[command] = device.outputs[command]!.replace(
    line,
    (_, start: string) => start + (up ? 'connected   ' : 'notconnect  '),
  );
}

/** Opens the devices of the client and adds one. */
export async function addDevice(
  page: Page,
  name: string,
  device: { address: string; port: number },
  /** What to search in the list of the systems, and its whole name. */
  system?: [search: string, name: string],
) {
  await page.getByTestId('client-menu').click();
  await page.getByTestId('btn-client-devices').click();
  await page.getByTestId('btn-live-add').click();
  await page.getByTestId('input-device-name').fill(name);
  await page.getByTestId('input-device-host').fill(device.address);
  await page.getByTestId('input-device-port').fill(String(device.port));
  if (system) {
    await page.getByTestId('select-device-kind').fill(system[0]);
    await page.getByRole('option', { name: system[1], exact: true }).click();
  }
  await page.getByTestId('btn-device-save').click();
  await expect(row(page, name)).toBeVisible();
}

export const row = (page: Page, name: string) =>
  page.locator(`[data-testid="live-device"][data-name="${name}"]`);
