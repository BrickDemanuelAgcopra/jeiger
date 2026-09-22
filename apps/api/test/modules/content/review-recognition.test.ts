/**
 * `REV-2`'s recommendation and `REV-3`'s recognition — the `apps/api` half
 * (P85c · TASK-085c). TASK-085c's acceptance criterion is **"recognition rules
 * tests"**, and the arithmetic those words name is property-tested in
 * `packages/contracts/test/review-recognition.test.ts` where the rule lives.
 *
 * What is asserted here is what a green build cannot show: that the shipped
 * state writes nothing, that a person's decision outranks the machine's on
 * both halves, that a badge is set **both ways**, that a failure in any one of
 * the three moving parts costs only itself, and that the day's pick is
 * idempotent and stops being the day's pick when the review does.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PolicyFinding, PolicyFindingKind } from '@jeiger/contracts';

import { ReviewOfTheDayService } from '../../../src/modules/content/reviews/recognition/review-of-the-day.service.js';
import { ReviewRecognitionService } from '../../../src/modules/content/reviews/recognition/review-recognition.service.js';
import { ReviewRecommendationService } from '../../../src/modules/content/reviews/recognition/review-recommendation.service.js';
import type { ReviewService } from '../../../src/modules/content/reviews/review.service.js';
import { fakeConfig } from '../business/support/fakes.js';
import {
  BUSINESS,
  OWNER,
  FakeReviewStore,
  fakeDataSource,
  reviewRow,
} from './support/content-fakes.js';

const NOW = new Date('2026-09-21T04:40:00.000Z');
const DAY = '2026-09-21';
const READER = '4a000000-0000-4000-8000-00000000000b';

const scanned = (row: { id: string }) => ({
  reviewId: row.id,
  entityType: 'business' as const,
  entityId: BUSINESS,
});

const finding = (kind: PolicyFindingKind, confidence: number): PolicyFinding => ({
  kind,
  field: 'text',
  excerpt: 'buy my course',
  confidence,
});

/** `ReviewAggregateService`, counting rebuilds. */
class FakeAggregates {
  recomputes = 0;
  broken = false;
  async recompute(): Promise<void> {
    this.recomputes += 1;
    if (this.broken) throw new Error('the aggregate could not be rebuilt');
  }
}

/** `EARNED_BADGES`, with the port's two refusals. */
class FakeEarnedBadges {
  readonly calls: { userId: string; badgeKey: string; earned: boolean; reason: string }[] = [];
  readonly held = new Set<string>();
  /** Keys the port refuses to move, as it does for an administrator's decision. */
  readonly adminDecided = new Set<string>();
  broken = new Set<string>();

  setEarned = vi.fn(async (userId: string, badgeKey: string, earned: boolean, reason: string) => {
    if (this.broken.has(badgeKey)) throw new Error(`${badgeKey} is unreachable`);
    this.calls.push({ userId, badgeKey, earned, reason });
    const key = `${userId}:${badgeKey}`;
    if (this.adminDecided.has(key)) return 'unchanged' as const;
    const had = this.held.has(key);
    if (earned && !had) {
      this.held.add(key);
      return 'granted' as const;
    }
    if (!earned && had) {
      this.held.delete(key);
      return 'revoked' as const;
    }
    return 'unchanged' as const;
  });

  heldAmong = vi.fn(async (userId: string, badgeKeys: readonly string[]) =>
    badgeKeys.filter((key) => this.held.has(`${userId}:${key}`)),
  );
}

/* ------------------------------------------------------------ recommendation */

describe('ReviewRecommendationService', () => {
  let store: FakeReviewStore;
  let aggregates: FakeAggregates;

  const service = (thresholds?: Record<string, number>) =>
    new ReviewRecommendationService(
      fakeDataSource(),
      store as never,
      aggregates as never,
      fakeConfig(
        thresholds === undefined ? {} : { 'review.recommendation_thresholds': thresholds },
      ),
    );

  beforeEach(() => {
    store = new FakeReviewStore();
    aggregates = new FakeAggregates();
  });

  it('writes nothing at all when the key has never been set — the shipped state', async () => {
    // `review.recommendation_thresholds` has no default, so `ConfigStore.get`
    // refuses. That is the shipped state and it must read as "no rule", not as
    // an outage — and not as a write either.
    const row = store.put(reviewRow({ text: 'Buy my course!!!' }));

    const verdict = await service().applyScan(scanned(row), {
      findings: [finding('fake_review', 1), finding('spam', 1)],
      score: 1,
    });

    expect(verdict).toEqual({ recommended: true, kind: null, score: null });
    expect(row.recommended).toBe(true);
    expect(row.recommendationKind).toBeNull();
    expect(aggregates.recomputes).toBe(0);
  });

  it('writes nothing when the map is present but empty', async () => {
    const row = store.put(reviewRow({ text: 'Buy my course!!!' }));
    await service({}).applyScan(scanned(row), {
      findings: [finding('fake_review', 1)],
      score: 1,
    });
    expect(row.recommended).toBe(true);
    expect(aggregates.recomputes).toBe(0);
  });

  it('turns a review down, records why, and rebuilds the tally in the same breath', async () => {
    const row = store.put(reviewRow({ text: 'Buy my course!!!' }));

    const verdict = await service({ fake_review: 0.8 }).applyScan(scanned(row), {
      findings: [finding('fake_review', 0.91)],
      score: 0.91,
    });

    expect(verdict).toEqual({ recommended: false, kind: 'fake_review', score: 0.91 });
    expect(row.recommended).toBe(false);
    expect(row.recommendationKind).toBe('fake_review');
    expect(row.recommendationScore).toBe('0.91');
    // `recommended_count` is `count(*) FILTER (WHERE recommended)`, so the row
    // and the tally move together.
    expect(aggregates.recomputes).toBe(1);
  });

  it('puts a review back when a later scan finds nothing', async () => {
    const row = store.put(
      reviewRow({ text: 'A real review.', recommended: false, recommendationKind: 'fake_review' }),
    );

    await service({ fake_review: 0.8 }).applyScan(scanned(row), { findings: [], score: 0 });

    expect(row.recommended).toBe(true);
    expect(row.recommendationKind).toBeNull();
    expect(aggregates.recomputes).toBe(1);
  });

  it('never moves a row an administrator has decided', async () => {
    const row = store.put(reviewRow({ text: 'Buy my course!!!', recommendationDecidedBy: READER }));

    await service({ fake_review: 0.5 }).applyScan(scanned(row), {
      findings: [finding('fake_review', 1)],
      score: 1,
    });

    expect(row.recommended).toBe(true);
    expect(row.recommendationKind).toBeNull();
    expect(aggregates.recomputes).toBe(0);
  });

  it('does not rebuild the tally for a verdict that changed nothing', async () => {
    const row = store.put(reviewRow({ text: 'A real review.' }));
    await service({ fake_review: 0.8 }).applyScan(scanned(row), { findings: [], score: 0 });
    expect(row.recommended).toBe(true);
    expect(aggregates.recomputes).toBe(0);
  });

  it('never throws — a review somebody spent five minutes writing is already saved', async () => {
    const row = store.put(reviewRow({ text: 'Buy my course!!!' }));
    aggregates.broken = true;

    await expect(
      service({ fake_review: 0.5 }).applyScan(scanned(row), {
        findings: [finding('fake_review', 1)],
        score: 1,
      }),
    ).resolves.toEqual({ recommended: false, kind: 'fake_review', score: 1 });
  });
});

/* -------------------------------------------------------------- recognition */

describe('ReviewRecognitionService', () => {
  let store: FakeReviewStore;
  let badges: FakeEarnedBadges;

  /** Twenty reviews earns Elite; fifteen keeps it. */
  const CRITERIA = {
    windowDays: 365,
    gold: {
      minReviews: 3,
      keepReviews: 2,
      minWithPhotos: 0,
      minHelpfulVotes: 0,
      maxNotRecommended: 1,
    },
    black: {
      minReviews: 6,
      keepReviews: 5,
      minWithPhotos: 0,
      minHelpfulVotes: 0,
      maxNotRecommended: 1,
    },
  };

  const service = () =>
    new ReviewRecognitionService(
      store as never,
      fakeConfig({ 'review.elite_criteria': CRITERIA }),
      badges as never,
    );

  const writeReviews = (count: number, userId = OWNER, over: Record<string, unknown> = {}) => {
    for (let index = 0; index < count; index += 1) {
      store.put(
        reviewRow({
          userId,
          entityId: `e${index}`,
          createdAt: new Date(NOW.getTime() - 86_400_000),
          ...over,
        }),
      );
    }
  };

  beforeEach(() => {
    store = new FakeReviewStore();
    badges = new FakeEarnedBadges();
  });

  it('sets nothing, and says so, when the port is not in this process', async () => {
    writeReviews(9);
    const without = new ReviewRecognitionService(
      store as never,
      fakeConfig({ 'review.elite_criteria': CRITERIA }),
    );
    await expect(without.recomputeAll(NOW)).resolves.toMatchObject({ reviewers: 0, granted: 0 });
  });

  it('answers every badge both ways on every run', async () => {
    writeReviews(3);
    await service().recomputeAll(NOW);

    // Three calls, one per catalogued recognition — not one per badge earned.
    expect(badges.setEarned.mock.calls.map((call) => call[1]).toSorted()).toEqual([
      'elite_black',
      'elite_gold',
      'first_to_review',
    ]);
    expect(badges.held.has(`${OWNER}:elite_gold`)).toBe(true);
    expect(badges.held.has(`${OWNER}:elite_black`)).toBe(false);
    // Every review here is the first of its entity.
    expect(badges.held.has(`${OWNER}:first_to_review`)).toBe(true);
  });

  it('promotes into Black and takes Elite off in the same run', async () => {
    writeReviews(6);
    badges.held.add(`${OWNER}:elite_gold`);

    await service().recomputeAll(NOW);

    expect(badges.held.has(`${OWNER}:elite_black`)).toBe(true);
    expect(badges.held.has(`${OWNER}:elite_gold`)).toBe(false);
  });

  it('keeps a tier on the lower threshold, and lets it go below that', async () => {
    writeReviews(2);
    badges.held.add(`${OWNER}:elite_gold`);
    await service().recomputeAll(NOW);
    expect(badges.held.has(`${OWNER}:elite_gold`)).toBe(true);

    store.reviews.delete([...store.reviews.values()][0]!.id);
    await service().recomputeAll(NOW);
    expect(badges.held.has(`${OWNER}:elite_gold`)).toBe(false);
  });

  it('looks at an account that has stopped writing, so a tier can lapse', async () => {
    // No reviews inside the window at all; the population is the badge holders.
    badges.held.add(`${OWNER}:elite_gold`);
    store.badgeHolders = [OWNER];

    const summary = await service().recomputeAll(NOW);

    expect(summary.reviewers).toBe(1);
    expect(badges.held.has(`${OWNER}:elite_gold`)).toBe(false);
    expect(summary.revoked).toBe(1);
  });

  it('never overrides an administrator — the port refuses and the run carries on', async () => {
    writeReviews(3);
    badges.adminDecided.add(`${OWNER}:elite_black`);

    const summary = await service().recomputeAll(NOW);

    expect(badges.held.has(`${OWNER}:elite_black`)).toBe(false);
    expect(summary.failed).toBe(0);
    // No actor is ever passed: `setEarned` has no parameter for one.
    for (const call of badges.setEarned.mock.calls) expect(call).toHaveLength(4);
  });

  it('records the figures it decided from, not the verdict', async () => {
    writeReviews(3, OWNER, { helpfulCount: 4, mediaIds: ['m1'] });
    await service().recomputeAll(NOW);

    const reason = badges.setEarned.mock.calls[0]?.[3] ?? '';
    expect(reason).toContain('review.elite_criteria over 365 days');
    expect(reason).toContain('3 reviews');
    expect(reason).toContain('12 helpful votes');
  });

  it('lets one badge fail without costing the other two', async () => {
    writeReviews(3);
    badges.broken.add('elite_gold');

    const summary = await service().recomputeAll(NOW);

    expect(summary.failed).toBe(0);
    // `calls` is what the fake actually recorded — the throwing key never
    // reaches it, while vitest's own `mock.calls` counts the attempt.
    expect(badges.calls.map((call) => call.badgeKey)).toEqual(['elite_black', 'first_to_review']);
  });

  it('counts a reviewer it could not score as failed and keeps going', async () => {
    writeReviews(3, OWNER);
    writeReviews(3, READER);
    vi.spyOn(store, 'reviewerStats').mockImplementation(async (userId: string) => {
      if (userId === OWNER) throw new Error('the statistics query timed out');
      return {
        recent: { reviews: 0, withPhotos: 0, helpfulVotes: 0, notRecommended: 0 },
        firstToReviewEver: 0,
      };
    });

    const summary = await service().recomputeAll(NOW);

    expect(summary.failed).toBe(1);
    expect(summary.reviewers).toBe(2);
  });
});

/* --------------------------------------------------------- review of the day */

describe('ReviewOfTheDayService', () => {
  let store: FakeReviewStore;

  const RULES = {
    lookbackDays: 30,
    minLength: 10,
    minRating: 4,
    minHelpfulVotes: 0,
    requireMedia: false,
    weights: { helpful: 0, length: 0, recency: 0, rating: 0 },
  };

  const reviews = {
    get: vi.fn(async (reviewId: string) => {
      const row = store.reviews.get(reviewId);
      if (row === undefined) throw new Error('No such review');
      return { review: row, replies: [], feedback: [], votedHelpful: false };
    }),
  } as unknown as ReviewService;

  const service = (rules: Record<string, unknown> = RULES) =>
    new ReviewOfTheDayService(
      store as never,
      reviews,
      fakeConfig({ 'review.review_of_the_day': rules }),
    );

  beforeEach(() => {
    store = new FakeReviewStore();
    vi.clearAllMocks();
  });

  const eligible = (over: Record<string, unknown> = {}) =>
    store.put(
      reviewRow({
        text: 'A genuinely long and useful review of this bakery.',
        rating: 5,
        createdAt: new Date(NOW.getTime() - 86_400_000),
        ...over,
      }),
    );

  it('answers null before the nightly pass has run — a section, not an error', async () => {
    eligible();
    await expect(service().today(NOW)).resolves.toBeNull();
  });

  it('picks, and reports a null score because nothing is weighted', async () => {
    const row = eligible();
    const picked = await service().pick(NOW);

    expect(picked?.review.review.id).toBe(row.id);
    expect(picked?.day).toBe(DAY);
    // A null score is how a reader is told the review was chosen, not ranked.
    expect(picked?.score).toBeNull();
    await expect(service().today(NOW)).resolves.toMatchObject({ day: DAY });
  });

  it('is idempotent: a second run leaves the first pick standing', async () => {
    const first = eligible();
    await service().pick(NOW);
    const second = eligible({ createdAt: new Date(NOW.getTime() - 3_600_000) });

    const again = await service().pick(NOW);

    expect(again?.review.review.id).toBe(first.id);
    expect(store.picks.size).toBe(1);
    expect(second.id).not.toBe(first.id);
  });

  it('picks nothing when nothing is eligible, and says nothing is picked', async () => {
    eligible({ rating: 3 });
    eligible({ text: 'Short.' });
    eligible({ createdAt: new Date(NOW.getTime() - 31 * 86_400_000) });
    eligible({ recommended: false });

    await expect(service().pick(NOW)).resolves.toBeNull();
    await expect(service().today(NOW)).resolves.toBeNull();
  });

  it('never picks the same review twice', async () => {
    const first = eligible();
    await service().pick(NOW);
    const tomorrow = new Date(NOW.getTime() + 86_400_000);

    await expect(service().pick(tomorrow)).resolves.toBeNull();

    eligible();
    const next = await service().pick(tomorrow);
    expect(next?.review.review.id).not.toBe(first.id);
  });

  it('stops being the day’s review the moment the review stops being published', async () => {
    const row = eligible();
    await service().pick(NOW);

    row.status = 'removed';
    await expect(service().today(NOW)).resolves.toBeNull();

    // And a review that has gone entirely is the same answer, not a 500.
    store.reviews.delete(row.id);
    await expect(service().today(NOW)).resolves.toBeNull();
  });

  it('orders inside the pool once a weight is set', async () => {
    eligible({ helpfulCount: 0 });
    const loud = eligible({ helpfulCount: 40 });

    const picked = await service({
      ...RULES,
      weights: { helpful: 1, length: 0, recency: 0, rating: 0 },
    }).pick(NOW);

    expect(picked?.review.review.id).toBe(loud.id);
    expect(picked?.score).toBe(1);
  });
});
