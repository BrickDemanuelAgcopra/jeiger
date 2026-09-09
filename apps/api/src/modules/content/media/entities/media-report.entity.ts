/**
 * `media_reports` — someone said a photo or a video should not be there.
 *
 * Feature map §17 gives the Consumer and Business columns "Report" and the
 * Super Admin column "Moderation", and the P17 prompt routes the report to
 * Trust & Safety. **P25 owns the case**; this table is deliberately not that.
 * It exists for one reason: the bus is at-least-once and P25 does not exist
 * yet, so an event alone would mean every report made before that prompt lands
 * is a message nobody consumed and no record anybody kept.
 *
 * So the split is: this row is the raw report — who, what, when, in which
 * words. `media.reported` carries it to whatever opens a case from it. When P25
 * arrives it consumes the event and owns everything after it; nothing here has
 * to move, and nothing here duplicates a case, an action or an appeal.
 *
 * `UNIQUE (media_id, reporter_id)` because a person reporting the same photo
 * five times is one report and five case entries would be five queue items for
 * one complaint. The `reported_at` is refreshed instead, so "reported again
 * after the last review" is still visible.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity({ name: 'media_reports' })
@Index('media_reports_media_reporter_key', ['mediaId', 'reporterId'], { unique: true })
/** The console read: what has been reported and not yet dealt with. */
@Index('media_reports_created_idx', ['createdAt'])
export class MediaReportRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'media_id', type: 'uuid' })
  mediaId!: string;

  @Column({ name: 'reporter_id', type: 'uuid' })
  reporterId!: string;

  /**
   * A `report_reasons` catalogue key.
   *
   * Not a foreign key and not an enum: P16 shipped that catalogue **empty**
   * because no document names a single reason, so a constraint would refuse
   * every report until an administrator wrote the list. The shape is checked;
   * the vocabulary is P25's.
   */
  @Column({ type: 'text' })
  reason!: string;

  @Column({ type: 'text', nullable: true })
  detail!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  /** Bumped when the same person reports the same item again. */
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
