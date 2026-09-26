/**
 * `CandidateEngine` (P65 · `DATE-2`; PDD §10; ADR-073 §4, §6): the reads
 * around the pure functions — Date Mode, the cache, the cursor, relaxation,
 * the premium tiers re-asked at read time, and the two failure directions.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  candidateSeed,
  decodeCursor,
  DatingCandidateCursorSchema,
  DEFAULT_DATING_WEIGHTS,
  encodeCursor,
} from '@jeiger/contracts';

import { CandidateCache } from '../../../src/modules/dating/candidates/candidate-cache.js';
import {
  CandidateEngine,
  fingerprintOf,
  positionAfter,
  toRankable,
  utcDay,
} from '../../../src/modules/dating/candidates/candidate-engine.service.js';
import { CandidateExclusionRegistry } from '../../../src/modules/dating/candidates/candidate-exclusion.registry.js';
import { DatingRejectedError } from '../../../src/modules/dating/dating-errors.js';
import type { DatingActor } from '../../../src/modules/dating/dating.types.js';
import { FakeConfigStore } from '../entitlement/support/fakes.js';
import {
  ALICE,
  BOB,
  CARA,
  DAN,
  FakeDatingProfiles,
  FakeIncomingLikes,
  FakePeopleIndex,
  FakePreferencesStore,
  FakeProfileFields,
  FakeRedis,
  FakeResolver,
  FakeSocialGraph,
  FakeVisibilityStore,
  field,
  hit,
  NOW,
  VIEWER,
  viewerFacts,
} from './support/dating-fakes.js';

const actor: DatingActor = {
  userId: VIEWER,
  entitlement: { userId: VIEWER, audience: 'consumer', country: 'GB' },
};

let profiles: FakeDatingProfiles;
let preferences: FakePreferencesStore;
let fields: FakeProfileFields;
let social: FakeSocialGraph;
let exclusions: CandidateExclusionRegistry;
let index: FakePeopleIndex;
let redis: FakeRedis;
let config: FakeConfigStore;
let resolver: FakeResolver;
let visibility: FakeVisibilityStore;
let likes: FakeIncomingLikes;
let engine: CandidateEngine;

beforeEach(() => {
  profiles = new FakeDatingProfiles();
  preferences = new FakePreferencesStore();
  fields = new FakeProfileFields();
  fields.fields = [
    field('drinking', 'single_select', { premium: true }),
    field('height', 'number', { premium: true }),
    field('ethnicity', 'multi_select'),
  ];
  social = new FakeSocialGraph();
  exclusions = new CandidateExclusionRegistry();
  index = new FakePeopleIndex();
  redis = new FakeRedis();
  config = new FakeConfigStore();
  resolver = new FakeResolver();
  visibility = new FakeVisibilityStore();
  likes = new FakeIncomingLikes();
  engine = new CandidateEngine(
    profiles,
    preferences as never,
    fields as never,
    social,
    exclusions,
    likes,
    index,
    new CandidateCache(redis),
    config as never,
    resolver as never,
    {
      spotlightedAmong: async () => new Set<string>(),
      spotlightMultipliersAmong: async () => new Map<string, number>(),
    } as never,
    visibility as never,
  );
});

const page = (cursor?: string, limit = 20) => engine.page(actor, { cursor, limit, now: NOW });

describe('CandidateEngine.page', () => {
  it('refuses with reason "mode" when Date Mode is off or there is no profile', async () => {
    profiles.viewer = viewerFacts({ datingEnabled: false });
    await expect(page()).rejects.toMatchObject({ reason: 'mode' });
    profiles.viewer = null;
    await expect(page()).rejects.toMatchObject({ reason: 'mode' });
    expect(index.bodies).toHaveLength(0);
  });

  it('answers an empty page with reason "no_location" when the viewer has no home location', async () => {
    profiles.viewer = viewerFacts({ location: null });
    expect(await page()).toEqual({ items: [], nextCursor: null, reason: 'no_location' });
    expect(index.bodies).toHaveLength(0);
  });

  it('retrieves, ranks with the shipped weights, and pages with a cursor that carries the seed', async () => {
    index.answers = [
      [
        hit(ALICE, { distanceKm: 3 }),
        hit(BOB, { distanceKm: 1, priority: true }),
        hit(CARA, { distanceKm: 2 }),
      ],
    ];

    const first = await page(undefined, 2);
    expect(first.reason).toBeNull();
    expect(first.items[0]).toEqual({ userId: BOB, distanceKm: 1, relaxed: false });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    expect(decodeCursor(DatingCandidateCursorSchema, first.nextCursor)).toEqual({
      seed: candidateSeed(VIEWER, utcDay(NOW)),
      after: first.items[1]?.userId,
    });

    const second = await page(first.nextCursor ?? undefined, 2);
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect([...first.items, ...second.items].map((item) => item.userId).toSorted()).toEqual(
      [ALICE, BOB, CARA].toSorted(),
    );
    // The second page came from the cache, not a second retrieval.
    expect(index.bodies).toHaveLength(1);
  });

  it('is deterministic: the same day gives the same order with the cache gone, a different day may not', async () => {
    const hits = [ALICE, BOB, CARA, DAN].map((id) => hit(id, { distanceKm: 1 }));
    index.answers = [hits];

    const first = await page();
    redis.store.clear();
    const again = await page();
    expect(again.items).toEqual(first.items);

    const nextDay = await engine.page(actor, {
      limit: 20,
      now: new Date('2026-09-18T12:00:00.000Z'),
    });
    expect(nextDay.items.map((item) => item.userId).toSorted()).toEqual(
      first.items.map((item) => item.userId).toSorted(),
    );
    expect(config.overrides.size).toBe(0);
  });

  it('a cursor issued under yesterday’s seed keeps yesterday’s ordering', async () => {
    const hits = [ALICE, BOB, CARA, DAN].map((id) => hit(id, { distanceKm: 1 }));
    index.answers = [hits];
    const yesterday = new Date('2026-09-16T23:59:00.000Z');
    const first = await engine.page(actor, { limit: 2, now: yesterday });
    const second = await engine.page(actor, {
      limit: 2,
      cursor: first.nextCursor ?? undefined,
      now: NOW,
    });
    const whole = await engine.page(actor, { limit: 4, now: yesterday });
    expect([...first.items, ...second.items]).toEqual(whole.items);
  });

  it('applies blocks and registered exclusions to the query and again to the cached page', async () => {
    index.answers = [[hit(ALICE), hit(BOB), hit(CARA)]];
    await page();
    // A block lands after the ordering was cached.
    social.blocked = [BOB];
    exclusions.register({ name: 'swipes', excludedIdsFor: async () => [CARA] });

    const served = await page();
    expect(served.items.map((item) => item.userId)).toEqual([ALICE]);
    expect(index.bodies).toHaveLength(1);

    redis.store.clear();
    await page();
    const query = index.bodies[1]?.['query'] as {
      bool: { must_not: { ids: { values: string[] } }[] };
    };
    expect(query.bool.must_not[0]?.ids.values).toEqual([VIEWER, BOB, CARA]);
  });

  it('fails the page when the block list or an exclusion contributor cannot answer', async () => {
    social.throws = true;
    await expect(page()).rejects.toMatchObject({ reason: 'unavailable' });
    social.throws = false;
    exclusions.register({
      name: 'matches',
      excludedIdsFor: async () => {
        throw new Error('matches down');
      },
    });
    await expect(page()).rejects.toMatchObject({ reason: 'unavailable' });
  });

  /*
   * P71 · `DATE-7` — the acceptance test: "snooze exclusion in candidate
   * generation". A snoozed person is hidden from a freshly built page *and*
   * from a page served from the cache built before they snoozed; an
   * incognito person only from viewers they have not liked.
   */
  it('excludes a snoozed person from a fresh page and from a page cached before the snooze', async () => {
    index.answers = [[hit(ALICE), hit(BOB), hit(CARA)]];
    visibility.snooze(ALICE, new Date(NOW.getTime() - 60_000), null, 'travelling');
    const fresh = await page();
    expect(fresh.items.map((item) => item.userId)).not.toContain(ALICE);
    expect(fresh.items).toHaveLength(2);

    // BOB snoozes after the ordering was cached: the cached page still hides him.
    visibility.snooze(BOB, NOW, new Date(NOW.getTime() + 24 * 3_600_000));
    const cached = await page();
    expect(index.bodies).toHaveLength(1);
    expect(cached.items.map((item) => item.userId)).toEqual([CARA]);
  });

  it('shows a person again once a timed snooze has lapsed, before any job runs', async () => {
    index.answers = [[hit(ALICE), hit(BOB)]];
    visibility.snooze(ALICE, new Date(NOW.getTime() - 3_600_000), new Date(NOW.getTime() - 1));
    const served = await page();
    expect(served.items.map((item) => item.userId).toSorted()).toEqual([ALICE, BOB].toSorted());
  });

  it('shows an incognito person only to the people they liked', async () => {
    index.answers = [[hit(ALICE), hit(BOB)]];
    visibility.incognito(ALICE);
    expect((await page()).items.map((item) => item.userId)).toEqual([BOB]);

    // ALICE likes the viewer: she is visible to them from the same cached page.
    likes.like(ALICE, VIEWER);
    expect((await page()).items.map((item) => item.userId).toSorted()).toEqual(
      [ALICE, BOB].toSorted(),
    );
    // "Liked the viewer" is asked only about the incognito candidates.
    expect(likes.calls.at(-1)).toEqual([ALICE]);
  });

  it('snooze outranks incognito: a snoozed person who liked the viewer stays hidden', async () => {
    index.answers = [[hit(ALICE), hit(BOB)]];
    visibility.incognito(ALICE);
    visibility.snooze(ALICE, NOW, null);
    likes.like(ALICE, VIEWER);
    expect((await page()).items.map((item) => item.userId)).toEqual([BOB]);
  });

  it('keeps cursors consistent: a hidden person is removed before the page is cut', async () => {
    index.answers = [[hit(ALICE), hit(BOB), hit(CARA), hit(DAN)]];
    const first = await page(undefined, 2);
    const hiddenLater = first.items[0]?.userId ?? ALICE;
    visibility.snooze(hiddenLater, NOW, null);
    const second = await page(first.nextCursor ?? undefined, 2);
    const all = [...first.items, ...second.items].map((item) => item.userId);
    // Nobody is skipped because the snoozed person was on the page already read.
    expect(new Set(all).size).toBe(all.length);
    expect(second.items.map((item) => item.userId)).not.toContain(hiddenLater);
  });

  it('refuses the page rather than show anybody when Snooze/Incognito cannot be read', async () => {
    index.answers = [[hit(ALICE)]];
    visibility.failing = true;
    await expect(page()).rejects.toMatchObject({ reason: 'unavailable' });
  });

  it('applies the same rule to Discover’s drawn set (recommend)', async () => {
    index.answers = [[hit(ALICE), hit(BOB), hit(CARA)]];
    visibility.snooze(BOB, NOW, null);
    visibility.incognito(CARA);
    const drawn = await engine.recommend(actor, {
      weights: DEFAULT_DATING_WEIGHTS,
      seed: 'discover:2026-09-17:viewer',
      count: 4,
      now: NOW,
    });
    expect(drawn.items.map((item) => item.userId)).toEqual([ALICE]);
  });

  it('turns an unreachable index into "unavailable", never an empty page', async () => {
    index.throws = true;
    await expect(page()).rejects.toBeInstanceOf(DatingRejectedError);
    await expect(page()).rejects.toMatchObject({ reason: 'unavailable' });
  });

  it('appends relaxed candidates after the strict pool when the viewer asked and the pool is short', async () => {
    config.overrides.set('dating.candidate_pool_size', 10);
    preferences.rows.set(VIEWER, {
      basic: {
        ageMin: 25,
        ageMax: 30,
        distanceKm: 20,
        verifiedOnly: true,
        languages: [],
        similarInterests: false,
        showOthersWhenExhausted: true,
      },
      advanced: {},
    });
    index.answers = [[hit(ALICE)], [hit(BOB), hit(CARA)]];

    const served = await page();
    expect(served.items.map((item) => [item.userId, item.relaxed])).toEqual(
      [[ALICE, false], ...[BOB, CARA].map((id) => [id, true]).toSorted()]
        .map(([id, relaxed]) => [id, relaxed])
        .toSorted((a, b) => (a[1] === b[1] ? 0 : a[1] ? 1 : -1)),
    );
    expect(index.bodies).toHaveLength(2);
    const relaxedQuery = index.bodies[1] as {
      query: { bool: { filter: unknown[]; must_not: { ids: { values: string[] } }[] } };
    };
    // The relaxed query excludes what the strict one found and drops the preferences.
    expect(relaxedQuery.query.bool.must_not[0]?.ids.values).toContain(ALICE);
    expect(JSON.stringify(relaxedQuery.query.bool.filter)).not.toContain('verified');
  });

  it('does not relax when the viewer did not ask, or when the strict pool filled', async () => {
    config.overrides.set('dating.candidate_pool_size', 10);
    index.answers = [[hit(ALICE)]];
    await page();
    expect(index.bodies).toHaveLength(1);

    preferences.rows.set(VIEWER, {
      basic: {
        ...(preferences.rows.get(VIEWER)?.basic ?? (await preferences.find(VIEWER)).basic),
        showOthersWhenExhausted: true,
      },
      advanced: {},
    });
    config.overrides.set('dating.candidate_pool_size', 1);
    redis.store.clear();
    await page();
    expect(index.bodies).toHaveLength(2);
  });

  it('drops the advanced and ethnicity filters a viewer no longer holds, instead of refusing', async () => {
    preferences.rows.set(VIEWER, {
      basic: (await preferences.find(VIEWER)).basic,
      advanced: { drinking: ['a'], height: { min: 170 }, ethnicity: ['b'] },
    });
    index.answers = [[hit(ALICE)]];

    await page();
    let filter = JSON.stringify((index.bodies[0] as { query: unknown }).query);
    expect(filter).toContain('attributes.terms.drinking');
    expect(filter).toContain('attributes.number.height');
    expect(filter).toContain('attributes.terms.ethnicity');

    resolver.deny('filters.advanced');
    resolver.deny('filters.ethnicity', 'geo');
    redis.store.clear();
    await page();
    filter = JSON.stringify((index.bodies[1] as { query: unknown }).query);
    expect(filter).not.toContain('drinking');
    expect(filter).not.toContain('height');
    expect(filter).not.toContain('ethnicity');
    // Asked as the request was made: with the country the edge supplied.
    expect(resolver.asked.every((ask) => ask.context.country === 'GB')).toBe(true);
  });

  it('clamps the distance to the region ceiling and defaults it to the region radius', async () => {
    config.overrides.set('search.default_radius_km', 25);
    config.overrides.set('search.max_radius_km', 100);
    index.answers = [[]];
    await page();
    expect(JSON.stringify(index.bodies[0])).toContain('"distance":"25km"');

    preferences.rows.set(VIEWER, {
      basic: { ...(await preferences.find(VIEWER)).basic, distanceKm: 5_000 },
      advanced: {},
    });
    await page();
    expect(JSON.stringify(index.bodies[1])).toContain('"distance":"100km"');
  });

  it('writes the ordering with the configured TTL and survives a Redis that is down', async () => {
    config.overrides.set('dating.candidate_cache_seconds', 42);
    index.answers = [[hit(ALICE)]];
    await page();
    expect([...redis.ttls.values()]).toEqual([42]);

    redis.throws = true;
    const served = await page();
    expect(served.items.map((item) => item.userId)).toEqual([ALICE]);
  });
});

describe('the pure helpers', () => {
  it('positionAfter resumes after the id, or from the start when it is gone', () => {
    const order = [ALICE, BOB, CARA].map((userId) => ({ userId, distanceKm: 1, relaxed: false }));
    expect(positionAfter(order, BOB)).toBe(2);
    expect(positionAfter(order, DAN)).toBe(0);
  });

  it('fingerprintOf ignores order inside lists and changes with the day and the weights', () => {
    const base = {
      viewer: {
        userId: VIEWER,
        ageYears: 30,
        gender: 'woman',
        seeking: ['a', 'b'],
        interests: ['x', 'y'],
        location: { lat: 1, lon: 2 },
      },
      basic: {
        ageMin: null,
        ageMax: null,
        distanceKm: null,
        verifiedOnly: false,
        languages: [],
        similarInterests: false,
        showOthersWhenExhausted: false,
      },
      distanceKm: 25,
      advanced: {},
      advancedKinds: new Map(),
      ethnicity: undefined,
      size: 500,
      now: NOW,
    };
    const a = fingerprintOf(base, DEFAULT_DATING_WEIGHTS);
    const b = fingerprintOf(
      { ...base, viewer: { ...base.viewer, seeking: ['b', 'a'], interests: ['y', 'x'] } },
      DEFAULT_DATING_WEIGHTS,
    );
    expect(a).toBe(b);
    expect(
      fingerprintOf({ ...base, now: new Date('2026-09-18T00:00:00.000Z') }, DEFAULT_DATING_WEIGHTS),
    ).not.toBe(a);
    expect(fingerprintOf(base, { ...DEFAULT_DATING_WEIGHTS, proximity: 1 })).not.toBe(a);
  });

  it('toRankable reads the distance from the sort and the signals from the source, defensively', () => {
    expect(
      toRankable(
        hit(ALICE, { distanceKm: 4.5, interests: ['x'], verified: true, priority: true }),
        true,
      ),
    ).toEqual({
      userId: ALICE,
      distanceKm: 4.5,
      updatedAtMs: Date.parse('2026-09-01T00:00:00.000Z'),
      interests: ['x'],
      verified: true,
      priority: true,
      likedYou: true,
    });
    expect(
      toRankable(
        { id: BOB, index: 'people', score: null, sort: null, source: {}, highlight: {} },
        false,
      ),
    ).toEqual({
      userId: BOB,
      distanceKm: null,
      updatedAtMs: 0,
      interests: [],
      verified: false,
      priority: false,
      likedYou: false,
    });
  });

  it('a tampered cursor starts from the beginning', () => {
    expect(
      decodeCursor(DatingCandidateCursorSchema, encodeCursor({ seed: 's', after: 'nope' })),
    ).toBeNull();
  });
});
