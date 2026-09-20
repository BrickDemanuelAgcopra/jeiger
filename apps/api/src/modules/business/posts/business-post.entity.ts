/**
 * `business_posts` — feature map §25 row 2, Yelp's "Connect" (P82 · `PAGE-1`).
 *
 * > "Business posts (Connect): updates, promotions, seasonal, new products,
 * > photos, CTA, schedule, expiry, feed reach, email promotion"
 *
 * One table, four kinds, and three things worth reading twice.
 *
 * **Publication and review are two columns.** `status` is where the post is in
 * its life and `review_status` is what a moderator said about it — the
 * `ad_campaigns` split. One column carrying both would make "approved" and
 * "published" the same fact, and an approved post that expired and was
 * re-scheduled would have to forget its review in order to move.
 *
 * **A removed post is a tombstone.** `status = 'removed'` keeps the row so a
 * case, an audit trail and a stats row still point at something, and the body
 * is cleared — the P50 shape. The CHECK says so: a post has body text exactly
 * while it is not removed, which is what stops a takedown from being a status
 * change nobody enforced.
 *
 * **Photos are `media` ids, and their owner is the business.** Not a new
 * `MEDIA_OWNER_TYPES` entry, because a client uploads *before* it saves the
 * post and at upload time the post does not exist to own anything — the
 * `conversation` argument. The listing does exist, its gallery is already
 * public, and `BusinessMediaOwnerContributor` already answers both of the
 * registry's questions about it.
 *
 * No foreign key leaves the module: `business_id` references `businesses`
 * (same module) and `media_ids` is a plain `uuid[]`, for the reason
 * `service_projects.photo_media_ids` records.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  BusinessPostKind,
  BusinessPostReviewStatus,
  BusinessPostStatus,
  CustomCta,
} from '@jeiger/contracts';

@Entity({ name: 'business_posts' })
/** The public read: this listing's live posts, newest first. */
@Index('business_posts_business_status_idx', ['businessId', 'status', 'publishedAt'])
/** The scheduler's sweep: what is due to go live. */
@Index('business_posts_publish_due_idx', ['status', 'publishAt'])
/** The scheduler's sweep: what is due to come down. */
@Index('business_posts_expiry_due_idx', ['status', 'expiresAt'])
/** The moderation queue, oldest first. */
@Index('business_posts_review_idx', ['reviewStatus', 'createdAt'])
export class BusinessPostRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ type: 'text' })
  kind!: BusinessPostKind;

  @Column({ type: 'text', default: 'draft' })
  status!: BusinessPostStatus;

  @Column({ name: 'review_status', type: 'text', default: 'approved' })
  reviewStatus!: BusinessPostReviewStatus;

  /** Why a moderator refused it, shown to the author. Null unless rejected. */
  @Column({ name: 'review_note', type: 'text', nullable: true })
  reviewNote!: string | null;

  @Column({ name: 'reviewed_by', type: 'uuid', nullable: true })
  reviewedBy!: string | null;

  @Column({ name: 'reviewed_at', type: 'timestamptz', nullable: true })
  reviewedAt!: Date | null;

  @Column({ type: 'text' })
  title!: string;

  /** Cleared by the tombstone — see the CHECK in the migration. */
  @Column({ type: 'text', nullable: true })
  body!: string | null;

  @Column({ name: 'media_ids', type: 'uuid', array: true, default: () => `'{}'::uuid[]` })
  mediaIds!: string[];

  /**
   * The post's own call to action, in the page's shape.
   *
   * The same `{ action, label }` a listing's custom CTA uses, and gated by the
   * same `branding` key — a post is a page element, and two vocabularies for
   * "which button does this draw" would be two things to keep in step.
   */
  @Column({ name: 'cta_json', type: 'jsonb', nullable: true })
  cta!: CustomCta | null;

  /** What a `new_product` post is about. A plain id: `products` is this module's. */
  @Column({ name: 'product_id', type: 'uuid', nullable: true })
  productId!: string | null;

  /** When it should go live. Null means "the moment it was published". */
  @Column({ name: 'publish_at', type: 'timestamptz', nullable: true })
  publishAt!: Date | null;

  /** When it should come down. Null means it stays until somebody removes it. */
  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  /** When it actually went live — what the public read orders by. */
  @Column({ name: 'published_at', type: 'timestamptz', nullable: true })
  publishedAt!: Date | null;

  /**
   * Whether the author asked for this to reach the listing's followers.
   *
   * A property of the post rather than of the publish call, so a scheduled
   * post carries the decision made when it was written and the job that
   * publishes it needs no second instruction.
   */
  @Column({ name: 'promote_followers', type: 'boolean', default: false })
  promoteFollowers!: boolean;

  /** How many accounts the promotion actually addressed. Null until it ran. */
  @Column({ name: 'promoted_count', type: 'int', nullable: true })
  promotedCount!: number | null;

  @Column({ name: 'removal_reason', type: 'text', nullable: true })
  removalReason!: string | null;

  @Column({ name: 'removed_by', type: 'uuid', nullable: true })
  removedBy!: string | null;

  @Column({ name: 'removed_at', type: 'timestamptz', nullable: true })
  removedAt!: Date | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
