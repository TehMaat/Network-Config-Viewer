// The passwords of the devices, saved only by who wants them saved and only where there is a key
// outside the archive (#108): in credentials.json next to client.json, encrypted (AES-256-GCM).
// Each one is good only for the address and the key of the host it was used with: who changes
// where a device is cannot have its password sent there. Where one way in opens the networks of more
// clients (an ADOM, a console, a site), it is good only for the one it was used with (#114). They leave this file only to be used:
// they are in no answer, no log, no exported client and no backup.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Device } from './devices.js';
import type { Credentials } from './ssh.js';

const FILE = 'credentials.json';

interface Sealed {
  user: string;
  iv: string;
  tag: string;
  data: string;
}
interface CredentialsFile {
  format: 'ncv-credentials';
  version: 1;
  devices: Record<string, Sealed>;
}

export class Vault {
  private queue: Promise<unknown> = Promise.resolve();

  /** Without a key nothing can be saved. */
  constructor(private readonly key: Buffer | null) {}

  get available(): boolean {
    return this.key !== null;
  }

  private async load(dir: string): Promise<CredentialsFile> {
    try {
      const file = JSON.parse(await readFile(join(dir, FILE), 'utf8')) as CredentialsFile;
      if (file.format === 'ncv-credentials' && file.version === 1) return file;
    } catch {
      // Not there, or damaged: the passwords are typed again.
    }
    return { format: 'ncv-credentials', version: 1, devices: {} };
  }

  private change(dir: string, change: (file: CredentialsFile) => boolean): Promise<void> {
    const run = this.queue.then(async () => {
      const file = await this.load(dir);
      if (!change(file)) return;
      const path = join(dir, FILE);
      if (Object.keys(file.devices).length === 0) return rm(path, { force: true });
      await writeFile(`${path}.tmp`, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
      await rename(`${path}.tmp`, path);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** What a password is good for. */
  private bound(client: string, device: Device, user: string): Buffer {
    const { id, host, port, hostKey, adom, console, site } = device;
    const part = adom || console || site ? [{ adom, console, site }] : [];
    return Buffer.from(JSON.stringify([client, id, host, port, hostKey ?? null, user, ...part]));
  }

  async save(dir: string, client: string, device: Device, value: Credentials): Promise<void> {
    if (!this.key) return;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(this.bound(client, device, value.user));
    const { password, enable } = value;
    const data = Buffer.concat([
      cipher.update(JSON.stringify({ password, enable }), 'utf8'),
      cipher.final(),
    ]);
    const sealed: Sealed = {
      user: value.user,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    };
    await this.change(dir, (file) => {
      file.devices[device.id] = sealed;
      return true;
    });
  }

  /** The saved ones, if they are still good for where the device is now. */
  async open(dir: string, client: string, device: Device): Promise<Credentials | null> {
    const sealed = (await this.load(dir)).devices[device.id];
    if (!sealed || !this.key) return null;
    try {
      const iv = Buffer.from(sealed.iv, 'base64');
      const decipher = createDecipheriv('aes-256-gcm', this.key, iv, { authTagLength: 16 });
      decipher.setAAD(this.bound(client, device, sealed.user));
      decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
      const text = Buffer.concat([
        decipher.update(Buffer.from(sealed.data, 'base64')),
        decipher.final(),
      ]).toString('utf8');
      const { password, enable } = JSON.parse(text) as { password: string; enable?: string };
      return { user: sealed.user, password, ...(enable !== undefined ? { enable } : {}) };
    } catch {
      // Another key, another address, another key of the host.
      return null;
    }
  }

  /** The user of the devices whose password is saved and still good. */
  async saved(
    dir: string,
    client: string,
    devices: readonly Device[],
  ): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const device of devices) {
      const credentials = await this.open(dir, client, device);
      if (credentials) out[device.id] = credentials.user;
    }
    return out;
  }

  /** Forgets one device, or those that are no longer in the client. */
  forget(dir: string, gone: (id: string) => boolean): Promise<void> {
    return this.change(dir, (file) => {
      const ids = Object.keys(file.devices).filter(gone);
      for (const id of ids) delete file.devices[id];
      return ids.length > 0;
    });
  }
}
