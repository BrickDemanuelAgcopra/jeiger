/**
 * P50's event comment rows (`EVT-9`, `SOC-4`; ADR-058). The invariants the
 * database holds — tombstones without text, a well-formed thread, one like and
 * one open report per person — are listed in
 * `1789003200000-CommunityContentAndReputation`.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { CommunityPostStatus, CommunityReportStatus } from '@jeiger/contracts';

/** `event_comments` — a comment, or a reply to one. */
@Entity({ name: 'event_comments' })
export class EventCommentRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ name: 'parent_id', type: 'uuid', nullable: true })
  parentId!: string | null;

  /** The top-level comment this reply belongs to; null on a top-level comment. */
  @Column({ name: 'root_id', type: 'uuid', nullable: true })
  rootId!: string | null;

  @Column({ type: 'int', default: 0 })
  depth!: number;

  /** Direct replies that are not tombstones, recomputed on every write that moves it. */
  @Column({ name: 'reply_count', type: 'int', default: 0 })
  replyCount!: number;

  /** Null once the author's account is erased. */
  @Column({ name: 'author_id', type: 'uuid', nullable: true })
  authorId!: string | null;

  /** Null on a tombstone, and only on a tombstone. */
  @Column({ type: 'text', nullable: true })
  body!: string | null;

  @Column({ type: 'text', default: 'published' })
  status!: CommunityPostStatus;

  @Column({ name: 'like_count', type: 'int', default: 0 })
  likeCount!: number;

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

/** `event_comment_likes` — one per person per comment. */
@Entity({ name: 'event_comment_likes' })
export class EventCommentLikeRow {
  @PrimaryColumn({ name: 'comment_id', type: 'uuid' })
  commentId!: string;

  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** `event_comment_reports` — the organizer's queue; the case itself is trust's. */
@Entity({ name: 'event_comment_reports' })
export class EventCommentReportRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'comment_id', type: 'uuid' })
  commentId!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ name: 'reporter_id', type: 'uuid' })
  reporterId!: string;

  @Column({ type: 'text' })
  reason!: string;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ type: 'text', default: 'open' })
  status!: CommunityReportStatus;

  /** The Trust & Safety case the report joined; null when trust was unreachable. */
  @Column({ name: 'case_id', type: 'uuid', nullable: true })
  caseId!: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'decision_reason', type: 'text', nullable: true })
  decisionReason!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** `event_chats` — which events have a chat, and which conversation it is. */
@Entity({ name: 'event_chats' })
export class EventChatRow {
  @PrimaryColumn({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ name: 'conversation_id', type: 'uuid' })
  conversationId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
