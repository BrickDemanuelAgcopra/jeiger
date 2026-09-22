/**
 * `review-recognition.ts` — `REV-2` and `REV-3`'s pure rules (P85c · TASK-085c).
 *
 * `rps-standings.test.ts`' division: property-based where the rule is
 * arithmetic over any input (a verdict over any set of findings, a pick over
 * any pool), example-based where the rule is a specific boundary (a tier's
 * hysteresis, a lookback edge).
 *
 * The four laws worth stating up front, because each is a way the feature could
 * go wrong silently:
 *
 * 1. **An empty threshold map recommends everything.** That is the shipped
 *    state, and a change that made it de-recommend anything would be a machine
 *    judging people on a number nobody wrote.
 * 2. **A verdict never refuses without a reason.** `recommended === false` iff
 *    `kind !== null`.
 * 3. **The Elite tiers are exclusive**, so a profile shows one Elite badge.
 * 4. **The order never reaches outside the pool.** Any weights at all, and the
 *    pick is still eligible.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  BADGE_KEYS,
  EMPTY_REVIEWER_STATS,
  POLICY_FINDING_KINDS,
  RECOGNITION_BADGES,
  REVIEW_OF_THE_DAY_TERMS,
  REVIEW_RECOMMENDED,
  badgeDefinition,
  pickReviewOfTheDay,
  recognitionBadges,
  reviewDayKey,
  reviewOfTheDayEligible,
  reviewRecommendation,
  reviewRecommendationActive,
  seededRank,
  EliteTierSchema,
  ReviewEliteCriteriaSchema,
  ReviewOfTheDayRulesSchema,
  type PolicyFinding,
  type PolicyFindingKind,
  type ReviewEliteCriteria,
  type ReviewOfTheDayCandidate,
  type ReviewOfTheDayRules,
  type ReviewerStats,
  type RecognitionBadgeState,
} from '../src/index.js';

const NOW = new Date('2026-09-21T12:00:00.000Z');

const finding = (kind: PolicyFindingKind, confidence: number): PolicyFinding => ({
  kind,
  field: 'text',
  excerpt: 'a quotation',
  confidence,
});

const CRITERIA: ReviewEliteCriteria = {
  windowDays: 365,
  gold: {
    minReviews: 20,
    keepReviews: 15,
    minWithPhotos: 5,
    minHelpfulVotes: 10,
    maxNotRecommended: 2,
  },
  black: {
    minReviews: 50,
    keepReviews: 40,
    minWithPhotos: 15,
    minHelpfulVotes: 40,
    maxNotRecommended: 2,
  },
};

const HELD_NONE: RecognitionBadgeState = {
  elite_gold: false,
  elite_black: false,
  first_to_review: false,
};

const stats = (
  reviews: number,
  extra: Partial<ReviewerStats['recent']> = {},
  firstToReviewEver = 0,
): ReviewerStats => ({
  recent: {
    reviews,
    withPhotos: reviews,
    helpfulVotes: reviews * 10,
    notRecommended: 0,
    ...extra,
  },
  firstToReviewEver,
});

const RULES: ReviewOfTheDayRules = {
  lookbackDays: 30,
  minLength: 200,
  minRating: 4,
  minHelpfulVotes: 0,
  requireMedia: false,
  weights: { helpful: 0, length: 0, recency: 0, rating: 0 },
};

let nextId = 0;
const candidate = (partial: Partial<ReviewOfTheDayCandidate> = {}): ReviewOfTheDayCandidate => {
  nextId += 1;
  return {
    reviewId: `00000000-0000-4000-8000-${String(nextId).padStart(12, '0')}`,
    rating: 5,
    textLength: 400,
    helpfulVotes: 3,
    hasMedia: true,
    createdAt: new Date(NOW.getTime() - 86_400_000),
    ...partial,
  };
};

/* ------------------------------------------------------------ recommendation */

describe('reviewRecommendation', () => {
  it('recommends everything while no threshold is set — the shipped state', () => {
    const findings = POLICY_FINDING_KINDS.map((kind) => finding(kind, 1));
    expect(reviewRecommendation(findings, {})).toEqual(REVIEW_RECOMMENDED);
    expect(reviewRecommendationActive({})).toBe(false);
  });

  it('turns a review down at the threshold and not below it', () => {
    const thresholds = { fake_review: 0.8 };
    expect(reviewRecommendation([finding('fake_review', 0.79)], thresholds).recommended).toBe(true);
    expect(reviewRecommendation([finding('fake_review', 0.8)], thresholds)).toEqual({
      recommended: false,
      kind: 'fake_review',
      score: 0.8,
    });
  });

  it('acts on everything at zero, because zero is a decision', () => {
    expect(reviewRecommendationActive({ fake_review: 0 })).toBe(true);
    expect(reviewRecommendation([finding('fake_review', 0)], { fake_review: 0 }).recommended).toBe(
      false,
    );
  });

  it('ignores a kind that is not catalogued, however confident', () => {
    const invented = { kind: 'self_harm', field: 'text', excerpt: '', confidence: 1 };
    expect(
      reviewRecommendation([invented as unknown as PolicyFinding], { self_harm: 0.1 }),
    ).toEqual(REVIEW_RECOMMENDED);
  });

  it('records the worst finding, with a deterministic tie-break', () => {
    const thresholds = { spam: 0.5, fake_review: 0.5 };
    expect(
      reviewRecommendation([finding('fake_review', 0.9), finding('spam', 0.6)], thresholds),
    ).toEqual({ recommended: false, kind: 'fake_review', score: 0.9 });

    // A tie goes to POLICY_FINDING_KINDS order, whichever order they arrive in.
    const tied = [finding('fake_review', 0.7), finding('spam', 0.7)];
    expect(reviewRecommendation(tied, thresholds).kind).toBe('spam');
    expect(reviewRecommendation(tied.toReversed(), thresholds).kind).toBe('spam');
  });

  it('never refuses without a reason, and never refuses without a threshold', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            kind: fc.constantFrom(...POLICY_FINDING_KINDS),
            confidence: fc.double({ min: 0, max: 1, noNaN: true }),
          }),
          { maxLength: 8 },
        ),
        fc.dictionary(
          fc.constantFrom(...POLICY_FINDING_KINDS, 'nonsense'),
          fc.double({ min: 0, max: 1, noNaN: true }),
          { maxKeys: 4 },
        ),
        (rawFindings, thresholds) => {
          const findings = rawFindings.map((entry) => finding(entry.kind, entry.confidence));
          const verdict = reviewRecommendation(findings, thresholds);

          // Law 2: a refusal always names the finding that caused it.
          expect(verdict.recommended).toBe(verdict.kind === null);
          expect(verdict.recommended).toBe(verdict.score === null);

          if (verdict.kind !== null) {
            // The recorded finding really was over a configured threshold.
            const threshold = thresholds[verdict.kind];
            expect(threshold).toBeTypeOf('number');
            expect(verdict.score).toBeGreaterThanOrEqual(threshold as number);
            // And no active threshold was reached by a worse one.
            for (const other of findings) {
              const bound = thresholds[other.kind];
              if (typeof bound !== 'number' || other.confidence < bound) continue;
              expect(other.confidence).toBeLessThanOrEqual(verdict.score as number);
            }
          }

          // Law 1: nothing configured, nothing refused.
          if (!reviewRecommendationActive(thresholds)) expect(verdict.recommended).toBe(true);
        },
      ),
    );
  });

  it('is monotone: raising a confidence never recommends a review it had turned down', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (low, high, threshold) => {
          fc.pre(low <= high);
          const at = { fake_review: threshold };
          if (!reviewRecommendation([finding('fake_review', low)], at).recommended) {
            expect(reviewRecommendation([finding('fake_review', high)], at).recommended).toBe(
              false,
            );
          }
        },
      ),
    );
  });
});

/* -------------------------------------------------------------- recognition */

describe('recognitionBadges', () => {
  it('names three badges, all catalogued as earned', () => {
    for (const key of RECOGNITION_BADGES) {
      expect(BADGE_KEYS).toContain(key);
      expect(badgeDefinition(key)?.awardedBy).toBe('earned');
    }
  });

  it('awards nothing to an account with no reviews', () => {
    expect(recognitionBadges(EMPTY_REVIEWER_STATS, CRITERIA, HELD_NONE)).toEqual(HELD_NONE);
  });

  it('earns gold at minReviews and keeps it down to keepReviews', () => {
    expect(recognitionBadges(stats(19), CRITERIA, HELD_NONE).elite_gold).toBe(false);
    expect(recognitionBadges(stats(20), CRITERIA, HELD_NONE).elite_gold).toBe(true);

    const held = { ...HELD_NONE, elite_gold: true };
    // Hysteresis: 15–19 keeps what it would not have earned.
    expect(recognitionBadges(stats(15), CRITERIA, held).elite_gold).toBe(true);
    expect(recognitionBadges(stats(14), CRITERIA, held).elite_gold).toBe(false);
  });

  it('makes the tiers exclusive — Black replaces Elite rather than stacking', () => {
    const decided = recognitionBadges(stats(60), CRITERIA, { ...HELD_NONE, elite_gold: true });
    expect(decided.elite_black).toBe(true);
    expect(decided.elite_gold).toBe(false);
  });

  it('drops from Black into Gold rather than to nothing', () => {
    const held = { ...HELD_NONE, elite_black: true };
    const decided = recognitionBadges(stats(30), CRITERIA, held);
    expect(decided.elite_black).toBe(false);
    expect(decided.elite_gold).toBe(true);
  });

  it('refuses a tier on quality even when the volume is there', () => {
    expect(recognitionBadges(stats(100, { withPhotos: 0 }), CRITERIA, HELD_NONE)).toEqual(
      HELD_NONE,
    );
    expect(
      recognitionBadges(stats(100, { helpfulVotes: 0 }), CRITERIA, HELD_NONE).elite_black,
    ).toBe(false);
    // The one place REV-2 and REV-3 meet.
    expect(recognitionBadges(stats(100, { notRecommended: 3 }), CRITERIA, HELD_NONE)).toEqual(
      HELD_NONE,
    );
  });

  it('awards first-to-review on a lifetime fact, not a windowed one', () => {
    const decided = recognitionBadges(stats(0, {}, 1), CRITERIA, HELD_NONE);
    expect(decided.first_to_review).toBe(true);
    expect(decided.elite_gold).toBe(false);
  });

  it('answers every badge both ways, whatever the input', () => {
    fc.assert(
      fc.property(
        fc.record({
          reviews: fc.nat({ max: 200 }),
          withPhotos: fc.nat({ max: 200 }),
          helpfulVotes: fc.nat({ max: 2_000 }),
          notRecommended: fc.nat({ max: 20 }),
        }),
        fc.nat({ max: 5 }),
        fc.record({
          elite_gold: fc.boolean(),
          elite_black: fc.boolean(),
          first_to_review: fc.boolean(),
        }),
        (recent, firstToReviewEver, held) => {
          const decided = recognitionBadges({ recent, firstToReviewEver }, CRITERIA, held);
          // Every key answered, so the engine can set both directions.
          for (const key of RECOGNITION_BADGES) expect(decided[key]).toBeTypeOf('boolean');
          // Law 3.
          expect(decided.elite_gold && decided.elite_black).toBe(false);
          // More reviews never take a tier away.
          const better = recognitionBadges(
            { recent: { ...recent, reviews: recent.reviews + 10 }, firstToReviewEver },
            CRITERIA,
            held,
          );
          if (decided.elite_gold || decided.elite_black) {
            expect(better.elite_gold || better.elite_black).toBe(true);
          }
        },
      ),
    );
  });

  it('refuses a tier whose keep threshold is above its earn threshold', () => {
    expect(
      EliteTierSchema.safeParse({
        minReviews: 10,
        keepReviews: 11,
        minWithPhotos: 0,
        minHelpfulVotes: 0,
        maxNotRecommended: 0,
      }).success,
    ).toBe(false);
    expect(ReviewEliteCriteriaSchema.safeParse(CRITERIA).success).toBe(true);
  });
});

/* --------------------------------------------------------- review of the day */

describe('pickReviewOfTheDay', () => {
  it('picks nothing from an empty pool', () => {
    expect(pickReviewOfTheDay([], RULES, '2026-09-21', NOW, 5)).toBeNull();
  });

  it('applies the pool at its edges', () => {
    const inWindow = candidate({ createdAt: new Date(NOW.getTime() - 30 * 86_400_000) });
    const tooOld = candidate({ createdAt: new Date(NOW.getTime() - 30 * 86_400_000 - 1) });
    expect(reviewOfTheDayEligible(inWindow, RULES, NOW)).toBe(true);
    expect(reviewOfTheDayEligible(tooOld, RULES, NOW)).toBe(false);

    expect(reviewOfTheDayEligible(candidate({ textLength: 200 }), RULES, NOW)).toBe(true);
    expect(reviewOfTheDayEligible(candidate({ textLength: 199 }), RULES, NOW)).toBe(false);
    expect(reviewOfTheDayEligible(candidate({ rating: 3 }), RULES, NOW)).toBe(false);
    expect(
      reviewOfTheDayEligible(candidate({ hasMedia: false }), { ...RULES, requireMedia: true }, NOW),
    ).toBe(false);
    // A review written in the future is not a review of today.
    expect(
      reviewOfTheDayEligible(candidate({ createdAt: new Date(NOW.getTime() + 1) }), RULES, NOW),
    ).toBe(false);
  });

  it('draws on a seed when nothing is weighted, and says so with a null score', () => {
    const pool = [candidate(), candidate(), candidate()];
    const picked = pickReviewOfTheDay(pool, RULES, '2026-09-21', NOW, 5);
    expect(picked?.score).toBeNull();

    // Stable within a day, whatever order the rows arrive in.
    expect(pickReviewOfTheDay(pool.toReversed(), RULES, '2026-09-21', NOW, 5)).toEqual(picked);

    // And not simply "the first row": over many pools, every position wins some.
    const winners = new Set<string>();
    for (let day = 1; day <= 40; day += 1) {
      const key = `2026-10-${String(day).padStart(2, '0')}`;
      winners.add(pickReviewOfTheDay(pool, RULES, key, NOW, 5)?.reviewId ?? '');
    }
    expect(winners.size).toBeGreaterThan(1);
  });

  it('orders inside the pool once something is weighted', () => {
    const quiet = candidate({ helpfulVotes: 0 });
    const loud = candidate({ helpfulVotes: 50 });
    const weighted = { ...RULES, weights: { helpful: 1, length: 0, recency: 0, rating: 0 } };
    const picked = pickReviewOfTheDay([quiet, loud], weighted, '2026-09-21', NOW, 5);
    expect(picked?.reviewId).toBe(loud.reviewId);
    expect(picked?.score).toBe(1);
  });

  it('never picks an ineligible review, whatever the weights', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            rating: fc.integer({ min: 1, max: 5 }),
            textLength: fc.nat({ max: 1_000 }),
            helpfulVotes: fc.nat({ max: 100 }),
            hasMedia: fc.boolean(),
            ageDays: fc.integer({ min: 0, max: 60 }),
          }),
          { maxLength: 12 },
        ),
        fc.record({
          helpful: fc.nat({ max: 10 }),
          length: fc.nat({ max: 10 }),
          recency: fc.nat({ max: 10 }),
          rating: fc.nat({ max: 10 }),
        }),
        (rows, weights) => {
          const pool = rows.map((row, index) =>
            candidate({
              reviewId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
              rating: row.rating,
              textLength: row.textLength,
              helpfulVotes: row.helpfulVotes,
              hasMedia: row.hasMedia,
              createdAt: new Date(NOW.getTime() - row.ageDays * 86_400_000),
            }),
          );
          const rules = { ...RULES, weights };
          const picked = pickReviewOfTheDay(pool, rules, '2026-09-21', NOW, 5);
          const eligible = pool.filter((row) => reviewOfTheDayEligible(row, rules, NOW));

          if (eligible.length === 0) {
            expect(picked).toBeNull();
            return;
          }
          // Law 4: the order never reaches outside the pool.
          const chosen = eligible.find((row) => row.reviewId === picked?.reviewId);
          expect(chosen).toBeDefined();
          // An unweighted pick claims no ranking; a weighted one does.
          const total = REVIEW_OF_THE_DAY_TERMS.reduce((sum, term) => sum + weights[term], 0);
          expect(picked?.score === null).toBe(total === 0);
        },
      ),
    );
  });

  it('parses its own shipped rules', () => {
    expect(ReviewOfTheDayRulesSchema.safeParse(RULES).success).toBe(true);
    expect(ReviewOfTheDayRulesSchema.safeParse({ ...RULES, minLength: 0 }).success).toBe(false);
  });
});

describe('seededRank and reviewDayKey', () => {
  it('is stable, and a different day is a different draw', () => {
    expect(seededRank('2026-09-21', 'a')).toBe(seededRank('2026-09-21', 'a'));
    expect(seededRank('2026-09-21', 'a')).not.toBe(seededRank('2026-09-22', 'a'));
  });

  it('stays a 32-bit unsigned integer for any input', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (day, id) => {
        const rank = seededRank(day, id);
        expect(Number.isInteger(rank)).toBe(true);
        expect(rank).toBeGreaterThanOrEqual(0);
        expect(rank).toBeLessThanOrEqual(0xff_ff_ff_ff);
      }),
    );
  });

  it('names the UTC day', () => {
    expect(reviewDayKey(new Date('2026-09-21T23:59:59.999Z'))).toBe('2026-09-21');
    expect(reviewDayKey(new Date('2026-09-22T00:00:00.000Z'))).toBe('2026-09-22');
  });
});
