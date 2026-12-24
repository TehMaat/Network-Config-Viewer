// How the Dashboard API of Meraki answers (#118), with the two networks that are in the samples.

import { answersOf, type Answer, type Asked } from './fake-api.js';
import { sample } from './fake-fortinet.js';

export const LOGS = {
  'Filiale-14': sample('meraki/filiale-14_api.txt'),
  'Filiale-15': sample('meraki/filiale-15_api.txt'),
};
/** By the whole call: "/api/v1/networks/…/clients?perPage=1000". */
export const MERAKI = new Map(
  Object.values(LOGS).flatMap((log) =>
    [...answersOf(log)].map(([call, body]) => [call.replace(/^GET /, ''), body] as const),
  ),
);
export const BASE = '/api/v1';
export const ORGANIZATION = /organizations\/(\d+)\//.exec(LOGS['Filiale-14'])![1]!;
const networkOf = (log: string) => /networks\/(L_\d+)\n/.exec(log)![1]!;
export const [HUB, SPOKE] = Object.values(LOGS).map(networkOf) as [string, string];
export const KEY = 'chiave-api-di-esempio';

export const ok = (value: unknown, headers = {}) => ({ body: JSON.stringify(value), headers });
export const no = (status: number, message = 'Error', headers = {}) => ({
  status,
  headers,
  body: JSON.stringify({ errors: [message] }),
});
export const NETWORKS = [
  { id: HUB, name: 'Filiale 14', productTypes: ['appliance', 'switch', 'wireless'] },
  { id: SPOKE, name: 'Filiale 15', productTypes: ['appliance', 'switch'] },
  { id: 'N_1', name: 'Telecamere', productTypes: ['camera', 'sensor'] },
];

export type More = (path: string, asked: Asked) => Answer | undefined;

export function dashboard(more: More = () => undefined) {
  return (asked: Asked): Answer => {
    const { path } = asked;
    if (asked.authorization !== `Bearer ${KEY}`) return no(401, 'Invalid API key');
    const own = more(path, asked);
    if (own) return own;
    if (path === `${BASE}/organizations`)
      return ok([{ id: ORGANIZATION, name: 'Azienda Esempio' }]);
    if (path === `${BASE}/organizations/${ORGANIZATION}/networks?perPage=1000`) return ok(NETWORKS);
    const body = MERAKI.get(path);
    return body ? { body } : no(400, 'This network does not support it');
  };
}
