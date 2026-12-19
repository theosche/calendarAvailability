import { describe, expect, it } from 'vitest';
import { TtlCache } from '../src/cache.js';

describe('TtlCache', () => {
  it('TTL, stale-while-error et déduplication', async () => {
    let now = 0;
    let calls = 0;
    const cache = new TtlCache<number>(1000, 10, () => now);
    const ok = async () => ++calls;
    const ko = async (): Promise<number> => {
      calls++;
      throw new Error('down');
    };

    const [a, b] = await Promise.all([cache.get('k', ok), cache.get('k', ok)]);
    expect([a.value, b.value, calls]).toEqual([1, 1, 1]);
    expect((await cache.get('k', ok)).value).toBe(1);
    now = 1500;
    const stale = await cache.get('k', ko);
    expect(stale).toMatchObject({ value: 1, stale: true });
    expect(calls).toBe(2);
    // backoff: no retry during 30 s after a failure
    expect(await cache.get('k', ko)).toMatchObject({ value: 1, stale: true });
    expect(calls).toBe(2);
    await expect(cache.get('other', ko)).rejects.toThrow('down');
    expect(calls).toBe(3);
    now = 40_000;
    expect((await cache.get('k', ok))).toMatchObject({ value: 4, stale: false });
  });
});
