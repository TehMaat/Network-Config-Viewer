// How a UniFi Network application answers to its API (#114), with what is in the samples: on a
// console, on a server of its own, and from the cloud.

import { answersOf, type Answer, type Asked } from './fake-api.js';
import { sample } from './fake-fortinet.js';

export const LOG = sample('unifi-api/ucg-br11_api.txt');
const ON_CONSOLE = '/proxy/network';
/** By the path without what comes before it: "/api/s/default/stat/device". */
export const UNIFI = new Map(
  [...answersOf(LOG)].map(([call, body]) => [call.replace(`GET ${ON_CONSOLE}`, ''), body]),
);

export const KEY = 'chiave-inventata-0123456789';
export const reader = { user: 'lettura', password: 'segreta-del-controller' };
export const withKey = { user: '', password: KEY };
export const ok = (data: unknown) => ({ body: JSON.stringify({ meta: { rc: 'ok' }, data }) });
const no = (msg: string, status = 400) => ({
  status,
  body: JSON.stringify({ meta: { rc: 'error', msg }, data: [] }),
});
const SITES = [{ _id: '656000000000000000b11000', name: 'default', desc: 'Filiale 11' }];

type More = (path: string, asked: Asked) => Answer | undefined;

/** The application: "path" is without what comes before it. */
function network(path: string, asked: Asked, more: More): Answer {
  const own = more(path, asked);
  if (own) return own;
  if (path === '/api/self/sites') return ok(SITES);
  const body = UNIFI.get(path);
  if (body) return { body };
  return path.startsWith('/v2/') ? { status: 404, body: '' } : ok([]);
}

const signedIn = (asked: Asked) =>
  asked.headers.cookie === 'TOKEN=sessione-1' || asked.headers['x-api-key'] === KEY;

/** A gateway or a console, with the application behind "/proxy/network". */
export function unifiConsole(more: More = () => undefined) {
  return (asked: Asked): Answer => {
    const own = more(asked.path, asked);
    if (own) return own;
    if (asked.path === '/') return { headers: { 'content-type': 'text/html' }, body: '<html>' };
    if (asked.path === '/api/auth/login') {
      const { username, password } = JSON.parse(asked.body) as Record<string, string>;
      if (username !== reader.user || password !== reader.password) {
        return { status: 403, body: '{"code":"AUTHENTICATION_FAILED_INVALID_CREDENTIALS"}' };
      }
      return {
        headers: { 'set-cookie': 'TOKEN=sessione-1; path=/; httponly', 'x-csrf-token': 'csrf-1' },
        body: '{"username":"lettura"}',
      };
    }
    if (!signedIn(asked)) return { status: 401, body: '{"code":"UNAUTHORIZED"}' };
    if (asked.path === '/api/auth/logout') {
      return asked.headers['x-csrf-token'] === 'csrf-1'
        ? { body: '{}' }
        : { status: 403, body: '{}' };
    }
    if (!asked.path.startsWith(ON_CONSOLE)) return { status: 404, body: '' };
    return network(asked.path.slice(ON_CONSOLE.length), asked, more);
  };
}

/** The application installed on a server. */
export function unifiServer(more: More = () => undefined) {
  return (asked: Asked): Answer => {
    if (asked.path === '/') return { status: 302, headers: { location: '/manage' }, body: '' };
    if (asked.path === '/api/login') {
      const { username, password } = JSON.parse(asked.body) as Record<string, string>;
      return username === reader.user && password === reader.password
        ? { ...ok([]), headers: { 'set-cookie': ['unifises=sessione-2; Path=/', 'csrf_token=x'] } }
        : no('api.err.Invalid');
    }
    if (asked.headers.cookie !== 'unifises=sessione-2; csrf_token=x') {
      return no('api.err.LoginRequired', 401);
    }
    return network(asked.path, asked, more);
  };
}

export const CONSOLES = [
  { id: 'C0A80B01:1111', reportedState: { name: 'UCG-BR11', hostname: 'ucg-br11' } },
  { id: 'C0A80C01:2222', reportedState: { hostname: 'UDM-BR12' } },
];

/** The cloud, with the consoles in two pages. */
export function unifiCloud(more: More = () => undefined, consoles = CONSOLES) {
  return (asked: Asked): Answer => {
    if (asked.headers['x-api-key'] !== KEY) return { status: 401, body: '{"code":"unauthorized"}' };
    const own = more(asked.path, asked);
    if (own) return own;
    if (asked.path === '/v1/hosts') {
      return {
        body: JSON.stringify({
          data: consoles.slice(0, 1),
          httpStatusCode: 200,
          ...(consoles.length > 1 ? { nextToken: 'pagina 2' } : {}),
        }),
      };
    }
    if (asked.path === '/v1/hosts?nextToken=pagina+2') {
      return { body: JSON.stringify({ data: consoles.slice(1), httpStatusCode: 200 }) };
    }
    const console = /^\/v1\/connector\/consoles\/([^/]+)\/proxy\/network(\/.*)$/.exec(asked.path);
    if (console?.[1] !== CONSOLES[0]!.id) return { status: 404, body: '' };
    return network(console[2]!, asked, more);
  };
}
