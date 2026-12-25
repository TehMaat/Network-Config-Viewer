// The name of an item of a rack, for its view and for the report of the client (#135).

import type { DeviceModel, InfraDevice, RackItem } from '@ncv/core';
import type { TFunction } from 'i18next';

/** The units of a stack; the modules and the fabric extenders of a Nexus are not (#77). */
export const membersOf = (model: DeviceModel | null) =>
  Math.max(model?.stack.filter((s) => !s.kind).length ?? 0, 1);

/** The name of an item and the line under it. */
export function itemName(
  t: TFunction,
  item: RackItem,
  device: InfraDevice | undefined,
  modelOf: (key: string) => DeviceModel | null,
): { name: string; detail: string } {
  if (item.kind === 'device') {
    const model = device ? modelOf(device.key) : null;
    const stacked = membersOf(model) > 1 || item.member !== undefined;
    const host = device?.hostname ?? item.device ?? '';
    const name = stacked ? `${host} · ${item.member ?? 1}` : host;
    const detail = device
      ? [device.model, item.label].filter(Boolean).join(' · ')
      : t('rack.missingDevice');
    return { name, detail };
  }
  const kind = t(`rack.kind.${item.kind}`);
  const ports = item.kind === 'patch-panel' ? t('rack.sockets', { count: item.ports ?? 24 }) : '';
  return item.label
    ? { name: item.label, detail: item.note ?? kind }
    : { name: kind, detail: item.note ?? ports };
}
