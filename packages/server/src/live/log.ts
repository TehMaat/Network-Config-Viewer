// What the APIs answer, and the log it is kept in (#112): every call after a prompt as the one of the
// device, and its answer as it arrived.

import type { LiveFile } from './read.js';

export type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
export const string = (value: unknown): string => (typeof value === 'string' ? value : '');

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

export class Log {
  private readonly parts: Buffer[] = [];

  constructor(readonly name: string) {}

  add(context: string | null, call: string, answer: Buffer) {
    const prompt = context ? `${this.name} (${context})` : this.name;
    this.parts.push(Buffer.from(`${prompt} # ${call}\n`), answer);
    if (answer.at(-1) !== 10) this.parts.push(Buffer.from('\n'));
  }

  file(name = this.name): LiveFile {
    return { name, extension: 'txt', data: Buffer.concat(this.parts) };
  }
}
