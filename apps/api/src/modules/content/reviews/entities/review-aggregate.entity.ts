/**
 * `review_aggregates` — the numbers a card renders (`REV-1`, `BIZ-6`).
 *
 * **A sum and a count, never a stored average.** Adding a review to a stored
 * mean needs the count anyway, and recomputing from the sum is exact where
 * repeatedly re-averaging a rounded number is not. `visibleAggregate()` in
 * `@jeiger/contracts` turns the pair into what is displayed, applying
 * `review.min_reviews_for_display`.
 *
 * **Materialised rather than computed per read**, because the read is the
 * search index and every result card on every page: `SRCH-1`'s `minRating`
 * filter and rating sort need a number *in the document*, and a card that had
 * to aggregate on render would aggregate twenty times per page. The row is
 * recomputed in the same transaction as the review write that moves it, so it
 * is never stale — the alternative, a debounced job like `product_stats`, is
 * right for a counter nobody reads for correctness and wrong for a rating a
 * business will complain about within the hour.
 *
 * **`histogram` is an `integer[]`**, not five columns: its length is
 * `review.rating_scale_max`, which an operator may raise to ten. Index 0 is a
 * rating of 1.
 */

import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { ReviewEntityType } from '@jeiger/contracts';

@Entity({ name: 'review_aggregates' })
export class ReviewAggregateRow {
  @PrimaryColumn({ name: 'entity_type', type: 'text' })
  entityType!: ReviewEntityType;

  @PrimaryColumn({ name: 'entity_id', type: 'uuid' })
  entityId!: string;

  @Column({ name: 'review_count', type: 'int', default: 0 })
  reviewCount!: number;

  @Column({ name: 'rating_sum', type: 'int', default: 0 })
  ratingSum!: number;

  @Column({ type: 'int', array: true, default: () => `'{}'::integer[]` })
  histogram!: number[];

  /** `REV-2`'s split, counted so a card can say "92% recommend". */
  @Column({ name: 'recommended_count', type: 'int', default: 0 })
  recommendedCount!: number;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
