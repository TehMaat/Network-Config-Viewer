import { expect, test, type Page } from '@playwright/test';
import { loadFiles, openApp, samplePath, selectFile } from './helpers';

// A FortiSwitch read on the switch itself (#41): standalone, as a switch of its own, or managed
// by a FortiGate, joined to the switch of the FortiGate with the ports set differently said.
const DC = 'fortigate/fgt-dc-120g-fortios-8.0-vdom.conf';
const FSW_DC = 'fortiswitch/fsw-dc-01-124f-fortiswitchos-7.6.conf';
const FSW_DC_SESSION = 'show/fsw-dc-01_sessione.txt';
const CAMPUS = 'fortigate/fgt-campus-200f-fortios-7.6.conf';
const CAMPUS_SESSION = 'show/fgt-campus_sessione.txt';
const OWN = 'fortiswitch/fsw-campus-01-248e-fortiswitchos-7.6.conf';
const CAMPUS2_SESSION = 'show/fsw-campus-02_sessione.txt';
const fileName = (rel: string) => rel.split('/').at(-1)!;

const linkRow = (page: Page, ...texts: string[]) => {
  let row = page.getByTestId('row-links');
  for (const text of texts) row = row.filter({ hasText: text });
  return row;
};

const managedItem = (page: Page, hostname: string) =>
  page.locator(`[data-testid="managed-item"][data-device="${hostname}"]`);

test('reads a standalone FortiSwitch as a switch, with its shows and its cable', async ({
  page,
}) => {
  await openApp(page);
  await loadFiles(page, [DC, FSW_DC, FSW_DC_SESSION].map(samplePath), 3);
  await selectFile(page, fileName(FSW_DC));
  // The views of a switch, not of a firewall.
  await expect(page.getByTestId('tab-ports')).toBeVisible();
  await expect(page.getByTestId('tab-policies')).toHaveCount(0);
  await expect(page.getByTestId('summary-management')).toContainText('10.40.100.2');

  // The ports with their VLANs, and the MACs of the shows of the switch.
  await page.getByTestId('tab-ports').click();
  await page.locator('[data-testid="port"][data-name="port1"]').click();
  await expect(page.getByTestId('port-macs')).toContainText('1 MAC');
  await page.getByTestId('port-macs').getByTestId('btn-show-source').first().click();
  await expect(page.getByTestId('file-title')).toHaveText(fileName(FSW_DC_SESSION));

  // On the map: the cable to the FortiGate, from the description and verified by LLDP.
  await page.getByTestId('nav-map').click();
  await expect(page.getByTestId('map-canvas')).toBeVisible();
  await expect(page.locator('[data-testid="map-device"][data-device="FSW-DC-01"]')).toBeVisible();
  await linkRow(page, 'FGT-DC', 'FSW-DC-01', 'port28').click();
  const panel = page.getByTestId('map-link-panel');
  await expect(panel).toHaveAttribute('data-kind', 'cable');
  await expect(panel.getByTestId('map-link-verified')).toBeVisible();
  await expect(panel.locator('[data-testid="map-source"][data-kind="lldp"]')).toBeVisible();
});

test('joins the configuration of a managed switch to its FortiGate, and says the differences', async ({
  page,
}) => {
  await openApp(page);
  await loadFiles(page, [CAMPUS, CAMPUS_SESSION, OWN, CAMPUS2_SESSION].map(samplePath), 4);

  // The shows taken on FSW-CAMPUS-02 go with the switch of the FortiGate.
  await selectFile(page, fileName(CAMPUS2_SESSION));
  await expect(page.getByTestId('show-device')).toHaveAttribute('data-device', 'FSW-CAMPUS-02');
  await page.getByTestId('btn-open-device').click();
  const view = page.getByTestId('managed-switch-view');
  await expect(view).toHaveAttribute('data-serial', 'S248EPTF20000002');
  await view.getByTestId('tab-summary').click();
  await expect(view.getByTestId('managed-own')).toContainText('Solo la config del FortiGate');

  // FSW-CAMPUS-01: the switch of the FortiGate, with its own configuration beside.
  await selectFile(page, fileName(CAMPUS));
  await managedItem(page, 'FSW-CAMPUS-01').click();
  await expect(view).toHaveAttribute('data-serial', 'S248EPTF20000001');
  await view.getByTestId('tab-summary').click();
  const summary = view.getByTestId('managed-summary');
  await expect(view.getByTestId('managed-own')).toContainText(fileName(OWN));
  // The ports stay the ones of the FortiGate; the two that differ are problems.
  const problems = summary.getByTestId('summary-problems');
  const vlans = problems.locator('[data-testid="problem"][data-code="fortiswitch-vlans"]');
  await expect(vlans.getByTestId('problem-title')).toHaveText(
    'FSW-CAMPUS-01 port5: VLAN diverse tra FGT-CAMPUS e la config dello switch',
  );
  await expect(vlans.getByTestId('problem-why')).toContainText(
    'Per FGT-CAMPUS la porta ha senza tag la VLAN 20 e con tag —; nella config presa sullo switch ha senza tag 10 e con tag 20',
  );
  await expect(
    problems.locator('[data-testid="problem"][data-code="fortiswitch-status"]'),
  ).toContainText('port50: spenta per FGT-CAMPUS, accesa nella config dello switch');
  // The lines of the two configurations.
  const own = vlans.getByTestId('map-evidence').last();
  await expect(own).toContainText('config dello switch FSW-CAMPUS-01');
  await own.click();
  await expect(page.getByTestId('file-title')).toHaveText(fileName(OWN));
  await expect(page.locator('.cm-activeLine')).toContainText('port5');

  // The own configuration is not a device of its own: one FSW-CAMPUS-01 on the map.
  await page.getByTestId('nav-map').click();
  await expect(page.getByTestId('map-canvas')).toBeVisible();
  await expect(page.getByTestId('map-summary')).toHaveText(
    /^3 apparati in 1 sito, \d+ collegamenti$/,
  );
  await expect(page.locator('[data-testid="map-device"][data-device="FSW-CAMPUS-01"]')).toHaveCount(
    1,
  );
  // Back to the switch: its own configuration opens from its page.
  await selectFile(page, fileName(CAMPUS));
  await managedItem(page, 'FSW-CAMPUS-01').click();
  await view.getByTestId('tab-summary').click();
  await view.getByTestId('btn-open-own').click();
  await expect(page.getByTestId('file-title')).toHaveText(fileName(OWN));
});
