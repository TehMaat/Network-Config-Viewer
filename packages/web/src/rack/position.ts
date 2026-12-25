import { itemTop, type RackItem } from '@ncv/core';
import type { TFunction } from 'i18next';

/** "U18 · 1U", "U16–17 · 2U". */
export function position(t: TFunction, item: Pick<RackItem, 'unit' | 'height'>) {
  return item.height === 1
    ? t('rack.position', { unit: item.unit, height: item.height })
    : t('rack.positionRange', { from: item.unit, to: itemTop(item), height: item.height });
}
