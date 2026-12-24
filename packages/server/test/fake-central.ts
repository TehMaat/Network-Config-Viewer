// How Aruba Central answers (#120): who gives the tokens, the lists of the monitoring and the show
// commands, which a device runs while it is asked how it is going. The devices are those of the
// samples: two switches of two families, a cluster of Instant and a site with AOS 10.

import { BRANDS } from './brands.js';
import { answersOf, type Answer, type Asked } from './fake-api.js';
import { sample } from './fake-fortinet.js';

export const LOG = sample('aruba-central/stabilimento_api.txt');
const MONITORING = new Map([...answersOf(LOG)].map(([call, body]) => [call.slice(4), body]));

export const SECRET = { user: 'applicazione-di-esempio', password: 'segreto-di-esempio' };
export const TOKEN = 'gettone-di-central';
export const [PLANT, BRANCH4, BRANCH5] = [
  '5000000000000050',
  '5000000000000004',
  '5000000000000005',
];
export const STACK = '090064e8-818ee000';

export const ok = (value: unknown, status = 200): Answer => ({
  status,
  body: JSON.stringify(value),
});
export const no = (status: number, headers = {}): Answer => ({
  status,
  headers,
  body: JSON.stringify({ httpStatusCode: status, message: 'Error' }),
});
const page = (items: unknown[]) => ({
  items,
  count: items.length,
  total: items.length,
  next: null,
});

const device = (
  deviceType: string,
  serialNumber: string,
  deviceName: string,
  firmwareVersion: string,
  [siteId, siteName]: [string, string],
  more: object = {},
) => ({
  serialNumber,
  deviceName,
  deviceType,
  firmwareVersion,
  siteId,
  siteName,
  status: 'ONLINE',
  ...more,
});
const plant: [string, string] = [PLANT!, 'Stabilimento'];
const branch4: [string, string] = [BRANCH4!, 'Filiale 4'];
const branch5: [string, string] = [BRANCH5!, 'Filiale 5'];

const cx = device('SWITCH', 'CNSTSW0021', 'SW-ST-ACC1', 'FL.10.13.1050', plant, {
  switchType: 'cx',
  stackId: null,
});
const stack = { switchType: 'pvos', stackId: STACK, deployment: 'Stack' };
const aosS = [1, 2].map((n) =>
  device('SWITCH', `CNB4SW000${n}`, 'SW-BR4-ACC', 'WC.16.11.0021', branch4, stack),
);
const off = device('SWITCH', 'CNB4SW0009', 'SW-BR4-MAG', 'YA.16.11.0021', branch4, {
  status: 'Offline',
  switchType: 'pvos',
});
const cluster = { clusterName: 'IAP-BR5' };
export const SWITCHES = [cx, ...aosS, off];
export const DEVICES = [
  ...SWITCHES,
  device('ACCESS_POINT', 'CNSTAP0001', 'AP-ST-01', '10.7.2.0_91234', plant),
  device('ACCESS_POINT', 'CNSTAP0002', 'AP-ST-02', '10.7.2.0_91234', plant),
  device('ACCESS_POINT', 'CNSTAP0003', 'AP-ST-03', '10.7.2.0_91234', plant, { status: 'OFFLINE' }),
  device('ACCESS_POINT', 'CNB5AP0001', 'AP-BR5-01', '8.10.0.6_88888', branch5, cluster),
  device('ACCESS_POINT', 'CNB5AP0002', 'AP-BR5-02', '8.10.0.6_88888', branch5, cluster),
  device('GATEWAY', 'CNSTGW0001', 'GW-ST-01', '10.7.2.0_91234', plant),
];
const CLUSTERS = [
  {
    clusterId: 'c5',
    clusterName: 'IAP-BR5',
    siteId: BRANCH5,
    siteName: 'Filiale 5',
    conductorDeviceName: 'AP-BR5-01',
    conductorSerialNumber: 'CNB5AP0001',
    firmwareVersion: '8.10.0.6_88888',
  },
];

const outputsOf = (name: string) =>
  BRANDS.find((b) => b.name === name)!.options.outputs as Record<string, string>;
/** What each device writes, and how it says that it does not know a command. */
export const RUNS: Record<string, { outputs: Record<string, string>; unknown: string }> = {
  'cx/CNSTSW0021': { outputs: outputsOf('SW-ST-ACC1'), unknown: 'Invalid input: vsx' },
  [`aos-s/${STACK}`]: { outputs: outputsOf('SW-BR4-ACC'), unknown: 'Invalid input: stacking' },
  'aps/CNB5AP0001': { outputs: outputsOf('AP-BR5-01'), unknown: '% Parse error' },
};
/** What a CX lets run, as an example: the real list is not published. */
export const ALLOWED = Object.keys(RUNS['cx/CNSTSW0021']!.outputs);
/** An access point writes the command and the time above what it answers. */
export const header = (command: string) =>
  `\r\n\r\n## Command: ${command} - Thu Dec 24 09:39:02 2026\r\n${'='.repeat(52)}\r\n\r\nThu Dec 24 09:39:02.313 2026\r\n`;

export type More = (path: string, asked: Asked) => Answer | undefined;

export function central(more: More = () => undefined, { polls = 1 } = {}) {
  const tasks = new Map<string, { device: string; commands: string[]; left: number }>();
  return (asked: Asked): Answer => {
    const { path, method, body, headers } = asked;
    const own = more(path, asked);
    if (own) return own;
    if (headers.host === 'sso.common.cloud.hpe.com') {
      const form = Object.fromEntries(new URLSearchParams(body));
      const right = form.client_id === SECRET.user && form.client_secret === SECRET.password;
      if (method !== 'POST' || path !== '/as/token.oauth2') return no(404);
      if (form.grant_type !== 'client_credentials' || !right)
        return { status: 401, body: '{"error":"invalid_client"}' };
      return ok({ access_token: TOKEN, token_type: 'Bearer', expires_in: 7199 });
    }
    if (asked.authorization !== `Bearer ${TOKEN}`) return no(401);
    if (path === '/network-monitoring/v1/devices?limit=1000') return ok(page(DEVICES));
    if (path === '/network-monitoring/v1/switches?limit=1000') return ok(page(SWITCHES));
    if (path === '/network-monitoring/v1/swarms?limit=1000') return ok(page(CLUSTERS));
    const told = MONITORING.get(path);
    if (told) return { body: told };
    const [, target = '', what = '', task = ''] =
      /^\/network-troubleshooting\/v1\/([\w-]+\/[\w-]+)\/(show-commands|showCommands)(?:\/async-operations\/([\w-]+))?$/.exec(
        path,
      ) ?? [];
    const run = RUNS[target];
    if (!run) return no(404);
    if (what === 'show-commands' && target.startsWith('cx/')) {
      const commands = ALLOWED.map((command) => ({ command }));
      return ok([{ categoryName: 'Esempio', count: commands.length, commands }]);
    }
    if (what === 'showCommands' && method === 'POST') {
      const { commands } = JSON.parse(body) as { commands: string[] };
      if (commands.length > 20 || commands.some((c) => !c.startsWith('show '))) return no(400);
      const id = `0b5c1d2e-0000-4000-8000-${String(tasks.size + 1).padStart(12, '0')}`;
      tasks.set(id, { device: target, commands, left: polls });
      const location = `/network-troubleshooting/v1/${target}/showCommands/async-operations/${id}`;
      return ok({ location, status: 'INITIATED', startTime: '2026-12-24T09:39:00Z' }, 202);
    }
    const started = tasks.get(task);
    if (started?.device !== target) return no(404);
    if (started.left-- > 0)
      return ok({ status: 'RUNNING', progressPercent: 50, startTime: '', output: null });
    const results = started.commands.map((command) => ({
      command,
      output: `${target.startsWith('aps/') ? header(command) : ''}${run.outputs[command] ?? run.unknown}`,
    }));
    return ok({
      status: 'COMPLETED',
      progressPercent: 100,
      failReason: null,
      output: { commands: started.commands, results },
    });
  };
}
