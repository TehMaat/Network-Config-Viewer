// The hardware of a site (#56), for its page and for the report of the client (#135): its
// devices, the FortiSwitches and FortiAPs they manage, the nodes added by hand and the generic
// items of its racks.

import {
  externalSite,
  itemTop,
  placementsOf,
  type ExternalNode,
  type InfraDevice,
  type Infrastructure,
  type Problem,
  type RackFile,
  type RackItem,
  type Site,
} from '@ncv/core';
import type { TFunction } from 'i18next';
import type { ModelOf } from '../map/details';
import { NO_SITE } from '../rack/Sockets';

export interface HardwareRow {
  id: string;
  kind: 'device' | 'node' | 'item';
  name: string;
  type: string;
  model: string;
  system: string;
  managedBy: string;
  rack: string;
  note: string;
  problems: Problem[];
  device?: InfraDevice;
  external?: ExternalNode;
}

export function hardwareRows(
  infra: Infrastructure,
  site: Site,
  racks: RackFile,
  modelOf: ModelOf,
  t: TFunction,
): HardwareRow[] {
  const rackSite = site.name || NO_SITE;
  const out: HardwareRow[] = [];
  const byKey = new Map(infra.devices.map((d) => [d.key, d]));
  const where = (hostname: string) =>
    placementsOf(racks, hostname)
      .map(({ rack, item }) =>
        [rack.site === rackSite ? rack.name : `${rack.name} (${rack.site})`, positionOf(item)].join(
          ' · ',
        ),
      )
      .join(', ');
  for (const d of infra.devices.filter((x) => x.site === site.id)) {
    const model = modelOf(d.key);
    out.push({
      id: `device:${d.key}`,
      kind: 'device',
      name: d.hostname,
      type: t(`map.typeName.${d.type}`),
      model: d.model ?? model?.model ?? '',
      system: [t(`os.${d.os}`), d.version].filter(Boolean).join(' '),
      managedBy: d.managedBy ? (byKey.get(d.managedBy)?.hostname ?? d.managedBy) : '',
      rack: where(d.hostname),
      note: [d.serial ?? '', d.managementIp ?? ''].filter(Boolean).join(' · '),
      problems: infra.problems.filter((p) => p.devices.includes(d.key)),
      device: d,
    });
  }
  for (const e of infra.externals.filter(
    (x) => externalSite(x) === site.id && x.kind !== 'segment',
  )) {
    out.push({
      id: `node:${e.id}`,
      kind: 'node',
      name: e.label,
      type: t(`map.external.${e.kind}`),
      model: '',
      system: '',
      managedBy: '',
      rack: '',
      note: e.detail ?? '',
      problems: [],
      external: e,
    });
  }
  for (const rack of (racks.racks ?? []).filter((r) => r.site === rackSite)) {
    for (const item of rack.items.filter((i) => i.kind !== 'device')) {
      out.push({
        id: `item:${rack.id}:${item.id}`,
        kind: 'item',
        name: item.label ?? t(`rack.kind.${item.kind}`),
        type: t(`rack.kind.${item.kind}`),
        model: item.kind === 'patch-panel' ? t('rack.sockets', { count: item.ports ?? 24 }) : '',
        system: '',
        managedBy: '',
        rack: `${rack.name} · ${positionOf(item)}`,
        note: item.note ?? '',
        problems: [],
      });
    }
  }
  return out;
}

function positionOf(item: RackItem): string {
  return item.height === 1 ? `U${item.unit}` : `U${item.unit}–${itemTop(item)}`;
}
