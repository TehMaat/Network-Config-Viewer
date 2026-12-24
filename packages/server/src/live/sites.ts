// The sites of a controller or of Aruba Central: often each one is another client (#114, #116, #120);
// the networks of Meraki (#118).

import { same } from './log.js';
import { LiveError } from './ssh.js';

export interface Site {
  /** What it goes by in the paths. */
  name: string;
  /** The name people gave it. */
  label: string;
}

/** The sites to read: the one that was asked for, or all of them. */
export function chosenSites<T extends Site>(
  sites: readonly T[],
  wanted: string | undefined,
  missing: 'site-not-found' | 'network-not-found' = 'site-not-found',
): readonly T[] {
  const right = wanted ? sites.filter((s) => same(s.name, wanted) || same(s.label, wanted)) : sites;
  if (right.length === 0) {
    const choices = sites.map((s) => s.label).sort((a, b) => a.localeCompare(b));
    throw new LiveError(missing, undefined, choices);
  }
  return right;
}
