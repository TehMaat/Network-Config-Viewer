// The API of a device over HTTPS (#112). These devices nearly always sign their own certificate:
// as with the key of an SSH host, the user confirms its fingerprint the first time, and nothing
// is sent to a host that shows another one. The services on the Internet have a certificate that can
// be checked, and it is (#114). A redirect is never followed.

import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { isIP } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { connect, type TLSSocket } from 'node:tls';
import {
  LiveError,
  MAX_BYTES,
  resolveHost,
  TIMES,
  type HostKey,
  type LiveOptions,
  type LiveTimes,
} from './ssh.js';

export interface ApiTarget {
  host: string;
  port: number;
  /** The fingerprint of the certificate the user has confirmed. */
  hostKey?: string;
  /** It can have a certificate that a browser accepts: then there is nothing to confirm (#129). */
  signed?: true;
  /** A service on the Internet (#114): its certificate is checked as a browser does. */
  cloud?: true;
  oldAlgorithms?: true;
}

export interface ApiAnswer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

export interface ApiRequest {
  method: 'GET' | 'POST';
  path: string;
  headers?: Record<string, string>;
  body?: string;
}

/** Closed without a word, or not TLS at all: another service is there. */
const NOT_TLS = /WRONG_VERSION_NUMBER|PACKET_LENGTH_TOO_LONG|HTTP_REQUEST|ERR_SSL_INVALID/;
/** Only protocols or keys that are no longer safe. */
const OLD_TLS =
  /UNSUPPORTED_PROTOCOL|PROTOCOL_VERSION|HANDSHAKE_FAILURE|NO_CIPHERS|KEY_TOO_SMALL|MD_TOO_WEAK/;

/** Not a certificate of that name, or signed by nobody known. */
const NOT_TRUSTED = /CERT|UNABLE_TO_|ISSUER|SIGNATURE/;

const CLOSING = 5000;

/** How many times for each call, and how long at most, a service can ask to wait (#114). */
const WAITS = 5;
const LONGEST_WAIT = 90;

/** One reading: a new connection for every request, and one time limit for all of them. */
export class Api {
  private readonly times: LiveTimes;
  private deadline: number;

  private constructor(
    private readonly target: ApiTarget,
    private readonly address: string,
    private options: LiveOptions,
  ) {
    this.times = { ...TIMES, ...options.times };
    this.deadline = Date.now() + this.times.total;
  }

  /** Reaches the host and checks its certificate: nothing is sent yet. */
  static async open(target: ApiTarget, options: LiveOptions): Promise<Api> {
    const address =
      (target.cloud && options.cloud?.address) ||
      (await resolveHost(target.host, options.allowLoopback ?? false));
    const api = new Api(target, address, options);
    (await api.connect()).destroy();
    return api;
  }

  /** From now on only the goodbye: also after a stop, but without waiting long. */
  closing(): void {
    this.deadline = Date.now() + Math.min(CLOSING, this.times.connect);
    const { signal: _stopped, ...options } = this.options;
    this.options = options;
  }

  /** A GET that waits when it is told there were too many. */
  async get(path: string, headers: Record<string, string>): Promise<ApiAnswer> {
    for (let waits = WAITS; ; waits--) {
      const answer = await this.send({ method: 'GET', path, headers });
      if (answer.status !== 429) return answer;
      const seconds = Number(answer.headers['retry-after'] ?? 10);
      if (waits <= 0 || !(seconds >= 0 && seconds <= LONGEST_WAIT)) {
        throw new LiveError('too-many-requests');
      }
      await wait(seconds * 1000, undefined, { signal: this.options.signal });
    }
  }

  async send(what: ApiRequest): Promise<ApiAnswer> {
    const socket = await this.connect();
    const { host, port } = this.target;
    try {
      return await this.guard(socket, this.times.silence, (resolve, reject) => {
        const body = what.body === undefined ? undefined : Buffer.from(what.body);
        const request = httpRequest(
          {
            method: what.method,
            path: what.path,
            headers: {
              Host: `${isIP(host) === 6 ? `[${host}]` : host}${port === 443 ? '' : `:${port}`}`,
              Accept: '*/*',
              Connection: 'close',
              ...(body
                ? { 'Content-Type': 'application/json', 'Content-Length': body.length }
                : {}),
              ...what.headers,
            },
            createConnection: () => socket,
          },
          (answer) => {
            const parts: Buffer[] = [];
            let left = this.options.maxBytes ?? MAX_BYTES;
            answer.on('data', (part: Buffer) => {
              left -= part.length;
              if (left < 0) return reject(new LiveError('too-large'));
              parts.push(part);
            });
            answer.on('end', () => {
              if (!answer.complete) return reject(new LiveError('closed'));
              resolve({
                status: answer.statusCode ?? 0,
                headers: answer.headers,
                body: Buffer.concat(parts),
              });
            });
            answer.on('error', () => reject(new LiveError('closed')));
          },
        );
        request.on('error', (error: Error & { code?: string }) =>
          // "HPE_…": the answer is not HTTP.
          reject(new LiveError(error.code?.startsWith('HPE_') ? 'no-api' : 'closed')),
        );
        request.end(body);
      });
    } finally {
      socket.destroy();
    }
  }

  private async connect(): Promise<TLSSocket> {
    const { host, port, cloud, signed, oldAlgorithms } = this.target;
    this.options.signal?.throwIfAborted();
    const socket = connect({
      host: this.address,
      port: (cloud && this.options.cloud?.port) || port,
      ...(isIP(host) ? {} : { servername: host }),
      // Checked below, by its fingerprint.
      rejectUnauthorized: cloud === true,
      ...((cloud || signed) && this.options.cloud ? { ca: this.options.cloud.ca } : {}),
      ...(oldAlgorithms
        ? { minVersion: 'TLSv1' as const, ciphers: 'DEFAULT@SECLEVEL=0' }
        : { minVersion: 'TLSv1.2' as const }),
    });
    try {
      await this.guard(
        socket,
        this.times.connect,
        (resolve, reject) => {
          socket.on('error', (error: Error & { code?: string }) => {
            const what = `${error.code ?? ''} ${error.message}`;
            if (NOT_TLS.test(what)) return reject(new LiveError('no-api'));
            if (cloud && NOT_TRUSTED.test(error.code ?? '')) {
              return reject(new LiveError('not-trusted'));
            }
            reject(new LiveError(OLD_TLS.test(what) ? 'old-algorithms' : 'unreachable'));
          });
          socket.on('close', () => reject(new LiveError('unreachable')));
          socket.on('secureConnect', () => resolve(undefined));
        },
        'unreachable',
      );
      if (cloud || (signed && socket.authorized)) return socket;
      const shown = certificateKey(socket);
      if (!this.target.hostKey) throw new LiveError('host-key-new', shown);
      if (this.target.hostKey !== shown.fingerprint) {
        throw new LiveError('host-key-changed', shown);
      }
      return socket;
    } catch (error) {
      socket.destroy();
      throw error;
    }
  }

  /** Waits for something of a connection, within the time that is left and until it is stopped. */
  private guard<T>(
    socket: TLSSocket,
    silence: number,
    work: (resolve: (value: T) => void, reject: (error: LiveError) => void) => void,
    late: 'timeout' | 'unreachable' = 'timeout',
  ): Promise<T> {
    const { signal } = this.options;
    return new Promise<T>((resolve, reject) => {
      const done = () => {
        clearTimeout(total);
        socket.setTimeout(0);
        signal?.removeEventListener('abort', stop);
      };
      const fail = (error: LiveError) => {
        done();
        reject(error);
      };
      const stop = () => fail(new LiveError('stopped'));
      const left = Math.max(0, this.deadline - Date.now());
      const total = setTimeout(() => fail(new LiveError('timeout')), left);
      socket.setTimeout(silence, () => fail(new LiveError(late)));
      signal?.addEventListener('abort', stop, { once: true });
      work((value) => {
        done();
        resolve(value);
      }, fail);
    });
  }
}

/** The certificate as browsers and the devices themselves show it: "SHA256:AB:CD:…". */
function certificateKey(socket: TLSSocket): HostKey {
  const { fingerprint256 } = socket.getPeerCertificate();
  if (!fingerprint256) throw new LiveError('closed');
  return { type: 'certificate', fingerprint: `SHA256:${fingerprint256}` };
}
