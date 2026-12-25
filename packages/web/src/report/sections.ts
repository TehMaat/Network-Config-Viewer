// What can go in the report of a client (#135).

import type { Site } from '@ncv/core';

export const REPORT_SECTIONS = [
  'map',
  'sites',
  'links',
  'racks',
  'devices',
  'rules',
  'live',
  'problems',
] as const;
export type ReportSection = (typeof REPORT_SECTIONS)[number];

/** What the shows see and the problems found serve who works on the network: asked for by hand. */
export const DEFAULT_SECTIONS: readonly ReportSection[] = REPORT_SECTIONS.filter(
  (s) => s !== 'live' && s !== 'problems',
);

/** The sites as they are read in a list: "Filiale 2" before "Filiale 10", without a name last. */
export const sortedSites = (sites: readonly Site[]): Site[] =>
  [...sites].sort(
    (a, b) =>
      Number(!a.name) - Number(!b.name) ||
      a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
