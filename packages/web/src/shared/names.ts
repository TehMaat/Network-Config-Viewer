import type { TFunction } from 'i18next';
import type { HistoryEntry } from '../archive/api';

/** Names in a sentence: "a, b e c". */
export const listed = (names: readonly string[], language: string) =>
  new Intl.ListFormat(language, { type: 'conjunction' }).format(names);

/** What an entry of the history says, after the name of who did it. */
export function sentence(entry: HistoryEntry, t: TFunction, language: string): string {
  const what = (entry.what ?? []).map((name) =>
    // The parts of the map have a name in every language; the rest are names of the client.
    entry.action === 'map' ? t(`shared.section.${name}`, { defaultValue: name }) : name,
  );
  const names = entry.action === 'renamed' ? what.join(' → ') : listed(what, language);
  return t(`history.action.${entry.action}`, { what: names, defaultValue: entry.action });
}
