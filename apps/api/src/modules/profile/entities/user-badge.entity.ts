/**
 * `user_badges` — the badges a profile displays (`PROF-5`, feature map §2, §16).
 *
 * **A revocation is an update, not a delete.** The primary key is
 * `(user_id, badge_key)` and a revoked badge keeps its row with
 * `status = 'revoked'` — so "did this account ever hold Elite?" has an answer
 * after an appeal, and so re-granting the same badge is the same row rather
 * than a second history nobody joins. §16's console offers "revocation" beside
 * "approve"; it does not offer forgetting.
 *
 * **`reason` is not nullable.** Every grant and every revocation carries one
 * (`AdminReasonSchema`, ten characters), and it is stored here as well as in
 * `admin_audit` — the audit answers "what happened on the platform", the row
 * answers "why does this account have this badge", and an operator looking at a
 * profile should not have to search an append-only log to find out.
 *
 * There is no foreign key to `users`, for the reason `media` gives: a
 * `REFERENCES users` would make an erasure's deletion order the database's
 * decision rather than `ErasureService`'s, which deletes PostgreSQL last. The
 * `profiles` row is the one this cascades from.
 */

import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { BadgeKey, BadgeStatus } from '@jeiger/contracts';

@Entity({ name: 'user_badges' })
export class UserBadgeRow {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @PrimaryColumn({ name: 'badge_key', type: 'text' })
  badgeKey!: BadgeKey;

  @Column({ type: 'text', default: 'active' })
  status!: BadgeStatus;

  /** Why it was granted, or — after a revocation — why it was taken away. */
  @Column({ type: 'text' })
  reason!: string;

  /** Null for a badge no administrator granted: P22's rule engine, P26's plan. */
  @Column({ name: 'granted_by', type: 'uuid', nullable: true })
  grantedBy!: string | null;

  @Column({ name: 'granted_at', type: 'timestamptz' })
  grantedAt!: Date;

  @Column({ name: 'revoked_by', type: 'uuid', nullable: true })
  revokedBy!: string | null;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
