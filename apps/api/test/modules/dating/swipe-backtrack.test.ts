/**
 * Backtrack (P66 · `DATE-1`; feature map §15 "Backtrack (undo left only)").
 *
 * The task's acceptance is "**backtrack only reverts a pass**": a like is
 * never undone, a pass is undone once, a backtrack cannot chain, and the
 * latest swipe is what decides — so a pass followed by a like leaves nothing
 * to undo. `GET /me/dating/swipes` answers the same rule as `undoable`.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import { LikeQuotaService } from '../../../src/modules/dating/swipes/like-quota.service.js';
import { SwipeService } from '../../../src/modules/dating/swipes/swipe.service.js';
import { QuotaService } from '../../../src/modules/entitlement/quota/quota.service.js';
import { FakeQuotaRedis } from '../entitlement/support/fakes.js';
import {
  ALICE,
  BOB,
  candidateFacts,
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
const T1 = new Date('2026-09-17T10:00:00.000Z');
const T2 = new Date('2026-09-17T10:01:00.000Z');
const T3 = new Date('2026-09-17T10:02:00.000Z');

let store: FakeSwipeStore;
let log: FakeSwipeLog;
let events: FakeDatingEvents;
let profiles: FakeDatingProfiles;
let resolver: FakeResolver;
let service: SwipeService;

beforeEach(() => {
  store = new FakeSwipeStore();
  log = new FakeSwipeLog();
  events = new FakeDatingEvents();
  profiles = new FakeDatingProfiles();
  profiles.viewer = viewerFacts();
  profiles.candidates.set(ALICE, candidateFacts({ userId: ALICE }));
  profiles.candidates.set(BOB, candidateFacts({ userId: BOB }));
  resolver = new FakeResolver();
  const config = new FakeScopedConfig().set('dating.daily_like_quota', 'global', 10);
  const likeQuota = new LikeQuotaService(
    new QuotaService(new FakeQuotaRedis() as never, config as never),
    config as never,
    resolver as never,
  );
  service = new SwipeService(
    store as never,
    log as never,
    likeQuota,
    events as never,
    config as never,
    resolver as never,
    profiles,
    new FakeSocialGraph(),
  );
});

const pass = (targetId: string, now: Date) =>
  service.swipe(actor, { targetId, action: 'pass' }, now);
const like = (targetId: string, now: Date) =>
  service.swipe(actor, { targetId, action: 'like' }, now);

describe('backtrack only reverts a pass', () => {
  it('refuses with reason "mode" when Date Mode is off', async () => {
    profiles.viewer = viewerFacts({ datingEnabled: false });
    await expect(service.backtrack(actor, T1)).rejects.toMatchObject({ reason: 'mode' });
  });

  it('has nothing to undo before any swipe', async () => {
    await expect(service.backtrack(actor, T1)).rejects.toMatchObject({
      reason: 'conflict',
      details: { reason: 'nothing_to_undo' },
    });
  });

  it('never undoes a like', async () => {
    await like(ALICE, T1);
    await expect(service.backtrack(actor, T2)).rejects.toMatchObject({
      details: { reason: 'last_swipe_was_like' },
    });
    expect((await store.row(VIEWER, ALICE))?.undoneAt).toBeNull();
    expect(log.entries.map((entry) => entry.kind)).toEqual(['like']);
  });

  it('undoes the last pass: the row is marked, the log and the event say so, the feed re-includes the person', async () => {
    await pass(ALICE, T1);
    expect(await store.liveTargetsOf(VIEWER)).toEqual([ALICE]);

    const undone = await service.backtrack(actor, T2);

    expect(undone).toEqual({ targetId: ALICE, undoneAt: T2.toISOString() });
    expect((await store.row(VIEWER, ALICE))?.undoneAt).toEqual(T2);
    expect(await store.liveTargetsOf(VIEWER)).toEqual([]);
    expect(log.entries.map((entry) => [entry.kind, entry.targetId])).toEqual([
      ['pass', ALICE],
      ['backtrack', ALICE],
    ]);
    expect(events.swipes.at(-1)).toEqual({
      actorId: VIEWER,
      targetId: ALICE,
      action: 'backtrack',
      mutual: false,
    });
    expect(store.locks.at(-1)).toBe(`actor:${VIEWER}`);
  });

  it('does not chain: the pass before an undone pass is not "the last pass"', async () => {
    await pass(BOB, T1);
    await pass(ALICE, T2);
    await service.backtrack(actor, T3);

    await expect(service.backtrack(actor, new Date(T3.getTime() + 1_000))).rejects.toMatchObject({
      details: { reason: 'nothing_to_undo' },
    });
    expect((await store.row(VIEWER, BOB))?.undoneAt).toBeNull();
  });

  it('is decided by the latest swipe of any kind: a pass followed by a like leaves nothing', async () => {
    await pass(ALICE, T1);
    await like(BOB, T2);
    await expect(service.backtrack(actor, T3)).rejects.toMatchObject({
      details: { reason: 'last_swipe_was_like' },
    });
    expect((await store.row(VIEWER, ALICE))?.undoneAt).toBeNull();
  });

  it('lets the pair be swiped again after an undo, as a new swipe', async () => {
    await pass(ALICE, T1);
    await service.backtrack(actor, T2);

    const again = await like(ALICE, T3);
    expect(again).toMatchObject({ recorded: true, action: 'like', swipedAt: T3.toISOString() });
    expect(await store.row(VIEWER, ALICE)).toMatchObject({ action: 'like', undoneAt: null });
  });
});

describe('GET /me/dating/swipes', () => {
  it('names the pass Backtrack would undo, and nothing once it is undone', async () => {
    await pass(ALICE, T1);
    expect((await service.status(actor, T2)).backtrack).toEqual({
      allowed: true,
      undoable: { targetId: ALICE, swipedAt: T1.toISOString() },
    });

    await service.backtrack(actor, T2);
    expect((await service.status(actor, T3)).backtrack.undoable).toBeNull();
  });

  it('carries the can() reason when Backtrack is not granted, and the quota as it stands', async () => {
    resolver.deny('dating.backtrack');
    const status = await service.status(actor, T1);
    expect(status.backtrack).toMatchObject({ allowed: false, reason: 'plan', undoable: null });
    expect(status.likes).toEqual({ unlimited: true, limit: null, remaining: null, resetsAt: null });
  });
});
