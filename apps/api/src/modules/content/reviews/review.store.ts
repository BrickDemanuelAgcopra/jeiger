/* oxlint-disable no-await-in-loop -- the erasure sweep decrements one review's
   helpful count at a time inside one transaction. Fanning it out would issue N
   concurrent UPDATEs against rows the same transaction already holds locks on,
   which is a deadlock rather than a speed-up. */
/**
 * Every query against the six `review*` tables.
 *
 * One class, so they have one reader — which is what makes "no module reads
 * another module's tables" checkable by looking at the imports of one file, and
 * what keeps the four sort orders from being restated in three places with
 * three subtly different `ORDER BY`s.
 *
 * ## The aggregate is recomputed, never incremented
 *
 * {@link ReviewStore.recomputeAggregate} rebuilds the whole row from the
 * `published` reviews of one entity in a single statement, and every write path
 * calls it inside its own transaction. An increment would be cheaper and would
 * be wrong the first time a transaction retried, a review moved from `pending`
 * to `published`, or a moderator removed one — and wrong in a way nothing
 * detects, because there would be nothing left to compare against. The cost is
 * one aggregate over an indexed range per review write, which is not the hot
 * path; the reads are.
 *
 * ## The sorts
 *
 * `default` is helpful votes then recency, which is the only ordering the
 * design documents' words support ("Ranking algorithm" is a Super Admin
 * decision feature map §16 states no rule for, and P83 owns ranking). The other
 * three are literal. Every one of them ends on `id` so a cursor is stable: two
 * reviews with the same rating and the same second would otherwise page
 * inconsistently.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager, type ObjectLiteral, type Repository } from 'typeorm';
import {
  emptyHistogram,
  type ReviewEntityType,
  type ReviewFeedbackKind,
  type ReviewSort,
  type ReviewStatus,
} from '@jeiger/contracts';

import { ReviewAggregateRow } from './entities/review-aggregate.entity.js';
import { ReviewReportRow } from './entities/review-report.entity.js';
import {
  ReviewFeedbackRow,
  ReviewReplyRow,
  ReviewVoteRow,
} from './entities/review-thread.entity.js';
import { ReviewRow } from './entities/review.entity.js';

/** The review has been deleted, or never existed. */
export class ReviewNotFoundError extends Error {
  constructor(readonly reviewId: string) {
    super(`No review ${reviewId}`);
    this.name = 'ReviewNotFoundError';
  }
}

export interface NewReview {
  readonly entityType: ReviewEntityType;
  readonly entityId: string;
  readonly userId: string;
  readonly rating: number;
  readonly text: string | null;
  readonly mediaIds: readonly string[];
  readonly status: ReviewStatus;
}

export interface ReviewPatch {
  readonly rating?: number;
  readonly text?: string | null;
  readonly mediaIds?: readonly string[];
  readonly status?: ReviewStatus;
  readonly recommended?: boolean;
  readonly moderationNote?: string | null;
  readonly moderatedBy?: string | null;
  readonly moderatedAt?: Date | null;
  readonly editedAt?: Date | null;
}

export interface ReviewListFilter {
  readonly entityType: ReviewEntityType;
  readonly entityId: string;
  readonly sort: ReviewSort;
  readonly minRating?: number | undefined;
  readonly maxRating?: number | undefined;
  readonly hasText?: boolean | undefined;
  readonly hasMedia?: boolean | undefined;
  readonly recommended?: boolean | undefined;
  readonly feedbackKey?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

/** One row of feature map §16's review analytics. */
export interface FeedbackTally {
  readonly kind: ReviewFeedbackKind;
  readonly key: string;
  readonly count: number;
}

@Injectable()
export class ReviewStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /* ---------------------------------------------------------------- reviews */

  async findById(reviewId: string, manager?: EntityManager): Promise<ReviewRow | null> {
    return this.repository(ReviewRow, manager).findOne({ where: { id: reviewId } });
  }

  async require(reviewId: string, manager?: EntityManager): Promise<ReviewRow> {
    const row = await this.findById(reviewId, manager);
    if (row === null) throw new ReviewNotFoundError(reviewId);
    return row;
  }

  /** The one review this person has written about this entity, if any. */
  async findByAuthor(
    entityType: ReviewEntityType,
    entityId: string,
    userId: string,
    manager?: EntityManager,
  ): Promise<ReviewRow | null> {
    return this.repository(ReviewRow, manager).findOne({
      where: { entityType, entityId, userId },
    });
  }

  /** "Reviews I have written" — the profile tab, and the export. */
  async listByAuthor(userId: string, manager?: EntityManager): Promise<ReviewRow[]> {
    return this.repository(ReviewRow, manager).find({
      where: { userId },
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * One entity's published reviews, filtered and sorted.
   *
   * Offset paging rather than a cursor, and deliberately: `REVIEW_SORTS` offers
   * `highest` and `lowest`, whose key is a `smallint` with five distinct
   * values — a keyset cursor over that needs the tiebreaker in the cursor and
   * still cannot skip cheaply, while a review list is a page or two deep in
   * practice. `PageQuerySchema`'s cursor is for the masonry, where the ordering
   * is a score and the list is unbounded.
   */
  async list(filter: ReviewListFilter): Promise<ReviewRow[]> {
    return this.listQuery(filter).skip(filter.offset).take(filter.limit).getMany();
  }

  async count(filter: ReviewListFilter): Promise<number> {
    return this.listQuery(filter).getCount();
  }

  async create(input: NewReview, manager: EntityManager): Promise<ReviewRow> {
    const repository = manager.getRepository(ReviewRow);
    return repository.save(
      repository.create({
        entityType: input.entityType,
        entityId: input.entityId,
        userId: input.userId,
        rating: input.rating,
        text: input.text,
        mediaIds: [...input.mediaIds],
        status: input.status,
      }),
    );
  }

  async update(reviewId: string, patch: ReviewPatch, manager: EntityManager): Promise<ReviewRow> {
    // `mediaIds` is spread into a mutable array before the update: TypeORM's
    // `QueryDeepPartialEntity` cannot accept a `readonly string[]` for a
    // `string[]` column, and widening the patch type instead would let a caller
    // hand this class an array it then mutated.
    const { mediaIds, ...rest } = patch;
    await manager.getRepository(ReviewRow).update(
      { id: reviewId },
      {
        ...rest,
        ...(mediaIds === undefined ? {} : { mediaIds: [...mediaIds] }),
        updatedAt: new Date(),
      },
    );
    return this.require(reviewId, manager);
  }

  /** The author's own delete. Replies, votes, tags and reports cascade. */
  async delete(reviewId: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(ReviewRow).delete({ id: reviewId });
  }

  /** The §40 moderation queue: one status, oldest first. */
  async listByStatus(
    status: ReviewStatus,
    limit: number,
    offset: number,
    /**
     * P55: §40's *Groups ▸ Group Reviews* is this queue narrowed to one kind of
     * subject, not a second console. Absent means every kind, which is what the
     * Content ▸ Reviews screen asks for.
     */
    entityType?: ReviewEntityType,
  ): Promise<ReviewRow[]> {
    return this.repository(ReviewRow).find({
      where: { status, ...(entityType === undefined ? {} : { entityType }) },
      order: { createdAt: 'ASC' },
      skip: offset,
      take: limit,
    });
  }

  /* ---------------------------------------------------------------- replies */

  async listReplies(reviewIds: readonly string[]): Promise<ReviewReplyRow[]> {
    if (reviewIds.length === 0) return [];
    return this.repository(ReviewReplyRow).find({
      where: { reviewId: In([...reviewIds]) },
      order: { createdAt: 'ASC' },
    });
  }

  async replyById(replyId: string, manager?: EntityManager): Promise<ReviewReplyRow | null> {
    return this.repository(ReviewReplyRow, manager).findOne({ where: { id: replyId } });
  }

  /** How many replies one author has already left on one review. */
  async countRepliesBy(
    reviewId: string,
    authorId: string,
    manager?: EntityManager,
  ): Promise<number> {
    return this.repository(ReviewReplyRow, manager).countBy({ reviewId, authorId });
  }

  async createReply(
    input: {
      readonly reviewId: string;
      readonly authorId: string;
      readonly visibility: ReviewReplyRow['visibility'];
      readonly body: string;
    },
    manager: EntityManager,
  ): Promise<ReviewReplyRow> {
    const repository = manager.getRepository(ReviewReplyRow);
    return repository.save(repository.create(input));
  }

  async updateReply(
    replyId: string,
    body: string,
    manager: EntityManager,
  ): Promise<ReviewReplyRow> {
    const now = new Date();
    await manager
      .getRepository(ReviewReplyRow)
      .update({ id: replyId }, { body, editedAt: now, updatedAt: now });
    const row = await this.replyById(replyId, manager);
    /* c8 ignore next -- the row was read and updated in this transaction. */
    if (row === null) throw new ReviewNotFoundError(replyId);
    return row;
  }

  async deleteReply(replyId: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(ReviewReplyRow).delete({ id: replyId });
  }

  /* ------------------------------------------------------------------ votes */

  async hasVoted(reviewId: string, userId: string): Promise<boolean> {
    return this.repository(ReviewVoteRow).existsBy({ reviewId, userId });
  }

  /** Which of a page of reviews this viewer has already voted on. One query. */
  async votedAmong(reviewIds: readonly string[], userId: string): Promise<Set<string>> {
    if (reviewIds.length === 0) return new Set();
    const rows = await this.repository(ReviewVoteRow).find({
      where: { reviewId: In([...reviewIds]), userId },
      select: { reviewId: true },
    });
    return new Set(rows.map((row) => row.reviewId));
  }

  /**
   * Add a helpful vote and move the counter, or do neither.
   *
   * `ON CONFLICT DO NOTHING` and the counter moved only when a row was actually
   * inserted, so a double-tap does not inflate the count. Answers the new
   * count, which is what the endpoint returns.
   */
  async addVote(reviewId: string, userId: string, manager: EntityManager): Promise<number> {
    const inserted: unknown = await manager.query(
      `INSERT INTO review_votes (review_id, user_id)
       VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING user_id`,
      [reviewId, userId],
    );
    if (Array.isArray(inserted) && inserted.length > 0) {
      await manager.query(`UPDATE reviews SET helpful_count = helpful_count + 1 WHERE id = $1`, [
        reviewId,
      ]);
    }
    return this.helpfulCount(reviewId, manager);
  }

  async removeVote(reviewId: string, userId: string, manager: EntityManager): Promise<number> {
    const result = await manager.getRepository(ReviewVoteRow).delete({ reviewId, userId });
    if ((result.affected ?? 0) > 0) {
      await manager.query(`UPDATE reviews SET helpful_count = helpful_count - 1 WHERE id = $1`, [
        reviewId,
      ]);
    }
    return this.helpfulCount(reviewId, manager);
  }

  private async helpfulCount(reviewId: string, manager: EntityManager): Promise<number> {
    const row = await this.findById(reviewId, manager);
    return row?.helpfulCount ?? 0;
  }

  /* --------------------------------------------------------------- feedback */

  async listFeedback(reviewIds: readonly string[]): Promise<ReviewFeedbackRow[]> {
    if (reviewIds.length === 0) return [];
    return this.repository(ReviewFeedbackRow).find({ where: { reviewId: In([...reviewIds]) } });
  }

  /** Replace a review's tags wholesale — an edit sends the whole set. */
  async setFeedback(
    reviewId: string,
    tags: readonly { readonly kind: ReviewFeedbackKind; readonly key: string }[],
    manager: EntityManager,
  ): Promise<void> {
    await manager.getRepository(ReviewFeedbackRow).delete({ reviewId });
    if (tags.length === 0) return;

    await manager.query(
      `INSERT INTO review_feedback (review_id, kind, key)
       SELECT $1, kind, key FROM unnest($2::text[], $3::text[]) AS t(kind, key)
       ON CONFLICT DO NOTHING`,
      [reviewId, tags.map((tag) => tag.kind), tags.map((tag) => tag.key)],
    );
  }

  /**
   * Feature map §16's review analytics — "what people liked / went wrong",
   * counted.
   *
   * Only `published` reviews, so a removed one stops contributing to the
   * summary the same moment it stops contributing to the average.
   */
  async feedbackTally(entityType: ReviewEntityType, entityId: string): Promise<FeedbackTally[]> {
    const rows = await this.repository(ReviewFeedbackRow)
      .createQueryBuilder('f')
      .innerJoin(ReviewRow, 'r', 'r.id = f.review_id')
      .select(['f.kind AS kind', 'f.key AS key', 'count(*)::int AS count'])
      .where('r.entity_type = :entityType AND r.entity_id = :entityId', { entityType, entityId })
      .andWhere(`r.status = 'published'`)
      .groupBy('f.kind')
      .addGroupBy('f.key')
      .orderBy('count', 'DESC')
      .addOrderBy('f.key', 'ASC')
      .getRawMany<FeedbackTally>();
    return rows;
  }

  /* ---------------------------------------------------------------- reports */

  async upsertReport(
    input: {
      readonly reviewId: string;
      readonly replyId: string | null;
      readonly reporterId: string;
      readonly reason: string;
      readonly detail: string | null;
    },
    manager?: EntityManager,
  ): Promise<void> {
    const executor = manager ?? this.dataSource.manager;
    await executor.query(
      `INSERT INTO review_reports (review_id, reply_id, reporter_id, reason, detail)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (review_id, reply_id, reporter_id)
       DO UPDATE SET reason = $4, detail = $5, updated_at = now()`,
      [input.reviewId, input.replyId, input.reporterId, input.reason, input.detail],
    );
  }

  /** How many distinct people have reported this — P25's first triage signal. */
  async reportCount(reviewId: string, manager?: EntityManager): Promise<number> {
    return this.repository(ReviewReportRow, manager).countBy({ reviewId });
  }

  /* ------------------------------------------------------------- aggregates */

  async aggregate(
    entityType: ReviewEntityType,
    entityId: string,
    manager?: EntityManager,
  ): Promise<ReviewAggregateRow | null> {
    return this.repository(ReviewAggregateRow, manager).findOne({
      where: { entityType, entityId },
    });
  }

  /** Many entities at once — the search indexer's read, and a result page's. */
  async aggregates(
    entityType: ReviewEntityType,
    entityIds: readonly string[],
  ): Promise<ReviewAggregateRow[]> {
    if (entityIds.length === 0) return [];
    return this.repository(ReviewAggregateRow).find({
      where: { entityType, entityId: In([...entityIds]) },
    });
  }

  /**
   * Rebuild one entity's aggregate from its published reviews.
   *
   * One statement: the counts, the sum, the histogram and the recommended
   * tally all come from the same scan, so they cannot disagree with each other.
   * `generate_series` produces a bucket per point on the configured scale even
   * where no review has that rating — a histogram with holes in it would make
   * every consumer index defensively.
   *
   * `scaleMax` is `review.rating_scale_max`, read by the caller: this class has
   * no `ConfigStore`, deliberately, so it stays a place where SQL lives and not
   * a place where product rules do.
   */
  async recomputeAggregate(
    entityType: ReviewEntityType,
    entityId: string,
    scaleMax: number,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO review_aggregates
         (entity_type, entity_id, review_count, rating_sum, histogram, recommended_count, updated_at)
       SELECT $1, $2,
              COALESCE(s.review_count, 0),
              COALESCE(s.rating_sum, 0),
              COALESCE(h.histogram, $4::integer[]),
              COALESCE(s.recommended_count, 0),
              now()
         FROM (SELECT count(*)::int AS review_count,
                      COALESCE(sum(rating), 0)::int AS rating_sum,
                      count(*) FILTER (WHERE recommended)::int AS recommended_count
                 FROM reviews
                WHERE entity_type = $1 AND entity_id = $2 AND status = 'published') AS s
         LEFT JOIN LATERAL (
           SELECT array_agg(bucket.count ORDER BY bucket.rating)::integer[] AS histogram
             FROM (SELECT g.rating,
                          count(r.id)::int AS count
                     FROM generate_series(1, $3::int) AS g(rating)
                     LEFT JOIN reviews r
                       ON r.entity_type = $1 AND r.entity_id = $2
                      AND r.status = 'published' AND r.rating = g.rating
                    GROUP BY g.rating) AS bucket
         ) AS h ON true
       ON CONFLICT (entity_type, entity_id)
       DO UPDATE SET review_count = EXCLUDED.review_count,
                     rating_sum = EXCLUDED.rating_sum,
                     histogram = EXCLUDED.histogram,
                     recommended_count = EXCLUDED.recommended_count,
                     updated_at = now()`,
      [entityType, entityId, scaleMax, emptyHistogram(scaleMax)],
    );
  }

  /* -------------------------------------------------------------- erasure */

  /**
   * Delete everything one account holds, and say which entities need their
   * aggregate rebuilt.
   *
   * The rebuild is the caller's, because it needs `review.rating_scale_max` and
   * this class deliberately has no `ConfigStore`. Returning the entities rather
   * than doing it here is what keeps that true.
   */
  async eraseFor(
    userId: string,
    manager: EntityManager,
  ): Promise<{
    readonly removed: Record<string, number>;
    readonly touched: readonly {
      readonly entityType: ReviewEntityType;
      readonly entityId: string;
    }[];
  }> {
    const own = await this.listByAuthor(userId, manager);
    const replies = await manager
      .getRepository(ReviewReplyRow)
      .find({ where: { authorId: userId } });
    const votes = await manager.getRepository(ReviewVoteRow).find({ where: { userId } });
    const reports = await manager
      .getRepository(ReviewReportRow)
      .find({ where: { reporterId: userId } });

    // Votes first, so the counters on the reviews that survive are corrected
    // before anything else moves. A vote row deleted without its counter would
    // leave a helpful count nothing can recompute from.
    for (const vote of votes) {
      await manager.query(
        `UPDATE reviews SET helpful_count = helpful_count - 1 WHERE id = $1 AND helpful_count > 0`,
        [vote.reviewId],
      );
    }
    if (votes.length > 0) await manager.getRepository(ReviewVoteRow).delete({ userId });
    if (replies.length > 0)
      await manager.getRepository(ReviewReplyRow).delete({ authorId: userId });
    if (reports.length > 0) {
      await manager.getRepository(ReviewReportRow).delete({ reporterId: userId });
    }
    if (own.length > 0) {
      await manager.getRepository(ReviewRow).delete({ id: In(own.map((row) => row.id)) });
    }

    const touched = new Map<string, { entityType: ReviewEntityType; entityId: string }>();
    for (const review of own) {
      touched.set(`${review.entityType}:${review.entityId}`, {
        entityType: review.entityType,
        entityId: review.entityId,
      });
    }

    return {
      removed: {
        reviews: own.length,
        review_replies: replies.length,
        review_votes: votes.length,
        review_reports: reports.length,
      },
      touched: [...touched.values()],
    };
  }

  /* ------------------------------------------------------------- internals */

  /**
   * The shared `WHERE` and `ORDER BY` for the list and its count.
   *
   * One builder for both, so a filter added to one is never missing from the
   * other — the failure that makes a paginated list say "47 results" and show
   * three.
   */
  private listQuery(filter: ReviewListFilter) {
    const query = this.repository(ReviewRow)
      .createQueryBuilder('r')
      .where('r.entity_type = :entityType AND r.entity_id = :entityId', {
        entityType: filter.entityType,
        entityId: filter.entityId,
      })
      .andWhere(`r.status = 'published'`);

    if (filter.minRating !== undefined) {
      query.andWhere('r.rating >= :minRating', { minRating: filter.minRating });
    }
    if (filter.maxRating !== undefined) {
      query.andWhere('r.rating <= :maxRating', { maxRating: filter.maxRating });
    }
    if (filter.hasText !== undefined) {
      query.andWhere(filter.hasText ? 'r.text IS NOT NULL' : 'r.text IS NULL');
    }
    if (filter.hasMedia !== undefined) {
      query.andWhere(
        filter.hasMedia ? 'cardinality(r.media_ids) > 0' : 'cardinality(r.media_ids) = 0',
      );
    }
    if (filter.recommended !== undefined) {
      query.andWhere('r.recommended = :recommended', { recommended: filter.recommended });
    }
    if (filter.feedbackKey !== undefined) {
      // `EXISTS` rather than a join: a review may carry several tags, and a
      // join would return it once per matching tag.
      query.andWhere(
        `EXISTS (SELECT 1 FROM review_feedback f WHERE f.review_id = r.id AND f.key = :feedbackKey)`,
        { feedbackKey: filter.feedbackKey },
      );
    }

    applySort(query, filter.sort);
    return query;
  }

  private repository<TEntity extends ObjectLiteral>(
    entity: new () => TEntity,
    manager?: EntityManager,
  ): Repository<TEntity> {
    return (manager ?? this.dataSource.manager).getRepository(entity);
  }
}

/**
 * Feature map §16's four sorts.
 *
 * Every one ends on `id`, so a page boundary is stable: two reviews with the
 * same rating written in the same second would otherwise page inconsistently
 * and a reader would see one twice and another never.
 */
function applySort(
  query: ReturnType<Repository<ReviewRow>['createQueryBuilder']>,
  sort: ReviewSort,
): void {
  switch (sort) {
    case 'recency':
      query.orderBy('r.created_at', 'DESC');
      break;
    case 'highest':
      query.orderBy('r.rating', 'DESC').addOrderBy('r.created_at', 'DESC');
      break;
    case 'lowest':
      query.orderBy('r.rating', 'ASC').addOrderBy('r.created_at', 'DESC');
      break;
    default:
      // Helpful votes, then recency. The only ordering the documents support;
      // P83 owns anything cleverer.
      query.orderBy('r.helpful_count', 'DESC').addOrderBy('r.created_at', 'DESC');
  }
  query.addOrderBy('r.id', 'ASC');
}
