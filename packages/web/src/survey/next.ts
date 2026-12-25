import { socketOf, socketStatus, type RackItem } from '@ncv/core';

/**
 * The socket to survey after one: the first after it that is not done, then from the beginning;
 * null when they all are.
 */
export function nextToSurvey(item: RackItem, after: number): number | null {
  const ports = item.ports ?? 24;
  for (let step = 1; step <= ports; step++) {
    const n = ((after + step - 1) % ports) + 1;
    if (n !== after && socketStatus(socketOf(item, n)) === 'unknown') return n;
  }
  return null;
}
