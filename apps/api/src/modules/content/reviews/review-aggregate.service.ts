/**
 * The rating a card shows — `REV-1`'s aggregate, after the display threshold.
 *
 * Two jobs, and they are deliberately in one class:
 *
 *  1. **Recompute** an entity's `review_aggregates` row, inside whatever
 *     transaction the review write is using. Every path that changes a
 *     published review calls this, including a moderator's removal and an
 *     erasure — the row is rebuilt from the reviews, never incremented, so
 *     there is no sequence of events that can leave it wrong. See
 *     `ReviewStore.recomputeAggregate`.
 *  2. **Read** it, with `review.min_reviews_for_display` already applied. That
 *     is `REVIEW_AGGREGATE_LOOKUP`, the only thing another module may ask.
 *
 * Keeping both here is what makes the threshold impossible to skip: there is no
 * method that answers a raw average, so no caller can accidentally render one.
 * The admin console gets the raw row through its own controller, where the
 * point is to see what the threshold is hiding.
 */

import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  EMPTY_AGGREGATE,
  visibleAggregate,
  type ReviewEntityType,
  type VisibleAggregate,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import type { ReviewAggregateLookup } from './review-aggregate.port.js';
import { ReviewStore } from './review.store.js';
import type { ReviewAggregateRow } from './entities/review-aggregate.entity.js';

@Injectable()
export class ReviewAggregateService implements ReviewAggregateLookup {
  constructor(
    private readonly store: ReviewStore,
    private readonly config: ConfigStore,
  ) {}

  /**
   * Rebuild one entity's aggregate.
   *
   * The scale comes from config here rather than inside the store, so the store
   * stays a place where SQL lives and not a place where product rules do.
   */
  async recompute(
    entityType: ReviewEntityType,
    entityId: string,
    manager: EntityManager,
  ): Promise<void> {
    const scaleMax = await this.config.get('review.rating_scale_max');
    await this.store.recomputeAggregate(entityType, entityId, scaleMax, manager);
  }

  async aggregateFor(entityType: ReviewEntityType, entityId: string): Promise<VisibleAggregate> {
    const [row, threshold] = await Promise.all([
      this.store.aggregate(entityType, entityId),
      this.config.get('review.min_reviews_for_display'),
    ]);
    return visibleAggregate(row, threshold);
  }

  async aggregatesFor(
    entityType: ReviewEntityType,
    entityIds: readonly string[],
  ): Promise<Map<string, VisibleAggregate>> {
    if (entityIds.length === 0) return new Map();

    const [rows, threshold] = await Promise.all([
      this.store.aggregates(entityType, entityIds),
      this.config.get('review.min_reviews_for_display'),
    ]);

    const result = new Map<string, VisibleAggregate>();
    for (const row of rows) result.set(row.entityId, visibleAggregate(row, threshold));
    return result;
  }

  /**
   * The raw row plus what would be displayed — the admin console's read.
   *
   * The one place a caller sees both, because the point of that console is to
   * see what the threshold is withholding and the histogram behind it.
   */
  async detailFor(
    entityType: ReviewEntityType,
    entityId: string,
  ): Promise<{ readonly raw: ReviewAggregateRow | null; readonly visible: VisibleAggregate }> {
    const [row, threshold] = await Promise.all([
      this.store.aggregate(entityType, entityId),
      this.config.get('review.min_reviews_for_display'),
    ]);
    return { raw: row, visible: row === null ? EMPTY_AGGREGATE : visibleAggregate(row, threshold) };
  }
}
