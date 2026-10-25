/**
 * `ContentSubjectRegistry`, the review media owner, and the two card actions.
 *
 * The registry is the seam P22 adds, and its whole value is what it does when
 * something is *missing or broken*: an entity type nobody has claimed refuses
 * everything, and a contributor that throws is a denial rather than a pass.
 * Those two properties are why P42 forgetting to register `group` is a 404 on a
 * review instead of a review attached to an id nothing can answer for — and
 * they are only visible in a test that deliberately breaks a contributor.
 *
 * `canActAsOwner` failing closed has a second consequence worth pinning
 * explicitly: it *allows* a review when `review.self_review_allowed` is false,
 * because the caller reads a `false` as "not the owner". That is the lesser of
 * two harms and it is stated in the registry's header; a test is what keeps it
 * a decision rather than a surprise.
 *
 * `ReviewMediaOwnerContributor` claims the `review` owner type that has denied
 * every upload since P17. Its `canManage` is deliberately narrower than every
 * other contributor in the codebase — the reviewer alone, not the business's
 * team and not a Super Admin — and that is the assertion that matters.
 */

import { describe, expect, it } from 'vitest';

import { QuickActionsService } from '../../../src/modules/content/quick-actions.service.js';
import { CollectionService } from '../../../src/modules/content/collections/collection.service.js';
import { ReviewAggregateService } from '../../../src/modules/content/reviews/review-aggregate.service.js';
import { ReviewMediaOwnerContributor } from '../../../src/modules/content/reviews/review-media-owner.contributor.js';
import { ReviewService } from '../../../src/modules/content/reviews/review.service.js';
import { MediaOwnerRegistry } from '../../../src/modules/content/media/owners/media-owner.registry.js';
import { ContentSubjectRegistry } from '../../../src/modules/content/subjects/content-subject.registry.js';
import { fakeConfig } from '../business/support/fakes.js';
import {
  BUSINESS,
  BUSINESS_OWNER,
  COLLABORATOR,
  FakeCatalog,
  FakeCollectionEvents,
  FakeCollectionStore,
  FakeMediaLookup,
  FakeNotifications,
  FakeReviewEvents,
  FakeReviewStore,
  FakeSubject,
  OWNER,
  PRODUCT,
  STRANGER,
  fakeDataSource,
  principal,
  reviewRow,
} from './support/content-fakes.js';

const author = principal(OWNER);
const other = principal(COLLABORATOR);
const businessOwner = principal(BUSINESS_OWNER);

describe('ContentSubjectRegistry', () => {
  it('refuses every question about a type nobody has claimed', async () => {
    const registry = new ContentSubjectRegistry();

    expect(registry.isClaimed('group')).toBe(false);
    expect(await registry.isVisible('group', BUSINESS, author)).toBe(false);
    expect(await registry.canActAsOwner('group', BUSINESS, author)).toBe(false);
    expect(await registry.displayName('group', BUSINESS)).toBeNull();
  });

  it('refuses two modules claiming one entity', async () => {
    // Two modules each believing they own `business` would silently give one of
    // them the last word.
    const registry = new ContentSubjectRegistry();
    registry.register(new FakeSubject('business'));
    expect(() => registry.register(new FakeSubject('business'))).toThrow(/already claimed/u);
  });

  it('fails closed when a contributor throws', async () => {
    const registry = new ContentSubjectRegistry();
    const business = new FakeSubject('business');
    business.owners.add(BUSINESS_OWNER);
    registry.register(business);

    business.throwOn = 'isVisible';
    expect(await registry.isVisible('business', BUSINESS, author)).toBe(false);

    business.throwOn = 'canActAsOwner';
    expect(await registry.canActAsOwner('business', BUSINESS, businessOwner)).toBe(false);
  });

  it('never throws when it cannot name an entity', async () => {
    // A notification that cannot say what was reviewed is still worth sending;
    // failing the review because the label lookup was unwell would be the tail
    // wagging the dog.
    const registry = new ContentSubjectRegistry();
    const business = new FakeSubject('business');
    business.throwOn = 'displayName';
    registry.register(business);

    expect(await registry.displayName('business', BUSINESS)).toBeNull();
  });

  it('asks mayReview where a contributor has one, allows where it has none, and fails closed (P50)', async () => {
    const registry = new ContentSubjectRegistry();
    registry.register(new FakeSubject('business'));
    const event = new FakeSubject('event');
    let answer: { allowed: boolean; reason: string | null } | 'throw' = {
      allowed: false,
      reason: 'disabled',
    };
    Object.assign(event, {
      mayReview: async () => {
        if (answer === 'throw') throw new Error('the event module is unwell');
        return answer;
      },
    });
    registry.register(event);

    expect(await registry.mayReview('business', BUSINESS, author)).toEqual({
      allowed: true,
      reason: null,
    });
    expect(await registry.mayReview('event', BUSINESS, author)).toEqual({
      allowed: false,
      reason: 'disabled',
    });
    answer = 'throw';
    expect(await registry.mayReview('event', BUSINESS, author)).toEqual({
      allowed: false,
      reason: 'unavailable',
    });
    expect(await registry.mayReview('group', BUSINESS, author)).toEqual({
      allowed: false,
      reason: 'not_found',
    });
  });

  it('refuses a review the owning module will not take, on a first review and an edit alike (P50)', async () => {
    const store = new FakeReviewStore();
    const config = fakeConfig();
    const registry = new ContentSubjectRegistry();
    const event = new FakeSubject('event');
    let allowed = true;
    Object.assign(event, {
      mayReview: async () => ({ allowed, reason: allowed ? null : 'disabled' }),
    });
    registry.register(event);
    const service = new ReviewService(
      fakeDataSource(),
      store as never,
      new ReviewAggregateService(store as never, config),
      config,
      registry,
      new FakeCatalog() as never,
      new FakeNotifications() as never,
      new FakeReviewEvents() as never,
      new FakeMediaLookup() as never,
      // P85b: no policy scan in this suite — the detectors are their own file.
      undefined,
    );

    await expect(service.write('event', BUSINESS, author, { rating: 4 })).resolves.toBeDefined();
    allowed = false;
    await expect(service.write('event', BUSINESS, author, { rating: 5 })).rejects.toMatchObject({
      reason: 'forbidden',
    });
    await expect(service.write('event', BUSINESS, other, { rating: 5 })).rejects.toMatchObject({
      reason: 'forbidden',
    });
  });

  it('lists what is claimed, sorted', () => {
    const registry = new ContentSubjectRegistry();
    registry.register(new FakeSubject('product'));
    registry.register(new FakeSubject('business'));
    expect(registry.claimed()).toEqual(['business', 'product']);
  });

  it('lets a business owner review its listing while the owning module is unwell', async () => {
    // The stated consequence of failing closed on `canActAsOwner`: a `false`
    // reads as "not the owner", which lets a self-review through during an
    // outage. The alternative is refusing every review of every business while
    // one module is unwell, which is the greater harm — see the registry's
    // header. This test exists so the trade stays a decision.
    const store = new FakeReviewStore();
    const config = fakeConfig();
    const registry = new ContentSubjectRegistry();
    const business = new FakeSubject('business');
    business.owners.add(BUSINESS_OWNER);
    registry.register(business);

    const service = new ReviewService(
      fakeDataSource(),
      store as never,
      new ReviewAggregateService(store as never, config),
      config,
      registry,
      new FakeCatalog() as never,
      new FakeNotifications() as never,
      new FakeReviewEvents() as never,
      new FakeMediaLookup() as never,
      // P85b: no policy scan in this suite — the detectors are their own file.
      undefined,
    );

    await expect(
      service.write('business', BUSINESS, businessOwner, { rating: 5 }),
    ).rejects.toMatchObject({ reason: 'forbidden' });

    business.throwOn = 'canActAsOwner';
    await expect(
      service.write('business', BUSINESS, businessOwner, { rating: 5 }),
    ).resolves.toBeDefined();
  });
});

/** A review media owner wired into a registry that already knows `business`. */
function buildMediaOwner() {
  const media = new MediaOwnerRegistry();
  const reviews = new FakeReviewStore();
  const subjects = new ContentSubjectRegistry();
  const business = new FakeSubject('business');
  business.owners.add(BUSINESS_OWNER);
  subjects.register(business);

  const contributor = new ReviewMediaOwnerContributor(media, reviews as never, subjects);
  contributor.onModuleInit();
  return { media, reviews, subjects, business, contributor };
}

/** The quick-actions port over real collection and review services. */
function buildQuickActions(configOverrides: Record<string, unknown> = {}) {
  const config = fakeConfig(configOverrides);
  const subjects = new ContentSubjectRegistry();
  const product = new FakeSubject('product');
  subjects.register(product);

  const collectionStore = new FakeCollectionStore();
  const collections = new CollectionService(
    fakeDataSource(),
    collectionStore as never,
    config,
    subjects,
    new FakeNotifications() as never,
    new FakeCollectionEvents() as never,
  );

  const reviewStore = new FakeReviewStore();
  const reviews = new ReviewService(
    fakeDataSource(),
    reviewStore as never,
    new ReviewAggregateService(reviewStore as never, config),
    config,
    subjects,
    new FakeCatalog() as never,
    new FakeNotifications() as never,
    new FakeReviewEvents() as never,
    new FakeMediaLookup() as never,
    // P85b: no policy scan in this suite — the detectors are their own file.
    undefined,
  );

  const actions = new QuickActionsService(
    collections,
    collectionStore as never,
    reviews,
    reviewStore as never,
  );
  return { actions, collectionStore, reviewStore, product, collections };
}

describe('ReviewMediaOwnerContributor', () => {
  it('claims the `review` owner type that has denied every upload since P17', () => {
    const { media } = buildMediaOwner();
    expect(media.claimed()).toEqual(['review']);
  });

  it('lets only the reviewer manage a review’s photos', async () => {
    // Narrower than every other contributor on purpose: a business able to add
    // or remove photos from a customer's review is the most direct possible way
    // to make the review system worthless.
    const { media, reviews } = buildMediaOwner();
    const review = reviews.put(reviewRow({ userId: OWNER }));

    expect(await media.canManage('review', review.id, author)).toBe(true);
    expect(await media.canManage('review', review.id, businessOwner)).toBe(false);
    expect(await media.canManage('review', review.id, other)).toBe(false);
  });

  it('refuses an upload against a review that does not exist', async () => {
    const { media } = buildMediaOwner();
    expect(await media.canManage('review', BUSINESS, author)).toBe(false);
  });

  it('shows a pending review’s photos to its author alone', async () => {
    // An author whose photos vanished from their own review would think the
    // upload failed.
    const { media, reviews } = buildMediaOwner();
    const review = reviews.put(reviewRow({ userId: OWNER, status: 'pending' }));

    expect(await media.isVisible('review', review.id, author)).toBe(true);
    expect(await media.isVisible('review', review.id, other)).toBe(false);
    expect(await media.isVisible('review', review.id, null)).toBe(false);
  });

  it('hides a published review’s photos when the thing reviewed is not visible', async () => {
    // Otherwise a review's gallery would be a way to see inside a private group.
    const { media, reviews, business } = buildMediaOwner();
    const review = reviews.put(reviewRow({ userId: OWNER, status: 'published' }));

    expect(await media.isVisible('review', review.id, other)).toBe(true);
    business.visible = false;
    expect(await media.isVisible('review', review.id, other)).toBe(false);
    // The author still sees their own.
    expect(await media.isVisible('review', review.id, author)).toBe(true);
  });
});

describe('CONTENT_QUICK_ACTIONS', () => {
  it('saves to the Wishlist, creating the defaults if the first tap is the first thing', async () => {
    // A card action is reachable from the feed without ever opening the
    // collections tab, and the `user.registered` event may not be consumed yet.
    const { actions, collectionStore } = buildQuickActions();

    await actions.save(author, 'product', PRODUCT);

    const wishlist = await collectionStore.findDefault(OWNER, 'wishlist');
    expect(wishlist).not.toBeNull();
    const items = await collectionStore.listItems(wishlist?.id ?? '');
    expect(items.map((item) => item.entityId)).toEqual([PRODUCT]);
    // Not the "Want to go" one: that is what a *place* card means, and `COL-2`
    // gifts from the Wishlist.
    const wantToGo = await collectionStore.findDefault(OWNER, 'want_to_go');
    expect(await collectionStore.listItems(wantToGo?.id ?? '')).toHaveLength(0);
  });

  it('is idempotent, so a repeated tap is not a second card', async () => {
    const { actions, collectionStore } = buildQuickActions();
    await actions.save(author, 'product', PRODUCT);
    await actions.save(author, 'product', PRODUCT);

    const wishlist = await collectionStore.findDefault(OWNER, 'wishlist');
    expect(await collectionStore.countItems(wishlist?.id ?? '')).toBe(1);
  });

  it('answers whether the save added it, so only a change is logged (TASK-181)', async () => {
    const { actions } = buildQuickActions();
    expect(await actions.save(author, 'product', PRODUCT)).toBe(true);
    expect(await actions.save(author, 'product', PRODUCT)).toBe(false);
  });

  it('takes a save back, idempotently, and reports the Wishlist state after', async () => {
    const { actions, collectionStore } = buildQuickActions();
    await actions.save(author, 'product', PRODUCT);
    expect(await actions.wishedAmong(author, 'product', [PRODUCT, 'other'])).toEqual(
      new Set([PRODUCT]),
    );

    expect(await actions.unsave(author, 'product', PRODUCT)).toBe(true);
    expect(await actions.unsave(author, 'product', PRODUCT)).toBe(false);

    const wishlist = await collectionStore.findDefault(OWNER, 'wishlist');
    expect(await collectionStore.countItems(wishlist?.id ?? '')).toBe(0);
    expect(await actions.wishedAmong(author, 'product', [PRODUCT])).toEqual(new Set());
  });

  it('does not create a Wishlist to take something out of', async () => {
    const { actions, collectionStore } = buildQuickActions();
    expect(await actions.unsave(author, 'product', PRODUCT)).toBe(false);
    expect(await collectionStore.findDefault(OWNER, 'wishlist')).toBeNull();
    expect(await actions.wishedAmong(author, 'product', [PRODUCT])).toEqual(new Set());
  });

  it('counts people with it in a Wishlist, not saves', async () => {
    const { actions } = buildQuickActions();
    await actions.save(author, 'product', PRODUCT);
    await actions.save(author, 'product', PRODUCT);
    expect(await actions.wishlistCount('product', PRODUCT)).toBe(1);
    await actions.unsave(author, 'product', PRODUCT);
    expect(await actions.wishlistCount('product', PRODUCT)).toBe(0);
  });

  it('reads the caller’s own ratings for a page of entities', async () => {
    const { actions } = buildQuickActions();
    await actions.rate(author, 'product', PRODUCT, 4);
    expect(await actions.ratingsAmong(author, 'product', [PRODUCT, 'other'])).toEqual(
      new Map([[PRODUCT, 4]]),
    );
    expect(await actions.ratingsAmong(principal(STRANGER), 'product', [PRODUCT])).toEqual(
      new Map(),
    );
  });

  it('lets a refusal out, so the client can say what happened', async () => {
    const { actions, product } = buildQuickActions();
    product.visible = false;
    await expect(actions.save(author, 'product', PRODUCT)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('upserts one review, so a second star moves the average rather than adding a row', async () => {
    const { actions, reviewStore } = buildQuickActions({ 'review.min_reviews_for_display': 1 });

    await actions.rate(author, 'product', PRODUCT, 4);
    await actions.rate(author, 'product', PRODUCT, 5);

    expect(reviewStore.reviews.size).toBe(1);
    expect([...reviewStore.reviews.values()][0]?.rating).toBe(5);
    expect(reviewStore.aggregateRows.get(`product:${PRODUCT}`)).toMatchObject({
      reviewCount: 1,
      ratingSum: 5,
    });
  });

  it('keeps the words somebody already wrote', async () => {
    // The whole reason `rate` is not a one-liner: a star tapped from the feed
    // must not silently delete a paragraph written last month.
    const {
      actions,
      reviewStore,
      reviewStore: store,
    } = buildQuickActions({ 'review.min_length': 0 });
    store.put(
      reviewRow({
        entityType: 'product',
        entityId: PRODUCT,
        userId: OWNER,
        rating: 2,
        text: 'It arrived late but the quality was good.',
      }),
    );

    await actions.rate(author, 'product', PRODUCT, 5);

    const review = [...reviewStore.reviews.values()][0];
    expect(review?.rating).toBe(5);
    expect(review?.text).toBe('It arrived late but the quality was good.');
  });

  it('refuses a rating outside the configured scale', async () => {
    const { actions } = buildQuickActions({ 'review.rating_scale_max': 5 });
    await expect(actions.rate(author, 'product', PRODUCT, 9)).rejects.toMatchObject({
      reason: 'invalid',
    });
  });

  it('refuses somebody rating what they manage', async () => {
    const { actions, product } = buildQuickActions();
    product.owners.add(STRANGER);
    await expect(actions.rate(principal(STRANGER), 'product', PRODUCT, 5)).rejects.toMatchObject({
      reason: 'forbidden',
    });
  });
});
