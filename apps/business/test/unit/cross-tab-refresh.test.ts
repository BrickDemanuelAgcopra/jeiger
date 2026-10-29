/**
 * `refreshAcrossTabs` (`AUTH-3`; TASK-199b, prod operator 2026-10-27).
 *
 * Two tabs scheduled from the same expiry cookie must make **one** POST: the
 * API resolves two refreshes with one token as one success and one
 * `reuse_detected`, which revokes the family. The fake lock below is what a
 * Web Lock guarantees, one holder at a time in request order, and the fake
 * refresh moves the expiry cookie the way the route's `writeSession` does.
 */

import { describe, expect, it, vi } from 'vitest';

import { refreshAcrossTabs, REFRESH_LOCK } from '@/lib/client/cross-tab-refresh';

/** One holder at a time, in request order: the part of `LockManager` used. */
function serialLocks(): { request: LockManager['request']; names: string[] } {
  let tail: Promise<unknown> = Promise.resolve();
  const names: string[] = [];
  const request = ((name: string, callback: () => Promise<unknown>) => {
    names.push(name);
    const run = tail.then(callback);
    tail = run.catch(() => undefined);
    return run;
  }) as unknown as LockManager['request'];
  return { request, names };
}

describe('refreshAcrossTabs', () => {
  it('makes exactly one POST for two concurrent ticks from the same expiry', async () => {
    let expiry = 1_000;
    const refresh = vi.fn(async () => {
      // The route answers, and `writeSession` moves the readable cookie on.
      await Promise.resolve();
      expiry = 2_000;
      return 'refreshed' as const;
    });
    const locks = serialLocks();
    const tick = (): Promise<string> =>
      refreshAcrossTabs({
        seen: 1_000,
        readExpiry: () => expiry,
        refresh,
        skipped: 'skipped',
        locks,
      });

    const outcomes = await Promise.all([tick(), tick()]);

    expect(refresh).toHaveBeenCalledOnce();
    expect(outcomes.toSorted()).toEqual(['refreshed', 'skipped']);
    expect(locks.names).toEqual([REFRESH_LOCK, REFRESH_LOCK]);
  });

  it('refreshes when the expiry has not moved since the tick was scheduled', async () => {
    const refresh = vi.fn(async () => 'refreshed');
    const outcome = await refreshAcrossTabs({
      seen: 1_000,
      readExpiry: () => 1_000,
      refresh,
      skipped: 'skipped',
      locks: serialLocks(),
    });

    expect(outcome).toBe('refreshed');
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('without Web Locks runs the refresh unguarded, the recorded known limit', async () => {
    vi.stubGlobal('navigator', {});
    try {
      const refresh = vi.fn(async () => 'refreshed');
      await Promise.all(
        [1, 2].map(() =>
          refreshAcrossTabs({
            seen: 1_000,
            readExpiry: () => 1_000,
            refresh,
            skipped: 'skipped',
          }),
        ),
      );
      expect(refresh).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
