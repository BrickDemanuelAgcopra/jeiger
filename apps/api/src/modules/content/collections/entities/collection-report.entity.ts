/**
 * `collection_reports` — somebody said a list should not be there (feature
 * map §18, Super Admin column "moderation").
 *
 * The split `media_reports` makes, for the same reason: **P25 owns the case**,
 * and this table is deliberately not that. The bus is at-least-once and P25
 * does not exist yet, so an event alone would mean every report made before
 * that prompt lands is a message nobody consumed and no record anybody kept.
 *
 * `UNIQUE (collection_id, reporter_id)` because a person reporting the same
 * list five times is one complaint; `updatedAt` is refreshed instead, so
 * "reported again after the last review" stays visible.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity({ name: 'collection_reports' })
@Index('collection_reports_reporter_key', ['collectionId', 'reporterId'], { unique: true })
/** The console read: what has been reported and not yet dealt with. */
@Index('collection_reports_created_idx', ['createdAt'])
export class CollectionReportRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'collection_id', type: 'uuid' })
  collectionId!: string;

  @Column({ name: 'reporter_id', type: 'uuid' })
  reporterId!: string;

  /**
   * A `report_reasons` catalogue key.
   *
   * Not a foreign key and not an enum, for the reason `media_reports.reason`
   * records: P16 shipped that catalogue **empty**, so a constraint would refuse
   * every report until an administrator wrote the list. The shape is checked;
   * the vocabulary is P25's.
   */
  @Column({ type: 'text' })
  reason!: string;

  @Column({ type: 'text', nullable: true })
  detail!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  /** Bumped when the same person reports the same collection again. */
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
