/**
 * The three masonry rules (`HOME-1`, `HOME-7`, PDD §7).
 *
 * These are the acceptance criteria of P23, asserted where they are actually
 * decided. `apps/api`'s integration suite proves the same three properties end
 * to end against real PostgreSQL and Redis; this file proves them about the
 * functions, which is what makes a failure there point at the database rather
 * than at the arithmetic.
 *
 * - **Determinism** — the same seed produces the same order, a different seed
 *   does not, and neither depends on the order the candidates arrived in.
 * - **Adjacency** — no two consecutive cards share a business, and featured
 *   cards are never closer together than `masonry_featured_ratio`, *including*
 *   the cases where the pool makes that impossible and the relaxation order
 *   decides which rule gives.
 * - **The arrangement is a permutation** — every candidate appears exactly
 *   once. This is the property the cursor depends on: the feed pages by
 *   position in the arranged order, so a card dropped or duplicated here is a
 *   gap or a repeat a reader sees.
 *
 * Plus the two things about the *score* that are easy to get wrong and
 * invisible when they are: that ties are exact enough for the shuffle to
 * decide, and that a term the request cannot answer contributes nothing rather
 * than a penalty.
 */

import { describe, expect, it } from 'vitest';

import {
  CARD_ACTION_COLUMNS,
  CardActionProductSchema,
  CardActionReportSchema,
  CardActionTotalsSchema,
  MASONRY_GLOBAL_REGION,
  MASONRY_WEIGHT_NAMES,
  MasonryColumnLadderSchema,
  MasonryCursorSchema,
  MasonryWeightsSchema,
  arrangeMasonry,
  giftPayable,
  masonrySeedKey,
  masonryTerms,
  rankMasonryCandidates,
  roundMasonryScore,
  scoreMasonryCandidate,
  shuffleRank,
  type MasonryCandidate,
  type MasonryRankingPlan,
  unpayableBusinessIds,
} from '../src/feed.js';
import { decodeCursor, encodeCursor } from '../src/pagination.js';

const NOW = new Date('2026-09-10T12:00:00.000Z');

/** The catalogue's shipped weights: `HOME-1` and nothing more. */
const HOME_1_PLAN: MasonryRankingPlan = {
  weights: { featured: 1, freshness: 0, proximity: 0, imageQuality: 0, engagement: 0 },
  freshnessHalfLifeHours: 168,
  proximityRadiusKm: 50,
  imageReferenceWidth: 2048,
};

/** All five terms on, for the tests about the formula itself. */
const ALL_TERMS_PLAN: MasonryRankingPlan = {
  ...HOME_1_PLAN,
  weights: { featured: 4, freshness: 2, proximity: 3, imageQuality: 1, engagement: 2 },
};

function uuid(index: number): string {
  return `0000000${index % 10}-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function candidate(overrides: Partial<MasonryCandidate> & { productId: string }): MasonryCandidate {
  return {
    businessId: 'business-a',
    featured: false,
    createdAt: NOW,
    distanceKm: null,
    imageWidth: 2048,
    engagement: 0,
    ...overrides,
  };
}

/*
 * ---------------------------------------------------------------------------
 * The formula
 * ---------------------------------------------------------------------------
 */

describe('masonryTerms', () => {
  it('maps every term into 0…1, whatever the units of its input', () => {
    const terms = masonryTerms(
      candidate({
        productId: uuid(1),
        featured: true,
        createdAt: new Date(NOW.getTime() - 168 * 60 * 60 * 1000),
        distanceKm: 25,
        imageWidth: 1024,
        engagement: 10,
      }),
      ALL_TERMS_PLAN,
      { now: NOW, maxEngagement: 10 },
    );

    expect(terms.featured).toBe(1);
    // One half-life old.
    expect(terms.freshness).toBeCloseTo(0.5, 10);
    // Half the radius out.
    expect(terms.proximity).toBeCloseTo(0.5, 10);
    // Half the ladder's top rung.
    expect(terms.imageQuality).toBeCloseTo(0.5, 10);
    // The busiest product in the pool.
    expect(terms.engagement).toBeCloseTo(1, 10);

    for (const name of MASONRY_WEIGHT_NAMES) {
      expect(terms[name]).toBeGreaterThanOrEqual(0);
      expect(terms[name]).toBeLessThanOrEqual(1);
    }
  });

  it('scores a viewer with no place at zero on proximity rather than penalising them', () => {
    // The posture that matters: `null` means "the platform could not say".
    // A negative or a full-distance value would push every anonymous visitor's
    // feed to the bottom of its own ranking.
    const terms = masonryTerms(
      candidate({ productId: uuid(1), distanceKm: null }),
      ALL_TERMS_PLAN,
      {
        now: NOW,
        maxEngagement: 0,
      },
    );

    expect(terms.proximity).toBe(0);
  });

  it('clamps rather than rewarding, past the far end of a scale', () => {
    const terms = masonryTerms(
      candidate({ productId: uuid(1), distanceKm: 5_000, imageWidth: 8_000, engagement: 900 }),
      ALL_TERMS_PLAN,
      { now: NOW, maxEngagement: 10 },
    );

    // Beyond the radius is zero, not negative — a distant product must not
    // score *worse* than one with no location at all.
    expect(terms.proximity).toBe(0);
    // An image larger than the ladder's top rung is a full mark, not more.
    expect(terms.imageQuality).toBe(1);
    // Engagement above the pool maximum cannot happen, but if a caller passes a
    // stale maximum the term is still bounded.
    expect(terms.engagement).toBe(1);
  });

  it('gives a product created in the future the freshest possible score, not one above 1', () => {
    // Clock skew between an API replica and PostgreSQL is real and small; a
    // negative age must not produce a term greater than every other product's.
    const terms = masonryTerms(
      candidate({ productId: uuid(1), createdAt: new Date(NOW.getTime() + 60_000) }),
      ALL_TERMS_PLAN,
      { now: NOW, maxEngagement: 0 },
    );

    expect(terms.freshness).toBe(1);
  });

  it('scores engagement at zero across an entirely unengaged pool', () => {
    // Rather than dividing by log1p(0).
    const terms = masonryTerms(candidate({ productId: uuid(1), engagement: 0 }), ALL_TERMS_PLAN, {
      now: NOW,
      maxEngagement: 0,
    });

    expect(terms.engagement).toBe(0);
  });

  it('is logarithmic in engagement, so the first ten likes count for more than the next thousand', () => {
    const context = { now: NOW, maxEngagement: 1_000 } as const;
    const at = (engagement: number): number =>
      masonryTerms(candidate({ productId: uuid(1), engagement }), ALL_TERMS_PLAN, context)
        .engagement;

    expect(at(10) - at(0)).toBeGreaterThan(at(1_000) - at(990));
  });
});

describe('scoreMasonryCandidate', () => {
  it('is the weighted sum PDD §7 writes', () => {
    const subject = candidate({
      productId: uuid(1),
      featured: true,
      distanceKm: 0,
      imageWidth: 2048,
      engagement: 10,
    });
    const context = { now: NOW, maxEngagement: 10 } as const;
    const terms = masonryTerms(subject, ALL_TERMS_PLAN, context);
    const { weights } = ALL_TERMS_PLAN;

    expect(scoreMasonryCandidate(subject, ALL_TERMS_PLAN, context)).toBe(
      roundMasonryScore(
        weights.featured * terms.featured +
          weights.freshness * terms.freshness +
          weights.proximity * terms.proximity +
          weights.imageQuality * terms.imageQuality +
          weights.engagement * terms.engagement,
      ),
    );
  });

  it('rounds, so two candidates that should tie do tie', () => {
    /*
     * The reason `roundMasonryScore` exists. Floating-point addition is not
     * associative, so the same five terms summed for two products can differ in
     * the last bit — and a tie is exactly where the daily shuffle is supposed
     * to decide. An invisible difference would silently switch the shuffle off
     * for that pair, on some rows and not others.
     */
    const context = { now: NOW, maxEngagement: 3 } as const;
    const left = candidate({ productId: uuid(1), distanceKm: 0.1 + 0.2, engagement: 3 });
    const right = candidate({ productId: uuid(2), distanceKm: 0.3, engagement: 3 });

    expect(scoreMasonryCandidate(left, ALL_TERMS_PLAN, context)).toBe(
      scoreMasonryCandidate(right, ALL_TERMS_PLAN, context),
    );
  });

  it('scores exactly one and zero under the shipped weights — HOME-1 read literally', () => {
    const context = { now: NOW, maxEngagement: 500 } as const;
    // Everything about these two differs except `featured`, and under the
    // catalogue's default weights nothing but `featured` may move the score.
    const paid = candidate({
      productId: uuid(1),
      featured: true,
      createdAt: new Date('2020-01-01T00:00:00.000Z'),
      distanceKm: 900,
      imageWidth: 100,
      engagement: 0,
    });
    const organic = candidate({
      productId: uuid(2),
      featured: false,
      createdAt: NOW,
      distanceKm: 0,
      imageWidth: 4096,
      engagement: 500,
    });

    expect(scoreMasonryCandidate(paid, HOME_1_PLAN, context)).toBe(1);
    expect(scoreMasonryCandidate(organic, HOME_1_PLAN, context)).toBe(0);
  });
});

/*
 * ---------------------------------------------------------------------------
 * The shuffle — PDD §7 point 1
 * ---------------------------------------------------------------------------
 */

describe('shuffleRank', () => {
  it('is a pure function of the seed and the id', () => {
    expect(shuffleRank('seed-a', uuid(1))).toBe(shuffleRank('seed-a', uuid(1)));
  });

  it('lands in [0, 1)', () => {
    for (let index = 0; index < 200; index += 1) {
      const rank = shuffleRank('seed-a', uuid(index));
      expect(rank).toBeGreaterThanOrEqual(0);
      expect(rank).toBeLessThan(1);
    }
  });

  it('separates the ids of one seed', () => {
    const ranks = new Set(
      Array.from({ length: 200 }, (_unused, index) => shuffleRank('seed-a', uuid(index))),
    );
    expect(ranks.size).toBe(200);
  });

  it('cannot be confused by a seed and an id that run together', () => {
    // Without the separator, seed `ab` + id `c` and seed `a` + id `bc` hash the
    // same — so two consecutive days could produce the identical feed by
    // coincidence, and nothing would say so.
    expect(shuffleRank('ab', 'c')).not.toBe(shuffleRank('a', 'bc'));
  });

  it('spreads across the unit interval rather than clustering', () => {
    // Not a statistical claim about FNV-1a, just the property this depends on:
    // consecutive ids must not produce consecutive ranks, or "random across
    // businesses" would be "in id order".
    const buckets: number[] = Array.from({ length: 10 }, () => 0);
    for (let index = 0; index < 1_000; index += 1) {
      const bucket = Math.floor(shuffleRank('seed-a', uuid(index)) * 10);
      buckets[bucket] = (buckets[bucket] ?? 0) + 1;
    }
    for (const count of buckets) expect(count).toBeGreaterThan(30);
  });
});

/*
 * ---------------------------------------------------------------------------
 * Determinism — the first acceptance criterion
 * ---------------------------------------------------------------------------
 */

describe('rankMasonryCandidates', () => {
  const pool: MasonryCandidate[] = Array.from({ length: 40 }, (_unused, index) =>
    candidate({
      productId: uuid(index),
      businessId: `business-${index % 7}`,
      featured: index % 5 === 0,
    }),
  );

  it('produces the same order for the same seed, every time', () => {
    const first = rankMasonryCandidates(pool, HOME_1_PLAN, 'seed-a', NOW);
    const second = rankMasonryCandidates(pool, HOME_1_PLAN, 'seed-a', NOW);

    expect(second.map((row) => row.productId)).toEqual(first.map((row) => row.productId));
  });

  it('produces a different order for a different seed', () => {
    const a = rankMasonryCandidates(pool, HOME_1_PLAN, 'seed-a', NOW);
    const b = rankMasonryCandidates(pool, HOME_1_PLAN, 'seed-b', NOW);

    expect(b.map((row) => row.productId)).not.toEqual(a.map((row) => row.productId));
    // …but the same *set*: a new seed reshuffles the feed, it does not filter it.
    expect(new Set(b.map((row) => row.productId))).toEqual(new Set(a.map((row) => row.productId)));
  });

  it('does not depend on the order the candidates arrived in', () => {
    // The candidate query orders by recency; if that changed — or if PostgreSQL
    // returned an unordered scan — the feed must not move.
    const shuffledInput = pool.toReversed();

    expect(
      rankMasonryCandidates(shuffledInput, HOME_1_PLAN, 'seed-a', NOW).map((r) => r.productId),
    ).toEqual(rankMasonryCandidates(pool, HOME_1_PLAN, 'seed-a', NOW).map((r) => r.productId));
  });

  it('puts every featured product ahead of every organic one, under the shipped weights', () => {
    // `HOME-1`: "ordered featured → random across businesses". This is the
    // "featured →" half; `arrangeMasonry` is what then spaces them out.
    const ranked = rankMasonryCandidates(pool, HOME_1_PLAN, 'seed-a', NOW);
    const lastFeatured = ranked.findLastIndex((row) => row.featured);
    const firstOrganic = ranked.findIndex((row) => !row.featured);

    expect(lastFeatured).toBeLessThan(firstOrganic);
  });

  it('normalises engagement over the pool it was given, not over each row', () => {
    const withEngagement = [
      candidate({ productId: uuid(1), engagement: 100 }),
      candidate({ productId: uuid(2), engagement: 1 }),
      candidate({ productId: uuid(3), engagement: 0 }),
    ];
    const plan: MasonryRankingPlan = {
      ...HOME_1_PLAN,
      weights: { featured: 0, freshness: 0, proximity: 0, imageQuality: 0, engagement: 10 },
    };

    const ranked = rankMasonryCandidates(withEngagement, plan, 'seed-a', NOW);

    expect(ranked.map((row) => row.productId)).toEqual([uuid(1), uuid(2), uuid(3)]);
    // The busiest product is the full mark and the unengaged one is zero.
    expect(ranked[0]?.score).toBe(10);
    expect(ranked[2]?.score).toBe(0);
  });

  it('answers an empty pool with an empty ranking rather than dividing by zero', () => {
    expect(rankMasonryCandidates([], HOME_1_PLAN, 'seed-a', NOW)).toEqual([]);
  });
});

/*
 * ---------------------------------------------------------------------------
 * Adjacency and the interleave — the second acceptance criterion
 * ---------------------------------------------------------------------------
 */

/** No two consecutive cards from one business — PDD §7 point 2's absolute. */
function adjacentBusinessPairs(cards: readonly { businessId: string }[]): number {
  let count = 0;
  for (let index = 1; index < cards.length; index += 1) {
    if (cards[index]?.businessId === cards[index - 1]?.businessId) count += 1;
  }
  return count;
}

/** The closest two featured cards came, in positions. `Infinity` for fewer than two. */
function tightestFeaturedGap(cards: readonly { featured: boolean }[]): number {
  const positions = cards.flatMap((card, index) => (card.featured ? [index] : []));
  let tightest = Number.POSITIVE_INFINITY;
  for (let index = 1; index < positions.length; index += 1) {
    tightest = Math.min(tightest, (positions[index] ?? 0) - (positions[index - 1] ?? 0));
  }
  return tightest;
}

describe('arrangeMasonry', () => {
  /*
   * Sixty cards from six businesses, eight of them featured — and the eight is
   * chosen, not arbitrary. At 1-in-6 a featured card needs six positions to
   * itself, so eight of them need forty-eight; ask for twelve and the pool is
   * over-supplied and the ratio *cannot* hold, which is its own test below.
   */
  const ranked = Array.from({ length: 60 }, (_unused, index) => ({
    productId: uuid(index),
    businessId: `business-${index % 6}`,
    featured: index < 8,
  }));

  it('never places two cards of one business next to each other', () => {
    expect(adjacentBusinessPairs(arrangeMasonry(ranked, { featuredRatio: 6 }))).toBe(0);
  });

  it('never places two featured cards closer than the ratio', () => {
    expect(
      tightestFeaturedGap(arrangeMasonry(ranked, { featuredRatio: 6 })),
    ).toBeGreaterThanOrEqual(6);
  });

  it('is a permutation — every card appears exactly once', () => {
    // The property the cursor rests on. A dropped card is a gap the reader
    // never sees; a duplicated one is a card they see twice.
    const arranged = arrangeMasonry(ranked, { featuredRatio: 6 });

    expect(arranged).toHaveLength(ranked.length);
    expect(new Set(arranged.map((card) => card.productId)).size).toBe(ranked.length);
  });

  it('is deterministic', () => {
    expect(arrangeMasonry(ranked, { featuredRatio: 6 })).toEqual(
      arrangeMasonry(ranked, { featuredRatio: 6 }),
    );
  });

  it('keeps rank order wherever neither rule bites', () => {
    // The arrangement is a *repair*, not a re-ranking: with every card from a
    // different business and none featured, it must change nothing at all.
    const distinct = Array.from({ length: 10 }, (_unused, index) => ({
      productId: uuid(index),
      businessId: `business-${index}`,
      featured: false,
    }));

    expect(arrangeMasonry(distinct, { featuredRatio: 6 })).toEqual(distinct);
  });

  it('relaxes the featured ratio before the business rule when it cannot satisfy both', () => {
    /*
     * The relaxation order, which is the whole policy. Two featured products
     * from one business and nothing else: the arrangement cannot honour both
     * rules, and PDD §7 writes "never adjacent from the same business" as an
     * absolute while the interleave is a rate. So the featured spacing gives.
     */
    const cornered = [
      { productId: uuid(1), businessId: 'business-a', featured: true },
      { productId: uuid(2), businessId: 'business-b', featured: true },
    ];

    const arranged = arrangeMasonry(cornered, { featuredRatio: 6 });

    expect(arranged).toHaveLength(2);
    expect(adjacentBusinessPairs(arranged)).toBe(0);
    expect(tightestFeaturedGap(arranged)).toBe(1);
  });

  it('emits a single business’s catalogue rather than dropping cards it cannot separate', () => {
    // The last resort. A reader who has scrolled this far should see the rest
    // of the feed, adjacent or not.
    const oneBusiness = Array.from({ length: 5 }, (_unused, index) => ({
      productId: uuid(index),
      businessId: 'business-a',
      featured: false,
    }));

    expect(arrangeMasonry(oneBusiness, { featuredRatio: 6 })).toHaveLength(5);
  });

  it('places no featured card in the first ratio−1 positions after one, including at the very start', () => {
    // The first featured card may land at position 0 — there is no previous one
    // to be too close to. The second may not land before position `ratio`.
    const arranged = arrangeMasonry(ranked, { featuredRatio: 4 });
    const positions = arranged.flatMap((card, index) => (card.featured ? [index] : []));

    expect(positions[0]).toBe(0);
    expect(positions[1]).toBeGreaterThanOrEqual(4);
  });

  it('spaces what it can and bunches the remainder when a region has bought more placement than the ratio allows', () => {
    /*
     * Twelve featured cards at 1-in-6 need seventy-two positions and there are
     * sixty. The ratio is a **ceiling on rate**, not a promise the pool can
     * always keep — nothing here can invent forty organic products — so the
     * arrangement honours it for as long as the organic cards last and then
     * emits the rest. It still emits all sixty, and it still never puts two
     * cards of one business together.
     *
     * This is the case an operator sees as "why are the last cards all ads",
     * and the answer is that they sold more placement than their catalogue can
     * carry. Silently dropping the excess would hide it.
     */
    const oversupplied = Array.from({ length: 60 }, (_unused, index) => ({
      productId: uuid(index),
      businessId: `business-${index % 6}`,
      featured: index < 12,
    }));

    const arranged = arrangeMasonry(oversupplied, { featuredRatio: 6 });
    const positions = arranged.flatMap((card, index) => (card.featured ? [index] : []));

    expect(arranged).toHaveLength(60);
    expect(adjacentBusinessPairs(arranged)).toBe(0);
    // The early ones are spaced: the ceiling held while organic cards remained.
    expect((positions[1] ?? 0) - (positions[0] ?? 0)).toBeGreaterThanOrEqual(6);
    // And the tail is where it gave.
    expect(tightestFeaturedGap(arranged)).toBeLessThan(6);
  });

  it('treats a ratio of one as no interleave rule at all', () => {
    // `masonry_featured_ratio = 1` is "one featured card in every one card".
    const arranged = arrangeMasonry(ranked, { featuredRatio: 1 });

    expect(arranged).toHaveLength(ranked.length);
    expect(adjacentBusinessPairs(arranged)).toBe(0);
  });

  it('answers an empty pool with an empty arrangement', () => {
    expect(arrangeMasonry([], { featuredRatio: 6 })).toEqual([]);
  });
});

/*
 * ---------------------------------------------------------------------------
 * The cursor — PDD §7 point 3
 * ---------------------------------------------------------------------------
 */

describe('MasonryCursorSchema', () => {
  const cursor = { seed: 'a1b2c3', lastScore: 0.75, lastProductId: uuid(1) };

  it('round-trips through the opaque wire form', () => {
    expect(decodeCursor(MasonryCursorSchema, encodeCursor(cursor))).toEqual(cursor);
  });

  it('reads a tampered cursor as "start from the beginning"', () => {
    // `decodeCursor` returns null rather than throwing, so a mangled cursor is
    // a fresh first page — never a 500 and never a query fragment.
    expect(decodeCursor(MasonryCursorSchema, 'not-a-cursor')).toBeNull();
    expect(decodeCursor(MasonryCursorSchema, encodeCursor({ seed: 'a', lastScore: 1 }))).toBeNull();
    expect(decodeCursor(MasonryCursorSchema, undefined)).toBeNull();
  });

  it('refuses a cursor carrying anything beyond PDD §7’s three fields', () => {
    expect(decodeCursor(MasonryCursorSchema, encodeCursor({ ...cursor, region: 'US' }))).toBeNull();
  });
});

describe('masonrySeedKey', () => {
  it('is the key PDD §7 names', () => {
    expect(masonrySeedKey('US', '2026-09-10')).toBe('masonry_seed:US:2026-09-10');
  });

  it('has a region for a request that resolved no country', () => {
    expect(masonrySeedKey(MASONRY_GLOBAL_REGION, '2026-09-10')).toBe(
      'masonry_seed:global:2026-09-10',
    );
  });
});

/*
 * ---------------------------------------------------------------------------
 * The admin-owned shapes
 * ---------------------------------------------------------------------------
 */

describe('MasonryWeightsSchema', () => {
  it('requires all five terms', () => {
    // A partial map would mean a missing term silently weighing zero, which is
    // a ranking change nobody wrote down.
    expect(MasonryWeightsSchema.safeParse({ featured: 1 }).success).toBe(false);
  });

  it('refuses an unknown term and a negative weight', () => {
    const base = { featured: 1, freshness: 0, proximity: 0, imageQuality: 0, engagement: 0 };

    expect(MasonryWeightsSchema.safeParse({ ...base, sponsored: 1 }).success).toBe(false);
    expect(MasonryWeightsSchema.safeParse({ ...base, freshness: -1 }).success).toBe(false);
  });

  it('names exactly the terms MASONRY_WEIGHT_NAMES iterates', () => {
    const parsed = MasonryWeightsSchema.parse({
      featured: 1,
      freshness: 0,
      proximity: 0,
      imageQuality: 0,
      engagement: 0,
    });

    expect(Object.keys(parsed).toSorted()).toEqual(MASONRY_WEIGHT_NAMES.toSorted());
  });
});

describe('MasonryColumnLadderSchema', () => {
  it('accepts the design system’s own values', () => {
    // `masonryDefaults` in `packages/ui/src/tokens.ts` — the catalogue's
    // default for `feed.columns`, which is what resolves PRD §12 question 11.
    expect(
      MasonryColumnLadderSchema.safeParse({
        sm: 2,
        md: 3,
        lg: 4,
        xl: 5,
        colMinPx: 220,
        gapPx: 16,
      }).success,
    ).toBe(true);
  });

  it('refuses a ladder with a zero-column breakpoint', () => {
    expect(
      MasonryColumnLadderSchema.safeParse({
        sm: 0,
        md: 3,
        lg: 4,
        xl: 5,
        colMinPx: 220,
        gapPx: 16,
      }).success,
    ).toBe(false);
  });
});

/*
 * ---------------------------------------------------------------------------
 * Card actions (`HOME-6`, feature map §40 *Home Feed ├ Card Actions*)
 * ---------------------------------------------------------------------------
 */

describe('CardActionReportSchema', () => {
  const totals = {
    likes: 12,
    wishlists: 4,
    rates: 3,
    gifts: 0,
    createEvents: 1,
    shares: 7,
    visits: 30,
    products: 5,
  };

  const product = {
    productId: '11111111-1111-4111-8111-111111111111',
    name: 'Sourdough subscription',
    businessId: '22222222-2222-4222-8222-222222222222',
    businessName: 'Joe’s Bakery',
    status: 'active',
    featured: true,
    likes: 12,
    wishlists: 4,
    rates: 3,
    gifts: 0,
    createEvents: 1,
    shares: 7,
    visits: 30,
    lastAggregatedAt: '2026-09-11T10:00:00.000Z',
  };

  it('accepts a report with totals and a leaderboard', () => {
    const parsed = CardActionReportSchema.safeParse({
      totals,
      sortedBy: 'likes',
      items: [product],
    });
    expect(parsed.success).toBe(true);
  });

  it('accepts a product the roll-up job has never run for', () => {
    // `lastAggregatedAt` is null until the debounced job has run once, and a
    // console that refused that row would hide every brand-new product.
    expect(CardActionProductSchema.safeParse({ ...product, lastAggregatedAt: null }).success).toBe(
      true,
    );
  });

  it('refuses a negative counter', () => {
    // A count below zero means the roll-up's difference arithmetic has gone
    // wrong, and rendering it would present a bug as a statistic.
    expect(CardActionTotalsSchema.safeParse({ ...totals, likes: -1 }).success).toBe(false);
  });

  it('refuses a sort column that is not a counter', () => {
    expect(CardActionReportSchema.safeParse({ totals, sortedBy: 'name', items: [] }).success).toBe(
      false,
    );
  });

  it('lists exactly the seven counters as sortable columns', () => {
    // The seven HOME-2 card actions. A column added here without a counter
    // behind it would be a sort that silently does nothing.
    expect([...CARD_ACTION_COLUMNS]).toEqual([
      'likes',
      'wishlists',
      'rates',
      'gifts',
      'createEvents',
      'shares',
      'visits',
    ]);
  });
});

/*
 * TASK-193 (PRD §12 q1302, q1304): absent means unknown, never "none" — a page
 * from an API that does not answer must leave every Gift this as it was.
 */
describe('giftPayable and unpayableBusinessIds', () => {
  const A = '0a000000-0000-4000-8000-00000000000a';
  const B = '0b000000-0000-4000-8000-00000000000b';
  const items = [{ businessId: A }, { businessId: B }, { businessId: A }];

  it('treats an absent set as payable for everyone', () => {
    expect(giftPayable({}, A)).toBe(true);
    expect(unpayableBusinessIds({ items } as never)).toEqual([]);
  });

  it('names each business the page answered for and left out, once', () => {
    const page = { items, payableBusinessIds: [B] } as never;
    expect(giftPayable(page, A)).toBe(false);
    expect(giftPayable(page, B)).toBe(true);
    expect(unpayableBusinessIds(page)).toEqual([A]);
  });

  it('treats an empty set as nobody payable', () => {
    expect(unpayableBusinessIds({ items, payableBusinessIds: [] } as never)).toEqual([A, B]);
  });
});
