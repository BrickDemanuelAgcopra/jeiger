/**
 * `group_members` — §10's whole Membership row (`GRP-2`).
 *
 * > "join/leave, open vs approval, pending queue, photo requirement, up to 5
 * > membership questions, member directory, remove/ban/reinstate, custom
 * > titles, member activity"
 *
 * **One row per person per group, for the life of the relationship.** Leaving
 * sets `left`, being removed sets `removed`, being banned sets `banned`, and
 * rejoining updates the same row. That is what makes a ban a ban: a `DELETE` on
 * leave would let somebody shed one by walking out and knocking again, and a
 * row per episode would make "is this person banned" a question with a
 * timeline instead of an answer. The history is `admin_audit`, which is
 * append-only and is where §10's "member activity" is read from.
 *
 * **The answers are a JSON column, not a table.** `GRP-2` caps the questions at
 * five and the answers are read exactly once, together, by the organizer
 * deciding the request. A `group_membership_answers` table would be a join for
 * a payload that is never queried by its contents.
 *
 * **`roles` is not a column.** §10's organizer roles are `user_roles` rows at
 * `scope_id = group id`, granted through `RbacService`, because "the same
 * person can be Co-Organizer here and Event Host there" is exactly what a
 * scoped grant says — see `BusinessTeamController` for the same argument on the
 * business side. A member's roles are joined in by the presenter.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { GroupMemberStatus, GroupMembershipAnswers } from '@jeiger/contracts';

@Entity({ name: 'group_members' })
/** The member directory, and the per-group join queue. */
@Index('group_members_group_status_idx', ['groupId', 'status', 'createdAt'])
/** "The groups I belong to", and the erasure sweep. */
@Index('group_members_user_idx', ['userId'])
export class GroupMemberRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'group_id', type: 'uuid' })
  groupId!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text', default: 'pending' })
  status!: GroupMemberStatus;

  /** §10's "custom titles" — "Founder", "Walk leader". A badge, not a role. */
  @Column({ name: 'custom_title', type: 'text', nullable: true })
  customTitle!: string | null;

  /** Question id → the answer typed on the join form. */
  @Column({ name: 'answers_json', type: 'jsonb', default: () => `'{}'::jsonb` })
  answers!: GroupMembershipAnswers;

  /** Why the organizer removed, banned or refused. Shown to nobody but organizers. */
  @Column({ name: 'decision_note', type: 'text', nullable: true })
  decisionNote!: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  /** When they first became `active`. Null while a request is still pending. */
  @Column({ name: 'joined_at', type: 'timestamptz', nullable: true })
  joinedAt!: Date | null;

  /**
   * §10's "member activity", as far as P42 can answer it.
   *
   * Stamped when the membership itself moves. RSVPs (P43) and discussion posts
   * (P50) are the other two things §10 means by activity, and neither table
   * exists — so this is honest about being a floor rather than a full answer,
   * and the two later prompts push it forward.
   */
  @Column({ name: 'last_active_at', type: 'timestamptz', nullable: true })
  lastActiveAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
