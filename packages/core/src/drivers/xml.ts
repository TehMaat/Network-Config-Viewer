// An XML reader that remembers where each element is in the text (#54): the views point to the
// exact characters of an entity of a Sophos export, and the text shown stays the original one.
// Enough XML for a configuration export: elements, attributes, text, CDATA, comments,
// processing instructions and the doctype; no namespaces, no external entities.

export interface XmlElement {
  name: string;
  attributes: Record<string, string>;
  children: XmlElement[];
  /** The text directly inside the element, entities decoded, trimmed. */
  text: string;
  /** Offset of "<" of the start tag, and just after ">" of the end tag. */
  from: number;
  to: number;
}

export class XmlError extends Error {
  constructor(
    message: string,
    readonly offset: number,
  ) {
    super(message);
  }
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** Decodes the five predefined entities and the character references. */
export function decodeXml(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, ref: string) => {
    if (ref.startsWith('#x')) return String.fromCodePoint(parseInt(ref.slice(2), 16));
    if (ref.startsWith('#')) return String.fromCodePoint(parseInt(ref.slice(1), 10));
    return ENTITIES[ref] ?? whole;
  });
}

const NAME = /[A-Za-z_:][\w.:-]*/y;
const ATTRIBUTE = /\s*([A-Za-z_:][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;

/** Reads an XML text into its root element; throws XmlError when it is not well formed. */
export function parseXml(text: string): XmlElement {
  const n = text.length;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const stack: { element: XmlElement; parts: string[] }[] = [];
  let root: XmlElement | null = null;

  const fail = (what: string): never => {
    throw new XmlError(`${what} at ${i}`, i);
  };
  const skipTo = (end: string) => {
    const k = text.indexOf(end, i);
    if (k < 0) fail(`missing ${end}`);
    i = k + end.length;
  };

  while (i < n) {
    const lt = text.indexOf('<', i);
    const chunk = text.slice(i, lt < 0 ? n : lt);
    if (stack.length > 0) stack[stack.length - 1]!.parts.push(decodeXml(chunk));
    else if (chunk.trim() !== '') fail('text outside the root element');
    if (lt < 0) break;
    i = lt;
    if (text.startsWith('<!--', i)) {
      skipTo('-->');
    } else if (text.startsWith('<![CDATA[', i)) {
      const k = text.indexOf(']]>', i);
      if (k < 0) fail('missing ]]>');
      if (stack.length > 0) stack[stack.length - 1]!.parts.push(text.slice(i + 9, k));
      i = k + 3;
    } else if (text.startsWith('<?', i)) {
      skipTo('?>');
    } else if (text.startsWith('<!', i)) {
      // The doctype, with an internal subset in brackets.
      const bracket = text.indexOf('[', i);
      const close = text.indexOf('>', i);
      if (bracket >= 0 && bracket < close) {
        i = bracket;
        skipTo(']');
      }
      skipTo('>');
    } else if (text.startsWith('</', i)) {
      i += 2;
      NAME.lastIndex = i;
      const m = NAME.exec(text);
      if (!m) return fail('expected a name');
      i += m[0].length;
      while (i < n && /\s/.test(text[i]!)) i++;
      if (text[i] !== '>') fail('expected >');
      i++;
      const open = stack.pop();
      if (!open || open.element.name !== m[0]) fail(`unexpected </${m[0]}>`);
      open!.element.text = open!.parts.join('').trim();
      open!.element.to = i;
    } else {
      const start = i;
      i++;
      NAME.lastIndex = i;
      const m = NAME.exec(text);
      if (!m) return fail('expected a name');
      i += m[0].length;
      const attributes: Record<string, string> = {};
      for (;;) {
        ATTRIBUTE.lastIndex = i;
        const a = ATTRIBUTE.exec(text);
        if (!a) break;
        attributes[a[1]!] = decodeXml(a[2] ?? a[3] ?? '');
        i += a[0].length;
      }
      while (i < n && /\s/.test(text[i]!)) i++;
      const selfClosing = text.startsWith('/>', i);
      if (!selfClosing && text[i] !== '>') fail('expected >');
      i += selfClosing ? 2 : 1;
      const element: XmlElement = {
        name: m[0],
        attributes,
        children: [],
        text: '',
        from: start,
        to: i,
      };
      const parent = stack[stack.length - 1];
      if (parent) parent.element.children.push(element);
      else if (root) fail('a second root element');
      else root = element;
      if (!selfClosing) stack.push({ element, parts: [] });
    }
  }
  if (stack.length > 0) fail(`unclosed <${stack[stack.length - 1]!.element.name}>`);
  if (!root) return fail('no root element');
  return root;
}

/** The first child with that name. */
export const child = (e: XmlElement | undefined, name: string): XmlElement | undefined =>
  e?.children.find((c) => c.name === name);

/** All the children with that name. */
export const childrenOf = (e: XmlElement | undefined, name: string): XmlElement[] =>
  e ? e.children.filter((c) => c.name === name) : [];

/** The text of the first child with that name, or undefined when absent or empty. */
export const textOf = (e: XmlElement | undefined, name: string): string | undefined => {
  const t = child(e, name)?.text;
  return t === undefined || t === '' ? undefined : t;
};

/** The texts of the children of a list ("<Zones><Zone>LAN</Zone>…</Zones>"). */
export const listOf = (e: XmlElement | undefined, list: string, item?: string): string[] => {
  const l = child(e, list);
  if (!l) return [];
  return l.children
    .filter((c) => item === undefined || c.name === item)
    .map((c) => c.text)
    .filter((t) => t !== '');
};
