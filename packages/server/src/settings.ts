// How the app runs (#104). Without any setting it is the app of one person, on this computer
// only and without users. With NCV_SERVER_NAME it is the server of a team: it answers only to
// that name, only over HTTPS, and only to its users.

import { readFileSync } from 'node:fs';

export interface ServerSettings {
  /** The name written in the address bar, without the port: "ncv.example.org". */
  name: string;
  /** The certificate of the server, when the app does HTTPS by itself. */
  tls?: { cert: Buffer; key: Buffer };
  /** There is a reverse proxy in front: it says the address of who calls, and if it was HTTPS. */
  proxy: boolean;
}

/** A setting that is missing or wrong: the app does not start, and says why. */
export class SettingsError extends Error {}

const NAME =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

function read(path: string, variable: string): Buffer {
  try {
    return readFileSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'error';
    throw new SettingsError(`${variable}: cannot read ${path} (${code}).`);
  }
}

/**
 * The key that encrypts the passwords of the devices saved in the archive (#108): 32 bytes in
 * base64, in a file outside the data. Without it no password can be saved.
 */
export function credentialsKey(env: NodeJS.ProcessEnv): Buffer | null {
  const path = env.NCV_CREDENTIALS_KEY?.trim();
  if (!path) return null;
  const text = read(path, 'NCV_CREDENTIALS_KEY').toString('utf8').trim();
  const key = Buffer.from(text, 'base64');
  if (key.length !== 32 || !/^[A-Za-z0-9+/]+=*$/.test(text)) {
    throw new SettingsError('NCV_CREDENTIALS_KEY: 32 bytes in base64 (openssl rand -base64 32).');
  }
  return key;
}

/**
 * The password that opens the encrypted archive at the start (#139), in a file outside the data:
 * only for who prefers it to typing it after every start.
 */
export function archivePassword(env: NodeJS.ProcessEnv): string | null {
  const path = env.NCV_ARCHIVE_PASSWORD_FILE?.trim();
  if (!path) return null;
  // Without the end of the line that the editors add.
  const password = read(path, 'NCV_ARCHIVE_PASSWORD_FILE')
    .toString('utf8')
    .replace(/\r?\n$/, '');
  if (!password) throw new SettingsError(`NCV_ARCHIVE_PASSWORD_FILE: ${path} is empty.`);
  return password;
}

/** The settings of the server for a team, or null for the use on this computer. */
export function serverSettings(env: NodeJS.ProcessEnv): ServerSettings | null {
  const value = (key: string) => env[key]?.trim() || undefined;
  const cert = value('NCV_TLS_CERT');
  const key = value('NCV_TLS_KEY');
  const proxyValue = value('NCV_PROXY');
  if (proxyValue !== undefined && proxyValue !== '0' && proxyValue !== '1') {
    throw new SettingsError('NCV_PROXY: 1 with a reverse proxy in front, 0 without.');
  }
  const proxy = proxyValue === '1';
  const name = value('NCV_SERVER_NAME')?.toLowerCase();
  if (name === undefined) {
    // Settings of the server without its name: never fall back to an app without users.
    if (cert || key || proxy) {
      throw new SettingsError('NCV_SERVER_NAME is missing: it is the name of the server.');
    }
    return null;
  }
  if (!NAME.test(name)) {
    throw new SettingsError('NCV_SERVER_NAME: only the name, without https:// and the port.');
  }
  if (Boolean(cert) !== Boolean(key)) {
    throw new SettingsError('NCV_TLS_CERT and NCV_TLS_KEY go together.');
  }
  if (!cert && !proxy) {
    throw new SettingsError(
      'The server works only over HTTPS: give NCV_TLS_CERT and NCV_TLS_KEY, or NCV_PROXY=1 behind a reverse proxy that does it.',
    );
  }
  return {
    name,
    proxy,
    ...(cert && key
      ? { tls: { cert: read(cert, 'NCV_TLS_CERT'), key: read(key, 'NCV_TLS_KEY') } }
      : {}),
  };
}
