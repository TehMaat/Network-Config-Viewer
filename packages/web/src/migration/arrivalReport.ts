// The rows of the check after the change (#100), for the table and for Excel.

import {
  portId,
  shortInterfaceName,
  type Arrival,
  type ArrivalOutcome,
  type ArrivalReport,
  type SwitchConversion,
} from '@ncv/core';
import type { TFunction } from 'i18next';
import type { Sheet } from '../export/xlsx';
import { socketName } from './cabling';

export interface ArrivalRow extends Arrival {
  /** The socket with its label, or the description of the port. */
  what: string;
  from: string;
}

/** What somebody has to look at comes first. */
const ORDER: ArrivalOutcome[] = ['elsewhere', 'absent', 'link', 'unknown', 'confirmed', 'quiet'];

export function arrivalRows(
  result: SwitchConversion,
  report: ArrivalReport,
  t: TFunction,
): ArrivalRow[] {
  const names = new Map(result.sources.map((s) => [s.key, s.hostname]));
  const cables = new Map((result.cabling?.cables ?? []).map((c) => [c.id, c]));
  const ports = new Map(result.ports.map((p) => [portId(p.device, p.port), p]));
  const rows = report.arrivals.map((a): ArrivalRow => {
    const c = cables.get(a.id);
    const p = ports.get(a.id)!;
    return {
      ...a,
      what: c ? [socketName(c, t), c.label].filter(Boolean).join(' · ') : (p.description ?? ''),
      from: `${names.get(p.device) ?? p.device} ${shortInterfaceName(p.port)}`,
    };
  });
  return rows.sort((a, b) => ORDER.indexOf(a.outcome) - ORDER.indexOf(b.outcome));
}

export const proofText = (a: Arrival, t: TFunction) =>
  a.proof ? t(`switchMigration.arrival.proofOf.${a.proof.kind}`, { value: a.proof.value }) : '';

export function arrivalSheets(
  result: SwitchConversion,
  report: ArrivalReport,
  t: TFunction,
): Sheet[] {
  return [
    {
      name: t('switchMigration.section.arrival'),
      columns: [
        t('switchMigration.patch.what'),
        t('switchMigration.patch.from'),
        t('switchMigration.arrival.planned'),
        t('switchMigration.arrival.outcomeTitle'),
        t('switchMigration.arrival.seenOn'),
        t('switchMigration.arrival.proof'),
      ],
      rows: arrivalRows(result, report, t).map((r) => [
        r.what,
        r.from,
        r.target,
        t(`switchMigration.arrival.outcome.${r.outcome}`),
        r.seenOn ?? '',
        proofText(r, t),
      ]),
      text: [0, 1, 2, 4],
    },
    ...(report.extra.length > 0
      ? [
          {
            name: t('switchMigration.arrival.extraSheet'),
            columns: [t('switchMigration.port.target'), t('switchMigration.arrival.proof')],
            rows: report.extra.map((x) => [x.port, x.seen ?? '']),
            text: [0],
          },
        ]
      : []),
  ];
}
