/**
 * `SRCH-4` · P83e — the discovery vocabulary and the two pure rules
 * (ADR-094; feature map §5 row 6).
 *
 * The file is small because most of this task's arithmetic is Lucene's. What
 * is here is what two readers apply: the seed a shelf is shuffled by, which the
 * API sends to OpenSearch and a test reproduces, and the overlap score, which
 * the nightly build computes and a reader is shown.
 */

import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';

import {
  DEFAULT_RECOMMENDATION_RELATED_SETTINGS,
  DISCOVERY_SHELVES,
  DISCOVERY_SHELF_TYPES,
  DiscoveryResponseSchema,
  RECOMMENDATION_TERMS,
  RecommendationRelatedSettingsSchema,
  RecommendationWeightsSchema,
  SEARCH_RANKING_TERMS,
  SearchRankingWeightsSchema,
  discoverySeedDay,
  discoverySeedOf,
  queryOverlapScore,
} from '../src/index.js';

const SHELF = fc.constantFrom(...DISCOVERY_SHELVES);
const REGION = fc.stringMatching(/^[a-z]{2}$/u);
/**
 * `noInvalidDate` even with `min` and `max`: `fc.date()` includes `Invalid
 * Date` in its range by default whatever the bounds, and `toISOString` throws
 * on it — so without this the property fails on the seeds that happen to draw
 * one, which is a flake rather than a finding.
 */
const DAY = fc
  .date({
    min: new Date('2000-01-01T00:00:00.000Z'),
    max: new Date('2099-12-31T00:00:00.000Z'),
    noInvalidDate: true,
  })
  .map((value) => value.toISOString().slice(0, 10));

describe('the shelf catalogue', () => {
  it('names every shelf in feature map §5 row 6 that answers result cards', () => {
    expect([...DISCOVERY_SHELVES]).toEqual([
      'recommended',
      'hot_and_new',
      'popular',
      'near_you',
      'suggested_events',
      'suggested_groups',
    ]);
  });

  it('gives every shelf at least one entity type to draw from', () => {
    for (const shelf of DISCOVERY_SHELVES) {
      expect(DISCOVERY_SHELF_TYPES[shelf].length).toBeGreaterThan(0);
    }
  });

  /**
   * The omission is the point, so it is asserted rather than left to be noticed.
   * An event carries neither `reviewCount` nor `memberCount`, so it could never
   * clear a popularity floor — PRD §12 q575.
   */
  it('leaves `event` out of `popular`, because an event has no popularity signal', () => {
    expect(DISCOVERY_SHELF_TYPES.popular).not.toContain('event');
    expect(DISCOVERY_SHELF_TYPES.hot_and_new).toContain('event');
  });
});

describe('the weights', () => {
  /**
   * The schemas are the *same object*, which is what makes "one vocabulary"
   * true mechanically rather than by agreement — a seventh term can only ever
   * be added to both at once.
   */
  it('is the same schema as the ranking weights, not a copy of its fields', () => {
    expect(RecommendationWeightsSchema).toBe(SearchRankingWeightsSchema);
    expect(RECOMMENDATION_TERMS).toBe(SEARCH_RANKING_TERMS);
  });

  it('refuses `engagement`, for the reason q572 records', () => {
    const weights = Object.fromEntries(RECOMMENDATION_TERMS.map((term) => [term, 1]));
    expect(RecommendationWeightsSchema.safeParse(weights).success).toBe(true);
    expect(RecommendationWeightsSchema.safeParse({ ...weights, engagement: 1 }).success).toBe(
      false,
    );
  });

  it('refuses a partial weight map, so a missing term is never a silent zero', () => {
    expect(RecommendationWeightsSchema.safeParse({ location: 1 }).success).toBe(false);
  });
});

describe('the related-query build settings', () => {
  it('ships values that parse', () => {
    expect(
      RecommendationRelatedSettingsSchema.parse(DEFAULT_RECOMMENDATION_RELATED_SETTINGS),
    ).toEqual(DEFAULT_RECOMMENDATION_RELATED_SETTINGS);
  });

  it('refuses an overlap floor of zero, which would relate every pair of phrases', () => {
    expect(
      RecommendationRelatedSettingsSchema.safeParse({
        ...DEFAULT_RECOMMENDATION_RELATED_SETTINGS,
        minOverlap: 0,
      }).success,
    ).toBe(false);
  });
});

describe('discoverySeedOf', () => {
  it('is deterministic', () => {
    fc.assert(
      fc.property(SHELF, REGION, DAY, (shelf, region, day) => {
        expect(discoverySeedOf(shelf, region, day)).toBe(discoverySeedOf(shelf, region, day));
      }),
    );
  });

  /**
   * The cluster reads `random_score.seed` as a 32-bit signed integer. A value
   * above `2^31 - 1` is a long where an int is expected, which is a 400 on
   * every shelf rather than a bad order.
   */
  it('stays inside a signed 32-bit integer', () => {
    fc.assert(
      fc.property(SHELF, REGION, DAY, (shelf, region, day) => {
        const seed = discoverySeedOf(shelf, region, day);
        expect(Number.isSafeInteger(seed)).toBe(true);
        expect(seed).toBeGreaterThanOrEqual(0);
        expect(seed).toBeLessThanOrEqual(2_147_483_647);
      }),
    );
  });

  /**
   * Without the shelf in the seed, a listing that is both new and nearby would
   * sit at the same relative position in Hot & New and in Near you, and two
   * shelves on one page would visibly agree.
   */
  it('gives two shelves of one region and day different seeds', () => {
    const seeds = new Set(
      DISCOVERY_SHELVES.map((shelf) => discoverySeedOf(shelf, 'gb', '2026-09-20')),
    );
    expect(seeds.size).toBe(DISCOVERY_SHELVES.length);
  });

  it('gives two days and two regions different seeds', () => {
    expect(discoverySeedOf('popular', 'gb', '2026-09-20')).not.toBe(
      discoverySeedOf('popular', 'gb', '2026-09-21'),
    );
    expect(discoverySeedOf('popular', 'gb', '2026-09-20')).not.toBe(
      discoverySeedOf('popular', 'us', '2026-09-20'),
    );
  });

  /** The separator: without one, `ab`+`c` and `a`+`bc` would seed identically. */
  it('separates its parts', () => {
    expect(discoverySeedOf('popular', 'gb', '2026-09-20')).not.toBe(
      discoverySeedOf('popular', 'g', 'b2026-09-20'),
    );
  });
});

describe('discoverySeedDay', () => {
  it('is the UTC date', () => {
    expect(discoverySeedDay(new Date('2026-09-20T23:59:59.999Z'))).toBe('2026-09-20');
    expect(discoverySeedDay(new Date('2026-09-21T00:00:00.000Z'))).toBe('2026-09-21');
  });

  /**
   * Bounded to dates a clock can hold rather than `fc.date()`'s full range:
   * `toISOString` writes a six-digit expanded year outside 0000–9999, which the
   * response schema refuses — correctly, since nothing on the wire should carry
   * `+010000-01-01`, and `now` here is always `new Date()`.
   */
  it('produces a day the response schema accepts', () => {
    fc.assert(
      fc.property(
        fc.date({
          min: new Date('1970-01-01T00:00:00.000Z'),
          max: new Date('9999-12-31T00:00:00.000Z'),
          noInvalidDate: true,
        }),
        (now) => {
          const parsed = DiscoveryResponseSchema.safeParse({
            shelves: [],
            seedDay: discoverySeedDay(now),
          });
          expect(parsed.success).toBe(true);
        },
      ),
    );
  });
});

describe('queryOverlapScore', () => {
  it('is 1 for identical sets and 0 for disjoint ones', () => {
    expect(queryOverlapScore(['a', 'b'], ['b', 'a'])).toBe(1);
    expect(queryOverlapScore(['a'], ['b'])).toBe(0);
  });

  it('is 0 when either side found nothing', () => {
    expect(queryOverlapScore([], ['a'])).toBe(0);
    expect(queryOverlapScore(['a'], [])).toBe(0);
  });

  it('is symmetric and bounded', () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 1 }), { maxLength: 20 }),
        fc.array(fc.string({ minLength: 1 }), { maxLength: 20 }),
        (left, right) => {
          const score = queryOverlapScore(left, right);
          expect(score).toBe(queryOverlapScore(right, left));
          expect(score).toBeGreaterThanOrEqual(0);
          expect(score).toBeLessThanOrEqual(1);
        },
      ),
    );
  });

  it('ignores duplicates, because a document found twice is one document', () => {
    expect(queryOverlapScore(['a', 'a', 'b'], ['a', 'b', 'b'])).toBe(1);
  });

  /**
   * The denominator is what this test is about. A phrase that finds everything
   * shares documents with every other phrase; dividing by the union is what
   * stops it being *related* to every other phrase.
   */
  it('scores a broad phrase against a narrow one low, not high', () => {
    const narrow = ['a', 'b'];
    const broad = Array.from({ length: 50 }, (_unused, index) => `x${String(index)}`).concat(
      narrow,
    );

    expect(queryOverlapScore(narrow, narrow)).toBe(1);
    expect(queryOverlapScore(narrow, broad)).toBeLessThan(0.05);
  });

  /** A superset of a set is related to it by exactly |small| / |large|. */
  it('is the intersection over the union', () => {
    expect(queryOverlapScore(['a', 'b'], ['a', 'b', 'c', 'd'])).toBe(0.5);
    expect(queryOverlapScore(['a', 'b', 'c'], ['b', 'c', 'd'])).toBe(0.5);
  });
});
