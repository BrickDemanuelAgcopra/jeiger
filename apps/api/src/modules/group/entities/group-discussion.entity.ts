/**
 * P50's group discussion, statistics and reputation rows (`GRP-4`, `SOC-4`;
 * ADR-058). The invariants the database holds are listed in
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

/** A `numeric` column read back as a number (the driver returns a string). */
const numericAsNumber = {
  to: (value: number | null): number | null => value,
  from: (value: string | null): number | null => (value === null ? null : Number(value)),
};

/** `group_discussions` — an opening post. */
@Entity({ name: 'group_discussions' })
export class GroupDiscussionRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'group_id', type: 'uuid' })
  groupId!: string;

  @Column({ name: 'author_id', type: 'uuid', nullable: true })
  authorId!: string | null;

  @Column({ type: 'text', nullable: true })
  title!: string | null;

  @Column({ type: 'text', nullable: true })
  body!: string | null;

  @Column({ type: 'text', default: 'published' })
  status!: CommunityPostStatus;

  @Column({ name: 'like_count', type: 'int', default: 0 })
  likeCount!: number;

  @Column({ name: 'reply_count', type: 'int', default: 0 })
  replyCount!: number;

  @Column({ name: 'locked_at', type: 'timestamptz', nullable: true })
  lockedAt!: Date | null;

  @Column({ name: 'locked_by', type: 'uuid', nullable: true })
  lockedBy!: string | null;

  @Column({ name: 'last_activity_at', type: 'timestamptz' })
  lastActivityAt!: Date;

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

/** `group_discussion_replies` — a reply, or a reply to a reply. */
@Entity({ name: 'group_discussion_replies' })
export class GroupDiscussionReplyRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'discussion_id', type: 'uuid' })
  discussionId!: string;

  @Column({ name: 'group_id', type: 'uuid' })
  groupId!: string;

  @Column({ name: 'parent_reply_id', type: 'uuid', nullable: true })
  parentReplyId!: string | null;

  @Column({ name: 'author_id', type: 'uuid', nullable: true })
  authorId!: string | null;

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

@Entity({ name: 'group_discussion_likes' })
export class GroupDiscussionLikeRow {
  @PrimaryColumn({ name: 'discussion_id', type: 'uuid' })
  discussionId!: string;

  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

@Entity({ name: 'group_discussion_reply_likes' })
export class GroupDiscussionReplyLikeRow {
  @PrimaryColumn({ name: 'reply_id', type: 'uuid' })
  replyId!: string;

  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

@Entity({ name: 'group_discussion_follows' })
export class GroupDiscussionFollowRow {
  @PrimaryColumn({ name: 'discussion_id', type: 'uuid' })
  discussionId!: string;

  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** `group_discussion_reports` — the organizer's queue; the case itself is trust's. */
@Entity({ name: 'group_discussion_reports' })
export class GroupDiscussionReportRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'group_id', type: 'uuid' })
  groupId!: string;

  @Column({ name: 'discussion_id', type: 'uuid' })
  discussionId!: string;

  /** Null when the report is about the opening post. */
  @Column({ name: 'reply_id', type: 'uuid', nullable: true })
  replyId!: string | null;

  @Column({ name: 'reporter_id', type: 'uuid' })
  reporterId!: string;

  @Column({ type: 'text' })
  reason!: string;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ type: 'text', default: 'open' })
  status!: CommunityReportStatus;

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

/** `group_statistics` — §10's "Group statistics", recomputed rather than incremented. */
@Entity({ name: 'group_statistics' })
export class GroupStatisticsRow {
  @PrimaryColumn({ name: 'group_id', type: 'uuid' })
  groupId!: string;

  @Column({ name: 'members_active', type: 'int', default: 0 })
  membersActive!: number;

  @Column({ name: 'members_joined_30d', type: 'int', default: 0 })
  membersJoined30d!: number;

  @Column({ name: 'members_left_30d', type: 'int', default: 0 })
  membersLeft30d!: number;

  @Column({ type: 'int', default: 0 })
  discussions!: number;

  @Column({ name: 'discussion_replies', type: 'int', default: 0 })
  discussionReplies!: number;

  @Column({ name: 'events_upcoming', type: 'int', default: 0 })
  eventsUpcoming!: number;

  @Column({ name: 'events_past', type: 'int', default: 0 })
  eventsPast!: number;

  @Column({ name: 'events_cancelled', type: 'int', default: 0 })
  eventsCancelled!: number;

  @Column({ type: 'int', default: 0 })
  attendance!: number;

  @Column({ type: 'numeric', precision: 6, scale: 3, nullable: true, transformer: numericAsNumber })
  rating!: number | null;

  @Column({ name: 'review_count', type: 'int', default: 0 })
  reviewCount!: number;

  @Column({ name: 'computed_at', type: 'timestamptz' })
  computedAt!: Date;
}

/** `organizer_reputation` — one organizer's score and recognitions. */
@Entity({ name: 'organizer_reputation' })
export class OrganizerReputationRow {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'int', default: 0 })
  score!: number;

  @Column({ name: 'components_json', type: 'jsonb', default: () => `'{}'::jsonb` })
  components!: Record<string, number | null>;

  @Column({ name: 'events_held', type: 'int', default: 0 })
  eventsHeld!: number;

  @Column({ name: 'events_cancelled', type: 'int', default: 0 })
  eventsCancelled!: number;

  @Column({ name: 'rating_count', type: 'int', default: 0 })
  ratingCount!: number;

  @Column({ name: 'groups_run', type: 'int', default: 0 })
  groupsRun!: number;

  @Column({ name: 'active_members', type: 'int', default: 0 })
  activeMembers!: number;

  @Column({ name: 'super_organizer', type: 'boolean', default: false })
  superOrganizer!: boolean;

  @Column({ type: 'boolean', default: false })
  featured!: boolean;

  @Column({ type: 'boolean', default: false })
  suppressed!: boolean;

  @Column({ name: 'suppressed_reason', type: 'text', nullable: true })
  suppressedReason!: string | null;

  @Column({ name: 'suppressed_by', type: 'uuid', nullable: true })
  suppressedBy!: string | null;

  @Column({ name: 'suppressed_at', type: 'timestamptz', nullable: true })
  suppressedAt!: Date | null;

  @Column({ name: 'computed_at', type: 'timestamptz' })
  computedAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
