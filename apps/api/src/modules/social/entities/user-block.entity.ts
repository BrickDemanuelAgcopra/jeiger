/**
 * `user_blocks` — `SOC-1`, feature map §19 ("Block / report users").
 *
 * **Stored directionally, applied symmetrically.** The row records who blocked
 * whom, because unblocking has to be unambiguous — a symmetric row would leave
 * "whose block was this?" unanswerable. Every *read* asks whether a row exists
 * in either direction, which is the only reading that satisfies §19's "block
 * hides both directions everywhere".
 *
 * Nothing outside `modules/social` reads this table. The `SOCIAL_GRAPH` port is
 * the whole of the exported surface, and it answers yes or no.
 */

import { CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'user_blocks' })
/**
 * The reverse direction, and the load-bearing index.
 *
 * The primary key answers "did I block them"; this answers "did they block
 * me", which is half of every authorization check on the social surface.
 */
@Index('user_blocks_blocked_idx', ['blockedId', 'blockerId'])
export class UserBlockRow {
  @PrimaryColumn({ name: 'blocker_id', type: 'uuid' })
  blockerId!: string;

  @PrimaryColumn({ name: 'blocked_id', type: 'uuid' })
  blockedId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
