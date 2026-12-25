import type { RackItem } from '@ncv/core';
import { describe, expect, it } from 'vitest';
import { surveyHash, surveyInAddress } from './link';
import { nextToSurvey } from './next';

describe('the survey of the sockets (#127)', () => {
  const panel = (sockets: RackItem['sockets']): RackItem => ({
    id: 'p1',
    kind: 'patch-panel',
    unit: 1,
    height: 1,
    ports: 24,
    ...(sockets ? { sockets } : {}),
  });

  const free = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => ({ n: from + i, free: true as const }));

  it('goes to the next socket that is not done, then back to the first ones', () => {
    const item = panel([
      { n: 2, free: true },
      { n: 3, device: 'SW1', port: 'Gi1/0/3' },
      { n: 4, label: 'PDL-004' },
      ...free(5, 24),
    ]);
    expect(nextToSurvey(item, 0)).toBe(1);
    expect(nextToSurvey(item, 1)).toBe(4);
    expect(nextToSurvey(item, 4)).toBe(1);
    expect(nextToSurvey(item, 24)).toBe(1);
  });

  it('says when no other socket is left', () => {
    expect(nextToSurvey(panel(free(1, 23)), 24)).toBeNull();
    expect(nextToSurvey(panel(free(1, 24)), 0)).toBeNull();
  });

  it('reads the client in the address, and nothing else', () => {
    expect(surveyInAddress(surveyHash('3f2a-b1'))).toBe('3f2a-b1');
    for (const other of ['', '#rack', '#survey=', '#survey=../a', '#survey=a&b']) {
      expect(surveyInAddress(other)).toBeNull();
    }
  });
});
