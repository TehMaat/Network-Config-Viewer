import { newNode, type SyntaxDiagnostic, type SyntaxNode, type SyntaxTree } from './types';
import { detectWrapWidth, logicalEnd, logicalLine } from './wrap';

interface Frame {
  node: SyntaxNode;
  type: 'config' | 'edit';
}

interface Pass {
  nodes: SyntaxNode[];
  diagnostics: SyntaxDiagnostic[];
  /** 0-based line where a quoted value is opened and never closed. */
  unterminatedAt: number | null;
  /** 0-based first line of the first logical line made of more than one physical line. */
  firstJoined: number | null;
}

const MAX_RECOVERIES = 20;

/**
 * Parses the FortiOS syntax: "config" opens a table or a group of settings, "edit" an entry,
 * "next" closes the entry and "end" the table. Nesting comes from the keywords, not from
 * indentation: inside "config global" and inside each VDOM the blocks start at column 0.
 * Quoted values can span several lines (certificates, keys, replacement messages) and use
 * backslash escapes. In a file copied from a terminal, the lines cut at its width are read
 * together with the lines that continue them (#50): the node of a statement ends on its last
 * physical line, and its text is the whole logical line.
 */
export function parseFortios(lines: string[]): SyntaxTree {
  const width = detectWrapWidth(lines);
  const ignored = new Set<number>();
  let pass = parseOnce(lines, ignored, width);
  // A quote that is never closed would swallow the rest of the file: treat that line as
  // complete and parse again.
  while (pass.unterminatedAt !== null && ignored.size < MAX_RECOVERIES) {
    ignored.add(pass.unterminatedAt);
    pass = parseOnce(lines, ignored, width);
  }
  const diagnostics = [
    ...(pass.firstJoined !== null
      ? [{ line: pass.firstJoined + 1, code: 'wrapped-lines' as const }]
      : []),
    ...[...ignored].map((i) => ({ line: i + 1, code: 'unterminated-string' as const })),
    ...pass.diagnostics,
  ].sort((a, b) => a.line - b.line);
  return {
    family: 'fortios',
    nodes: pass.nodes,
    lineCount: lines.length,
    diagnostics,
    ...(pass.firstJoined !== null ? { wrapWidth: width } : {}),
  };
}

function parseOnce(lines: string[], ignored: Set<number>, width: number | undefined): Pass {
  const nodes: SyntaxNode[] = [];
  const diagnostics: SyntaxDiagnostic[] = [];
  const stack: Frame[] = [];
  let openString: SyntaxNode | null = null;
  let openStringIndex = -1;
  let quotes: QuoteState = 'closed';
  let firstJoined: number | null = null;

  const extend = (lineNo: number) => {
    for (const frame of stack) frame.node.endLine = lineNo;
  };

  for (let i = 0; i < lines.length; i++) {
    const first = i;
    const last = logicalEnd(lines, i, width);
    let raw = lines[i]!;
    if (last > i) {
      if (firstJoined === null) firstJoined = i;
      raw = logicalLine(lines, i + 1, width).text;
      i = last;
    }
    const lineNo = i + 1;

    if (openString) {
      openString.endLine = lineNo;
      extend(lineNo);
      quotes = scanQuotes(raw, quotes);
      if (quotes === 'closed') openString = null;
      continue;
    }

    const text = raw.trim();
    if (text === '') continue;
    // A node starts on the first physical line of its logical line and ends on the last one.
    const make = (kind: SyntaxNode['kind']) => {
      const n = newNode(first + 1, text, kind);
      n.endLine = lineNo;
      return n;
    };
    const siblings = stack.length > 0 ? stack[stack.length - 1]!.node.children : nodes;

    if (text.startsWith('#')) {
      siblings.push(make('comment'));
      extend(lineNo);
      continue;
    }

    const keyword = firstWord(text);
    if (keyword === 'config' || keyword === 'edit') {
      const node = make('block');
      siblings.push(node);
      extend(lineNo);
      stack.push({ node, type: keyword });
      continue;
    }
    if (keyword === 'next') {
      const top = stack[stack.length - 1];
      if (top?.type === 'edit') {
        extend(lineNo);
        stack.pop();
      } else {
        diagnostics.push({ line: first + 1, code: 'unexpected-close' });
        siblings.push(make('statement'));
        extend(lineNo);
      }
      continue;
    }
    if (keyword === 'end') {
      let configIndex = -1;
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k]!.type === 'config') {
          configIndex = k;
          break;
        }
      }
      if (configIndex === -1) {
        diagnostics.push({ line: first + 1, code: 'unexpected-close' });
        siblings.push(make('statement'));
        continue;
      }
      for (let k = stack.length - 1; k > configIndex; k--) {
        diagnostics.push({ line: stack[k]!.node.line, code: 'unclosed-block' });
      }
      extend(lineNo);
      stack.length = configIndex;
      continue;
    }

    const node = make('statement');
    siblings.push(node);
    extend(lineNo);
    if (!ignored.has(first)) {
      quotes = scanQuotes(raw, 'closed');
      if (quotes !== 'closed') {
        openString = node;
        openStringIndex = first;
      }
    }
  }

  if (openString) {
    return { nodes, diagnostics, unterminatedAt: openStringIndex, firstJoined };
  }
  for (const frame of stack) {
    diagnostics.push({ line: frame.node.line, code: 'unclosed-block' });
  }
  return { nodes, diagnostics, unterminatedAt: null, firstJoined };
}

function firstWord(text: string): string {
  const space = text.search(/\s/);
  return space === -1 ? text : text.slice(0, space);
}

/**
 * Whether a quoted value is open at the end of a line: 'escape' when it is open and the line
 * ends with a backslash, which escapes the first character of the next line (a line cut
 * between a backslash and the quote it escapes, #50).
 */
export type QuoteState = 'closed' | 'open' | 'escape';

/** The state of the quotes at the end of a line, from the state at its start. */
export function scanQuotes(line: string, state: QuoteState): QuoteState {
  let open = state !== 'closed';
  let i = state === 'escape' ? 1 : 0;
  for (; i < line.length; i++) {
    const ch = line.charCodeAt(i);
    if (ch === 92 /* \ */) {
      if (i === line.length - 1) return open ? 'escape' : 'closed';
      i++;
    } else if (ch === 34 /* " */) {
      open = !open;
    }
  }
  return open ? 'open' : 'closed';
}
