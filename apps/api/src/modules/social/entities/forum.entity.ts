/**
 * P88b's Talk forum rows (`SOC-4`; ADR-113). The invariants the database
 * holds — a tombstone without text, a removal with a reason, a lock with a
 * time, a count that never goes negative — are listed in
 * `1789007800000-CreateTalkForum`.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { CommunityPostStatus } from '@jeiger/contracts';

/** `forum_threads` — one titled opening post on one city's board, in one category. */
@Entity({ name: 'forum_threads' })
export class ForumThreadRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** A `locations` row of kind `city` (`modules/geo`), checked when written. */
  @Column({ name: 'location_id', type: 'uuid' })
  locationId!: string;

  /** A `categories` row (`modules/taxonomy`), checked when written. */
  @Column({ name: 'category_id', type: 'uuid' })
  categoryId!: string;

  /** Null once the author's account is erased; the thread stands without them. */
  @Column({ name: 'author_id', type: 'uuid', nullable: true })
  authorId!: string | null;

  /** Null on a tombstone, and only on a tombstone. */
  @Column({ type: 'text', nullable: true })
  title!: string | null;

  @Column({ type: 'text', nullable: true })
  body!: string | null;

  @Column({ type: 'text', default: 'published' })
  status!: CommunityPostStatus;

  /** Published replies, recomputed in the transaction of every write that moves it. */
  @Column({ name: 'reply_count', type: 'int', default: 0 })
  replyCount!: number;

  /** The newest published reply, or the thread itself. */
  @Column({ name: 'last_activity_at', type: 'timestamptz' })
  lastActivityAt!: Date;

  @Column({ name: 'locked_at', type: 'timestamptz', nullable: true })
  lockedAt!: Date | null;

  @Column({ name: 'locked_by', type: 'uuid', nullable: true })
  lockedBy!: string | null;

  @Column({ name: 'edited_at', type: 'timestamptz', nullable: true })
  editedAt!: Date | null;

  @Column({ name: 'removed_by', type: 'uuid', nullable: true })
  removedBy!: string | null;

  @Column({ name: 'removal_reason', type: 'text', nullable: true })
  removalReason!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** `forum_replies` — one reply to one thread. Flat (q698). */
@Entity({ name: 'forum_replies' })
export class ForumReplyRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'thread_id', type: 'uuid' })
  threadId!: string;

  @Column({ name: 'author_id', type: 'uuid', nullable: true })
  authorId!: string | null;

  @Column({ type: 'text', nullable: true })
  body!: string | null;

  @Column({ type: 'text', default: 'published' })
  status!: CommunityPostStatus;

  @Column({ name: 'edited_at', type: 'timestamptz', nullable: true })
  editedAt!: Date | null;

  @Column({ name: 'removed_by', type: 'uuid', nullable: true })
  removedBy!: string | null;

  @Column({ name: 'removal_reason', type: 'text', nullable: true })
  removalReason!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
