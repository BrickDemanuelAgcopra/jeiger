/**
 * `review_reports` — feature map §16's "Report review / response".
 *
 * One table with an optional `replyId`, because the document names both targets
 * in one row and both go to the same queue. `replyId` null means the review
 * itself.
 *
 * The split `media_reports` makes: **P25 owns the case**, and this is
 * deliberately not that. The bus is at-least-once and P25 does not exist yet,
 * so an event alone would mean every report made before that prompt lands is a
 * message nobody consumed and no record anybody kept.
 *
 * The uniqueness is `UNIQUE NULLS NOT DISTINCT (review_id, reply_id,
 * reporter_id)`. PostgreSQL's default treats every null as distinct, which
 * would let one person report the same review — where `reply_id` is null — an
 * unbounded number of times, and each of those is a queue item for one
 * complaint.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity({ name: 'review_reports' })
/** The console read: what has been reported and not yet dealt with. */
@Index('review_reports_created_idx', ['createdAt'])
export class ReviewReportRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'review_id', type: 'uuid' })
  reviewId!: string;

  /** Null when the report is about the review itself rather than a reply to it. */
  @Column({ name: 'reply_id', type: 'uuid', nullable: true })
  replyId!: string | null;

  @Column({ name: 'reporter_id', type: 'uuid' })
  reporterId!: string;

  /**
   * A `report_reasons` catalogue key — not a foreign key and not an enum, for
   * the reason `media_reports.reason` records.
   */
  @Column({ type: 'text' })
  reason!: string;

  @Column({ type: 'text', nullable: true })
  detail!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  /** Bumped when the same person reports the same thing again. */
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
