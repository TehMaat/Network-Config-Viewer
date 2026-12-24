import type { Detected, Evidence, EvidenceRule } from './types';

export interface LineMatch {
  /** 0-based index in the lines array. */
  index: number;
  match: RegExpExecArray;
}

/**
 * First line in [from, to) matching the pattern. From the beginning, "to" counts from the first
 * line with something: in a session log the configuration has other commands before it, emptied by
 * maskLines (#110).
 */
export function findLine(
  lines: string[],
  re: RegExp,
  from = 0,
  to = lines.length,
): LineMatch | null {
  const start = from > 0 ? from : Math.max(0, firstNonEmpty(lines));
  const end = Math.min(from > 0 ? to : start + to, lines.length);
  for (let i = start; i < end; i++) {
    const match = re.exec(lines[i]!);
    if (match) return { index: i, match };
  }
  return null;
}

/** All lines in [from, to) matching the pattern. */
export function findLines(lines: string[], re: RegExp, from = 0, to = lines.length): LineMatch[] {
  const out: LineMatch[] = [];
  const end = Math.min(to, lines.length);
  for (let i = Math.max(0, from); i < end; i++) {
    const match = re.exec(lines[i]!);
    if (match) out.push({ index: i, match });
  }
  return out;
}

/** Index of the first non-empty line at or after `from`, or -1. */
export function firstNonEmpty(lines: string[], from = 0): number {
  for (let i = from; i < lines.length; i++) {
    if (lines[i]!.trim() !== '') return i;
  }
  return -1;
}

export function evidence(rule: EvidenceRule, index?: number, lines?: string[]): Evidence {
  if (index === undefined || !lines) return { rule };
  return { rule, line: index + 1, excerpt: excerpt(lines[index] ?? '') };
}

export function detected<T>(
  value: T,
  rule: EvidenceRule,
  index?: number,
  lines?: string[],
): Detected<T> {
  return { value, evidence: evidence(rule, index, lines) };
}

export function excerpt(line: string): string {
  const text = line.trim();
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

export function unquote(value: string): string {
  const v = value.trim();
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) return v.slice(1, -1);
  return v;
}

/**
 * The lines of a part of a file, with the others emptied: the line numbers stay those of the
 * file (#66). `range` is 1-based, first and last line included.
 */
export function maskLines(lines: string[], range: readonly [number, number]): string[] {
  const [from, to] = range;
  return lines.map((line, i) => (i + 1 >= from && i + 1 <= to ? line : ''));
}
