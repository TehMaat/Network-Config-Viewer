// Protections of a server that holds the files of the clients, on the user's computer or for a
// team (#104).
//
// - Only its own names are accepted (those of this computer, or the name of the server): a page
//   of another site cannot reach the server by pointing one of its own names to it (DNS
//   rebinding).
// - Behind a reverse proxy, only what reached the proxy over HTTPS.
// - Every change needs a header that a page of another site cannot send without the
//   permission of the server (a CORS preflight), and the server never gives it.
// - A request that says it comes from another site is refused.

/** The security headers of every response, from a single source also used by the tests. */
export { default as SECURITY_HEADERS } from './security-headers.json' with { type: 'json' };

/** Header that the app adds to every change. */
export const REQUEST_HEADER = 'x-ncv-request';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

type Headers = Record<string, string | string[] | undefined>;

const single = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

/** The name in a Host header, without the port: "localhost", "127.0.0.1", "[::1]". */
export function hostName(host: string | undefined): string | null {
  if (!host) return null;
  const value = host.trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end > 0 ? value.slice(0, end + 1) : null;
  }
  const colon = value.indexOf(':');
  return colon >= 0 ? value.slice(0, colon) : value;
}

export function isLocalHost(host: string | undefined): boolean {
  const name = hostName(host);
  return name !== null && LOCAL_HOSTS.has(name);
}

export type Refusal = 'host' | 'name' | 'https' | 'header' | 'origin' | 'site';

export interface Protections {
  /** The only name the server answers to; without it, the names of this computer. */
  name?: string;
  /** HTTPS is done by a reverse proxy, which says so in X-Forwarded-Proto. */
  forwardedHttps?: boolean;
}

/** Why a request is refused, or null when it may go on. */
export function refusal(
  method: string,
  headers: Headers,
  { name, forwardedHttps }: Protections = {},
): Refusal | null {
  const host = single(headers.host);
  if (name === undefined && !isLocalHost(host)) return 'host';
  if (name !== undefined && hostName(host) !== name) return 'name';
  if (forwardedHttps) {
    // The last value is the one of the proxy next to the server.
    const proto = single(headers['x-forwarded-proto'])?.split(',').at(-1)?.trim().toLowerCase();
    if (proto !== 'https') return 'https';
  }
  if (SAFE_METHODS.has(method.toUpperCase())) return null;
  if (single(headers[REQUEST_HEADER]) !== '1') return 'header';
  const origin = single(headers.origin);
  if (origin !== undefined) {
    let originHost: string;
    try {
      originHost = new URL(origin).host;
    } catch {
      return 'origin';
    }
    if (originHost.toLowerCase() !== host!.trim().toLowerCase()) return 'origin';
  }
  const site = single(headers['sec-fetch-site']);
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return 'site';
  return null;
}

export const REFUSAL_MESSAGES: Record<Refusal, string> = {
  host: 'This server answers only to localhost, 127.0.0.1 and [::1].',
  name: 'This server does not answer to this name.',
  https: 'This server works only over HTTPS.',
  header: 'Changes are accepted only from the app.',
  origin: 'Requests from other sites are not accepted.',
  site: 'Requests from other sites are not accepted.',
};
