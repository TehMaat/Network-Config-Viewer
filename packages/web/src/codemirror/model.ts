// What the neutral model adds to the config view: the lines that no driver understood are
// highlighted, the names that point to a definition become links, and the secrets are covered.
import {
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension,
  type Text,
} from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import type { Reference, SecretRange } from '@ncv/core';
import { COVER } from '../state/secrets';

const unknownLine = Decoration.line({ class: 'ncv-line-unknown' });

export function unknownLinesExtension(doc: Text, lines: readonly number[]): Extension {
  if (lines.length === 0) return [];
  const builder = new RangeSetBuilder<Decoration>();
  for (const line of lines) {
    if (line < 1 || line > doc.lines) continue;
    const at = doc.line(line).from;
    builder.add(at, at, unknownLine);
  }
  const set = builder.finish();
  return EditorView.decorations.of(set);
}

/**
 * Names that point to their definition. Clicking one jumps to the definition: the target is
 * kept in an attribute of the mark, so the click handler needs no lookup.
 */
export function referencesExtension(
  doc: Text,
  references: readonly Reference[],
  onFollow: (targetLine: number, fromLine: number) => void,
  label: (line: number) => string,
): Extension {
  if (references.length === 0) return [];
  const builder = new RangeSetBuilder<Decoration>();
  for (const ref of references) {
    if (ref.line < 1 || ref.line > doc.lines) continue;
    const line = doc.line(ref.line);
    const from = line.from + ref.from;
    const to = line.from + ref.to;
    if (to > line.to || from >= to) continue;
    builder.add(
      from,
      to,
      Decoration.mark({
        class: 'ncv-ref',
        attributes: { 'data-target': String(ref.targetLine), title: label(ref.targetLine) },
      }),
    );
  }
  const set: DecorationSet = builder.finish();
  return [
    EditorView.decorations.of(set),
    EditorView.domEventHandlers({
      click(event, view) {
        const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('.ncv-ref');
        if (!target) return false;
        // A click that ends a selection is not a request to follow the link.
        if (!view.state.selection.main.empty) return false;
        const targetLine = Number(target.dataset.target);
        if (!Number.isFinite(targetLine)) return false;
        const fromLine = view.state.doc.lineAt(view.posAtDOM(target)).number;
        event.preventDefault();
        onFollow(targetLine, fromLine);
        return true;
      },
    }),
  ];
}

/** Uncovers the secret with this number, or covers it again. */
const toggleSecret = StateEffect.define<number>();

class Cover extends WidgetType {
  constructor(
    readonly secret: number,
    readonly label: string,
  ) {
    super();
  }
  override eq(other: Cover) {
    return other.secret === this.secret && other.label === this.label;
  }
  override toDOM() {
    const cover = document.createElement('span');
    cover.className = 'ncv-secret';
    cover.dataset.secret = String(this.secret);
    cover.dataset.testid = 'secret';
    cover.title = this.label;
    cover.setAttribute('role', 'button');
    cover.setAttribute('aria-label', this.label);
    cover.textContent = COVER;
    return cover;
  }
  override ignoreEvent() {
    return false;
  }
}

/**
 * Covers the secrets (#134). Only what is drawn changes: the document keeps them, so what is
 * selected and copied is the original.
 */
export function secretsExtension(
  doc: Text,
  secrets: readonly SecretRange[],
  labels: { uncover: string; cover: string },
): Extension {
  if (secrets.length === 0) return [];
  const places = secrets.flatMap((s) => {
    if (s.line > doc.lines) return [];
    const line = doc.line(s.line);
    return s.to > line.length ? [] : [{ from: line.from + s.from, to: line.from + s.to }];
  });
  const draw = (open: ReadonlySet<number>): DecorationSet => {
    const builder = new RangeSetBuilder<Decoration>();
    places.forEach(({ from, to }, i) => {
      builder.add(
        from,
        to,
        open.has(i)
          ? Decoration.mark({
              class: 'ncv-secret',
              attributes: {
                'data-secret': String(i),
                'data-open': 'true',
                'data-testid': 'secret',
                title: labels.cover,
              },
            })
          : Decoration.replace({ widget: new Cover(i, labels.uncover) }),
      );
    });
    return builder.finish();
  };
  const field = StateField.define<{ open: ReadonlySet<number>; drawn: DecorationSet }>({
    create: () => ({ open: new Set(), drawn: draw(new Set()) }),
    update(value, transaction) {
      const toggled = transaction.effects.filter((e) => e.is(toggleSecret)).map((e) => e.value);
      if (toggled.length === 0) return value;
      const open = new Set(value.open);
      for (const n of toggled) if (!open.delete(n)) open.add(n);
      return { open, drawn: draw(open) };
    },
    provide: (f) => EditorView.decorations.from(f, (value) => value.drawn),
  });
  return [
    field,
    EditorView.domEventHandlers({
      click(event, view) {
        const secret = (event.target as HTMLElement | null)?.closest<HTMLElement>('.ncv-secret');
        // A click that ends a selection is not a request to cover it.
        if (!secret || !view.state.selection.main.empty) return false;
        view.dispatch({ effects: toggleSecret.of(Number(secret.dataset.secret)) });
        event.preventDefault();
        return true;
      },
    }),
  ];
}
