// A device that answers over SSH as a real one does (#108, #110): made-up names and outputs, those
// of samples/. It writes a prompt, echoes what is typed, stops at every page until it is told not
// to, and remembers what it was sent.

import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { hostKeyOf } from '../src/live/ssh.js';
import ssh2, { type AuthContext, type ServerConfig } from 'ssh2';

const newKey = () =>
  generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs1',
    format: 'pem',
  }) as string;

export interface FakeOptions {
  prompt: string;
  /** The whole prompt, when it is not "name#" and "name>". */
  shape?(name: string, enabled: boolean, context: string): string;
  /** The output of every command it knows; the others are refused. */
  outputs: Record<string, string>;
  user?: string;
  password?: string;
  /** Without it, the user is already allowed to do everything. */
  enable?: string;
  /** How it asks who is there: as a password, as questions, or in the terminal. */
  login?: 'password' | 'keyboard' | 'terminal';
  /** Lines of a page; the mark, and how it is erased. */
  page?: { lines: number; mark: string; erase: string };
  /** The command that ends the pages. */
  noPages?: string;
  welcome?: string;
  /** What is asked before the prompt, and the answer that goes on. */
  opening?: { asks: string; answer: string }[];
  /** What is answered to a command it does not know. */
  refusal?: string;
  /** How a line ends. */
  newline?: string;
  /** Asks the name before the password of "enable". */
  enableUser?: boolean;
  /** A FortiGate with VDOMs: "config global" and "sudo". */
  vdoms?: string[];
  space?: boolean;
  /** Stops answering at this command. */
  hangAt?: string;
  delay?: number;
  key?: string;
  algorithms?: ServerConfig['algorithms'];
  host?: string;
}

export async function fakeDevice(options: FakeOptions) {
  const user = options.user ?? 'lettura';
  const password = options.password ?? 'segreta-di-prova';
  const login = options.login ?? 'password';
  const typed: string[] = [];
  const passwords: string[] = [];
  let sessions = 0;
  const key = options.key ?? newKey();
  const parsed = ssh2.utils.parseKey(key);
  if (parsed instanceof Error) throw parsed;
  const server = new ssh2.Server(
    {
      hostKeys: [key],
      ...(options.algorithms ? { algorithms: options.algorithms } : {}),
    },
    (client) => {
      sessions++;
      client.on('error', () => undefined);
      client.on('authentication', (context: AuthContext): void => {
        const refuse = () =>
          context.reject([login === 'keyboard' ? 'keyboard-interactive' : 'password']);
        if (login === 'terminal') context.accept();
        else if (login === 'password' && context.method === 'password') {
          passwords.push(context.password);
          if (context.username === user && context.password === password) context.accept();
          else refuse();
        } else if (login === 'keyboard' && context.method === 'keyboard-interactive') {
          context.prompt([{ prompt: 'Password: ', echo: false }], (answers) => {
            passwords.push(answers[0] ?? '');
            if (context.username === user && answers[0] === password) context.accept();
            else refuse();
          });
        } else refuse();
      });
      client.on('ready', () => {
        client.on('session', (accept) => {
          const session = accept();
          session.on('pty', (ok) => ok?.());
          session.on('shell', (ok) => terminal(ok()));
        });
      });
    },
  );

  function terminal(channel: ssh2.ServerChannel) {
    const end = options.space ? ' ' : '';
    let enabled = options.enable === undefined;
    let pages = options.page;
    let line = '';
    let waiting: ((key: string) => void) | null = null;
    let secret: ((value: string) => void) | null = null;
    let name: ((value: string) => void) | null = null;
    let context = '';
    const newline = options.newline ?? '\r\n';
    const write = (text: string): void => void channel.write(Buffer.from(text, 'latin1'));
    const shape = options.shape ?? ((who, all) => `${who}${all ? '#' : '>'}${end}`);
    const prompt = () => write(shape(options.prompt, enabled, context));
    const show = (text: string) => {
      const lines = text.split('\n');
      const next = (): void => {
        const now = pages ? lines.splice(0, pages.lines) : lines.splice(0);
        write(now.join(newline));
        if (lines.length === 0) return prompt();
        write(`${newline}${pages!.mark}`);
        waiting = () => {
          waiting = null;
          write(pages!.erase);
          next();
        };
      };
      next();
    };
    const run = (command: string): void => {
      typed.push(command);
      if (command === options.hangAt) return;
      if (command === '') return prompt();
      if (command === 'exit') return void channel.end();
      if (command === 'enable') {
        if (options.enableUser) {
          write('Username: ');
          name = (who) => {
            typed.push(who);
            write('Password: ');
          };
        } else write('Password: ');
        secret = (value) => {
          passwords.push(value);
          enabled = value === options.enable;
          write(enabled ? '\r\n' : '\r\n% Access denied\r\n');
          prompt();
        };
        return;
      }
      if (command === options.noPages) {
        pages = undefined;
        return prompt();
      }
      if (/^(terminal|no page|screen-length|set cli|set clienv)\b/.test(command)) return prompt();
      let known = command;
      if (options.vdoms) {
        if (command === 'config global' || command === 'end') {
          context = command === 'end' ? '' : 'global';
          return prompt();
        }
        const inside = /^sudo (\S+) (.*)$/.exec(command);
        if (inside && context && options.vdoms.includes(inside[1]!)) known = inside[2]!;
        else if (context === '' && !/^(show|get system status)$/.test(command)) known = '';
      }
      const output = options.outputs[command] ?? options.outputs[known];
      const answer =
        output ?? options.refusal ?? `            ^\n% Invalid input detected at '^' marker.\n\n`;
      setTimeout(() => show(answer.endsWith('\n') ? answer : `${answer}\n`), options.delay ?? 0);
    };
    channel.on('data', (data: Buffer) => {
      for (const key of data.toString('latin1')) {
        if (waiting) {
          waiting(key);
          continue;
        }
        if (key !== '\n' && key !== '\r') {
          line += key;
          if (!secret) write(key);
          continue;
        }
        const value = line;
        line = '';
        if (name) {
          const take = name;
          name = null;
          write(newline);
          take(value);
        } else if (secret) {
          const take = secret;
          secret = null;
          take(value);
        } else {
          write(newline);
          run(value);
        }
      }
    });
    write(options.welcome ?? '\r\n');
    if (login !== 'terminal') {
      const steps = [...(options.opening ?? [])];
      const next = (): void => {
        const step = steps.shift();
        if (!step) return prompt();
        write(step.asks);
        name = (answer) => {
          typed.push(answer);
          if (answer === step.answer) next();
          else channel.end();
        };
      };
      return next();
    }
    write('\r\nUser Name:');
    name = (who) => {
      write('Password:');
      secret = (value) => {
        passwords.push(value);
        if (who === user && value === password) {
          write('\r\n\r\n');
          prompt();
        } else write('\r\nauthentication failed\r\nUser Name:');
      };
    };
  }

  server.listen(0, options.host ?? '127.0.0.1');
  await once(server, 'listening');
  return {
    port: (server.address() as AddressInfo).port,
    user,
    password,
    fingerprint: hostKeyOf(parsed.getPublicSSH()).fingerprint,
    /** Every command it was sent, and every password. */
    typed,
    passwords,
    sessions: () => sessions,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** The outputs of a log of a session of samples/, by command. */
export function outputsOf(log: string, prompt: string): Record<string, string> {
  const out: Record<string, string> = {};
  let command: string | null = null;
  for (const line of log.replace(/\r\n/g, '\n').split('\n')) {
    if (line.startsWith(`${prompt}#`)) {
      command = line.slice(prompt.length + 1).trim();
      out[command] = '';
    } else if (command !== null) out[command] += `${line}\n`;
  }
  return out;
}
