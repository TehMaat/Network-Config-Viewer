// A JSON reader that remembers where each object and array is in the text (#49): the views
// point to the exact characters of a rule in a policy written on one line of megabytes, and the
// text shown stays the original one.

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface JsonDocument {
  value: JsonValue;
  /** Offsets [first character, just after the last] of every object and array. */
  positions: WeakMap<object, readonly [number, number]>;
  /** 1-based line of an offset. */
  lineOf(offset: number): number;
}

export class JsonError extends Error {
  constructor(
    message: string,
    readonly offset: number,
  ) {
    super(message);
  }
}

/** Reads a JSON text; throws JsonError when it is not valid JSON. */
export function parseJson(text: string): JsonDocument {
  const positions = new WeakMap<object, readonly [number, number]>();
  let i = 0;
  const n = text.length;

  const space = () => {
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 32 || c === 10 || c === 13 || c === 9) i++;
      else break;
    }
  };
  const fail = (what: string): never => {
    throw new JsonError(`${what} at ${i}`, i);
  };

  const string = (): string => {
    const start = ++i;
    let escaped = false;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 34) break;
      if (c === 92) {
        escaped = true;
        i += 2;
      } else i++;
    }
    if (i >= n) fail('unterminated string');
    const raw = text.slice(start, i);
    i++;
    return escaped ? (JSON.parse(`"${raw}"`) as string) : raw;
  };

  const value = (): JsonValue => {
    space();
    const c = text[i];
    if (c === '{') {
      const start = i++;
      const out: { [key: string]: JsonValue } = {};
      space();
      if (text[i] === '}') i++;
      else {
        for (;;) {
          space();
          if (text[i] !== '"') fail('expected key');
          const key = string();
          space();
          if (text[i] !== ':') fail('expected colon');
          i++;
          out[key] = value();
          space();
          if (text[i] === ',') {
            i++;
            continue;
          }
          if (text[i] === '}') {
            i++;
            break;
          }
          fail('expected comma');
        }
      }
      positions.set(out, [start, i]);
      return out;
    }
    if (c === '[') {
      const start = i++;
      const out: JsonValue[] = [];
      space();
      if (text[i] === ']') i++;
      else {
        for (;;) {
          out.push(value());
          space();
          if (text[i] === ',') {
            i++;
            continue;
          }
          if (text[i] === ']') {
            i++;
            break;
          }
          fail('expected comma');
        }
      }
      positions.set(out, [start, i]);
      return out;
    }
    if (c === '"') return string();
    if (text.startsWith('true', i)) {
      i += 4;
      return true;
    }
    if (text.startsWith('false', i)) {
      i += 5;
      return false;
    }
    if (text.startsWith('null', i)) {
      i += 4;
      return null;
    }
    const m = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
    m.lastIndex = i;
    const num = m.exec(text);
    if (!num) return fail('unexpected character');
    i += num[0].length;
    return Number(num[0]);
  };

  // A byte order mark is not part of the JSON.
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  const result = value();
  space();
  if (i < n) fail('unexpected text after the value');

  let starts: number[] | null = null;
  const lineOf = (offset: number): number => {
    if (!starts) {
      starts = [0];
      for (let k = text.indexOf('\n'); k >= 0; k = text.indexOf('\n', k + 1)) starts.push(k + 1);
    }
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  return { value: result, positions, lineOf };
}
