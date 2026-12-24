// How a controller of TP-Link Omada answers to its Open API (#116), with what is in the samples: on
// a server or a controller of its own, and in the cloud.

import { answersOf, type Answer, type Asked } from './fake-api.js';
import { sample } from './fake-fortinet.js';

export const LOG = sample('omada/er-br13_api.txt');
export const OMADA_ID = /openapi\/v1\/(\w+)\//.exec(LOG)![1]!;
export const SITE = /sites\/(\w+)\//.exec(LOG)![1]!;
export const BASE = `/openapi/v1/${OMADA_ID}`;
/** By the whole call: "/openapi/v1/…/devices?page=1&pageSize=100". */
export const OMADA = new Map(
  [...answersOf(LOG)].map(([call, body]) => [call.replace(/^GET /, ''), body]),
);

const TOKEN = 'AT-inventato-0123456789';
export const application = { user: 'id-di-esempio', password: 'segreto-di-esempio' };
export const ok = (result: unknown) => ({
  body: JSON.stringify({ errorCode: 0, msg: 'Success.', result }),
});
export const no = (errorCode: number, msg = 'Error') => ({
  body: JSON.stringify({ errorCode, msg }),
});
/** One page of a list, as it was asked for. */
export const page = (path: string, rows: readonly unknown[]) => {
  const query = new URLSearchParams(path.split('?')[1]);
  const [n, size] = [Number(query.get('page')), Number(query.get('pageSize'))];
  return ok({
    totalRows: rows.length,
    currentPage: n,
    currentSize: size,
    data: rows.slice((n - 1) * size, n * size),
  });
};

export type More = (path: string, asked: Asked) => Answer | undefined;

/** The Open API: the same of a controller and of the cloud. */
function openApi(asked: Asked): Answer {
  const { path, method, body } = asked;
  if (path === '/openapi/authorize/token?grant_type=client_credentials' && method === 'POST') {
    const said = JSON.parse(body) as Record<string, string>;
    const right =
      said.omadacId === OMADA_ID &&
      said.client_id === application.user &&
      said.client_secret === application.password;
    return right
      ? ok({
          accessToken: TOKEN,
          tokenType: 'bearer',
          expiresIn: 7200,
          refreshToken: 'RT-inventato',
        })
      : no(-44106, 'The client id or client secret is invalid');
  }
  if (asked.authorization !== `AccessToken=${TOKEN}`) return no(-44113, 'Invalid access token');
  if (path.startsWith(`${BASE}/sites?`)) return page(path, [{ siteId: SITE, name: 'Filiale 13' }]);
  const known = OMADA.get(path);
  if (known) return { body: known };
  // A call this version does not have, or a list with nothing in it.
  return /\/v2\/.*lan-networks|\/v3\/(?!.*lan-networks)/.test(path)
    ? no(-1600, 'Unsupported request path.')
    : page(path, []);
}

/** The software on a server, or a hardware controller. */
export function omadaController(more: More = () => undefined) {
  return (asked: Asked): Answer => {
    const own = more(asked.path, asked);
    if (own) return own;
    if (asked.path === '/api/info') {
      return ok({ controllerVer: '5.15.20.20', apiVer: '3', type: 1, omadacId: OMADA_ID });
    }
    if (!asked.path.startsWith('/openapi/')) return { status: 404, body: '<html>' };
    return openApi(asked);
  };
}

/** The cloud: it does not say who the controllers are. */
export const omadaCloud =
  (more: More = () => undefined) =>
  (asked: Asked): Answer =>
    more(asked.path, asked) ??
    (asked.path.startsWith('/openapi/') ? openApi(asked) : { status: 404, body: '' });
