// What the APIs answer, and the log it is kept in (#112): every call after a prompt as the one of the
// device, and its answer as it arrived.

import type { LiveFile } from './read.js';

export type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
export const string = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Only these fields, where they are. */
export const pick = (from: Json, fields: readonly string[]): Json =>
  Object.fromEntries(fields.flatMap((f) => (from[f] === undefined ? [] : [[f, from[f]]])));

/** On one line, for a prompt or a list. */
export const plain = (text: string) =>
  // eslint-disable-next-line no-control-regex
  text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
/** What was typed is the name of something. */
export const same = (a: string, b: string) => a.toLowerCase() === b.trim().toLowerCase();

export function parse(body: Buffer): Json | null {
  const value = parseAny(body);
  return typeof value === 'object' && value !== null ? record(value) : null;
}
/** Also a list, as some APIs answer. */
export function parseAny(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return undefined;
  }
}

/** The name in a prompt: what the devices allow, or the address or the name typed for it. */
export const promptName = (hostname: string, other: string) =>
  /^[A-Za-z0-9][\w.-]*$/.test(hostname) ? hostname : other.replace(/[^\w.-]/g, '-');

/** A name nobody has yet, for a prompt and for its file. */
export function freeName(name: string, taken: Set<string>): string {
  const words = name.replace(/\s+/g, '-');
  const base = promptName(words, words);
  let free = base;
  for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${base}-${n}`;
  taken.add(free.toLowerCase());
  return free;
}

/** Makes the calls start one after the other, whoever asks, with this time between them. */
export function pacer(pace: number): () => Promise<void> {
  let free = 0;
  return async () => {
    const now = Date.now();
    free = Math.max(now, free + pace);
    if (free > now) await new Promise((resolve) => setTimeout(resolve, free - now));
  };
}

export class Log {
  private readonly parts: Buffer[] = [];

  constructor(readonly name: string) {}

  add(context: string | null, call: string, answer: Buffer) {
    const prompt = context ? `${this.name} (${context})` : this.name;
    this.parts.push(Buffer.from(`${prompt} # ${call}\n`), answer);
    if (answer.at(-1) !== 10) this.parts.push(Buffer.from('\n'));
  }

  /** A command and what it wrote, as in a terminal (#120). */
  typed(command: string, output: string) {
    this.parts.push(Buffer.from(`${this.name}# ${command}\n${output.replace(/\s*$/, '')}\n`));
  }

  file(name = this.name): LiveFile {
    return { name, extension: 'txt', data: Buffer.concat(this.parts) };
  }
}
