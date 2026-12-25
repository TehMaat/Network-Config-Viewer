import { expect, test, type Page } from '@playwright/test';
import { openApp, samplePath } from './helpers';

// The sockets of the patch panels (#32): every socket linked to a port of a switch, or free;
// proposals from the descriptions of the ports and from the order in the rack, never taken
// without a confirmation; any port chosen by hand; what the shows see on the port; the survey
// kept in the client.

async function exampleClient(page: Page) {
  await openApp(page);
  await page.getByTestId('btn-start-import').click();
  await page.getByTestId('client-import-input').setInputFiles(samplePath('cliente-esempio.zip'));
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(83);
  await page.getByTestId('nav-rack').click();
  await expect(page.getByTestId('rack-view')).toBeVisible();
}

const panel = (page: Page, name: string) =>
  page.locator(`[data-testid="rack-item"][data-name="${name}"]`);
const socket = (page: Page, name: string, n: number) =>
  panel(page, name).locator(`[data-testid="rack-socket"][data-n="${n}"]`);

/** The racks of the client are written when the server has answered. */
const racksSaved = (page: Page) =>
  page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith('/racks'));

test('shows the sockets of the example client and what is on their ports', async ({ page }) => {
  await exampleClient(page);
  await page.locator('[data-testid="rack-tab"][data-rack="Piano 1"]').click();
  // Linked, free, to survey with proposals.
  await expect(socket(page, 'PP-1C', 1)).toHaveAttribute('data-state', 'linked');
  await expect(socket(page, 'PP-1C', 9)).toHaveAttribute('data-state', 'free');
  await expect(socket(page, 'PP-1C', 11)).toHaveAttribute('data-state', 'proposed');
  // The survey of the panel, from its detail.
  await panel(page, 'PP-1C').click({ position: { x: 5, y: 5 } });
  await expect(page.getByTestId('rack-survey-summary')).toHaveText(
    '9 collegate · 1 libere · 14 da rilevare (14 con proposte)',
  );
  await expect(page.locator('[data-testid="rack-survey-row"][data-status="linked"]')).toHaveCount(
    9,
  );

  // A linked socket: the port, its VLAN, a link to the device; without shows, nothing more.
  await socket(page, 'PP-1C', 3).click();
  const detail = page.getByTestId('rack-socket-panel');
  await expect(detail).toHaveAttribute('data-n', '3');
  await expect(page.getByTestId('rack-socket-status')).toHaveText('Collegata');
  await expect(page.getByTestId('rack-port-on-site')).toContainText('PDL-203');
  await expect(page.getByTestId('rack-port-on-site')).toContainText('VLAN 10');
  await expect(page.getByTestId('rack-port-no-state')).toBeVisible();
  await expect(page.getByTestId('rack-socket-proposals')).toHaveCount(0);
  await page.getByTestId('btn-socket-open').click();
  await expect(page.getByTestId('file-title')).toHaveText('sw-hq-acc3-c1300-48p-4.1-stack.txt');
  await expect(page.getByTestId('port-detail')).toHaveAttribute(
    'data-name',
    'GigabitEthernet2/0/3',
  );
});

test('a socket of a branch: MAC table, PoE and the proposals confirmed', async ({ page }) => {
  await exampleClient(page);
  await page.locator('[data-testid="rack-site"][data-site="Filiale 1"]').click();
  await socket(page, 'PP-F1', 1).click();
  // The phone on the port, from the shows of the switch.
  await expect(page.getByTestId('rack-port-mac')).toHaveText([
    '00:00:5e:00:53:40 · VLAN 10',
    '00:00:5e:00:53:41 · VLAN 20',
  ]);
  await expect(page.getByTestId('rack-port-on-site')).toContainText('IP Phone 7841');
  // A port without MACs says so.
  await page.getByTestId('btn-socket-next').click();
  await page.getByTestId('btn-socket-next').click();
  await expect(page.getByTestId('rack-socket-panel')).toHaveAttribute('data-n', '3');
  await expect(page.getByTestId('rack-port-on-site')).toContainText('Nessun MAC visto');

  // A socket to survey: the proposal from the description, confirmed by hand.
  await socket(page, 'PP-F1', 5).click();
  await expect(page.getByTestId('rack-socket-status')).toHaveText('Da rilevare');
  const proposal = page.getByTestId('rack-socket-proposal').first();
  await expect(proposal).toHaveAttribute('data-device', 'SW-BR1-ACC');
  await expect(proposal).toHaveAttribute('data-port', 'GigabitEthernet1/0/5');
  await expect(proposal).toHaveAttribute('data-reason', 'label');
  let saved = racksSaved(page);
  await proposal.getByTestId('btn-socket-confirm').click();
  await saved;
  await expect(page.getByTestId('rack-socket-status')).toHaveText('Collegata');
  await expect(socket(page, 'PP-F1', 5)).toHaveAttribute('data-state', 'linked');

  // The rest, all at once from the survey.
  await page.getByTestId('btn-socket-back').click();
  await expect(page.getByTestId('btn-survey-confirm-descriptions')).toHaveText(
    'Conferma 19 proposte dalle descrizioni',
  );
  saved = racksSaved(page);
  await page.getByTestId('btn-survey-confirm-descriptions').click();
  await saved;
  await expect(page.getByTestId('rack-survey-summary')).toHaveText(
    '24 collegate · 0 libere · 0 da rilevare (0 con proposte)',
  );
  await expect(page.getByTestId('btn-survey-confirm-descriptions')).toHaveCount(0);

  // Kept in the client. The list on the left moves until every file is back: a click before that
  // can land on something else.
  await page.reload();
  await expect(page.locator('[data-testid="file-item"][data-saved="yes"]')).toHaveCount(83);
  await page.getByTestId('nav-rack').click();
  await page.locator('[data-testid="rack-site"][data-site="Filiale 1"]').click();
  await expect(socket(page, 'PP-F1', 24)).toHaveAttribute('data-state', 'linked');
});

test('any port by hand, a free socket, labels in sequence and the problems', async ({ page }) => {
  await exampleClient(page);
  // The panel of the server room has nothing surveyed: the order with the core proposes.
  await panel(page, 'PP-A').click({ position: { x: 5, y: 5 } });
  await expect(page.getByTestId('rack-survey-summary')).toContainText('0 collegate');
  // Labels in sequence.
  await page.getByTestId('rack-survey-prefix').fill('A-');
  await page.getByTestId('rack-survey-first').fill('101');
  let saved = racksSaved(page);
  await page.getByTestId('btn-survey-labels').click();
  await saved;
  await expect(page.locator('[data-testid="rack-survey-row"][data-n="24"] td').nth(1)).toHaveText(
    'A-124',
  );

  // A port of another site, chosen by hand.
  await page.locator('[data-testid="rack-survey-row"][data-n="1"]').click();
  await expect(page.getByTestId('rack-socket-label')).toHaveValue('A-101');
  await page.getByTestId('rack-socket-port').click();
  await page.getByTestId('rack-socket-port').fill('GigabitEthernet1/0/48');
  saved = racksSaved(page);
  await page.getByRole('option', { name: 'GigabitEthernet1/0/48' }).first().click();
  await saved;
  await expect(page.getByTestId('rack-socket-status')).toHaveText('Collegata');
  await expect(socket(page, 'PP-A', 1)).toHaveAttribute('data-state', 'linked');

  // The same port on a second socket: a problem, until one of the two is free.
  const port = await page.getByTestId('rack-port-on-site').getAttribute('data-port');
  const device = await page.getByTestId('rack-port-on-site').getAttribute('data-device');
  await page.getByTestId('btn-socket-next').click();
  await page.getByTestId('rack-socket-port').click();
  await page.getByTestId('rack-socket-port').fill(port!);
  saved = racksSaved(page);
  await page
    .getByRole('group', { name: device! })
    .getByRole('option', { name: port! })
    .first()
    .click();
  await saved;
  await expect(page.getByTestId('rack-socket-problem')).toBeVisible();
  // Listed with the problems of the rack too; a click opens the socket.
  await page.getByTestId('btn-socket-back').click();
  await page.getByTestId('btn-rack-item-close').click();
  const problems = page.locator('[data-testid="rack-problem"][data-kind="socket-port-twice"]');
  await expect(problems).toHaveCount(2);
  await problems.filter({ hasText: 'presa 2' }).click();
  await expect(page.getByTestId('rack-socket-panel')).toHaveAttribute('data-n', '2');
  saved = racksSaved(page);
  await page.getByTestId('btn-socket-free').click();
  await saved;
  await expect(page.getByTestId('rack-socket-status')).toHaveText('Libera');
  await expect(socket(page, 'PP-A', 2)).toHaveAttribute('data-state', 'free');
  await expect(page.getByTestId('rack-socket-problem')).toHaveCount(0);

  // Back to "to survey".
  saved = racksSaved(page);
  await page.getByTestId('btn-socket-unknown').click();
  await saved;
  await expect(socket(page, 'PP-A', 2)).not.toHaveAttribute('data-state', 'free');
});
