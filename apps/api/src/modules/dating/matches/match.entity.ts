/**
 * `matches` — one row per pair (P67 · `DATE-4`; PDD §5.1, §10 "Match
 * timers"; ADR-075 §1).
 *
 * `user_a < user_b` by a CHECK and `UNIQUE (user_a, user_b)`, so "are these
 * two matched?" is one row and a rematch is the same row reactivated rather
 * than a second relation. The timer is the `expires_at` column; the BullMQ
 * job is its mirror and re-checks it under the row lock (P58). `paused_at`
 * is set while a party's Date Mode is off and the deadline stops counting;
 * `first_message_at` is what stops the first-move timer for good.
 *
 * `(status <> 'unmatched') = (unmatched_by IS NULL)`: a row that says
 * "unmatched" names who did it, and a row that does not cannot carry a name —
 * the P58 rule that a status meaning "not decided" must stop saying so once
 * something decides.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { MatchStatus } from '@jeiger/contracts';

@Entity({ name: 'matches' })
@Index('matches_pair_key', ['userA', 'userB'], { unique: true })
export class MatchRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_a', type: 'uuid' })
  userA!: string;

  @Column({ name: 'user_b', type: 'uuid' })
  userB!: string;

  @Column({ type: 'text' })
  status!: MatchStatus;

  /** The `match` conversation, opened through `MATCH_CHATS` right after the row. */
  @Column({ name: 'conversation_id', type: 'uuid', nullable: true, unique: true })
  conversationId!: string | null;

  /** Who must write first, or `null` for either. Fixed at creation. */
  @Column({ name: 'first_mover', type: 'uuid', nullable: true })
  firstMover!: string | null;

  /** The Opening-Move bypass held at creation: either may write although `first_mover` names somebody. */
  @Column({ name: 'first_move_bypass', type: 'boolean', default: false })
  firstMoveBypass!: boolean;

  @Column({ name: 'first_message_at', type: 'timestamptz', nullable: true })
  firstMessageAt!: Date | null;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'paused_at', type: 'timestamptz', nullable: true })
  pausedAt!: Date | null;

  @Column({ name: 'extend_count', type: 'int', default: 0 })
  extendCount!: number;

  @Column({ name: 'rematch_count', type: 'int', default: 0 })
  rematchCount!: number;

  @Column({ name: 'unmatched_by', type: 'uuid', nullable: true })
  unmatchedBy!: string | null;

  @Column({ name: 'unmatched_at', type: 'timestamptz', nullable: true })
  unmatchedAt!: Date | null;

  @Column({ name: 'expired_at', type: 'timestamptz', nullable: true })
  expiredAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
