/* oxlint-disable no-await-in-loop -- the erasure sweep decrements one review's
   helpful count at a time inside one transaction. Fanning it out would issue N
   concurrent UPDATEs against rows the same transaction already holds locks on,
   which is a deadlock rather than a speed-up. */
/**
 * Every query against the seven `review*` tables (P85c added
 * `review_of_the_day`).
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
  EMPTY_REVIEWER_STATS,
  emptyHistogram,
  type PolicyFindingKind,
  type ReviewEntityType,
  type ReviewFeedbackKind,
  type ReviewOfTheDayCandidate,
  type ReviewSort,
  type ReviewStatus,
  type ReviewerStats,
} from '@jeiger/contracts';

import { ReviewAggregateRow } from './entities/review-aggregate.entity.js';
import { ReviewOfTheDayRow } from './entities/review-of-the-day.entity.js';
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
  /** TASK-241g: only reviews with a `review_verified_bookings` row. */
  readonly verifiedOnly?: boolean | undefined;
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

  /**
   * P101g · whether this person published a review of **any** of these
   * listings since `since` — an enterprise audience's `reviewers` rule, asked
   * about one viewer at a serve. A removed or pending review is not evidence.
   */
  async publishedBusinessReviewSince(
    userId: string,
    businessIds: readonly string[],
    since: Date,
  ): Promise<boolean> {
    if (businessIds.length === 0) return false;
    const rows: unknown[] = await this.dataSource.query(
      `SELECT 1 FROM reviews
        WHERE user_id = $1 AND entity_type = 'business' AND entity_id = ANY($2::uuid[])
          AND status = 'published' AND created_at >= $3
        LIMIT 1`,
      [userId, [...businessIds], since],
    );
    return rows.length > 0;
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

  /**
   * This author's rating of each of these entities that they have rated — the
   * viewer-state page's stars (TASK-181), one query for a feed page. Every
   * status counts, as {@link findByAuthor} does: it is their own review.
   */
  async ratingsByAuthor(
    entityType: ReviewEntityType,
    entityIds: readonly string[],
    userId: string,
  ): Promise<Map<string, number>> {
    if (entityIds.length === 0) return new Map();
    const rows = await this.repository(ReviewRow).find({
      select: { entityId: true, rating: true },
      where: { entityType, userId, entityId: In([...entityIds]) },
    });
    return new Map(rows.map((row) => [row.entityId, row.rating]));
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

  /* ------------------------------------------- P85c · recommendation record */

  /**
   * Write the recommendation a detector decided — **only where no
   * administrator has**.
   *
   * The `WHERE recommendation_decided_by IS NULL` is the whole rule and it is
   * a condition on the `UPDATE` rather than a read followed by a write, so two
   * concurrent scans and a moderator's decision cannot interleave into an
   * overwrite. `EARNED_BADGES` refuses the same way, and P70's verification
   * upsert is the shape.
   *
   * Answers whether the row moved, so a caller knows to rebuild the aggregate.
   */
  async setDetectedRecommendation(
    reviewId: string,
    verdict: {
      readonly recommended: boolean;
      readonly kind: PolicyFindingKind | null;
      readonly score: number | null;
    },
    manager: EntityManager,
  ): Promise<boolean> {
    const before = await this.findById(reviewId, manager);
    if (before === null) return false;

    // A CTE, because `UPDATE … RETURNING` through `manager.query` answers
    // `[rows, affected]` (P50's rule, and P58 found it again).
    //
    // The read above decides only whether the *aggregate* needs rebuilding; it
    // is the `WHERE` below that decides whether the row may be written at all,
    // so a moderator deciding between the two loses nothing.
    const rows = (await manager.query(
      `WITH moved AS (
         UPDATE reviews
            SET recommended = $2,
                recommendation_kind = $3,
                recommendation_score = $4,
                updated_at = now()
          WHERE id = $1 AND recommendation_decided_by IS NULL
          RETURNING id
       )
       SELECT id FROM moved`,
      [reviewId, verdict.recommended, verdict.kind, verdict.score],
    )) as readonly { id: string }[];

    return rows.length > 0 && before.recommended !== verdict.recommended;
  }

  /** A moderator's decision. Sets `recommendation_decided_by`, which the engine then never touches. */
  async setModeratedRecommendation(
    reviewId: string,
    recommended: boolean,
    actorId: string,
    manager: EntityManager,
  ): Promise<ReviewRow> {
    await manager.getRepository(ReviewRow).update(
      { id: reviewId },
      {
        recommended,
        recommendationDecidedBy: actorId,
        recommendationDecidedAt: new Date(),
        updatedAt: new Date(),
      },
    );
    return this.require(reviewId, manager);
  }

  /* -------------------------------------------------- P85c · recognition */

  /**
   * Everyone who has written a published review since `since`, plus everyone
   * already holding one of the engine's badges.
   *
   * The second half is what makes a lapse noticeable: an account that stopped
   * writing would otherwise never be looked at again and would keep its tier
   * for ever. `OrganizerReputationService.recomputeAll` unions its population
   * the same way, for the same reason.
   *
   * **It is unbounded, and that is the known cost of the design.** Every
   * account that published a review inside `review.elite_criteria.windowDays`
   * is scored, one query each — organizers are few and reviewers are not, so
   * this is the one place the P50 shape does not carry across unchanged. It
   * cannot be narrowed to "whose figures moved": a review ageing *out* of the
   * window moves a figure without anybody touching a row. Bounding it means
   * either a shorter window or a watermark column, and both are decisions
   * nobody has taken (PRD §12 q620).
   */
  async reviewerIdsSince(since: Date, badgeKeys: readonly string[]): Promise<readonly string[]> {
    const rows = (await this.dataSource.query(
      `SELECT DISTINCT user_id AS id
         FROM reviews
        WHERE status = 'published' AND created_at >= $1
        UNION
       SELECT DISTINCT user_id AS id
         FROM user_badges
        WHERE status = 'active' AND badge_key = ANY($2::text[])`,
      [since, [...badgeKeys]],
    )) as readonly { id: string }[];
    return rows.map((row) => row.id);
  }

  /**
   * One reviewer's figures — the windowed activity and the lifetime
   * first-to-review count, in one statement so they cannot disagree about
   * which rows exist.
   *
   * "First to review" is `NOT EXISTS (an earlier published review of the same
   * entity)` rather than a stored flag: a flag would have to be maintained when
   * the earliest review is deleted, and the correct answer would then depend on
   * whether that maintenance ran.
   */
  async reviewerStats(userId: string, since: Date): Promise<ReviewerStats> {
    const rows = (await this.dataSource.query(
      `SELECT
         count(*) FILTER (WHERE r.created_at >= $2)::int                            AS reviews,
         count(*) FILTER (WHERE r.created_at >= $2
                            AND cardinality(r.media_ids) > 0)::int                  AS with_photos,
         COALESCE(sum(r.helpful_count) FILTER (WHERE r.created_at >= $2), 0)::int   AS helpful_votes,
         count(*) FILTER (WHERE r.created_at >= $2
                            AND NOT r.recommended)::int                             AS not_recommended,
         count(*) FILTER (WHERE NOT EXISTS (
                            SELECT 1 FROM reviews e
                             WHERE e.entity_type = r.entity_type
                               AND e.entity_id = r.entity_id
                               AND e.status = 'published'
                               AND (e.created_at, e.id) < (r.created_at, r.id)))::int
                                                                                    AS first_to_review
         FROM reviews r
        WHERE r.user_id = $1 AND r.status = 'published'`,
      [userId, since],
    )) as readonly {
      reviews: number;
      with_photos: number;
      helpful_votes: number;
      not_recommended: number;
      first_to_review: number;
    }[];

    const row = rows[0];
    /* c8 ignore next -- an aggregate over zero rows still returns one row. */
    if (row === undefined) return EMPTY_REVIEWER_STATS;
    return {
      recent: {
        reviews: row.reviews,
        withPhotos: row.with_photos,
        helpfulVotes: row.helpful_votes,
        notRecommended: row.not_recommended,
      },
      firstToReviewEver: row.first_to_review,
    };
  }

  /* ----------------------------------------------- P85c · review of the day */

  /**
   * The eligible pool for one day, newest first and bounded.
   *
   * The `WHERE` is `reviewOfTheDayEligible` written in SQL — the pool is a
   * filter and filtering is what an index is for — and the pure function is
   * applied **again** to whatever comes back, so it always has the last word
   * (P81a's "offered and accepted are one function", arranged so they cannot
   * drift). `published` and `recommended` are here and not in the function:
   * they are not tunable and nothing else is ever selected.
   *
   * A review already picked on some earlier day is excluded; the UNIQUE index
   * on `review_of_the_day.review_id` is the backstop.
   */
  async reviewOfTheDayCandidates(
    rules: {
      readonly since: Date;
      readonly minLength: number;
      readonly minRating: number;
      readonly minHelpfulVotes: number;
      readonly requireMedia: boolean;
    },
    limit: number,
  ): Promise<readonly ReviewOfTheDayCandidate[]> {
    const rows = (await this.dataSource.query(
      `SELECT r.id, r.rating, length(r.text) AS text_length, r.helpful_count,
              cardinality(r.media_ids) > 0 AS has_media, r.created_at
         FROM reviews r
        WHERE r.status = 'published'
          AND r.recommended
          AND r.text IS NOT NULL
          AND r.created_at >= $1
          AND length(r.text) >= $2
          AND r.rating >= $3
          AND r.helpful_count >= $4
          AND ($5::boolean IS NOT TRUE OR cardinality(r.media_ids) > 0)
          AND NOT EXISTS (SELECT 1 FROM review_of_the_day d WHERE d.review_id = r.id)
        ORDER BY r.created_at DESC
        LIMIT $6`,
      [
        rules.since,
        rules.minLength,
        rules.minRating,
        rules.minHelpfulVotes,
        rules.requireMedia,
        limit,
      ],
    )) as readonly {
      id: string;
      rating: number;
      text_length: number;
      helpful_count: number;
      has_media: boolean;
      created_at: Date;
    }[];

    return rows.map((row) => ({
      reviewId: row.id,
      rating: row.rating,
      textLength: row.text_length,
      helpfulVotes: row.helpful_count,
      hasMedia: row.has_media,
      createdAt: row.created_at,
    }));
  }

  /**
   * Record the day's pick, or leave the one that is already there.
   *
   * `ON CONFLICT DO NOTHING` on the day **and** on the review, so a second run
   * of the job — a redelivery, a manual rebuild, two workers — is a no-op
   * rather than a different review at teatime. Answers the row that stands.
   */
  async saveReviewOfTheDay(
    day: string,
    reviewId: string,
    score: number | null,
  ): Promise<ReviewOfTheDayRow | null> {
    await this.dataSource.query(
      `INSERT INTO review_of_the_day (picked_for, review_id, score, picked_at)
       VALUES ($1::date, $2, $3, now())
       ON CONFLICT DO NOTHING`,
      [day, reviewId, score],
    );
    return this.reviewOfTheDay(day);
  }

  async reviewOfTheDay(day: string): Promise<ReviewOfTheDayRow | null> {
    return this.repository(ReviewOfTheDayRow).findOne({ where: { pickedFor: day } });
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
    if (filter.verifiedOnly === true) {
      query.andWhere('EXISTS (SELECT 1 FROM review_verified_bookings v WHERE v.review_id = r.id)');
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
