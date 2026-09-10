/**
 * The one read another module gets of `REV-1`'s numbers.
 *
 * `BIZ-6` puts a rating and a review count on every result card, and `SRCH-1`'s
 * `minRating` filter and rating sort need both **in the OpenSearch document** —
 * so `modules/business`'s search contributors have to be able to ask. This is
 * that question and nothing else: no review text, no author, no way to write.
 * A module that wants to *create* a review does it over HTTP.
 *
 * The same shape as `MEDIA_LOOKUP`, and for the same reason: exporting
 * `ReviewService` would export the whole surface, and the next module would
 * reach for a method that has business rules attached to it.
 *
 * **Both methods apply `review.min_reviews_for_display` already.** The
 * threshold is `REV-1`'s rule and lives with the reviews; a caller that had to
 * remember to apply it is a caller that eventually does not, and the failure is
 * a five-star average on a business with one review — in public, on a card,
 * with nothing in the code saying it was meant to be hidden.
 */

import type { ReviewEntityType, VisibleAggregate } from '@jeiger/contracts';

export interface ReviewAggregateLookup {
  /** One entity's displayable rating. Never throws; an unknown entity is the empty aggregate. */
  aggregateFor(entityType: ReviewEntityType, entityId: string): Promise<VisibleAggregate>;

  /**
   * Many at once, keyed by entity id.
   *
   * An id with no reviews is **absent from the map** rather than present with
   * an empty value, so a caller writing `map.get(id) ?? EMPTY_AGGREGATE` is
   * saying what it means. The reindex asks for a page of ids at a time; a call
   * per document would be a query per document.
   */
  aggregatesFor(
    entityType: ReviewEntityType,
    entityIds: readonly string[],
  ): Promise<Map<string, VisibleAggregate>>;
}

/** Injection token. `ContentModule` binds it to `ReviewAggregateService`. */
export const REVIEW_AGGREGATE_LOOKUP = Symbol('REVIEW_AGGREGATE_LOOKUP');
