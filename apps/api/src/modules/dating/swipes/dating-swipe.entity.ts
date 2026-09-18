/**
 * `dating_swipes` — one row per `(actor, target)` pair: the current relation
 * (P66 · `DATE-1`; PDD §10; ADR-074 §1). See the migration for the two CHECKs
 * and why nothing is ever deleted here but by erasure.
 *
 * The entity exists for the registry and the repository reads; every write
 * is a raw statement in `SwipeStore`, because each one runs under an advisory
 * lock and returns something (`xmax = 0`, the reverse row) a repository call
 * cannot express.
 */

import { Column, Entity, PrimaryColumn } from 'typeorm';
import type { SwipeAction } from '@jeiger/contracts';

@Entity({ name: 'dating_swipes' })
export class DatingSwipeRow {
  @PrimaryColumn({ name: 'actor_id', type: 'uuid' })
  actorId!: string;

  @PrimaryColumn({ name: 'target_id', type: 'uuid' })
  targetId!: string;

  @Column({ type: 'text' })
  action!: SwipeAction;

  /** The instant of the swipe that put this row in its current state. */
  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  /** Set by Backtrack; only ever on a pass (`dating_swipes_undo_pass_only_check`). */
  @Column({ name: 'undone_at', type: 'timestamptz', nullable: true })
  undoneAt!: Date | null;
}
