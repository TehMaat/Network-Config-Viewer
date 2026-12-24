import { describe, expect, it } from 'vitest';
import { readInOrder } from './plan';

/** Reads with made-up answers: who was tried, and how many at the same time. */
async function run(ids: string[], answers: Record<string, string> = {}, fresh: string[] = []) {
  const tried: string[] = [];
  const skipped: string[] = [];
  let now = 0;
  const most: number[] = [];
  await readInOrder(
    [...ids.map((id) => ({ id, known: true })), ...fresh.map((id) => ({ id, known: false }))],
    async (id) => {
      tried.push(id);
      most.push(++now);
      await new Promise((resolve) => setTimeout(resolve, 1));
      now--;
      return answers[id] ?? null;
    },
    (id) => skipped.push(id),
  );
  return { tried, skipped, most };
}
const ten = Array.from({ length: 10 }, (_, i) => `d${i}`);

describe('the order of the readings', () => {
  it('tries one device alone, then four together', async () => {
    const { tried, most } = await run(ten);
    expect(tried).toEqual(ten);
    expect(most.slice(0, 2)).toEqual([1, 1]);
    expect(Math.max(...most)).toBe(4);
  });

  it('tries no other device after a refused password', async () => {
    const { tried, skipped } = await run(ten, { d0: 'login-refused' });
    expect(tried).toEqual(['d0']);
    expect(skipped).toEqual(ten.slice(1));
  });

  it('goes on alone while the devices do not answer', async () => {
    const { tried, most } = await run(ten, {
      d0: 'unreachable',
      d1: 'timeout',
      d2: 'login-refused',
    });
    expect(tried).toEqual(['d0', 'd1', 'd2']);
    expect(Math.max(...most)).toBe(1);
  });

  it('asks the key of the new ones without waiting for the others', async () => {
    const { tried, skipped } = await run(['d0', 'd1'], { d0: 'enable-refused' }, ['n1', 'n2']);
    expect(tried.sort()).toEqual(['d0', 'n1', 'n2']);
    expect(skipped).toEqual(['d1']);
  });
});
