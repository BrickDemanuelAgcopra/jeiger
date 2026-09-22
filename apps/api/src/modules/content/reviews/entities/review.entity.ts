/**
 * `reviews` — `REV-1`, PDD §5.1 ("reviews" under PostgreSQL).
 *
 * The P22 prompt writes the row as
 * `reviews(entity_type business|product|event|group, entity_id, user_id,
 * rating 1–5, text, media[], status, recommended bool default true,
 * helpful_count)`. Every column of that is here; five additions are deliberate.
 *
 * 1. **`editedAt`.** Feature map §16 gives the author edit and delete, and a
 *    reader is entitled to know that the four-star review they are reading used
 *    to say something else. Null until the first edit.
 *
 * 2. **The three moderation columns.** `moderationNote`, `moderatedBy` and
 *    `moderatedAt` are what makes a `removed` review appealable (`TS-1`): a
 *    status with no decision behind it is one nobody can argue with. A `CHECK`
 *    keeps the last two together.
 *
 * 3. **`rating` is a `smallint`.** The scale's ceiling is
 *    `review.rating_scale_max`, an operator's choice bounded by
 *    `RATING_CEILING`; nothing near an `int4` is ever needed and the aggregate
 *    sums thousands of these.
 *
 * 4. **`text` is nullable.** `HOME-3`'s masonry card sends a bare star, and
 *    `review.min_length` applies only when there are words to measure. See
 *    `packages/contracts/src/reviews.ts`.
 *
 * 5. **The four `recommendation_*` columns** (P85c). `recommended` says what
 *    was decided; these say **who** and **why**. `recommendationDecidedBy` is
 *    the administrator's override, and the detector writes
 *    `WHERE recommendation_decided_by IS NULL` — the `EARNED_BADGES` rule, for
 *    reviews.
 *
 * `mediaIds` holds media ids in display order. The *ownership* of those rows is
 * `(owner_type, owner_id) = ('review', reviews.id)` in `media` — this column is
 * the selection and the ordering, and `ReviewService` proves every id in it
 * belongs to this review before writing, exactly as `ProductService` does.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { PolicyFindingKind, ReviewEntityType, ReviewStatus } from '@jeiger/contracts';

@Entity({ name: 'reviews' })
/** One review per person per entity — the cardinality decision, as an index. */
@Index('reviews_author_key', ['entityType', 'entityId', 'userId'], { unique: true })
/** The entity's review list, and what the aggregate is recomputed from. */
@Index('reviews_entity_idx', ['entityType', 'entityId', 'status', 'createdAt'])
/** "Reviews I have written", and the erasure sweep. */
@Index('reviews_user_idx', ['userId', 'createdAt'])
/** The §40 moderation queue: one status, oldest first. */
@Index('reviews_status_created_idx', ['status', 'createdAt'])
export class ReviewRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'entity_type', type: 'text' })
  entityType!: ReviewEntityType;

  @Column({ name: 'entity_id', type: 'uuid' })
  entityId!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'smallint' })
  rating!: number;

  /** Null for a rating with no words. */
  @Column({ type: 'text', nullable: true })
  text!: string | null;

  @Column({ name: 'media_ids', type: 'uuid', array: true, default: () => `'{}'::uuid[]` })
  mediaIds!: string[];

  @Column({ type: 'text', default: 'published' })
  status!: ReviewStatus;

  /**
   * `REV-2`'s recommended/not-recommended split, default **true**.
   *
   * P85c's `ReviewRecommendationService` is what may set it false, from the
   * same fake-review finding P85b's detector files a case on. A review nothing
   * has assessed — which is every review while
   * `review.recommendation_thresholds` is empty — is recommended, which is the
   * honest state.
   */
  @Column({ type: 'boolean', default: true })
  recommended!: boolean;

  /** The policy-finding kind that decided it, when a detector did (P85c). */
  @Column({ name: 'recommendation_kind', type: 'text', nullable: true })
  recommendationKind!: PolicyFindingKind | null;

  /**
   * That finding's confidence. `numeric` reaches TypeORM as a string, so the
   * store parses it — the `detection.score` arrangement.
   */
  @Column({ name: 'recommendation_score', type: 'numeric', precision: 4, scale: 3, nullable: true })
  recommendationScore!: string | null;

  /**
   * The administrator who decided by hand. Non-null is what makes this row
   * untouchable by the detector and the nightly pass — both write
   * `WHERE recommendation_decided_by IS NULL`.
   */
  @Column({ name: 'recommendation_decided_by', type: 'uuid', nullable: true })
  recommendationDecidedBy!: string | null;

  @Column({ name: 'recommendation_decided_at', type: 'timestamptz', nullable: true })
  recommendationDecidedAt!: Date | null;

  /** Maintained from `review_votes` in the same transaction, so it is recomputable. */
  @Column({ name: 'helpful_count', type: 'int', default: 0 })
  helpfulCount!: number;

  @Column({ name: 'moderation_note', type: 'text', nullable: true })
  moderationNote!: string | null;

  @Column({ name: 'moderated_by', type: 'uuid', nullable: true })
  moderatedBy!: string | null;

  @Column({ name: 'moderated_at', type: 'timestamptz', nullable: true })
  moderatedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  /** Null until the author changes what they wrote. */
  @Column({ name: 'edited_at', type: 'timestamptz', nullable: true })
  editedAt!: Date | null;
}
