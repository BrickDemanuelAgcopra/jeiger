/**
 * The swipe feed's writes (P66 · `DATE-1`; PDD §10 "Swipes"; ADR-074).
 *
 * The task's acceptance is "**quota reset with fake timers**", and what the
 * test asserts is the `QuotaService` property restated for likes: the
 * allowance refills because the period start is *in the key*, so advancing
 * the clock past the daily boundary in `quota.reset_timezone` — a non-UTC
 * zone here, so the test proves zone awareness rather than UTC — makes the
 * next like reach for a counter that does not exist yet, with no job having
 * run. The rest is the service's order: who and whom, the quota before the
 * transaction, the write under the locks, and the unit handed back whenever
 * the write did not happen.
 */

/* oxlint-disable no-await-in-loop -- spending an allowance is sequential by
   nature; a `Promise.all` here would be testing something else. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIKE_QUOTA_COUNTER_KEY } from '@jeiger/contracts';

import { ConfigValueUnavailableError } from '../../../src/modules/config/config-store.types.js';
import { LikeQuotaService } from '../../../src/modules/dating/swipes/like-quota.service.js';
import { SwipeService } from '../../../src/modules/dating/swipes/swipe.service.js';
import { QuotaService } from '../../../src/modules/entitlement/quota/quota.service.js';
import { FakeQuotaRedis } from '../entitlement/support/fakes.js';
import {
  ALICE,
  BOB,
  CARA,
  candidateFacts,
  DAN,
  FakeDatingEvents,
  FakeDatingProfiles,
  FakeResolver,
  FakeSocialGraph,
  VIEWER,
  viewerFacts,
} from './support/dating-fakes.js';
import { FakeScopedConfig, FakeSwipeLog, FakeSwipeStore } from './support/swipe-fakes.js';

const actor = {
  userId: VIEWER,
  entitlement: { userId: VIEWER, audience: 'consumer' as const, country: 'DE' },
};

let store: FakeSwipeStore;
let log: FakeSwipeLog;
let redis: FakeQuotaRedis;
let config: FakeScopedConfig;
let resolver: FakeResolver;
let events: FakeDatingEvents;
let profiles: FakeDatingProfiles;
let social: FakeSocialGraph;
let service: SwipeService;

beforeEach(() => {
  store = new FakeSwipeStore();
  log = new FakeSwipeLog();
  redis = new FakeQuotaRedis();
  config = new FakeScopedConfig();
  config.unavailable = (key) => new ConfigValueUnavailableError(key);
  // Berlin: the daily boundary is 22:00Z in September. A UTC default here
  // would let a UTC-only implementation pass.
  config.set('quota.reset_timezone', 'global', 'Europe/Berlin');
  config.set('dating.daily_like_quota', 'global', 3);
  resolver = new FakeResolver();
  // A Free account: the bypass is what the paid tiers hold.
  resolver.deny('dating.likes.unlimited');
  events = new FakeDatingEvents();
  profiles = new FakeDatingProfiles();
  profiles.viewer = viewerFacts();
  for (const id of [ALICE, BOB, CARA, DAN])
    profiles.candidates.set(id, candidateFacts({ userId: id }));
  social = new FakeSocialGraph();

  const quotas = new QuotaService(redis as never, config as never);
  const likeQuota = new LikeQuotaService(quotas, config as never, resolver as never);
  service = new SwipeService(
    store as never,
    log as never,
    likeQuota,
    events as never,
    config as never,
    resolver as never,
    profiles,
    social,
  );
});

afterEach(() => {
  vi.useRealTimers();
});

const like = (targetId = ALICE, now?: Date) =>
  service.swipe(actor, { targetId, action: 'like' }, now);
const pass = (targetId = ALICE, now?: Date) =>
  service.swipe(actor, { targetId, action: 'pass' }, now);

const counterKey = (): string | undefined => [...redis.counters.keys()][0];

describe('who, and whom', () => {
  it('refuses with reason "mode" when Date Mode is off, before anything is read or spent', async () => {
    profiles.viewer = viewerFacts({ datingEnabled: false });
    await expect(like()).rejects.toMatchObject({ reason: 'mode' });
    expect(store.rows.size).toBe(0);
    expect(redis.counters.size).toBe(0);
  });

  it('names the missing verification when the region, not the switch, turned Date Mode off (q453)', async () => {
    profiles.viewer = viewerFacts({ datingEnabled: false, requires: 'photo_verification' });
    await expect(like()).rejects.toMatchObject({
      reason: 'mode',
      message: 'Verify your photo to use dating here.',
      details: { reason: 'mode', requires: 'photo_verification' },
    });
    profiles.viewer = viewerFacts({ datingEnabled: false });
    await expect(like()).rejects.toMatchObject({
      reason: 'mode',
      details: { reason: 'mode' },
    });
    await expect(like()).rejects.not.toMatchObject({ details: { requires: expect.anything() } });
  });

  it('refuses a swipe on yourself as invalid', async () => {
    await expect(like(VIEWER)).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('answers not_found for an absent profile and for one Date Mode hides', async () => {
    await expect(like('99999999-0000-4000-8000-000000000009')).rejects.toMatchObject({
      reason: 'not_found',
    });

    profiles.candidates.set(ALICE, candidateFacts({ userId: ALICE, datingEnabled: false }));
    await expect(like()).rejects.toMatchObject({ reason: 'not_found' });

    // The row, not a branch: with `hiddenFromCandidates` off, the person is still a candidate.
    config.set('dating.mode_off_effects', 'global', {
      hiddenFromCandidates: false,
      pauseMatchTimers: true,
      chatsReadable: true,
      chatsWritable: false,
    });
    await expect(like()).resolves.toMatchObject({ recorded: true });
  });

  it('answers not_found across a block either way, and 503 when the block list cannot answer', async () => {
    social.blockedPairs = [[ALICE, VIEWER]];
    await expect(like()).rejects.toMatchObject({ reason: 'not_found' });
    expect(redis.counters.size).toBe(0);

    social.blockedPairs = [];
    social.throws = true;
    await expect(like()).rejects.toMatchObject({ reason: 'unavailable' });
    expect(store.rows.size).toBe(0);
  });
});

describe('the like quota', () => {
  it('spends one like per like and refuses the one past the ceiling with resetsAt', async () => {
    // Pinned, so the counter's day is the test's and not the machine's.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-17T12:00:00.000Z'));
    expect((await like(ALICE)).likes).toMatchObject({ unlimited: false, limit: 3, remaining: 2 });
    expect((await like(BOB)).likes).toMatchObject({ remaining: 1 });
    expect((await like(CARA)).likes).toMatchObject({ remaining: 0 });

    await expect(like(DAN)).rejects.toMatchObject({
      reason: 'quota',
      details: { reason: 'quota', resetsAt: expect.stringMatching(/T22:00:00\.000Z$/u) },
    });
    // Nothing was written for the refused like.
    expect(store.rows.size).toBe(3);
    expect(log.entries).toHaveLength(3);
    expect(counterKey()).toBe(`quota:v1:${VIEWER}:${LIKE_QUOTA_COUNTER_KEY}:d2026-09-17`);
  });

  it('refills at the daily boundary in quota.reset_timezone with nothing having run (fake timers)', async () => {
    // 23:59 in Berlin on the 17th (CEST, UTC+2).
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-17T21:59:00.000Z'));
    for (const target of [ALICE, BOB, CARA]) await like(target);
    await expect(like(DAN)).rejects.toMatchObject({
      details: { resetsAt: '2026-09-17T22:00:00.000Z' },
    });

    // One second past Berlin midnight. No scheduler, no job — a new key.
    vi.setSystemTime(new Date('2026-09-17T22:00:01.000Z'));
    const after = await like(DAN);
    expect(after.likes).toMatchObject({
      limit: 3,
      remaining: 2,
      resetsAt: '2026-09-18T22:00:00.000Z',
    });
    expect([...redis.counters.keys()].toSorted()).toEqual([
      `quota:v1:${VIEWER}:${LIKE_QUOTA_COUNTER_KEY}:d2026-09-17`,
      `quota:v1:${VIEWER}:${LIKE_QUOTA_COUNTER_KEY}:d2026-09-18`,
    ]);
  });

  it('counts nothing under dating.likes.unlimited', async () => {
    resolver.denied.clear();
    const result = await like();
    expect(result.likes).toEqual({ unlimited: true, limit: null, remaining: null, resetsAt: null });
    expect(redis.counters.size).toBe(0);
    expect(result.recorded).toBe(true);
  });

  it('refuses every like while dating.daily_like_quota is unset, and writes nothing', async () => {
    config.rows.delete('dating.daily_like_quota@global');
    await expect(like()).rejects.toMatchObject({
      reason: 'unavailable',
      details: { reason: 'unconfigured' },
    });
    expect(store.rows.size).toBe(0);
    expect(redis.counters.size).toBe(0);
    // A pass never needed the number; its quota reads as "not configured".
    await expect(pass()).resolves.toMatchObject({
      recorded: true,
      likes: { unlimited: false, limit: null, remaining: null, resetsAt: null },
    });
  });

  it('refuses with reason "quota" and no resetsAt when the counter is unreachable', async () => {
    redis.failing = true;
    await expect(like()).rejects.toMatchObject({ reason: 'quota', details: { reason: 'quota' } });
    const error = await like().catch((e: unknown) => e);
    expect((error as { details?: Record<string, unknown> }).details).not.toHaveProperty('resetsAt');
    expect(store.rows.size).toBe(0);
  });

  it('hands the unit back when the write fails', async () => {
    store.failWrites = true;
    await expect(like()).rejects.toThrow('postgres is down');
    expect(redis.counters.get(counterKey()!)).toBe(0);
    expect(log.entries).toHaveLength(0);
    expect(events.swipes).toHaveLength(0);
  });

  it('a pass costs nothing and reports the quota as it stands', async () => {
    const result = await pass();
    expect(result).toMatchObject({ action: 'pass', recorded: true, mutual: false });
    expect(result.likes).toMatchObject({ unlimited: false, limit: 3, remaining: 3 });
    expect(redis.counters.size).toBe(0);
  });
});

describe('the pair', () => {
  it('answers the same live swipe once, spending nothing the second time', async () => {
    const first = await like();
    const again = await like();

    expect(first.recorded).toBe(true);
    expect(again).toMatchObject({ recorded: false, action: 'like', swipedAt: first.swipedAt });
    expect(again.likes.remaining).toBe(2);
    expect(redis.counters.get(counterKey()!)).toBe(1);
    expect(log.entries).toHaveLength(1);
    expect(events.swipes).toHaveLength(1);
  });

  it('refuses the other swipe on a pair already swiped — only Backtrack reopens it', async () => {
    await pass();
    await expect(like()).rejects.toMatchObject({
      reason: 'conflict',
      details: { reason: 'already_swiped' },
    });
    expect(redis.counters.get(counterKey()!)).toBe(0);
    expect((await store.row(VIEWER, ALICE))?.action).toBe('pass');

    await like(BOB);
    await expect(pass(BOB)).rejects.toMatchObject({ details: { reason: 'already_swiped' } });
  });

  it('reports mutual when the other person holds a live like, and says so on the event', async () => {
    store.seed({
      actorId: ALICE,
      targetId: VIEWER,
      action: 'like',
      createdAt: new Date(),
      undoneAt: null,
    });
    store.seed({
      actorId: BOB,
      targetId: VIEWER,
      action: 'pass',
      createdAt: new Date(),
      undoneAt: null,
    });

    expect((await like(ALICE)).mutual).toBe(true);
    expect((await like(BOB)).mutual).toBe(false);
    expect(events.swipes).toEqual([
      { actorId: VIEWER, targetId: ALICE, action: 'like', mutual: true },
      { actorId: VIEWER, targetId: BOB, action: 'like', mutual: false },
    ]);
  });

  it('takes the actor lock for every swipe and the pair lock for a like', async () => {
    await pass(ALICE);
    await like(BOB);
    expect(store.locks).toEqual([
      `actor:${VIEWER}`,
      `actor:${VIEWER}`,
      `pair:${[VIEWER, BOB].toSorted().join(':')}`,
    ]);
  });
});

describe('after commit', () => {
  it('appends the log row with the region and publishes dating.swiped, after the write', async () => {
    const at = new Date('2026-09-17T12:00:00.000Z');
    await like(ALICE, at);
    expect(log.entries).toEqual([
      { actorId: VIEWER, targetId: ALICE, kind: 'like', region: 'DE', at },
    ]);
    expect(events.swipes).toEqual([
      { actorId: VIEWER, targetId: ALICE, action: 'like', mutual: false },
    ]);
  });

  it('never fails a committed swipe because the history could not be written', async () => {
    log.throws = true;
    await expect(like()).resolves.toMatchObject({ recorded: true });
    expect(store.rows.size).toBe(1);
    expect(events.swipes).toHaveLength(1);
  });
});
