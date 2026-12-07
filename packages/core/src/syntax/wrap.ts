// Configurations copied from a terminal session can have their long lines cut at the width of
// the terminal (#50): "set member" lists, keys and replacement messages go on at column 0 of the
// next line. The text is never changed: these functions only tell which physical lines make one
// logical line, so that the parser and the drivers read it whole.

/** Narrower terminals are not used for configurations, and certificate lines are 64 wide. */
const MIN_WIDTH = 80;
/** Lines exactly as long as the longest one that make a cut width believable. */
const MIN_CUT_LINES = 3;

/** A line that starts a statement of its own: never the continuation of a cut line. */
const STATEMENT = /^\s*(?:config|edit|set|unset|next|end|append|unselect|select)(?:\s|$)/;

/**
 * The width at which the lines of a file were cut, if they were: the length of the longest
 * line, when no line is longer and at least a few lines are exactly that long.
 */
export function detectWrapWidth(lines: readonly string[]): number | undefined {
  let max = 0;
  let count = 0;
  for (const line of lines) {
    const n = line.length;
    if (n > max) {
      max = n;
      count = 1;
    } else if (n === max) {
      count++;
    }
  }
  return max >= MIN_WIDTH && count >= MIN_CUT_LINES ? max : undefined;
}

/**
 * How a physical line goes on in the next one: '' when it was cut where it is, ' ' when the cut
 * fell on a space that the terminal dropped from the end of the line, undefined when it does not
 * go on. The next line must not start a statement of its own.
 */
function joint(line: string, next: string | undefined, width: number): string | undefined {
  if (next === undefined || STATEMENT.test(next)) return undefined;
  if (line.length === width) return '';
  if (line.length === width - 1 && next !== '' && !/\s$/.test(line)) return ' ';
  return undefined;
}

/** 0-based index of the last physical line of the logical line that starts at index. */
export function logicalEnd(lines: readonly string[], index: number, width?: number): number {
  if (width === undefined) return index;
  let last = index;
  while (joint(lines[last]!, lines[last + 1], width) !== undefined) last++;
  return last;
}

/** A logical line: its text and where each of its physical lines starts in it. */
export interface LogicalLine {
  text: string;
  /** 1-based physical line of each part. */
  lines: number[];
  /** Offset of each part in the text. */
  offsets: number[];
}

/** The logical line that starts at a 1-based physical line. */
export function logicalLine(lines: readonly string[], line: number, width?: number): LogicalLine {
  const first = lines[line - 1] ?? '';
  const out: LogicalLine = { text: first, lines: [line], offsets: [0] };
  if (width === undefined) return out;
  let i = line - 1;
  for (;;) {
    const sep = joint(lines[i]!, lines[i + 1], width);
    if (sep === undefined) return out;
    i++;
    out.text += sep;
    out.lines.push(i + 1);
    out.offsets.push(out.text.length);
    out.text += lines[i]!;
  }
}

/**
 * The physical line and columns of a span of a logical line. A span that goes on in the next
 * physical line is cut at the end of the line where it starts.
 */
export function physicalSpan(
  logical: LogicalLine,
  from: number,
  to: number,
): { line: number; from: number; to: number } {
  let k = 0;
  while (k + 1 < logical.offsets.length && logical.offsets[k + 1]! <= from) k++;
  const start = logical.offsets[k]!;
  const end = k + 1 < logical.offsets.length ? logical.offsets[k + 1]! : logical.text.length;
  return { line: logical.lines[k]!, from: from - start, to: Math.min(to, end) - start };
}

/**
 * Reads the logical lines of a file, by their first physical line. The lines that are not cut
 * are returned as they are, without building anything.
 */
export class LineReader {
  private readonly cache = new Map<number, LogicalLine>();

  constructor(
    readonly lines: readonly string[],
    readonly width?: number,
  ) {}

  /** The text of the logical line that starts at a 1-based line. */
  text(line: number): string {
    return this.logical(line).text;
  }

  logical(line: number): LogicalLine {
    if (this.width === undefined || logicalEnd(this.lines, line - 1, this.width) === line - 1) {
      return { text: this.lines[line - 1] ?? '', lines: [line], offsets: [0] };
    }
    let out = this.cache.get(line);
    if (!out) {
      out = logicalLine(this.lines, line, this.width);
      this.cache.set(line, out);
    }
    return out;
  }

  /** The physical line and columns of a span of the logical line that starts at line. */
  span(line: number, from: number, to: number): { line: number; from: number; to: number } {
    if (this.width === undefined) return { line, from, to };
    return physicalSpan(this.logical(line), from, to);
  }
}
