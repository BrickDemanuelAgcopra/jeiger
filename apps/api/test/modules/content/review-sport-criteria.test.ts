/**
 * TASK-243h (`REV-4`; PRD §12 q1350, ADR-181 §5): a business review carries the
 * sport criteria its writer's booking opens, refuses any other, keeps them when
 * an edit leaves them out, and none of it exists while `reviews_sport_criteria`
 * is off. Only a business takes criteria: an organizer's event or group review
 * never does.
 */

import { GOLF_REVIEW_CRITERIA, type ReviewCriteriaEligibility } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { ReviewAggregateService } from '../../../src/modules/content/reviews/review-aggregate.service.js';
import { ReviewVerificationRegistry } from '../../../src/modules/content/reviews/review-verification.registry.js';
import { ReviewService } from '../../../src/modules/content/reviews/review.service.js';
import { ContentSubjectRegistry } from '../../../src/modules/content/subjects/content-subject.registry.js';
import { fakeConfig } from '../business/support/fakes.js';
import {
  BUSINESS,
  FakeCatalog,
  FakeMediaLookup,
  FakeNotifications,
  FakeReviewEvents,
  FakeReviewStore,
  FakeSubject,
  principal,
} from './support/content-fakes.js';

const GOLFER = 'aaaaaaaa-0000-4000-8000-0000000000c1';
const CANCELLED = 'aaaaaaaa-0000-4000-8000-0000000000c2';
const STRANGER = 'aaaaaaaa-0000-4000-8000-0000000000c3';

function build(options: { flag?: boolean } = {}) {
  const store = new FakeReviewStore();
  const config = fakeConfig({});
  const subjects = new ContentSubjectRegistry();
  subjects.register(new FakeSubject('business'));
  subjects.register(new FakeSubject('event'));
  /** review id → criterion → rating, as `review_criteria_ratings` holds them. */
  const ratings = new Map<string, Map<string, number>>();
  const query = async (sql: string, params: unknown[]) => {
    if (sql.startsWith('DELETE FROM review_criteria_ratings')) {
      ratings.delete(params[0] as string);
    }
    if (sql.startsWith('INSERT INTO review_criteria_ratings')) {
      const [reviewId, keys, values] = params as [string, string[], number[]];
      ratings.set(reviewId, new Map(keys.map((key, index) => [key, values[index] ?? 0])));
    }
    if (sql.startsWith('SELECT review_id, criterion, rating')) {
      const ids = params[0] as string[];
      return ids.flatMap((id) =>
        [...(ratings.get(id) ?? new Map<string, number>())].map(([criterion, rating]) => ({
          review_id: id,
          criterion,
          rating,
        })),
      );
    }
    return [];
  };
  const dataSource = {
    transaction: async <T>(run: (manager: never) => Promise<T>) => run({ query } as never),
    query,
  };
  const verifications = new ReviewVerificationRegistry();
  const answers = new Map<string, ReviewCriteriaEligibility>([
    [GOLFER, { criteria: [...GOLF_REVIEW_CRITERIA], played: true }],
    [CANCELLED, { criteria: ['staff', 'booking_accuracy'], played: false }],
  ]);
  verifications.register({
    entityType: 'business',
    verifiedBookingFor: async () => null,
    criteriaFor: async (userId) => answers.get(userId) ?? null,
  });
  // An event source that would offer criteria: only the service's business-only
  // rule keeps an organizer's (event) review from taking a venue's criteria.
  verifications.register({
    entityType: 'event',
    verifiedBookingFor: async () => null,
    criteriaFor: async (userId) => answers.get(userId) ?? null,
  });
  const service = new ReviewService(
    dataSource as never,
    store as never,
    new ReviewAggregateService(store as never, config),
    config,
    subjects,
    new FakeCatalog() as never,
    new FakeNotifications() as never,
    new FakeReviewEvents() as never,
    new FakeMediaLookup() as never,
    undefined,
    undefined,
    verifications,
    {
      isOn: async (key: string) => key === 'reviews_sport_criteria' && (options.flag ?? true),
    } as never,
  );
  return { service, ratings };
}

describe('sport review criteria (TASK-243h)', () => {
  it('a verified golf booking’s review carries the golf criteria', async () => {
    const { service } = build();
    expect(await service.criteriaEligibility('business', BUSINESS, principal(GOLFER))).toEqual({
      criteria: [...GOLF_REVIEW_CRITERIA],
      played: true,
    });
    const view = await service.write('business', BUSINESS, principal(GOLFER), {
      rating: 4,
      criteria: [
        { key: 'value', rating: 3 },
        { key: 'greens', rating: 5 },
        { key: 'pace_of_play', rating: 2 },
      ],
    });
    expect(view.criteria).toEqual([
      { key: 'greens', rating: 5 },
      { key: 'pace_of_play', rating: 2 },
      { key: 'value', rating: 3 },
    ]);
  });

  it('refuses a criterion the booking does not open, and a repeated one', async () => {
    const { service } = build();
    await expect(
      service.write('business', BUSINESS, principal(GOLFER), {
        rating: 4,
        criteria: [{ key: 'lanes_equipment', rating: 4 }],
      }),
    ).rejects.toMatchObject({ reason: 'invalid' });
    await expect(
      service.write('business', BUSINESS, principal(GOLFER), {
        rating: 4,
        criteria: [
          { key: 'greens', rating: 4 },
          { key: 'greens', rating: 2 },
        ],
      }),
    ).rejects.toMatchObject({ reason: 'invalid' });
    await expect(
      service.write('business', BUSINESS, principal(STRANGER), {
        rating: 4,
        criteria: [{ key: 'staff', rating: 4 }],
      }),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('a cancelled booking may rate the service, and nothing it did not play', async () => {
    const { service } = build();
    const view = await service.write('business', BUSINESS, principal(CANCELLED), {
      rating: 2,
      criteria: [{ key: 'booking_accuracy', rating: 1 }],
    });
    expect(view.criteria).toEqual([{ key: 'booking_accuracy', rating: 1 }]);
    await expect(
      service.write('business', BUSINESS, principal(CANCELLED), {
        rating: 2,
        criteria: [{ key: 'greens', rating: 3 }],
      }),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('refuses a criterion rating above the scale', async () => {
    const { service } = build();
    await expect(
      service.write('business', BUSINESS, principal(GOLFER), {
        rating: 4,
        criteria: [{ key: 'greens', rating: 9 }],
      }),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('keeps the criteria when an edit leaves them out, and clears them on an empty list', async () => {
    const { service, ratings } = build();
    const first = await service.write('business', BUSINESS, principal(GOLFER), {
      rating: 4,
      criteria: [{ key: 'staff', rating: 5 }],
    });
    const edited = await service.write('business', BUSINESS, principal(GOLFER), { rating: 3 });
    expect(edited.criteria).toEqual([{ key: 'staff', rating: 5 }]);
    const cleared = await service.write('business', BUSINESS, principal(GOLFER), {
      rating: 3,
      criteria: [],
    });
    expect(cleared.criteria).toEqual([]);
    expect(ratings.has(first.review.id)).toBe(false);
  });

  it('an event (an organizer’s) review is offered no criteria', async () => {
    const { service } = build();
    expect(await service.criteriaEligibility('event', BUSINESS, principal(GOLFER))).toEqual({
      criteria: [],
      played: false,
    });
  });

  it('with the flag off: no field, nothing offered, criteria refused', async () => {
    const { service } = build({ flag: false });
    const view = await service.write('business', BUSINESS, principal(GOLFER), { rating: 4 });
    expect(view.criteria).toBeUndefined();
    expect(await service.criteriaEligibility('business', BUSINESS, principal(GOLFER))).toEqual({
      criteria: [],
      played: false,
    });
    await expect(
      service.write('business', BUSINESS, principal(GOLFER), {
        rating: 4,
        criteria: [{ key: 'greens', rating: 4 }],
      }),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });
});
