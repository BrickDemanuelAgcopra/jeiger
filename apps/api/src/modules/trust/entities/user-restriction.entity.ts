/**
 * `user_restrictions` — the live half of enforcement (`TS-2`, feature map §31).
 *
 * "Restrict messaging", "restrict … event creation" and "freeze payments" are
 * the three actions in §31's list that do not *do* something once; they leave
 * something switched off. So they are a row rather than an entry in
 * `cases.actions_json`, and the row outlives the case: `case_id` is
 * `ON DELETE SET NULL`, because deleting a case must not silently give an
 * account its messaging back.
 *
 * **Lifting is a timestamp, not a delete.** An account's moderation history has
 * to show both that it was restricted and that somebody lifted it; a deleted
 * row shows neither, and "was this ever restricted" is exactly the question a
 * second case asks.
 *
 * **Expiry is evaluated in the query.** `expires_at` is compared with `now()`
 * on every read rather than swept by a job, which is what makes a lapsed
 * restriction stop applying at the moment it lapses instead of at the next run
 * of something. There is no scheduler here and nothing for one to fall behind.
 *
 * One live restriction of each kind per account
 * (`user_restrictions_live_unique`), so re-imposing extends rather than stacks
 * — and so "is this account restricted" is one indexed lookup on the PDD §6
 * step 3 hot path.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { RestrictionKind } from '@jeiger/contracts';

@Entity({ name: 'user_restrictions' })
/** The hot path: which restrictions are live for this account. */
@Index('user_restrictions_case_idx', ['caseId'])
export class UserRestrictionRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  kind!: RestrictionKind;

  /** The case that imposed it. Null once that case is deleted; the row stands. */
  @Column({ name: 'case_id', type: 'uuid', nullable: true })
  caseId!: string | null;

  /** The moderator's words, mandatory — the same rule every admin mutation follows. */
  @Column({ type: 'text' })
  reason!: string;

  /** Null for a restriction imposed by an automated rule rather than a person. */
  @Column({ name: 'imposed_by', type: 'uuid', nullable: true })
  imposedBy!: string | null;

  /** Null means indefinite — `trust.restriction_default_days` defaults to null. */
  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  @Column({ name: 'lifted_at', type: 'timestamptz', nullable: true })
  liftedAt!: Date | null;

  @Column({ name: 'lifted_by', type: 'uuid', nullable: true })
  liftedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
