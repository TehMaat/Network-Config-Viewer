// The words of the cables of the sockets (#98), for the view and for the reports.

import type { CableEnd, PlannedCable } from '@ncv/core';
import type { TFunction } from 'i18next';

export const metres = (length: number, language: string) =>
  `${length.toLocaleString(language)}\u00a0m`;

/** "PP-A · 5". */
export const socketName = (c: Pick<PlannedCable, 'panel' | 'n'>, t: TFunction) =>
  `${c.panel ?? t('rack.kind.patch-panel')} · ${c.n}`;

/** "0.5 m"; another rack has no length. */
export function cableText(end: CableEnd | undefined, t: TFunction, language: string): string {
  if (!end) return '';
  return end.length === undefined
    ? t('switchMigration.cabling.otherRack')
    : metres(end.length, language);
}

/** "32 × 0.5 m, 1 × 1 m". */
export const cableTotalsText = (
  totals: readonly { length: number; count: number }[],
  language: string,
) => totals.map((x) => `${x.count} × ${metres(x.length, language)}`).join(', ');
