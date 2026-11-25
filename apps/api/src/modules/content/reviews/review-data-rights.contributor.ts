/* oxlint-disable no-await-in-loop -- the aggregates of every entity this person
   reviewed are rebuilt one at a time inside one transaction, in order. Fanning
   them out would issue N concurrent UPDATEs against rows the same transaction
   already holds locks on, which is a deadlock rather than a speed-up. */
/**
 * What reviews erase and export for one person (`AUTH-6`, `REV-1`).
 *
 * Four kinds of row carry an account id:
 *
 *  1. **Their reviews**, with the replies, votes, tags and reports on them by
 *     cascade. A review is one person's account of what happened to them and is
 *     not a directory entry that outlives its author — the argument that makes
 *     a business listing *unclaim* rather than delete does not apply.
 *  2. **Replies they wrote** on other people's reviews. `author_id` is a
 *     personal identifier and is not nullable, so the row cannot be kept
 *     anonymously.
 *  3. **Their helpful votes**, with the counter on each surviving review
 *     decremented first. A vote row deleted without its counter would leave a
 *     helpful count nothing can recompute from.
 *  4. **The reports they filed.** A report carries `reporter_id`; leaving it
 *     would leave a record of who complained about what.
 *
 * **The aggregates of everything they reviewed are rebuilt afterwards**, in the
 * same transaction. Erasing a five-star review has to move the business's
 * average in the same breath, or the rating on a public card would keep
 * counting a person who asked to be forgotten. The rebuild is a recomputation
 * from the surviving rows, so a redelivered erasure that found nothing left to
 * delete still leaves every aggregate correct.
 *
 * Idempotent throughout: a redelivered erasure finds nothing and succeeds,
 * which is what `ErasureService`'s retry needs.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { ReviewAggregateService } from './review-aggregate.service.js';
import { ReviewStore } from './review.store.js';

@Injectable()
export class ReviewDataRightsContributor implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: ReviewStore,
    private readonly aggregates: ReviewAggregateService,
    private readonly registry: DataRightsRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'reviews',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const removed = await this.dataSource.transaction(async (manager) => {
      const outcome = await this.store.eraseFor(userId, manager);

      // In the same transaction as the deletion. An aggregate rebuilt
      // afterwards would leave a window in which a public card still counted
      // the erased review.
      for (const entity of outcome.touched) {
        await this.aggregates.recompute(entity.entityType, entity.entityId, manager);
      }
      return outcome.removed;
    });

    return { removed };
  }

  /**
   * Everything this module holds about the person, as JSON.
   *
   * Their reviews and the replies they wrote, and nothing about anybody else:
   * a review they voted helpful appears as an id, not as somebody else's words.
   */
  private async exportFor(userId: string): Promise<unknown> {
    const reviews = await this.store.listByAuthor(userId);
    // TASK-243h: the sport's criteria each review rated.
    const rated = new Map<string, { key: string; rating: number }[]>();
    if (reviews.length > 0) {
      const rows = await this.dataSource.query<
        { review_id: string; criterion: string; rating: number }[]
      >(
        `SELECT review_id, criterion, rating FROM review_criteria_ratings
          WHERE review_id = ANY($1::uuid[]) ORDER BY criterion`,
        [reviews.map((review) => review.id)],
      );
      for (const row of rows) {
        const list = rated.get(row.review_id) ?? [];
        list.push({ key: row.criterion, rating: Number(row.rating) });
        rated.set(row.review_id, list);
      }
    }

    return {
      reviews: reviews.map((review) => ({
        id: review.id,
        entityType: review.entityType,
        entityId: review.entityId,
        rating: review.rating,
        text: review.text,
        mediaIds: review.mediaIds,
        status: review.status,
        recommended: review.recommended,
        /*
         * P85c. `AUTH-6` is "everything the platform holds about you", and a
         * machine's judgement that your review does not count is squarely
         * that — the whole reason a not-recommended review is a *record* and
         * not just a boolean. The moderator's id is not exported: it is
         * somebody else's personal data on somebody else's subject-access
         * request, which is the rule `moderated_by` already follows here.
         */
        recommendation: {
          kind: review.recommendationKind,
          score: review.recommendationScore === null ? null : Number(review.recommendationScore),
          decidedByAdministrator: review.recommendationDecidedBy !== null,
          decidedAt: review.recommendationDecidedAt?.toISOString() ?? null,
        },
        helpfulCount: review.helpfulCount,
        criteria: rated.get(review.id) ?? [],
        createdAt: review.createdAt.toISOString(),
        editedAt: review.editedAt?.toISOString() ?? null,
      })),
    };
  }
}
