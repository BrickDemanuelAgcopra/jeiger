/**
 * `topics` — `TAX-2`, with the merge tool's whole design in one column.
 *
 * A merged topic is **not** deleted. `status = 'merged'` plus `mergedIntoId` is
 * what makes "a stored `topic_id` always resolves" true: a writer that recorded
 * an id before the merge still finds a row, and one hop tells it where the
 * topic went. The database states the equivalence as a CHECK, so the property
 * cannot be broken by a write that skipped the service.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { TopicStatus } from '@jeiger/contracts';

@Entity({ name: 'topics' })
@Index('topics_status_idx', ['status'])
export class TopicRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text' })
  slug!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'text', default: 'active' })
  status!: TopicStatus;

  /** Set only on a `merged` row. `RESTRICT` on delete — see the entity header. */
  @Column({ name: 'merged_into_id', type: 'uuid', nullable: true })
  mergedIntoId!: string | null;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
