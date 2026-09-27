/**
 * `ReviewService` — the paths `reviews.test.ts` leaves: the policy scan and its
 * second reader, photos on a new review, the reply refusals worded per
 * configuration, a subject that refuses a review without a reason, and
 * notifications that fail (or cannot name what was reviewed) without failing
 * the write.
 */

import { describe, expect, it, vi } from 'vitest';

import { ReviewAggregateService } from '../../../src/modules/content/reviews/review-aggregate.service.js';
import {
  ReviewRejectedError,
  ReviewService,
} from '../../../src/modules/content/reviews/review.service.js';
import {
  ContentSubjectRegistry,
  type ReviewEligibility,
} from '../../../src/modules/content/subjects/content-subject.registry.js';
import { fakeConfig } from '../business/support/fakes.js';
import {
  BUSINESS,
  BUSINESS_OWNER,
  COLLABORATOR,
  FakeCatalog,
  FakeMediaLookup,
  FakeNotifications,
  FakeReviewEvents,
  FakeReviewStore,
  FakeSubject,
  MEDIA,
  OWNER,
  fakeDataSource,
  principal,
} from './support/content-fakes.js';

const author = principal(OWNER);
const businessOwner = principal(BUSINESS_OWNER);

/** A subject that also answers `mayReview`. */
class GatedSubject extends FakeSubject {
  eligibility: ReviewEligibility = { allowed: true, reason: null };

  async mayReview(): Promise<ReviewEligibility> {
    return this.eligibility;
  }
}

/** Owns whatever it is asked about, so a create with photos can attach them. */
class OwningMediaLookup extends FakeMediaLookup {
  override async mediaIdsFor(): Promise<string[]> {
    return [MEDIA];
  }
}

function build(
  options: {
    config?: Record<string, unknown>;
    policy?: { scan: ReturnType<typeof vi.fn> };
    recommendation?: { applyScan: ReturnType<typeof vi.fn> };
    media?: FakeMediaLookup;
  } = {},
) {
  const store = new FakeReviewStore();
  const config = fakeConfig(options.config ?? {});
  const registry = new ContentSubjectRegistry();
  const business = new GatedSubject('business');
  business.owners.add(BUSINESS_OWNER);
  registry.register(business);
  const notifications = new FakeNotifications();
  const service = new ReviewService(
    fakeDataSource(),
    store as never,
    new ReviewAggregateService(store as never, config),
    config,
    registry,
    new FakeCatalog() as never,
    notifications as never,
    new FakeReviewEvents() as never,
    (options.media ?? new FakeMediaLookup()) as never,
    options.policy as never,
    options.recommendation as never,
  );
  return { store, business, notifications, service };
}

async function reasonOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof ReviewRejectedError) return `${error.reason}: ${error.message}`;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('the policy scan', () => {
  it('scans the text with the writer’s region and hands the result to the second reader', async () => {
    const result = { findings: [] };
    const policy = { scan: vi.fn(async () => result) };
    const recommendation = { applyScan: vi.fn(async () => undefined) };
    const h = build({ policy, recommendation });

    const view = await h.service.write(
      'business',
      BUSINESS,
      author,
      { rating: 5, text: 'Lovely coffee and a warm welcome.' },
      'GB',
    );

    expect(policy.scan).toHaveBeenCalledWith(
      {
        surface: 'review',
        fields: { text: 'Lovely coffee and a warm welcome.' },
        subject: { entityType: 'review', entityId: view.review.id },
      },
      { region: 'GB' },
    );
    expect(recommendation.applyScan).toHaveBeenCalledWith(
      { reviewId: view.review.id, entityType: 'business', entityId: BUSINESS },
      result,
      { region: 'GB' },
    );
  });

  it('scans without a region, and without a second reader', async () => {
    const policy = {
      scan: vi.fn(async (_input: unknown, _context: unknown) => ({ findings: [] })),
    };
    const h = build({ policy });
    await h.service.write('business', BUSINESS, author, {
      rating: 4,
      text: 'Solid flat white, slow on weekends.',
    });
    expect(policy.scan.mock.calls[0]?.[1]).toEqual({});
  });

  it('does not scan a rating with no words', async () => {
    const policy = { scan: vi.fn() };
    const h = build({ policy });
    await h.service.write('business', BUSINESS, author, { rating: 3 });
    expect(policy.scan).not.toHaveBeenCalled();
  });

  it.each([new Error('model down'), 'model down'])(
    'keeps the review when the scan throws %s',
    async (failure) => {
      const policy = {
        scan: vi.fn(async () => {
          throw failure;
        }),
      };
      const h = build({ policy });
      const view = await h.service.write('business', BUSINESS, author, {
        rating: 4,
        text: 'Good pastries, friendly staff.',
      });
      expect(view.review.rating).toBe(4);
    },
  );
});

describe('writing', () => {
  it('attaches photos to a new review once it exists', async () => {
    const h = build({ media: new OwningMediaLookup() });
    const view = await h.service.write('business', BUSINESS, author, {
      rating: 5,
      mediaIds: [MEDIA],
    });
    expect(view.review.mediaIds).toEqual([MEDIA]);
  });

  it('says how many photos a review may carry', async () => {
    const h = build({ config: { 'review.media_max': 1 } });
    expect(
      await reasonOf(async () =>
        h.service.write('business', BUSINESS, author, { rating: 5, mediaIds: [MEDIA, 'other'] }),
      ),
    ).toBe('limit: A review carries at most 1 photos.');
  });

  it('refuses a subject that says no, naming "not allowed" when it gives no reason', async () => {
    const h = build();
    h.business.eligibility = { allowed: false, reason: null };
    expect(
      await reasonOf(async () => h.service.write('business', BUSINESS, author, { rating: 5 })),
    ).toBe('forbidden: This cannot be reviewed by you now (not allowed).');
  });
});

describe('reading', () => {
  it('lists an entity with no reviews as an empty page', async () => {
    const h = build();
    expect(await h.service.list('business', BUSINESS, null, {})).toEqual({ items: [], total: 0 });
  });

  it('refuses a review that does not exist', async () => {
    const h = build();
    expect(await reasonOf(async () => h.service.get('missing', null))).toBe(
      'not_found: No review missing.',
    );
  });
});

describe('replies', () => {
  it('words a switched-off private audience', async () => {
    const h = build({ config: { 'review.owner_reply_visibilities': ['public'] } });
    const view = await h.service.write('business', BUSINESS, author, { rating: 4 });
    expect(
      await reasonOf(async () =>
        h.service.reply(view.review.id, businessOwner, { visibility: 'private', body: 'Thanks' }),
      ),
    ).toBe('forbidden: Private replies are switched off here.');
  });

  it('words an allowance of more than one reply', async () => {
    const h = build({ config: { 'review.replies_per_review': 2 } });
    const view = await h.service.write('business', BUSINESS, author, { rating: 4 });
    await h.service.reply(view.review.id, businessOwner, { visibility: 'public', body: 'One' });
    await h.service.reply(view.review.id, businessOwner, { visibility: 'public', body: 'Two' });
    expect(
      await reasonOf(async () =>
        h.service.reply(view.review.id, businessOwner, { visibility: 'public', body: 'Three' }),
      ),
    ).toBe('limit: You have already replied to this review 2 times.');
  });

  it('refuses to edit or delete a reply that does not exist', async () => {
    const h = build();
    expect(await reasonOf(async () => h.service.editReply('missing', businessOwner, 'x'))).toBe(
      'not_found: No such reply.',
    );
    expect(await reasonOf(async () => h.service.deleteReply('missing', businessOwner))).toBe(
      'not_found: No such reply.',
    );
  });

  it('names the place generically when the subject cannot, and survives a failed notice', async () => {
    const h = build();
    h.business.name = null;
    const view = await h.service.write('business', BUSINESS, author, { rating: 4 });
    await h.service.reply(view.review.id, businessOwner, { visibility: 'public', body: 'Thanks' });
    const reply = h.notifications.triggers.find((t) => t.templateKey === 'reviews_content.reply');
    expect(reply?.variables.entityName).toBe('a place you reviewed');

    const failing = build();
    const written = await failing.service.write('business', BUSINESS, principal(COLLABORATOR), {
      rating: 4,
    });
    failing.notifications.fail = true;
    await expect(
      failing.service.reply(written.review.id, businessOwner, {
        visibility: 'public',
        body: 'Thanks',
      }),
    ).resolves.toBeDefined();
  });
});
