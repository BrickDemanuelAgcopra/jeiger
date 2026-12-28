/**
 * Collections and reviews (`COL-1`, `REV-1`).
 *
 * Together because that is how the card actions use them: a **Wishlist** is a
 * collection entry and a **Rate** is a review, and both are performed by
 * `POST /products/:id/actions` rather than by these routes — which is the point
 * worth knowing before adding a call here. `feed.ts`'s `recordProductAction`
 * does the effect *and* the counter in one request; these routes are for the
 * screens that manage the result: the collections tab, the reviews list, the
 * composer.
 *
 * `COL-1`'s two defaults — "Want to go" and the Wishlist — are created at
 * registration by `apps/api`, so `myCollections` is never empty for a real
 * account and no screen has to create one before it can render.
 */

import {
  CollectionCreateSchema,
  CollectionItemAddSchema,
  CollectionItemSchema,
  CollectionSchema,
  ReviewReplySchema,
  ReviewSchema,
  ReviewWriteSchema,
  VisibleAggregateSchema,
  type Collection,
  type CollectionCreate,
  type CollectionEntityType,
  type CollectionItem,
  type CollectionItemAdd,
  type CollectionKind,
  type Review,
  type ReviewEntityType,
  type ReviewSort,
  type ReviewWrite,
  type VisibleAggregate,
} from '@jeiger/contracts';
import { z } from 'zod';

import { api, apiVoid, query } from './client';
import { countedListOf, listOf } from './shapes';

/* ------------------------------------------------------------- collections */

/** Every collection this account owns or collaborates on. */
export async function myCollections(): Promise<readonly Collection[]> {
  const { items } = await api({ path: '/collections' }, listOf(CollectionSchema.loose()));
  return items;
}

/** One collection — the caller's own, or a public one. */
export async function collection(collectionId: string): Promise<Collection> {
  return api({ path: `/collections/${collectionId}` }, CollectionSchema.loose());
}

/**
 * A collection by its share link (`COL-1`, "shareable"; P94d). The slug is the
 * opaque half of `https://jeiger.com/c/:shareSlug`, which the universal link
 * opens here; `relation` says whether the reader owns it.
 */
export async function sharedCollection(shareSlug: string): Promise<Collection> {
  return api(
    { path: `/collections/shared/${encodeURIComponent(shareSlug)}` },
    CollectionSchema.loose(),
  );
}

/**
 * What a collection reached by its share link holds (P94d). By slug, because
 * an `unlisted` collection is not readable by id — `collectionItems` would be
 * refused for everybody the link was sent to.
 */
export async function sharedCollectionItems(shareSlug: string): Promise<readonly CollectionItem[]> {
  const { items } = await api(
    { path: `/collections/shared/${encodeURIComponent(shareSlug)}/items` },
    listOf(CollectionItemSchema.loose()),
  );
  return items;
}

export async function collectionItems(collectionId: string): Promise<readonly CollectionItem[]> {
  const { items } = await api(
    { path: `/collections/${collectionId}/items` },
    listOf(CollectionItemSchema.loose()),
  );
  return items;
}

export async function createCollection(input: CollectionCreate): Promise<Collection> {
  const body = CollectionCreateSchema.parse(input);
  return api({ method: 'POST', path: '/collections', body }, CollectionSchema.loose());
}

export async function addToCollection(
  collectionId: string,
  input: CollectionItemAdd,
): Promise<CollectionItem> {
  const body = CollectionItemAddSchema.parse(input);
  return api(
    { method: 'POST', path: `/collections/${collectionId}/items`, body },
    CollectionItemSchema.loose(),
  );
}

export async function removeFromCollection(collectionId: string, itemId: string): Promise<void> {
  await apiVoid({ method: 'DELETE', path: `/collections/${collectionId}/items/${itemId}` });
}

/**
 * Which of the caller's own collections already hold this entity.
 *
 * What the Save control renders from — and the reason a card can show
 * "Wishlisted" rather than offering to add a second copy of the same product.
 */
export async function collectionsHolding(
  entityType: CollectionEntityType,
  entityId: string,
): Promise<readonly { collectionId: string; kind: CollectionKind }[]> {
  const { items } = await api(
    { path: `/collections/saved${query({ entityType, entityId })}` },
    listOf(z.object({ collectionId: z.string(), kind: z.string() }).loose()),
  );
  // The kind is a closed vocabulary on both sides; the cast is to the contract
  // type rather than to a widened one, so a new kind added upstream is a
  // compile error here rather than a silent `string`.
  return items as readonly { collectionId: string; kind: CollectionKind }[];
}

/* ----------------------------------------------------------------- reviews */

export interface ReviewListRequest {
  readonly entityType: ReviewEntityType;
  readonly entityId: string;
  readonly sort?: ReviewSort;
  readonly minRating?: number;
  readonly hasText?: boolean;
  readonly hasMedia?: boolean;
  readonly limit?: number;
  readonly offset?: number;
}

/** Loose inside too: a field added to a reply must not empty an installed app's list. */
const ReadReviewSchema = ReviewSchema.extend({
  replies: z.array(ReviewReplySchema.loose()),
}).loose();

/** The aggregate sits beside the feedback tally, which no screen here reads. */
const ReviewSummarySchema = z.object({ aggregate: VisibleAggregateSchema.loose() }).loose();

/** `GET /reviews/:entityType/:entityId` — `REV-1`. */
export async function reviews(
  request: ReviewListRequest,
): Promise<{ items: readonly Review[]; total: number }> {
  const { entityType, entityId, ...filters } = request;
  return api(
    { path: `/reviews/${entityType}/${entityId}${query({ ...filters })}` },
    countedListOf(ReadReviewSchema),
  );
}

/**
 * The aggregate — `REV-1`'s "aggregate hidden below threshold".
 *
 * `VisibleAggregate` is the shape that can say "not enough reviews yet" rather
 * than a rating built from two opinions. The threshold is a `config` row, so
 * this screen shows whatever an administrator decided and has no number of its
 * own.
 */
export async function reviewSummary(
  entityType: ReviewEntityType,
  entityId: string,
): Promise<VisibleAggregate> {
  const { aggregate } = await api(
    { path: `/reviews/${entityType}/${entityId}/summary` },
    ReviewSummarySchema,
  );
  return aggregate;
}

/**
 * The caller's own review of this entity, if they have written one.
 *
 * What decides whether the composer says "Write a review" or "Edit your
 * review" — one review per person per entity, so offering a second would be a
 * form that always fails.
 */
export async function myReview(
  entityType: ReviewEntityType,
  entityId: string,
): Promise<Review | null> {
  try {
    return await api({ path: `/reviews/${entityType}/${entityId}/mine` }, ReadReviewSchema);
  } catch {
    // A 404 is the normal answer for somebody who has not reviewed it.
    return null;
  }
}

export async function writeReview(
  entityType: ReviewEntityType,
  entityId: string,
  input: ReviewWrite,
): Promise<Review> {
  const body = ReviewWriteSchema.parse(input);
  return api(
    { method: 'POST', path: `/reviews/${entityType}/${entityId}`, body },
    ReviewSchema.loose(),
  );
}

export async function deleteReview(reviewId: string): Promise<void> {
  await apiVoid({ method: 'DELETE', path: `/reviews/${reviewId}` });
}

/** Vote a review helpful, or take the vote back. */
export async function voteHelpful(reviewId: string, helpful: boolean): Promise<number> {
  const { helpfulCount } = await api(
    { method: 'POST', path: `/reviews/${reviewId}/helpful`, body: { helpful } },
    z.object({ helpfulCount: z.number().int().nonnegative() }).loose(),
  );
  return helpfulCount;
}
