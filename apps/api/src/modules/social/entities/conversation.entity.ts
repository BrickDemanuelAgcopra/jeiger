/**
 * `conversations` — `SOC-1` and `INB-1`, PDD §5.1 ("conversations" under
 * PostgreSQL).
 *
 * The metadata of a thread, which is everything about it that has an invariant:
 * what kind it is, which business it belongs to when it belongs to one, and
 * where a business thread sits in feature map §24's lead taxonomy. The messages
 * are Cassandra.
 *
 * Two columns carry the whole of the `user_business` special case, and both are
 * `NULL` on every other kind by a `CHECK` rather than by convention:
 * `businessId` and `status`. That is what makes "the inbox" one indexed query
 * and what stops a group chat from acquiring a lead status nobody set.
 *
 * `lastMessageAt` and `messageCount` are denormalised from Cassandra and
 * maintained in the same transaction as the participant rows they order — the
 * `collections` counter argument: the alternative is one Cassandra query per
 * row to sort an inbox.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { BusinessThreadStatus, ConversationKind } from '@jeiger/contracts';

@Entity({ name: 'conversations' })
/** The retention sweep walks by age, oldest first, and by nothing else. */
@Index('conversations_last_message_idx', ['lastMessageAt'])
export class ConversationRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  kind!: ConversationKind;

  /** Present exactly when `kind` is `user_business` (`CHECK`). */
  @Column({ name: 'business_id', type: 'uuid', nullable: true })
  businessId!: string | null;

  /**
   * What the conversation is *about*, for the two kinds that are about
   * something: P67's match and P50's event. Unique where present, so "the
   * conversation for this match" resolves without a second table.
   */
  @Column({ name: 'subject_type', type: 'text', nullable: true })
  subjectType!: string | null;

  @Column({ name: 'subject_id', type: 'uuid', nullable: true })
  subjectId!: string | null;

  @Column({ type: 'text', nullable: true })
  title!: string | null;

  /** Feature map §24's lead status. Present exactly on business threads. */
  @Column({ type: 'text', nullable: true })
  status!: BusinessThreadStatus | null;

  /**
   * `INB-1`'s AI lead summary, filled by P84.
   *
   * The column exists now so that prompt does not need a migration on a table
   * by then full of live threads — the same reason `products.featured` shipped
   * before anybody could buy placement.
   */
  @Column({ name: 'ai_summary', type: 'text', nullable: true })
  aiSummary!: string | null;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'last_message_at', type: 'timestamptz', nullable: true })
  lastMessageAt!: Date | null;

  @Column({ name: 'message_count', type: 'int', default: 0 })
  messageCount!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
