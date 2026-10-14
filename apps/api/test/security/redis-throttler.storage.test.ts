/**
 * `RedisThrottlerStorage` — how it reads the script's answer, and what it does
 * when Redis cannot answer (TASK-109a2). The shared count itself is proved
 * against a real Redis in `test/integration/redis-throttler.integration.test.ts`.
 */

import { describe, expect, it } from 'vitest';

import {
  REDIS_RETRY_COOLDOWN_MS,
  RedisThrottlerStorage,
  THROTTLE_KEY_PREFIX,
  THROTTLE_SCRIPT,
} from '../../src/security/redis-throttler.storage.js';

describe('RedisThrottlerStorage', () => {
  it('runs one script over a counter and a block key for this throttler', async () => {
    const calls: unknown[][] = [];
    const storage = new RedisThrottlerStorage({
      eval: async (...args) => {
        calls.push(args);
        return [2, 59_000, 0];
      },
    });

    const record = await storage.increment('k', 60_000, 20, 60_000, 'default');

    expect(calls).toEqual([
      [
        THROTTLE_SCRIPT,
        2,
        `${THROTTLE_KEY_PREFIX}:default:k:hits`,
        `${THROTTLE_KEY_PREFIX}:default:k:block`,
        60_000,
        20,
        60_000,
      ],
    ]);
    expect(record).toEqual({
      totalHits: 2,
      timeToExpire: 59,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
  });

  it('reports a block, with the seconds left rounded up', async () => {
    const storage = new RedisThrottlerStorage({ eval: async () => [21, 30_500, 59_001] });

    expect(await storage.increment('k', 60_000, 20, 60_000, 'default')).toEqual({
      totalHits: 21,
      timeToExpire: 31,
      isBlocked: true,
      timeToBlockExpire: 60,
    });
  });

  it('falls back to a per-process count when Redis cannot answer — neither open nor closed', async () => {
    const storage = new RedisThrottlerStorage({
      eval: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    });

    const answers = [];
    for (let i = 0; i < 3; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- the count is the subject.
      answers.push(await storage.increment('k', 60_000, 2, 60_000, 'default'));
    }

    expect(answers.map((a) => a.isBlocked)).toEqual([false, false, true]);
    expect(answers[2]?.timeToBlockExpire).toBeGreaterThan(0);
  });
  it('stays off Redis for the cooldown after a failure, then tries again (TASK-109a3)', async () => {
    let clock = 1_000_000;
    let calls = 0;
    let fail = true;
    const storage = new RedisThrottlerStorage(
      {
        eval: async () => {
          calls += 1;
          if (fail) throw new Error('connect ECONNREFUSED');
          return [1, 60_000, 0];
        },
      },
      () => clock,
    );

    await storage.increment('k', 60_000, 20, 60_000, 'default');
    expect(calls).toBe(1);

    // Within the cooldown: answered by the fallback, Redis not asked.
    fail = false;
    clock += REDIS_RETRY_COOLDOWN_MS - 1;
    await storage.increment('k', 60_000, 20, 60_000, 'default');
    expect(calls).toBe(1);

    // After it: Redis again, and its answer is used.
    clock += 1;
    expect(await storage.increment('k', 60_000, 20, 60_000, 'default')).toEqual({
      totalHits: 1,
      timeToExpire: 60,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
    expect(calls).toBe(2);
  });
});
