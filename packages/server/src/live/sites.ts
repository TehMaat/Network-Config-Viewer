// The sites of a controller: often each one is another client (#114, #116).

import { same } from './log.js';
import { LiveError } from './ssh.js';

export interface Site {
  /** What it goes by in the paths. */
  name: string;
  /** The name people gave it. */
  label: string;
}

/** The sites to read: the one that was asked for, or all of them. */
export function chosenSites(sites: readonly Site[], wanted: string | undefined): readonly Site[] {
  const right = wanted ? sites.filter((s) => same(s.name, wanted) || same(s.label, wanted)) : sites;
  if (right.length === 0) {
    const choices = sites.map((s) => s.label).sort((a, b) => a.localeCompare(b));
    throw new LiveError('site-not-found', undefined, choices);
  }
  return right;
}
