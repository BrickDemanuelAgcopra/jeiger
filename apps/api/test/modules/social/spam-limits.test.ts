/**
 * The three Redis buckets — TASK-024's "rate-limit test" in its unit form.
 *
 * What a fake Redis can prove and an integration test would only repeat: that
 * the buckets are **three separate keys**, that a refused attempt does not
 * itself consume allowance, that the TTL is set on the first increment of a
 * window and not on every one, and — the assertion that matters most — that the
 * two safety buckets fail **closed** while the commercial one fails **open**.
 *
 * That last distinction is the file's reason for existing. A control that opens
 * when its store is unreachable is a control an attacker can arrange to be
 * absent; a *billing* ceiling that closed would turn a Redis blip into an
 * outage that looks like a payment failure. Getting either backwards is
 * invisible until the day it matters.
 */

import { describe, expect, it } from 'vitest';

import { SpamLimiterService } from '../../../src/modules/social/messaging/spam-limiter.service.js';
import {
  SPAM_COUNTER_MAX_TTL_SECONDS,
  businessThreadKey,
  dailyDmKey,
  messageRateKey,
  newConversationKey,
  utcDay,
} from '../../../src/modules/social/social.constants.js';
import { ALICE, FakeRedisCounter } from './support/social-fakes.js';

const RULE = { limit: 2, windowSeconds: 60 };
const NOW = new Date('2026-03-04T05:06:07.000Z');

function build() {
  const redis = new FakeRedisCounter();
  return { redis, limiter: new SpamLimiterService(redis as never) };
}

describe('the buckets are separate keys', () => {
  it('does not let one bucket spend another', async () => {
    const { redis, limiter } = build();

    await limiter.consumeNewConversation(ALICE, RULE);
    await limiter.consumeMessage(ALICE, RULE);
    await limiter.consumeDailyDm(ALICE, 10, NOW);

    expect(redis.values.get(newConversationKey(ALICE))).toBe(1);
    expect(redis.values.get(messageRateKey(ALICE))).toBe(1);
    expect(redis.values.get(dailyDmKey(ALICE, utcDay(NOW)))).toBe(1);
  });

  it('keys the daily allowance by the UTC day, so it resets at midnight', async () => {
    const { redis, limiter } = build();
    await limiter.consumeDailyDm(ALICE, 10, NOW);
    await limiter.consumeDailyDm(ALICE, 10, new Date('2026-03-05T00:00:00.000Z'));

    expect(redis.values.get(dailyDmKey(ALICE, '2026-03-04'))).toBe(1);
    expect(redis.values.get(dailyDmKey(ALICE, '2026-03-05'))).toBe(1);
  });

  it('keys the business-thread heuristic by the day too', async () => {
    const { redis, limiter } = build();
    await limiter.countBusinessThreadsToday(ALICE, NOW);
    expect(redis.values.get(businessThreadKey(ALICE, '2026-03-04'))).toBe(1);
  });
});

describe('refusing at the limit', () => {
  it('allows up to the limit and refuses beyond it', async () => {
    const { limiter } = build();

    expect((await limiter.consumeMessage(ALICE, RULE)).allowed).toBe(true);
    expect((await limiter.consumeMessage(ALICE, RULE)).allowed).toBe(true);

    const refused = await limiter.consumeMessage(ALICE, RULE);
    expect(refused.allowed).toBe(false);
    expect(refused.limit).toBe('message_rate');
    expect(refused.retryAfterMs).toBe(60_000);
  });

  it('gives the allowance back when it refuses', async () => {
    // Otherwise a client retrying against a limit it has already hit would push
    // its own reset further away every time.
    const { redis, limiter } = build();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      await limiter.consumeMessage(ALICE, RULE);
    }
    expect(redis.values.get(messageRateKey(ALICE))).toBe(RULE.limit);
  });

  it('sets the TTL on the first increment of a window and not on the rest', async () => {
    const { redis, limiter } = build();
    await limiter.consumeMessage(ALICE, RULE);
    expect(redis.ttls.get(messageRateKey(ALICE))).toBe(60);

    redis.ttls.set(messageRateKey(ALICE), 999);
    await limiter.consumeMessage(ALICE, RULE);
    expect(redis.ttls.get(messageRateKey(ALICE))).toBe(999);
  });

  it('never gives a counter a TTL longer than the ceiling', async () => {
    // A counter whose `EXPIRE` was lost would be a permanent ban rather than a
    // rate limit.
    const { redis, limiter } = build();
    await limiter.consumeMessage(ALICE, { limit: 1, windowSeconds: 10 ** 9 });
    expect(redis.ttls.get(messageRateKey(ALICE))).toBe(SPAM_COUNTER_MAX_TTL_SECONDS);
  });
});

describe('what happens when Redis is unreachable', () => {
  it('fails closed on the two safety buckets', async () => {
    const { redis, limiter } = build();
    redis.throws = true;

    const conversation = await limiter.consumeNewConversation(ALICE, RULE);
    const message = await limiter.consumeMessage(ALICE, RULE);

    expect(conversation).toEqual({ allowed: false, limit: 'unavailable' });
    expect(message).toEqual({ allowed: false, limit: 'unavailable' });
  });

  it('fails open on the commercial ceiling', async () => {
    // A billing ceiling that closed would make a Redis blip look like a payment
    // failure to every free account at once.
    const { redis, limiter } = build();
    redis.throws = true;
    expect((await limiter.consumeDailyDm(ALICE, 10, NOW)).allowed).toBe(true);
  });

  it('answers `null` for the business-thread count, so the heuristic simply does not fire', async () => {
    const { redis, limiter } = build();
    redis.throws = true;
    expect(await limiter.countBusinessThreadsToday(ALICE, NOW)).toBeNull();
  });

  it('swallows a failed release, because the window expires on its own', async () => {
    const { redis, limiter } = build();
    redis.throws = true;
    await expect(limiter.release(ALICE, 'message_rate', NOW)).resolves.toBeUndefined();
  });
});

describe('release', () => {
  it('hands back the bucket it was told to', async () => {
    const { redis, limiter } = build();
    await limiter.consumeNewConversation(ALICE, RULE);
    await limiter.release(ALICE, 'new_conversation', NOW);
    expect(redis.values.get(newConversationKey(ALICE))).toBe(0);
  });

  it('hands back the right day of the daily allowance', async () => {
    const { redis, limiter } = build();
    await limiter.consumeDailyDm(ALICE, 10, NOW);
    await limiter.release(ALICE, 'daily_dm', NOW);
    expect(redis.values.get(dailyDmKey(ALICE, utcDay(NOW)))).toBe(0);
  });
});
