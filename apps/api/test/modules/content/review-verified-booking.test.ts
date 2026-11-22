/**
 * TASK-241g (`REV-4`; PRD §12 q1348, ADR-180 §7): a business review is labelled
 * "Verified booking" when the booking source verifies its writer, the label is
 * decided again on an edit, the list can be narrowed to verified reviews, and
 * `review.business_verified_only` refuses an unverified writer — all only while
 * `reviews_verified_booking` is on.
 */

import { describe, expect, it, vi } from 'vitest';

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
  OWNER,
  principal,
} from './support/content-fakes.js';

const GUEST = 'aaaaaaaa-0000-4000-8000-0000000000c1';
const STRANGER = 'aaaaaaaa-0000-4000-8000-0000000000c2';
const BOOKING = 'cccccccc-0000-4000-8000-0000000000b1';

function build(options: { flag?: boolean; verifiedOnly?: boolean } = {}) {
  const store = new FakeReviewStore();
  const listed = vi.spyOn(store, 'list');
  const config = fakeConfig({ 'review.business_verified_only': options.verifiedOnly ?? false });
  const subjects = new ContentSubjectRegistry();
  subjects.register(new FakeSubject('business'));
  const labels = new Map<string, string>();
  const dataSource = {
    transaction: async <T>(run: (manager: never) => Promise<T>) => run({} as never),
    query: async (sql: string, params: unknown[]) => {
      if (sql.startsWith('SELECT review_id')) {
        const ids = params[0] as string[];
        return ids.filter((id) => labels.has(id)).map((id) => ({ review_id: id }));
      }
      if (sql.startsWith('INSERT INTO review_verified_bookings')) {
        labels.set(params[0] as string, params[1] as string);
      }
      if (sql.startsWith('DELETE FROM review_verified_bookings'))
        labels.delete(params[0] as string);
      return [];
    },
  };
  const verifications = new ReviewVerificationRegistry();
  let verified = new Set([OWNER, GUEST]);
  verifications.register({
    entityType: 'business',
    verifiedBookingFor: async (userId) => (verified.has(userId) ? BOOKING : null),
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
      isOn: async (key: string) => key === 'reviews_verified_booking' && (options.flag ?? true),
    } as never,
  );
  const unverify = (userId: string): void => {
    verified = new Set([...verified].filter((id) => id !== userId));
  };
  return { service, labels, listed, unverify };
}

describe('verified-booking reviews (TASK-241g)', () => {
  it('labels a verified writer’s review and not a stranger’s', async () => {
    const { service } = build();
    const guest = await service.write('business', BUSINESS, principal(GUEST), { rating: 5 });
    const stranger = await service.write('business', BUSINESS, principal(STRANGER), { rating: 4 });
    expect(guest.verifiedBooking).toBe(true);
    expect(stranger.verifiedBooking).toBe(false);
  });

  it('decides the label again on an edit', async () => {
    const { service, labels, unverify } = build();
    const first = await service.write('business', BUSINESS, principal(GUEST), { rating: 5 });
    expect(labels.has(first.review.id)).toBe(true);
    unverify(GUEST);
    const edited = await service.write('business', BUSINESS, principal(GUEST), { rating: 3 });
    expect(edited.verifiedBooking).toBe(false);
    expect(labels.has(first.review.id)).toBe(false);
  });

  it('carries no label field, and ignores the filter, with the flag off', async () => {
    const { service, listed } = build({ flag: false });
    const view = await service.write('business', BUSINESS, principal(GUEST), { rating: 5 });
    expect(view.verifiedBooking).toBeUndefined();
    await service.list('business', BUSINESS, null, { verifiedOnly: true });
    expect(listed.mock.calls.at(-1)?.[0]).toMatchObject({ verifiedOnly: false });
  });

  it('narrows the list to verified reviews when asked', async () => {
    const { service, listed } = build();
    await service.list('business', BUSINESS, null, { verifiedOnly: true });
    expect(listed.mock.calls.at(-1)?.[0]).toMatchObject({ verifiedOnly: true });
  });

  it('with review.business_verified_only, refuses an unverified writer', async () => {
    const { service } = build({ verifiedOnly: true });
    await expect(
      service.write('business', BUSINESS, principal(STRANGER), { rating: 4 }),
    ).rejects.toMatchObject({ reason: 'forbidden' });
    await expect(
      service.write('business', BUSINESS, principal(GUEST), { rating: 4 }),
    ).resolves.toBeDefined();
  });
});
