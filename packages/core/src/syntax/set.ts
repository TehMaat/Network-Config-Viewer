// The "set" family (#57): one command per line, as Junos writes its configuration with
// "display set" ("set security zones security-zone trust interfaces ge-0/0/1.0") and EdgeOS
// with "show configuration commands" (#63, values in single quotes). Consecutive
// lines that begin with the same words become a block, named by the words they share, so the
// configuration folds and has an outline as the others do. The hierarchy with braces of Junos
// is read for its blocks too ("system {" … "}"), as the config.boot of EdgeOS.

import { newNode, type SyntaxDiagnostic, type SyntaxNode, type SyntaxTree } from './types';

/** The verbs of a "set" line: they are not part of the path. */
const VERBS = new Set(['set', 'deactivate', 'activate', 'delete', 'protect', 'unprotect']);
/** Blocks inside blocks, at most: deeper lines stay in the last block. */
const MAX_DEPTH = 8;

/** Splits a line into words: quoted text (double or single quotes) is one word, with its quotes. */
export function setWords(line: string): { word: string; from: number; to: number }[] {
  const out: { word: string; from: number; to: number }[] = [];
  const re = /"(?:[^"\\]|\\.)*"?|'[^']*'?|\S+/g;
  for (let m = re.exec(line); m; m = re.exec(line))
    out.push({ word: m[0], from: m.index, to: m.index + m[0].length });
  return out;
}

/** A quoted word without its quotes. */
export function unquoteWord(word: string): string {
  if (word.length >= 2 && word.startsWith("'") && word.endsWith("'")) return word.slice(1, -1);
  return word.length >= 2 && word.startsWith('"') && word.endsWith('"')
    ? word.slice(1, -1).replace(/\\(.)/g, '$1')
    : word;
}

const isComment = (text: string) => text.startsWith('#') || text.startsWith('/*');

export function parseSet(lines: string[]): SyntaxTree {
  const first = lines.find((l) => {
    const t = l.trim();
    return t !== '' && !isComment(t);
  });
  const braces =
    first !== undefined && !VERBS.has(first.trim().split(/\s+/)[0]!) && /\{\s*$/.test(first);
  return braces ? parseBraces(lines) : parseCommands(lines);
}

function parseCommands(lines: string[]): SyntaxTree {
  const nodes: SyntaxNode[] = [];
  // Runs of commands between comments and empty lines, each with its path.
  let run: { index: number; path: string[] }[] = [];
  const flush = () => {
    nodes.push(...group(run, 0, lines));
    run = [];
  };
  lines.forEach((raw, index) => {
    const text = raw.trim();
    if (text === '') {
      flush();
      return;
    }
    if (isComment(text)) {
      flush();
      nodes.push(newNode(index + 1, text, 'comment'));
      return;
    }
    const words = setWords(text).map((w) => w.word);
    const path = VERBS.has(words[0]!) ? words.slice(1) : words;
    run.push({ index, path });
  });
  flush();
  return { family: 'set', nodes, lineCount: lines.length, diagnostics: [] };
}

/**
 * Groups consecutive commands by their word at "depth": a group of more than one line is a
 * block named by the words all its lines share, with its lines grouped by the next word.
 */
function group(
  run: { index: number; path: string[] }[],
  depth: number,
  lines: string[],
  level = 0,
): SyntaxNode[] {
  const out: SyntaxNode[] = [];
  let k = 0;
  while (k < run.length) {
    const key = run[k]!.path[depth];
    let end = k + 1;
    while (end < run.length && key !== undefined && run[end]!.path[depth] === key) end++;
    const members = run.slice(k, end);
    k = end;
    if (members.length === 1 || key === undefined || level >= MAX_DEPTH) {
      for (const m of members) out.push(newNode(m.index + 1, lines[m.index]!.trim(), 'statement'));
      continue;
    }
    // The words every line of the group shares, but not the last word of any line.
    let shared = depth + 1;
    const shortest = Math.min(...members.map((m) => m.path.length));
    while (
      shared < shortest - 1 &&
      members.every((m) => m.path[shared] === members[0]!.path[shared])
    )
      shared++;
    const node = newNode(
      members[0]!.index + 1,
      members[0]!.path.slice(0, shared).join(' '),
      'block',
    );
    node.endLine = members.at(-1)!.index + 1;
    node.children = group(members, shared, lines, level + 1);
    out.push(node);
  }
  return out;
}

function parseBraces(lines: string[]): SyntaxTree {
  const root: SyntaxNode[] = [];
  const stack: SyntaxNode[] = [];
  const diagnostics: SyntaxDiagnostic[] = [];
  const add = (node: SyntaxNode) => (stack.at(-1)?.children ?? root).push(node);
  lines.forEach((raw, index) => {
    const line = index + 1;
    const text = raw.trim();
    if (text === '') return;
    if (isComment(text)) {
      add(newNode(line, text, 'comment'));
      return;
    }
    if (/^\}/.test(text)) {
      const open = stack.pop();
      if (open) open.endLine = line;
      else diagnostics.push({ line, code: 'unexpected-close' });
      return;
    }
    if (/\{\s*(?:##.*)?$/.test(text)) {
      const node = newNode(line, text.replace(/\s*\{\s*(?:##.*)?$/, ''), 'block');
      add(node);
      stack.push(node);
      return;
    }
    add(newNode(line, text, 'statement'));
  });
  for (const open of stack) {
    open.endLine = lines.length;
    diagnostics.push({ line: open.line, code: 'unclosed-block' });
  }
  return { family: 'set', nodes: root, lineCount: lines.length, diagnostics };
}
