/**
 * The `'swipes'` exclusion, through the real engine (P66 · `DATE-1`;
 * ADR-073 §4, ADR-074 §5) — the task's **ordering test**.
 *
 * What it proves: registering the contributor removes every live swipe
 * target from the page and changes nothing else about the order — the
 * engine's deterministic sequence minus the swiped ids, across pages under
 * one cursor — a backtracked pass returns, and a store that cannot answer
 * refuses the page rather than show somebody a person they passed on.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { LIKE_QUOTA_COUNTER_KEY } from '@jeiger/contracts';

import { CandidateCache } from '../../../src/modules/dating/candidates/candidate-cache.js';
import { CandidateEngine } from '../../../src/modules/dating/candidates/candidate-engine.service.js';
import { CandidateExclusionRegistry } from '../../../src/modules/dating/candidates/candidate-exclusion.registry.js';
import { SwipeExclusionContributor } from '../../../src/modules/dating/swipes/swipe-exclusion.contributor.js';
import { SwipeLikesReader } from '../../../src/modules/dating/swipes/swipe-likes.reader.js';
import { FakeConfigStore } from '../entitlement/support/fakes.js';
import {
  ALICE,
  BOB,
  CARA,
  DAN,
  FakeDatingProfiles,
  FakePeopleIndex,
  FakePreferencesStore,
  FakeProfileFields,
  FakeRedis,
  FakeResolver,
  FakeSocialGraph,
  FakeVisibilityStore,
  hit,
  NOW,
  VIEWER,
} from './support/dating-fakes.js';
import { FakeSwipeStore } from './support/swipe-fakes.js';

const EVE = 'ffffffff-0000-4000-8000-000000000006';
const actor = {
  userId: VIEWER,
  entitlement: { userId: VIEWER, audience: 'consumer' as const, country: 'GB' },
};

let store: FakeSwipeStore;
let registry: CandidateExclusionRegistry;
let index: FakePeopleIndex;
let redis: FakeRedis;
let engine: CandidateEngine;

beforeEach(() => {
  store = new FakeSwipeStore();
  registry = new CandidateExclusionRegistry();
  new SwipeExclusionContributor(registry, store as never).onModuleInit();
  redis = new FakeRedis();
  index = new FakePeopleIndex();
  index.answers = [
    [
      hit(ALICE, { distanceKm: 1 }),
      hit(BOB, { distanceKm: 2 }),
      hit(CARA, { distanceKm: 3 }),
      hit(DAN, { distanceKm: 4 }),
      hit(EVE, { distanceKm: 5 }),
    ],
  ];
  engine = new CandidateEngine(
    new FakeDatingProfiles(),
    new FakePreferencesStore() as never,
    new FakeProfileFields() as never,
    new FakeSocialGraph(),
    registry,
    new SwipeLikesReader(store as never),
    index,
    new CandidateCache(redis),
    new FakeConfigStore() as never,
    new FakeResolver() as never,
    {
      spotlightedAmong: async () => new Set<string>(),
      spotlightMultipliersAmong: async () => new Map<string, number>(),
    } as never,
    new FakeVisibilityStore() as never,
  );
});

const ids = async (limit = 20, cursor?: string) =>
  (await engine.page(actor, { cursor, limit, now: NOW })).items.map((item) => item.userId);

const swipe = (targetId: string, action: 'like' | 'pass', undone = false) =>
  store.seed({
    actorId: VIEWER,
    targetId,
    action,
    createdAt: NOW,
    undoneAt: undone ? NOW : null,
  });

describe("the 'swipes' exclusion keeps the engine's order minus the swiped", () => {
  it('registers under its name', () => {
    expect(registry.claimed()).toEqual(['swipes']);
  });

  it('removes a passed and a liked person, and only them', async () => {
    const before = await ids();
    swipe(BOB, 'pass');
    swipe(DAN, 'like');

    // The cached order is filtered again on read — no new query was needed.
    const after = await ids();
    expect(after).toEqual(before.filter((id) => id !== BOB && id !== DAN));
    expect(after).toHaveLength(3);
    expect(index.bodies).toHaveLength(1);

    // And a rebuild tells the query itself, so the pool is not spent on them.
    redis.store.clear();
    expect(await ids()).toEqual(after);
    const body = index.bodies.at(-1) as {
      query: { bool: { must_not: { ids: { values: string[] } }[] } };
    };
    expect(body.query.bool.must_not[0]?.ids.values).toEqual(
      expect.arrayContaining([VIEWER, BOB, DAN]),
    );
  });

  it('pages the same sequence under one cursor after a swipe made mid-scroll', async () => {
    const whole = await ids();
    const first = await engine.page(actor, { limit: 2, now: NOW });
    expect(first.items.map((item) => item.userId)).toEqual(whole.slice(0, 2));

    // Swipe on the two just shown, then page on: the next two of the same order.
    swipe(whole[0]!, 'like');
    swipe(whole[1]!, 'pass');
    const second = await engine.page(actor, { cursor: first.nextCursor!, limit: 2, now: NOW });
    expect(second.items.map((item) => item.userId)).toEqual(whole.slice(2, 4));
  });

  it('brings a backtracked pass back, and keeps an undone row out of the exclusion', async () => {
    swipe(CARA, 'pass', true);
    expect(await ids()).toContain(CARA);
  });

  it("someone who liked the viewer ranks first: the 'likedYou' term is bound", async () => {
    store.seed({ actorId: EVE, targetId: VIEWER, action: 'like', createdAt: NOW, undoneAt: null });
    expect((await ids())[0]).toBe(EVE);
  });

  it('refuses the page when the store cannot answer, never showing somebody their passes', async () => {
    store.liveTargetsOf = async () => {
      throw new Error('postgres is down');
    };
    await expect(ids()).rejects.toMatchObject({ reason: 'unavailable' });
  });

  it('names the counter the quota lives under, for the record', () => {
    expect(LIKE_QUOTA_COUNTER_KEY).toBe('dating.likes');
  });
});
