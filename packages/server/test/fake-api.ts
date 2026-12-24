// A device that answers with an API over HTTPS (#112), with a certificate it has signed itself. It
// remembers what it is asked, and with which way in.

import { generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from 'node:http';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';

/** A piece of DER: the tag, the length, the content. */
function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const size =
    body.length < 128
      ? [body.length]
      : body.length < 256
        ? [0x81, body.length]
        : [0x82, body.length >> 8, body.length & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
}

/** A self-signed certificate, as these devices make for themselves; for more names, when it is asked. */
export function selfSigned(name = 'device.example.org', ...others: string[]) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const algorithm = der(0x30, der(0x06, Buffer.from('2a8648ce3d040302', 'hex')));
  const commonName = (text: string) =>
    der(0x31, der(0x30, der(0x06, Buffer.from('550403', 'hex')), der(0x0c, Buffer.from(text))));
  const who = der(0x30, ...[name, ...others].map(commonName));
  const time = (text: string) => der(0x17, Buffer.from(text));
  const body = der(
    0x30,
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.concat([Buffer.from([1]), randomBytes(8)])),
    algorithm,
    who,
    der(0x30, time('250101000000Z'), time('491231235959Z')),
    who,
    publicKey.export({ type: 'spki', format: 'der' }),
  );
  const signature = der(0x03, Buffer.from([0]), sign('sha256', body, privateKey));
  const cert = new X509Certificate(der(0x30, body, algorithm, signature));
  return {
    cert: cert.toString(),
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    fingerprint: `SHA256:${cert.fingerprint256}`,
  };
}

export interface Asked {
  method: string;
  path: string;
  authorization: string | undefined;
  headers: IncomingHttpHeaders;
  body: string;
}
export type Answer =
  { status?: number; headers?: OutgoingHttpHeaders; body: string } | 'hang' | 'cut';

export async function fakeApi(
  answer: (asked: Asked) => Answer,
  { certificate = selfSigned(), host = '127.0.0.1' } = {},
) {
  const asked: Asked[] = [];
  const server: Server = createServer({ cert: certificate.cert, key: certificate.key });
  server.on('request', (request, response) => {
    const parts: Buffer[] = [];
    request.on('data', (part: Buffer) => parts.push(part));
    request.on('end', () => {
      const one: Asked = {
        method: request.method ?? '',
        path: request.url ?? '',
        authorization: request.headers.authorization,
        headers: request.headers,
        body: Buffer.concat(parts).toString('utf8'),
      };
      asked.push(one);
      const said = answer(one);
      if (said === 'hang') return;
      if (said === 'cut') {
        response.writeHead(200, { 'content-length': 1000 });
        response.write('{');
        setTimeout(() => request.socket.destroy(), 20);
        return;
      }
      response.writeHead(said.status ?? 200, {
        'content-type': 'application/json',
        ...said.headers,
      });
      response.end(said.body);
    });
  });
  server.on('tlsClientError', () => undefined);
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  return {
    asked,
    fingerprint: certificate.fingerprint,
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** The answers of a log of the samples, by what was asked: "GET /api/v2/…", "get /pm/…". */
export function answersOf(log: string): Map<string, string> {
  const out = new Map<string, string>();
  const calls = [...log.matchAll(/^[\w.-]+(?: \(.+\))? # (.+)\n/gm)];
  calls.forEach((call, n) =>
    out.set(call[1]!, log.slice(call.index + call[0].length, calls[n + 1]?.index).trimEnd()),
  );
  return out;
}
