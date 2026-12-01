// The differences between two texts, line by line (#29): Myers' algorithm, written in the
// project (no library, decided in #20). The texts are only read: nothing is normalized but the
// end of lines, which the lines of the file already leave out.

export type DiffKind = 'same' | 'removed' | 'added';

/** One line of the comparison: in the first text (a), in the second (b), or in both. */
export interface DiffLine {
  kind: DiffKind;
  /** 1-based line in the first text; missing for an added line. */
  a?: number;
  /** 1-based line in the second text; missing for a removed line. */
  b?: number;
}

export interface TextDiff {
  lines: DiffLine[];
  added: number;
  removed: number;
  /** Too many differences to find the shortest edit: the middle is all removed, then added. */
  truncated: boolean;
}

/** The most differing lines the search tries, before giving up the shortest edit. */
const MAX_EDITS = 4000;

/** The differences between two lists of lines. */
export function diffLines(
  a: readonly string[],
  b: readonly string[],
  maxEdits = MAX_EDITS,
): TextDiff {
  // The same start and the same end are never part of the search.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const lines: DiffLine[] = [];
  for (let i = 0; i < start; i++) lines.push({ kind: 'same', a: i + 1, b: i + 1 });
  const middle = myers(a, b, start, endA, start, endB, maxEdits);
  const truncated = middle === null;
  if (middle) lines.push(...middle);
  else {
    for (let i = start; i < endA; i++) lines.push({ kind: 'removed', a: i + 1 });
    for (let j = start; j < endB; j++) lines.push({ kind: 'added', b: j + 1 });
  }
  for (let k = 0; k < a.length - endA; k++) {
    lines.push({ kind: 'same', a: endA + k + 1, b: endB + k + 1 });
  }
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.kind === 'added') added++;
    else if (l.kind === 'removed') removed++;
  }
  return { lines, added, removed, truncated };
}

/** The shortest edit between a[a0..a1) and b[b0..b1), or null beyond the limit. */
function myers(
  a: readonly string[],
  b: readonly string[],
  a0: number,
  a1: number,
  b0: number,
  b1: number,
  maxEdits: number,
): DiffLine[] | null {
  const n = a1 - a0;
  const m = b1 - b0;
  const max = Math.min(n + m, maxEdits);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
          ? v[offset + k + 1]!
          : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    if (found >= 0) break;
  }
  if (found < 0) return null;
  // Back from the end along the trace.
  const out: DiffLine[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const prev = trace[d]!;
    const k = x - y;
    const down = k === -d || (k !== d && prev[offset + k - 1]! < prev[offset + k + 1]!);
    const pk = down ? k + 1 : k - 1;
    const px = prev[offset + pk]!;
    const py = px - pk;
    while (x > px && y > py) {
      out.push({ kind: 'same', a: a0 + x, b: b0 + y });
      x--;
      y--;
    }
    if (down) out.push({ kind: 'added', b: b0 + y });
    else out.push({ kind: 'removed', a: a0 + x });
    x = px;
    y = py;
  }
  while (x > 0 && y > 0) {
    out.push({ kind: 'same', a: a0 + x, b: b0 + y });
    x--;
    y--;
  }
  return out.reverse();
}

/** A run of changed lines with some lines of context around it. */
export interface DiffHunk {
  /** Index of the first and after the last line of the hunk in TextDiff.lines. */
  from: number;
  to: number;
}

/** The changes of a diff grouped with their context; close changes share a hunk. */
export function diffHunks(diff: TextDiff, context = 3): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  const lines = diff.lines;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.kind === 'same') continue;
    const from = Math.max(0, i - context);
    let end = i;
    while (end + 1 < lines.length) {
      // Extend over the next change if it is within twice the context.
      let next = end + 1;
      while (next < lines.length && lines[next]!.kind === 'same') next++;
      if (next >= lines.length || next - end - 1 > 2 * context) break;
      end = next;
    }
    const to = Math.min(lines.length, end + context + 1);
    const last = hunks.at(-1);
    if (last && from <= last.to) last.to = to;
    else hunks.push({ from, to });
    i = end;
  }
  return hunks;
}
