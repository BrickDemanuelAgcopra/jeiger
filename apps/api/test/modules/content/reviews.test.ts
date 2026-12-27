/**
 * Reviews — `REV-1`, and the other two of TASK-022's four acceptance criteria.
 *
 * **"Aggregate hidden below threshold"** is `visibleAggregate`, whose own
 * property test lives in `packages/contracts/test/reviews.test.ts` where the
 * rule is. What is asserted here is the half that belongs to `apps/api`: that
 * `ReviewAggregateService` is the *only* way another module can read a rating,
 * that it applies the threshold on every path, and that there is no method
 * anywhere on it that answers a raw average — so no caller can accidentally
 * render one.
 *
 * **"Owner reply permissions"** is the three-way rule: the entity's owner may
 * reply in either audience `review.owner_reply_visibilities` allows, a stranger
 * may not reply at all, and a private reply reaches its author and the review's
 * author and nobody else — including a logged-out reader.
 *
 * The rest covers what a green build cannot show: that a second submission is
 * an edit and not a second row, that a rating with no words is legal and a
 * blank one is not, that the aggregate is rebuilt on every write that moves it,
 * and that a business cannot review its own listing.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import { ReviewAggregateService } from '../../../src/modules/content/reviews/review-aggregate.service.js';
import {
  ReviewRejectedError,
  ReviewService,
} from '../../../src/modules/content/reviews/review.service.js';
import { ContentSubjectRegistry } from '../../../src/modules/content/subjects/content-subject.registry.js';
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
  STRANGER,
  fakeDataSource,
  principal,
  reviewRow,
} from './support/content-fakes.js';

const author = principal(OWNER);
const other = principal(COLLABORATOR);
const stranger = principal(STRANGER);
const businessOwner = principal(BUSINESS_OWNER);

function build(configOverrides: Record<string, unknown> = {}) {
  const store = new FakeReviewStore();
  const config = fakeConfig(configOverrides);
  const registry = new ContentSubjectRegistry();
  const business = new FakeSubject('business');
  business.owners.add(BUSINESS_OWNER);
  registry.register(business);

  const aggregates = new ReviewAggregateService(store as never, config);
  const catalog = new FakeCatalog();
  const notifications = new FakeNotifications();
  const events = new FakeReviewEvents();
  const media = new FakeMediaLookup();

  const service = new ReviewService(
    fakeDataSource(),
    store as never,
    aggregates,
    config,
    registry,
    catalog as never,
    notifications as never,
    events as never,
    media as never,
    // P85b: no policy scan in this suite — the detectors are their own file.
    undefined,
  );

  return { store, registry, business, aggregates, catalog, notifications, events, media, service };
}

describe('one review per person per entity', () => {
  it('creates on the first write and edits on the second', async () => {
    const { service, store, events } = build();

    const first = await service.write('business', BUSINESS, author, { rating: 4 });
    const second = await service.write('business', BUSINESS, author, {
      rating: 5,
      text: 'Actually it was excellent, and I have changed my mind.',
    });

    expect(second.review.id).toBe(first.review.id);
    expect(second.review.rating).toBe(5);
    expect(second.review.editedAt).not.toBeNull();
    expect(store.reviews.size).toBe(1);
    // `review.created` fires once — its consumers are the owner's notification
    // and the search document, and neither wants a second on an edit.
    expect(events.published).toHaveLength(1);
  });

  it('lets two different people review the same entity', async () => {
    const { service, store } = build();
    await service.write('business', BUSINESS, author, { rating: 5 });
    await service.write('business', BUSINESS, other, { rating: 1 });
    expect(store.reviews.size).toBe(2);
  });

  it('averages over people, not submissions', async () => {
    // The whole reason the cardinality is one per person: an enthusiast editing
    // their five-star review ten times must not move the average.
    const { service, aggregates } = build({ 'review.min_reviews_for_display': 1 });
    // Ten edits by the same person, written in sequence rather than in
    // parallel: they are an upsert of one row, and racing them would be racing
    // the very constraint under test.
    for (const rating of [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5]) {
      // eslint-disable-next-line no-await-in-loop -- see above
      await service.write('business', BUSINESS, author, { rating });
    }
    await service.write('business', BUSINESS, other, { rating: 1 });

    expect(await aggregates.aggregateFor('business', BUSINESS)).toEqual({
      rating: 3,
      reviewCount: 2,
      displayed: true,
    });
  });
});

describe('a rating may stand without words', () => {
  it('accepts a bare star — the masonry card action', async () => {
    const { service } = build();
    const view = await service.write('business', BUSINESS, author, { rating: 4 });
    expect(view.review.text).toBeNull();
    expect(view.review.rating).toBe(4);
  });

  it('applies review.min_length only when there are words', async () => {
    const { service } = build({ 'review.min_length': 20 });

    await expect(service.write('business', BUSINESS, author, { rating: 4 })).resolves.toBeDefined();
    await expect(
      service.write('business', BUSINESS, other, { rating: 4, text: 'Good' }),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('treats whitespace as no words rather than as a short review', async () => {
    const { service } = build({ 'review.min_length': 20 });
    const view = await service.write('business', BUSINESS, author, { rating: 4, text: '   ' });
    expect(view.review.text).toBeNull();
  });

  it('refuses text past review.max_length', async () => {
    const { service } = build({ 'review.min_length': 0, 'review.max_length': 10 });
    await expect(
      service.write('business', BUSINESS, author, { rating: 4, text: 'far too long to accept' }),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('refuses a rating past review.rating_scale_max', async () => {
    // The schema's ceiling is 10 and the migration's CHECK is written from it;
    // the *configured* scale is what a person may actually use.
    const { service } = build({ 'review.rating_scale_max': 5 });
    await expect(service.write('business', BUSINESS, author, { rating: 7 })).rejects.toMatchObject({
      reason: 'invalid',
    });
  });
});

describe('who may write one', () => {
  it('refuses a review of something invisible', async () => {
    const { service, business } = build();
    business.visible = false;
    await expect(service.write('business', BUSINESS, author, { rating: 4 })).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('refuses a review of an entity type nobody has claimed', async () => {
    // `group` has no contributor until P42, and the registry fails closed.
    const { service } = build();
    await expect(service.write('group', BUSINESS, author, { rating: 4 })).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('refuses somebody reviewing what they manage', async () => {
    // The failure `REV-2`'s fake-review detection exists to catch. Letting it
    // in through the front door while building a detector for the back one
    // would be incoherent.
    const { service } = build();
    await expect(
      service.write('business', BUSINESS, businessOwner, { rating: 5 }),
    ).rejects.toMatchObject({ reason: 'forbidden' });
  });

  it('allows it where review.self_review_allowed says so', async () => {
    const { service } = build({ 'review.self_review_allowed': true });
    await expect(
      service.write('business', BUSINESS, businessOwner, { rating: 5 }),
    ).resolves.toBeDefined();
  });
});

describe('the aggregate', () => {
  it('is rebuilt on every write that moves it', async () => {
    const { service, store } = build();

    await service.write('business', BUSINESS, author, { rating: 4 });
    expect(store.recomputes).toBe(1);

    await service.write('business', BUSINESS, author, { rating: 5 });
    expect(store.recomputes).toBe(2);

    const review = [...store.reviews.values()][0];
    await service.remove(review?.id ?? '', author);
    expect(store.recomputes).toBe(3);
  });

  it('is rebuilt when a moderator removes a review, so it stops counting', async () => {
    const { service, store, aggregates } = build({ 'review.min_reviews_for_display': 1 });
    await service.write('business', BUSINESS, author, { rating: 5 });
    await service.write('business', BUSINESS, other, { rating: 1 });
    expect((await aggregates.aggregateFor('business', BUSINESS)).rating).toBe(3);

    const worst = [...store.reviews.values()].find((row) => row.rating === 1);
    await service.moderate(
      worst?.id ?? '',
      STRANGER,
      { status: 'removed', note: 'spam' },
      {} as never,
    );

    expect(await aggregates.aggregateFor('business', BUSINESS)).toEqual({
      rating: 5,
      reviewCount: 1,
      displayed: true,
    });
  });

  it('counts a pending review in nothing', async () => {
    // `review.review_required` holds a review for the queue; a rating nobody
    // has looked at must not move a public average.
    const { service, aggregates } = build({ 'review.review_required': true });
    await service.write('business', BUSINESS, author, { rating: 5 });
    expect(await aggregates.aggregateFor('business', BUSINESS)).toEqual({
      rating: null,
      reviewCount: 0,
      displayed: false,
    });
  });

  it('re-enters moderation when an approved review is edited', async () => {
    // Editing past a review that was already approved is the obvious way round
    // a queue.
    const { service, store } = build({ 'review.review_required': true });
    const first = await service.write('business', BUSINESS, author, { rating: 4 });
    await store.update(first.review.id, { status: 'published' });

    await service.write('business', BUSINESS, author, { rating: 1 });
    expect((await store.require(first.review.id)).status).toBe('pending');
  });

  it('hides the average below review.min_reviews_for_display and keeps the count', async () => {
    const { service, aggregates } = build({ 'review.min_reviews_for_display': 3 });
    await service.write('business', BUSINESS, author, { rating: 5 });
    await service.write('business', BUSINESS, other, { rating: 5 });

    expect(await aggregates.aggregateFor('business', BUSINESS)).toEqual({
      rating: null,
      reviewCount: 2,
      displayed: false,
    });

    await service.write('business', BUSINESS, stranger, { rating: 5 });
    expect(await aggregates.aggregateFor('business', BUSINESS)).toEqual({
      rating: 5,
      reviewCount: 3,
      displayed: true,
    });
  });

  it('applies the threshold on the batched read too', async () => {
    // The batched read is the one the search indexer uses. A threshold applied
    // on one path and not the other is a rating hidden on a business page and
    // showing on the result card for the same business.
    const { service, aggregates } = build({ 'review.min_reviews_for_display': 3 });
    await service.write('business', BUSINESS, author, { rating: 5 });

    const batched = await aggregates.aggregatesFor('business', [BUSINESS]);
    expect(batched.get(BUSINESS)).toEqual({ rating: null, reviewCount: 1, displayed: false });
  });

  it('omits an unreviewed entity from the batched read rather than answering empty', async () => {
    // So a caller writing `map.get(id) ?? EMPTY_AGGREGATE` is saying what it
    // means, and a caller that forgot gets `undefined` rather than a zero.
    const { aggregates } = build();
    const batched = await aggregates.aggregatesFor('business', [BUSINESS]);
    expect(batched.has(BUSINESS)).toBe(false);
    expect(await aggregates.aggregatesFor('business', [])).toEqual(new Map());
  });

  it('exposes no way to read a raw average', () => {
    // The threshold is impossible to skip because there is no method that
    // answers one. `detailFor` is the console's read and returns the raw row
    // *and* the visible pair, which is the point of that console.
    const methods = Object.getOwnPropertyNames(ReviewAggregateService.prototype).filter(
      (name) => name !== 'constructor',
    );
    expect(methods.toSorted()).toEqual(['aggregateFor', 'aggregatesFor', 'detailFor', 'recompute']);
  });

  it('answers the console with the raw row beside the visible pair', async () => {
    const { service, aggregates } = build({ 'review.min_reviews_for_display': 3 });
    await service.write('business', BUSINESS, author, { rating: 5 });

    const detail = await aggregates.detailFor('business', BUSINESS);
    expect(detail.raw?.reviewCount).toBe(1);
    expect(detail.raw?.histogram).toEqual([0, 0, 0, 0, 1]);
    expect(detail.visible.displayed).toBe(false);
  });

  it('answers the console honestly for an entity nobody has reviewed', async () => {
    const { aggregates } = build();
    expect(await aggregates.detailFor('business', BUSINESS)).toEqual({
      raw: null,
      visible: { rating: null, reviewCount: 0, displayed: false },
    });
  });
});

describe('owner replies', () => {
  let harness: ReturnType<typeof build>;
  let reviewId: string;

  beforeEach(async () => {
    harness = build();
    const view = await harness.service.write('business', BUSINESS, author, {
      rating: 2,
      text: 'The queue was long and the coffee was cold when it arrived.',
    });
    reviewId = view.review.id;
  });

  it('lets the entity’s owner reply in public and in private', async () => {
    await expect(
      harness.service.reply(reviewId, businessOwner, { visibility: 'public', body: 'Sorry.' }),
    ).resolves.toMatchObject({ visibility: 'public' });
    await expect(
      harness.service.reply(reviewId, businessOwner, {
        visibility: 'private',
        body: 'Please email us.',
      }),
    ).resolves.toMatchObject({ visibility: 'private' });
  });

  it('refuses a stranger, and the review’s own author', async () => {
    await expect(
      harness.service.reply(reviewId, stranger, { visibility: 'public', body: 'Hi' }),
    ).rejects.toMatchObject({ reason: 'forbidden' });
    await expect(
      harness.service.reply(reviewId, author, { visibility: 'public', body: 'Hi' }),
    ).rejects.toMatchObject({ reason: 'forbidden' });
  });

  it('refuses an audience review.owner_reply_visibilities does not allow', async () => {
    const restricted = build({ 'review.owner_reply_visibilities': ['private'] });
    const view = await restricted.service.write('business', BUSINESS, author, { rating: 3 });

    await expect(
      restricted.service.reply(view.review.id, businessOwner, {
        visibility: 'public',
        body: 'Thanks',
      }),
    ).rejects.toMatchObject({ reason: 'forbidden' });
    await expect(
      restricted.service.reply(view.review.id, businessOwner, {
        visibility: 'private',
        body: 'Thanks',
      }),
    ).resolves.toBeDefined();
  });

  it('refuses more than review.replies_per_review from one owner', async () => {
    const capped = build({ 'review.replies_per_review': 1 });
    const view = await capped.service.write('business', BUSINESS, author, { rating: 3 });

    await capped.service.reply(view.review.id, businessOwner, {
      visibility: 'public',
      body: 'Thanks',
    });
    await expect(
      capped.service.reply(view.review.id, businessOwner, {
        visibility: 'private',
        body: 'And again',
      }),
    ).rejects.toMatchObject({ reason: 'limit' });
  });

  it('shows a private reply to its author and to the reviewer, and to nobody else', async () => {
    await harness.service.reply(reviewId, businessOwner, { visibility: 'public', body: 'Sorry.' });
    await harness.service.reply(reviewId, businessOwner, {
      visibility: 'private',
      body: 'Please email us.',
    });

    const asReviewer = await harness.service.get(reviewId, author);
    expect(asReviewer.replies.map((reply) => reply.visibility)).toEqual(['public', 'private']);

    const asOwner = await harness.service.get(reviewId, businessOwner);
    expect(asOwner.replies).toHaveLength(2);

    const asStranger = await harness.service.get(reviewId, stranger);
    expect(asStranger.replies.map((reply) => reply.visibility)).toEqual(['public']);

    const loggedOut = await harness.service.get(reviewId, null);
    expect(loggedOut.replies.map((reply) => reply.visibility)).toEqual(['public']);
  });

  it('lets only its author edit or delete a reply', async () => {
    const reply = await harness.service.reply(reviewId, businessOwner, {
      visibility: 'public',
      body: 'Sorry.',
    });

    await expect(harness.service.editReply(reply.id, author, 'Not sorry')).rejects.toMatchObject({
      reason: 'forbidden',
    });
    await expect(harness.service.deleteReply(reply.id, stranger)).rejects.toMatchObject({
      reason: 'forbidden',
    });

    const edited = await harness.service.editReply(reply.id, businessOwner, 'We are very sorry.');
    expect(edited.body).toBe('We are very sorry.');
    expect(edited.editedAt).not.toBeNull();

    await harness.service.deleteReply(reply.id, businessOwner);
    expect(await harness.store.replyById(reply.id)).toBeNull();
  });

  it('notifies the reviewer that the owner answered', async () => {
    await harness.service.reply(reviewId, businessOwner, { visibility: 'public', body: 'Sorry.' });

    const reply = harness.notifications.triggers.find(
      (trigger) => trigger.templateKey === 'reviews_content.reply',
    );
    expect(reply?.recipients).toEqual([{ userId: OWNER }]);
    expect(reply?.variables['entityName']).toBe('Blue Bottle');
  });

  it('closes editing after review.reply_edit_window_hours', async () => {
    const windowed = build({ 'review.reply_edit_window_hours': 1 });
    const view = await windowed.service.write('business', BUSINESS, author, { rating: 3 });
    const reply = await windowed.service.reply(view.review.id, businessOwner, {
      visibility: 'public',
      body: 'Thanks',
    });
    windowed.store.replies.set(reply.id, {
      ...reply,
      createdAt: new Date(Date.now() - 2 * 3_600_000),
    });

    await expect(
      windowed.service.editReply(reply.id, businessOwner, 'Late edit'),
    ).rejects.toMatchObject({ reason: 'forbidden' });
  });
});

describe('helpful votes', () => {
  it('is idempotent, and takes the vote back', async () => {
    const { service, store } = build();
    const view = await service.write('business', BUSINESS, author, { rating: 4 });

    expect(await service.vote(view.review.id, other, true)).toBe(1);
    expect(await service.vote(view.review.id, other, true)).toBe(1);
    expect(await service.vote(view.review.id, other, false)).toBe(0);
    expect((await store.require(view.review.id)).helpfulCount).toBe(0);
  });

  it('refuses a person voting on their own review', async () => {
    // `default` sorting is helpful votes first; a counter somebody can move for
    // themselves is a ranking signal they can manufacture.
    const { service } = build();
    const view = await service.write('business', BUSINESS, author, { rating: 4 });
    await expect(service.vote(view.review.id, author, true)).rejects.toMatchObject({
      reason: 'forbidden',
    });
  });

  it('refuses a withdrawal where review.helpful_vote_withdrawable is off', async () => {
    const { service } = build({ 'review.helpful_vote_withdrawable': false });
    const view = await service.write('business', BUSINESS, author, { rating: 4 });
    await service.vote(view.review.id, other, true);

    await expect(service.vote(view.review.id, other, false)).rejects.toMatchObject({
      reason: 'forbidden',
    });
  });

  it('tells a reader which reviews they have already voted on', async () => {
    const { service } = build();
    const view = await service.write('business', BUSINESS, author, { rating: 4 });
    await service.vote(view.review.id, other, true);

    const asVoter = await service.list('business', BUSINESS, other, {});
    expect(asVoter.items[0]?.votedHelpful).toBe(true);

    const asStranger = await service.list('business', BUSINESS, stranger, {});
    expect(asStranger.items[0]?.votedHelpful).toBe(false);

    const loggedOut = await service.list('business', BUSINESS, null, {});
    expect(loggedOut.items[0]?.votedHelpful).toBe(false);
  });
});

describe('listing and sorting', () => {
  beforeEach(() => {
    /* each test builds its own harness */
  });

  it('offers the four sorts feature map §16 names', async () => {
    const { service, store } = build();
    store.put(reviewRow({ rating: 1, helpfulCount: 9, createdAt: new Date('2026-01-01') }));
    store.put(
      reviewRow({
        rating: 5,
        helpfulCount: 1,
        createdAt: new Date('2026-06-01'),
        userId: STRANGER,
      }),
    );

    const ratings = async (sort: 'default' | 'recency' | 'highest' | 'lowest') =>
      (await service.list('business', BUSINESS, null, { sort })).items.map(
        (item) => item.review.rating,
      );

    expect(await ratings('default')).toEqual([1, 5]);
    expect(await ratings('recency')).toEqual([5, 1]);
    expect(await ratings('highest')).toEqual([5, 1]);
    expect(await ratings('lowest')).toEqual([1, 5]);
  });

  it('falls back to review.default_sort when a caller names none', async () => {
    const { service, store } = build({ 'review.default_sort': 'highest' });
    store.put(reviewRow({ rating: 1, helpfulCount: 9 }));
    store.put(reviewRow({ rating: 5, helpfulCount: 1, userId: STRANGER }));

    const page = await service.list('business', BUSINESS, null, {});
    expect(page.items.map((item) => item.review.rating)).toEqual([5, 1]);
  });

  it('filters to reviews that have words', async () => {
    const { service, store } = build();
    store.put(reviewRow({ rating: 4 }));
    store.put(reviewRow({ rating: 4, text: 'Lovely.', userId: STRANGER }));

    const withText = await service.list('business', BUSINESS, null, { hasText: true });
    expect(withText.items).toHaveLength(1);
    expect(withText.total).toBe(1);
  });

  it('pages by offset, and reports the total before the limit', async () => {
    // The self-review found this list pinned to `offset = 0` with a `cursor`
    // nothing read — so it could never go past its first page.
    const { service, store } = build();
    for (const [index, rating] of [5, 4, 3].entries()) {
      store.put(
        reviewRow({ rating, userId: `${String(index)}0000000-0000-4000-8000-000000000000` }),
      );
    }

    const first = await service.list('business', BUSINESS, null, { sort: 'highest', limit: 2 });
    expect(first.items.map((item) => item.review.rating)).toEqual([5, 4]);
    expect(first.total).toBe(3);

    const second = await service.list('business', BUSINESS, null, {
      sort: 'highest',
      limit: 2,
      offset: 2,
    });
    expect(second.items.map((item) => item.review.rating)).toEqual([3]);
    expect(second.total).toBe(3);
  });

  it('refuses to list reviews of something invisible', async () => {
    const { service, business } = build();
    business.visible = false;
    await expect(service.list('business', BUSINESS, null, {})).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('review media', () => {
  it('refuses a media id that is not on this review', async () => {
    // The rule `ProductService` applies to a product's images: a client uploads
    // to `(review, <id>)` and then names the ids, and this is what stops it
    // naming a stranger's photo.
    const { service, media } = build();
    const view = await service.write('business', BUSINESS, author, { rating: 4 });

    await expect(
      service.write('business', BUSINESS, author, { rating: 4, mediaIds: [MEDIA] }),
    ).rejects.toMatchObject({ reason: 'invalid' });

    media.owned.set(`review:${view.review.id}`, [MEDIA]);
    await expect(
      service.write('business', BUSINESS, author, { rating: 4, mediaIds: [MEDIA] }),
    ).resolves.toMatchObject({ review: { mediaIds: [MEDIA] } });
  });

  it('refuses more than review.media_max, and 0 turns review media off', async () => {
    const { service, media } = build({ 'review.media_max': 0 });
    media.owned.set('review:any', [MEDIA]);
    await expect(
      service.write('business', BUSINESS, author, { rating: 4, mediaIds: [MEDIA] }),
    ).rejects.toMatchObject({ reason: 'limit' });
  });
});

describe('the feedback taxonomy', () => {
  it('refuses tags on a business review — §16 puts them on events and groups', async () => {
    const { service } = build();
    await expect(
      service.write('business', BUSINESS, author, {
        rating: 4,
        feedback: [{ kind: 'liked', key: 'friendly-staff' }],
      }),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('refuses a key no administrator has catalogued', async () => {
    // Both catalogues ship empty, so on a fresh platform the only legal value
    // is no tags at all — which is the honest state.
    const { service, registry, catalog } = build();
    const group = new FakeSubject('group');
    registry.register(group);

    await expect(
      service.write('group', BUSINESS, author, {
        rating: 4,
        feedback: [{ kind: 'liked', key: 'friendly-staff' }],
      }),
    ).rejects.toMatchObject({ reason: 'invalid' });

    catalog.byCatalog.set('review_liked', ['friendly-staff']);
    await expect(
      service.write('group', BUSINESS, author, {
        rating: 4,
        feedback: [{ kind: 'liked', key: 'friendly-staff' }],
      }),
    ).resolves.toBeDefined();
  });

  it('counts the tally over published reviews only', async () => {
    const { service, store, registry, catalog } = build();
    registry.register(new FakeSubject('group'));
    catalog.byCatalog.set('review_liked', ['friendly-staff']);
    catalog.byCatalog.set('review_went_wrong', ['too-loud']);

    const kept = await service.write('group', BUSINESS, author, {
      rating: 5,
      feedback: [{ kind: 'liked', key: 'friendly-staff' }],
    });
    const removed = await service.write('group', BUSINESS, other, {
      rating: 1,
      feedback: [{ kind: 'went_wrong', key: 'too-loud' }],
    });
    await store.update(removed.review.id, { status: 'removed' });

    const summary = await service.summaryFor('group', BUSINESS, null);
    expect(summary.feedback).toEqual([{ kind: 'liked', key: 'friendly-staff', count: 1 }]);
    expect(kept.feedback).toEqual([{ kind: 'liked', key: 'friendly-staff' }]);
  });

  it('deduplicates a tag sent twice', async () => {
    const { service, registry, catalog } = build();
    registry.register(new FakeSubject('group'));
    catalog.byCatalog.set('review_liked', ['friendly-staff']);

    const view = await service.write('group', BUSINESS, author, {
      rating: 5,
      feedback: [
        { kind: 'liked', key: 'friendly-staff' },
        { kind: 'liked', key: 'friendly-staff' },
      ],
    });
    expect(view.feedback).toHaveLength(1);
  });
});

describe('deleting and reporting', () => {
  it('lets only its author delete a review, and really deletes it', async () => {
    // Withdrawing an opinion is not a moderation outcome, and keeping the text
    // would be keeping personal data somebody asked to be rid of.
    const { service, store } = build();
    const view = await service.write('business', BUSINESS, author, { rating: 4 });

    await expect(service.remove(view.review.id, stranger)).rejects.toMatchObject({
      reason: 'forbidden',
    });
    await service.remove(view.review.id, author);
    expect(store.reviews.size).toBe(0);
  });

  it('keeps the row when a moderator removes it, so an appeal has something to point at', async () => {
    const { service, store } = build();
    const view = await service.write('business', BUSINESS, author, { rating: 1 });

    const moderated = await service.moderate(
      view.review.id,
      STRANGER,
      { status: 'removed', note: 'abusive' },
      {} as never,
    );
    expect(moderated.status).toBe('removed');
    expect(moderated.moderatedBy).toBe(STRANGER);
    expect(moderated.moderationNote).toBe('abusive');
    expect(store.reviews.size).toBe(1);
  });

  it('records a report once per person per target', async () => {
    const { service, store } = build();
    const view = await service.write('business', BUSINESS, author, { rating: 1 });

    await service.report(view.review.id, other, { reason: 'spam' });
    await service.report(view.review.id, other, { reason: 'spam' });
    expect(store.reports).toHaveLength(1);
  });

  it('refuses a report naming a reply that is not on this review', async () => {
    const { service, store } = build();
    const one = await service.write('business', BUSINESS, author, { rating: 1 });
    const two = await service.write('business', BUSINESS, other, { rating: 1 });
    const reply = await store.createReply({
      reviewId: two.review.id,
      authorId: BUSINESS_OWNER,
      visibility: 'public',
      body: 'Sorry',
    });

    await expect(
      service.report(one.review.id, stranger, { replyId: reply.id, reason: 'spam' }),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });
});

describe('review.created', () => {
  it('names the reviewed entity, because a review id is not something a consumer can act on', async () => {
    const { service, events } = build();
    await service.write('business', BUSINESS, author, { rating: 4 });

    expect(events.published[0]).toMatchObject({
      entityType: 'business',
      entityId: BUSINESS,
      rating: 4,
    });
  });
});

describe('the new-review notification', () => {
  it('goes to the people the entity’s module names, with a link to their reviews', async () => {
    const { service, business, notifications } = build();
    Object.assign(business, {
      ownerTeam: async () => ({ businessId: BUSINESS, userIds: ['editor'] }),
    });
    await service.write('business', BUSINESS, author, { rating: 4 });

    expect(
      notifications.triggers.find((sent) => sent.templateKey === 'reviews_content.new_review'),
    ).toMatchObject({
      recipients: [{ userId: 'editor' }],
      // No name lookup is wired here, and an account id is not a name.
      variables: { businessId: BUSINESS, reviewerName: 'Somebody' },
    });
  });

  it('is fired with the entity’s name and does not fail the review when it cannot be', async () => {
    const { service, notifications } = build({ 'review.rating_scale_max': 5 });
    await service.write('business', BUSINESS, author, { rating: 4 });

    const trigger = notifications.triggers.find(
      (candidate) => candidate.templateKey === 'reviews_content.new_review',
    );
    expect(trigger?.variables['entityName']).toBe('Blue Bottle');
    expect(trigger?.variables['rating']).toBe('4/5');

    notifications.fail = true;
    await expect(service.write('business', BUSINESS, other, { rating: 5 })).resolves.toBeDefined();
  });

  it('falls back to a generic phrase when the entity cannot be named', async () => {
    // A naming failure must never decide who may write.
    const { service, business, notifications } = build();
    business.throwOn = 'displayName';

    await service.write('business', BUSINESS, author, { rating: 4 });
    const trigger = notifications.triggers.find(
      (candidate) => candidate.templateKey === 'reviews_content.new_review',
    );
    expect(trigger?.variables['entityName']).toBe('your listing');
  });
});

describe('ReviewRejectedError', () => {
  it('carries a reason the controller maps by, not a message it matches on', () => {
    const error = new ReviewRejectedError('conflict', 'Already reviewed.');
    expect(error.reason).toBe('conflict');
    expect(error.name).toBe('ReviewRejectedError');
  });
});
