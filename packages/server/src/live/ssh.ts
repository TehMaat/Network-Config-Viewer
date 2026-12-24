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
import { namesOf, recipeOf, stepsOf, type SshKind, type Recipe, type Step } from './commands.js';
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
  // Of the APIs (#112).
  'no-api',
  'api-refused',
  'adom-not-found',
  // Of UniFi (#114).
  'not-trusted',
  'key-refused',
  'second-factor',
  'too-many-requests',
  'console-needed',
  'console-not-found',
  'console-offline',
  'site-not-found',
  // Of Omada (#116), and of Aruba Central (#120).
  'no-open-api',
  'application-refused',
  // Of Meraki (#118).
  'organization-needed',
  'organization-not-found',
  'network-not-found',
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
    /** What there is, when what was asked for is not there. */
    readonly choices?: readonly string[],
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
  kind: SshKind;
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
  /** Between a call and the next, where the service counts them (#118). */
  pace: number;
}
export const TIMES: LiveTimes = {
  connect: 20_000,
  silence: 60_000,
  total: 15 * 60_000,
  settle: 400,
  pace: 125,
};

/** What a device can say in one reading. */
export const MAX_BYTES = 64 * 1024 * 1024;

export interface LiveOptions {
  signal?: AbortSignal;
  progress?(command: string, done: number, total: number): void;
  times?: Partial<LiveTimes>;
  maxBytes?: number;
  /** Only for the tests: the device is on this same computer. */
  allowLoopback?: boolean;
  /** Only for the tests: where the services on the Internet are, and who signs for them. */
  cloud?: { address: string; port: number; ca: string };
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
export async function resolveHost(host: string, allowLoopback: boolean): Promise<string> {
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

/** What a device answers to a command it does not have, or does not allow. */
export const REFUSED = new RegExp(
  [
    String.raw`%\s*(?:Invalid|Incomplete|Ambiguous|Unrecognized|Unknown|bad |Wrong|Too many|Parse error|missing|Permission denied|Authorization)`,
    'ERROR: %|Command authorization failed|Cmd exec error|Syntax error',
    // FortiOS.
    String.raw`Command fail\. Return code|command parse error|Unknown action`,
    // ArubaOS-Switch, JetStream, Junos, Gaia.
    String.raw`Invalid input:|Error:|Bad command|unknown command|CLINFR0?329`,
    // The shells: "cat: /conf/config.xml: Permission denied", "swanctl: Command not found.".
    String.raw`Permission denied|(?:-?\w+: )?[\w./-]+: (?:[^\r\n:]+: )?(?:Permission denied|No such file|command not found|not found)`,
  ]
    .map((part) => String.raw`^\s*(?:${part})`)
    .join('|'),
  'im',
);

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
    const session = new Session(
      channel,
      recipeOf(target.kind),
      ended,
      times,
      options.maxBytes ?? MAX_BYTES,
    );
    return await session.read(stepsOf(target.kind), credentials, passwordSent, options.progress);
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
    private readonly recipe: Recipe,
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

  /** Types a line and the key a person would press after it. */
  private type(line: string): void {
    this.channel.write(`${line}\r`);
  }

  /** The name in the prompt, when the line is one. */
  private nameIn(line: string): string | undefined {
    return line.length > 300 ? undefined : this.recipe.prompt.exec(line)?.[1];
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

  /** The first prompt, after whatever the device asks before it. */
  private async login(credentials: Credentials, passwordSent: boolean): Promise<string> {
    let userSent = false;
    const opening = [...(this.recipe.opening ?? [])];
    for (;;) {
      const line = await this.until(() => {
        const { line } = this.terminal;
        return this.nameIn(line) !== undefined ||
          opening.some(({ when }) => when.test(line)) ||
          /(?:user ?name|login|password): ?$/i.test(line)
          ? line
          : undefined;
      }, this.times.connect);
      if (line === undefined) throw new LiveError('no-prompt');
      // A line of the welcome message may look like a prompt: a prompt stays the last one.
      if (await this.more(this.times.settle)) continue;
      const step = opening.findIndex(({ when }) => when.test(line));
      if (step < 0 && this.nameIn(line) !== undefined) return line;
      this.terminal.take();
      if (step >= 0) {
        // Once each: a menu that comes back is not the way in.
        this.type(opening.splice(step, 1)[0]!.type);
      } else if (/password: ?$/i.test(line)) {
        if (passwordSent) throw new LiveError('login-refused');
        passwordSent = true;
        this.type(credentials.password);
      } else {
        if (userSent) throw new LiveError('login-refused');
        userSent = true;
        this.type(credentials.user);
      }
    }
  }

  private async enable(name: string, credentials: Credentials): Promise<string> {
    this.terminal.take();
    this.type('enable');
    let userSent = false;
    let sent = false;
    for (;;) {
      const line = await this.until(() => {
        const { line } = this.terminal;
        return this.atPrompt(name) || /(?:user ?name|login|password): ?$/i.test(line)
          ? line
          : undefined;
      }, this.times.connect);
      if (line === undefined) throw new LiveError('timeout');
      if (line.trimEnd().endsWith('#')) return line;
      if (this.nameIn(line) !== undefined) throw new LiveError('enable-refused');
      this.terminal.take();
      // ArubaOS-Switch asks who it is, too.
      if (!/password: ?$/i.test(line)) {
        if (userSent) throw new LiveError('enable-refused');
        userSent = true;
        this.type(credentials.user);
        continue;
      }
      if (sent) throw new LiveError('enable-refused');
      if (credentials.enable === undefined) throw new LiveError('enable-needed');
      sent = true;
      this.type(credentials.enable);
    }
  }

  private atPrompt(name: string): boolean {
    return this.nameIn(this.terminal.line) === name;
  }

  /** Types a command and waits for the next prompt: what is between the two. */
  private async run(name: string, command: string): Promise<{ text: string; line: string }> {
    this.terminal.take();
    this.type(command);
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
    steps: readonly Step[],
    credentials: Credentials,
    passwordSent: boolean,
    progress: LiveOptions['progress'],
  ): Promise<LiveResult> {
    const { recipe } = this;
    let prompt = await this.login(credentials, passwordSent);
    const name = this.nameIn(prompt)!;
    if (recipe.enable && prompt.trimEnd().endsWith('>')) {
      prompt = await this.enable(name, credentials);
    }
    for (const command of recipe.terminal) prompt = (await this.run(name, command)).line;

    const refused: string[] = [];
    let log = '';
    /** Runs a command, with the first of its names that works; its output, or null. */
    const run = async (step: Step, typed = (command: string) => command) => {
      const names = namesOf(step);
      for (const command of names) {
        const { text, line } = await this.run(name, typed(command));
        const output = text.slice(text.search(/[\r\n]/)).trimStart();
        const before = prompt;
        prompt = line;
        if (REFUSED.test(output.slice(0, 400))) continue;
        // Nothing to show, like the tunnels of a VDOM without any: nothing to keep.
        if (output.trim() !== '') log += before + text;
        return output;
      }
      if (step === recipe.config) throw new LiveError('config-refused');
      return null;
    };

    let done = 0;
    let inside: string[] = [];
    const { domains } = recipe;
    for (const step of steps) {
      progress?.(namesOf(step)[0]!, done++, steps.length);
      const command = namesOf(step)[0]!;
      if (inside.length > 0 && !domains!.whole.includes(command)) {
        const without: string[] = [];
        for (const domain of inside) {
          const typed = (c: string) => domains!.inside(domain, c);
          if ((await run(step, typed)) === null) without.push(typed(command));
        }
        refused.push(...(without.length === inside.length ? [command] : without));
        continue;
      }
      const output = await run(step);
      if (output === null) refused.push(command);
      if (domains && step === recipe.config) {
        inside = domains.names(output!);
        // An administrator of a single VDOM is already inside it, and sees no list.
        if (inside.length > 0) prompt = (await this.run(name, domains.enter)).line;
      }
    }
    if (inside.length > 0) await this.run(name, domains!.leave);
    progress?.(namesOf(steps.at(-1)!)[0]!, steps.length, steps.length);
    this.channel.end('exit\r');
    // Some devices write "\r\r\n" or "\n\r" at the end of a line: in a terminal it is one end.
    log = `${log}${prompt}`.replace(/\n\r(?![\r\n])/g, '\r\n').replace(/\r{2,}\n/g, '\r\n');
    // "FW-01/pri/act": the name without the state of the pair.
    return { name: name.replace(/[(/].*$/, ''), log: Buffer.from(log, 'latin1'), refused };
  }
}
