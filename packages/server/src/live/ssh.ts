// Reads a device over SSH (#108): in with a user, the commands of its kind one after the other,
// and out. What comes back is the log of the session, as a person would have copied it from the
// terminal: the app already reads it.
//
// Nothing is sent before the key of the host is the one the user has confirmed, and a password
// is sent only once: after a refusal nobody tries again, or the account would be locked.

import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import ssh2, { type AuthHandlerMiddleware, type ClientChannel, type ConnectConfig } from 'ssh2';
import { commandsOf, RECIPES, type DeviceKind } from './commands.js';
import { Terminal } from './terminal.js';

export const LIVE_ERRORS = [
  'no-address',
  'address-not-allowed',
  'unreachable',
  'host-key-new',
  'host-key-changed',
  'old-algorithms',
  'login-refused',
  'login-method',
  'enable-needed',
  'enable-refused',
  'no-prompt',
  'config-refused',
  'timeout',
  'closed',
  'too-large',
  'stopped',
  'internal',
] as const;
export type LiveErrorCode = (typeof LIVE_ERRORS)[number];

export interface HostKey {
  type: string;
  fingerprint: string;
}

export class LiveError extends Error {
  constructor(
    readonly code: LiveErrorCode,
    readonly hostKey?: HostKey,
  ) {
    super(code);
  }
}

export interface Credentials {
  user: string;
  password: string;
  /** For "enable"; without it, the one of the user is not tried. */
  enable?: string;
}

export interface LiveTarget {
  host: string;
  port: number;
  kind: DeviceKind;
  hostKey?: string;
  oldAlgorithms?: true;
}

export interface LiveTimes {
  /** To answer and let in. */
  connect: number;
  /** Without a word, while a command runs. */
  silence: number;
  /** For everything. */
  total: number;
  /** Without a word, to be sure that the first prompt is a prompt. */
  settle: number;
}
export const TIMES: LiveTimes = {
  connect: 20_000,
  silence: 60_000,
  total: 15 * 60_000,
  settle: 400,
};

export interface LiveOptions {
  signal?: AbortSignal;
  progress?(command: string, done: number, total: number): void;
  times?: Partial<LiveTimes>;
  maxBytes?: number;
  /** Only for the tests: the device is on this same computer. */
  allowLoopback?: boolean;
}

export interface LiveResult {
  /** The name in the prompt. */
  name: string;
  log: Buffer;
  /** Commands that this device does not have, or does not allow: they are not in the log. */
  refused: string[];
}

/** Where a device cannot be: this same server, and addresses that are of nobody. */
const FORBIDDEN = new BlockList();
FORBIDDEN.addSubnet('0.0.0.0', 8);
FORBIDDEN.addSubnet('169.254.0.0', 16);
FORBIDDEN.addSubnet('224.0.0.0', 3);
FORBIDDEN.addAddress('::', 'ipv6');
FORBIDDEN.addSubnet('fe80::', 10, 'ipv6');
FORBIDDEN.addSubnet('ff00::', 8, 'ipv6');
const LOOPBACK = new BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8);
LOOPBACK.addAddress('::1', 'ipv6');

/** The address to connect to: checked after the name is resolved, and then used as it is. */
async function resolveHost(host: string, allowLoopback: boolean): Promise<string> {
  let address = host;
  if (!isIP(host)) {
    try {
      ({ address } = await lookup(host));
    } catch {
      throw new LiveError('no-address');
    }
  }
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  const plain = mapped ?? address;
  const family = isIP(plain) === 6 ? 'ipv6' : 'ipv4';
  if (FORBIDDEN.check(plain, family) || (!allowLoopback && LOOPBACK.check(plain, family))) {
    throw new LiveError('address-not-allowed');
  }
  return plain;
}

export function hostKeyOf(key: Buffer): HostKey {
  const length = key.length > 4 ? key.readUInt32BE(0) : 0;
  return {
    type: key.toString('ascii', 4, 4 + Math.min(length, 60)),
    fingerprint: `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`,
  };
}

const OLD: ConnectConfig['algorithms'] = {
  kex: {
    append: [
      'diffie-hellman-group-exchange-sha1',
      'diffie-hellman-group14-sha1',
      'diffie-hellman-group1-sha1',
    ],
    prepend: [],
    remove: [],
  },
  serverHostKey: { append: ['ssh-dss'], prepend: [], remove: [] },
  cipher: {
    append: ['aes256-cbc', 'aes192-cbc', 'aes128-cbc', '3des-cbc'],
    prepend: [],
    remove: [],
  },
  hmac: { append: ['hmac-md5', 'hmac-sha1-96', 'hmac-md5-96'], prepend: [], remove: [] },
};

/** "SW-01#", "FW-01/pri/act>", "SW-01(config)#": the name first. */
const PROMPT = /^([\w][\w.\-/:+]*)(?:\([^()\s]*\))?[>#] ?$/;
const REFUSED =
  /^\s*(?:%\s*(?:Invalid|Incomplete|Ambiguous|Unrecognized|Unknown|bad |Wrong|missing|Permission denied|Authorization)|ERROR: %|Command authorization failed|Cmd exec error|Syntax error)/im;

export async function readDevice(
  target: LiveTarget,
  credentials: Credentials,
  options: LiveOptions = {},
): Promise<LiveResult> {
  const times = { ...TIMES, ...options.times };
  const address = await resolveHost(target.host, options.allowLoopback ?? false);
  options.signal?.throwIfAborted();
  const client = new ssh2.Client();
  let failure: LiveError | null = null;
  let passwordSent = false;
  /** Rejects when the connection ends in any way before the reading does. */
  let end: (error: LiveError) => void = () => undefined;
  const ended = new Promise<never>((_resolve, reject) => {
    end = (error) => {
      failure ??= error;
      reject(failure);
    };
  });
  ended.catch(() => undefined);
  const total = setTimeout(() => end(new LiveError('timeout')), times.total);
  const stop = () => end(new LiveError('stopped'));
  options.signal?.addEventListener('abort', stop, { once: true });

  client.on('error', (error: Error & { level?: string; code?: string }) => {
    if (/no matching/i.test(error.message)) return end(new LiveError('old-algorithms'));
    if (error.level === 'client-authentication') {
      return end(new LiveError(passwordSent ? 'login-refused' : 'login-method'));
    }
    if (error.level === 'client-timeout') return end(new LiveError('unreachable'));
    if (error.level === 'client-socket') {
      return end(new LiveError(error.code === 'ECONNRESET' ? 'closed' : 'unreachable'));
    }
    end(new LiveError('closed'));
  });
  client.on('close', () => end(new LiveError('closed')));

  // One way in and one try: the two ways with a password would be two wrong passwords.
  const authentication: AuthHandlerMiddleware = (left, _partial, next) => {
    const username = credentials.user;
    if (left === null) return next({ type: 'none', username });
    const methods = left as readonly string[];
    if (!passwordSent && methods.includes('password')) {
      passwordSent = true;
      return next({ type: 'password', username, password: credentials.password });
    }
    if (!passwordSent && methods.includes('keyboard-interactive')) {
      return next({
        type: 'keyboard-interactive',
        username,
        prompt: (_name, _instructions, _lang, prompts, finish) => {
          if (prompts.length === 0) return finish([]);
          // A second question is not for the password: a code, or the same one again.
          if (passwordSent || prompts.length > 1) return finish([]);
          passwordSent = true;
          finish([credentials.password]);
        },
      });
    }
    return next(false as never);
  };

  try {
    const ready = new Promise<void>((resolve) => client.once('ready', () => resolve()));
    client.connect({
      host: address,
      port: target.port,
      username: credentials.user,
      readyTimeout: times.connect,
      hostVerifier: (key: Buffer) => {
        const hostKey = hostKeyOf(key);
        if (hostKey.fingerprint === target.hostKey) return true;
        end(new LiveError(target.hostKey ? 'host-key-changed' : 'host-key-new', hostKey));
        return false;
      },
      authHandler: authentication,
      ...(target.oldAlgorithms ? { algorithms: OLD } : {}),
    });
    await Promise.race([ready, ended]);
    const channel = await Promise.race([
      new Promise<ClientChannel>((resolve, reject) =>
        client.shell({ term: 'vt100', cols: 511, rows: 200 }, (error, stream) =>
          error ? reject(new LiveError('no-prompt')) : resolve(stream),
        ),
      ),
      ended,
    ]);
    channel.on('close', () => end(new LiveError('closed')));
    const session = new Session(channel, ended, times, options.maxBytes ?? 64 * 1024 * 1024);
    return await session.read(target.kind, credentials, passwordSent, options.progress);
  } finally {
    clearTimeout(total);
    options.signal?.removeEventListener('abort', stop);
    // The error event of a connection closed halfway has nobody to tell.
    client.removeAllListeners('error');
    client.on('error', () => undefined);
    client.destroy();
  }
}

/** The conversation with the device, one command at a time. */
class Session {
  private readonly terminal = new Terminal();
  private received = 0;
  private arrived: () => void = () => undefined;

  constructor(
    private readonly channel: ClientChannel,
    private readonly ended: Promise<never>,
    private readonly times: LiveTimes,
    private readonly maxBytes: number,
  ) {
    channel.on('data', (chunk: Buffer) => {
      this.received += chunk.length;
      if (this.terminal.add(chunk.toString('latin1'))) channel.write(' ');
      this.arrived();
    });
    channel.stderr.on('data', () => undefined);
  }

  /** Waits until something is true of what the device has written. */
  private async until<T>(check: () => T | undefined, silence: number): Promise<T | undefined> {
    for (;;) {
      if (this.received > this.maxBytes) throw new LiveError('too-large');
      const found = check();
      if (found !== undefined) return found;
      if (!(await this.more(silence))) return undefined;
    }
  }

  /** True when something else has arrived, false after a silence. */
  private async more(silence: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        new Promise<boolean>((resolve) => {
          this.arrived = () => resolve(true);
          timer = setTimeout(() => resolve(false), silence);
        }),
        this.ended,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The first prompt; some switches ask who it is here, after the connection. */
  private async login(credentials: Credentials, passwordSent: boolean): Promise<string> {
    let userSent = false;
    for (;;) {
      const line = await this.until(() => {
        const { line } = this.terminal;
        return PROMPT.test(line) || /(?:user ?name|login|password): ?$/i.test(line)
          ? line
          : undefined;
      }, this.times.connect);
      if (line === undefined) throw new LiveError('no-prompt');
      // A line of the welcome message may look like a prompt: a prompt stays the last one.
      if (await this.more(this.times.settle)) continue;
      if (PROMPT.test(line)) return line;
      this.terminal.take();
      if (/password: ?$/i.test(line)) {
        if (passwordSent) throw new LiveError('login-refused');
        passwordSent = true;
        this.channel.write(`${credentials.password}\n`);
      } else {
        if (userSent) throw new LiveError('login-refused');
        userSent = true;
        this.channel.write(`${credentials.user}\n`);
      }
    }
  }

  private async enable(name: string, credentials: Credentials): Promise<string> {
    this.terminal.take();
    this.channel.write('enable\n');
    let sent = false;
    for (;;) {
      const line = await this.until(() => {
        const { line } = this.terminal;
        return this.atPrompt(name) || /password: ?$/i.test(line) ? line : undefined;
      }, this.times.connect);
      if (line === undefined) throw new LiveError('timeout');
      if (line.trimEnd().endsWith('#')) return line;
      if (sent || PROMPT.test(line)) throw new LiveError('enable-refused');
      if (credentials.enable === undefined) throw new LiveError('enable-needed');
      sent = true;
      this.terminal.take();
      this.channel.write(`${credentials.enable}\n`);
    }
  }

  private atPrompt(name: string): boolean {
    const line = this.terminal.line.trimEnd();
    return line === `${name}#` || line === `${name}>`;
  }

  /** Types a command and waits for the next prompt: what is between the two. */
  private async run(name: string, command: string): Promise<{ text: string; line: string }> {
    this.terminal.take();
    this.channel.write(`${command}\n`);
    let echoed = false;
    const done = await this.until(() => {
      // The prompt of before is written again by some devices, with the command after it.
      echoed ||= this.terminal.text.includes('\n');
      return echoed && this.atPrompt(name) ? true : undefined;
    }, this.times.silence);
    if (!done) throw new LiveError('timeout');
    return this.terminal.take();
  }

  async read(
    kind: DeviceKind,
    credentials: Credentials,
    passwordSent: boolean,
    progress: LiveOptions['progress'],
  ): Promise<LiveResult> {
    let prompt = await this.login(credentials, passwordSent);
    const name = prompt.replace(/[>#] ?$/, '');
    if (prompt.trimEnd().endsWith('>')) prompt = await this.enable(name, credentials);
    const recipe = RECIPES[kind];
    for (const command of recipe.terminal) prompt = (await this.run(name, command)).line;

    const commands = commandsOf(kind);
    const refused: string[] = [];
    let log = '';
    for (const [i, command] of commands.entries()) {
      progress?.(command, i, commands.length);
      const { text, line } = await this.run(name, command);
      const output = text.slice(text.search(/[\r\n]/)).trimStart();
      if (REFUSED.test(output.slice(0, 400))) {
        if (command === recipe.config) throw new LiveError('config-refused');
        refused.push(command);
      } else log += prompt + text;
      prompt = line;
    }
    progress?.(commands.at(-1)!, commands.length, commands.length);
    this.channel.end('exit\n');
    // Some devices write "\r\r\n" at the end of a line: in a terminal it is one end of line.
    log = `${log}${prompt}`.replace(/\r{2,}\n/g, '\r\n');
    // "FW-01/pri/act": the name without the state of the pair.
    return { name: name.replace(/[(/].*$/, ''), log: Buffer.from(log, 'latin1'), refused };
  }
}
