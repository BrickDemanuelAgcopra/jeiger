/**
 * `friendships` — `SOC-1`, feature map §19 row 1.
 *
 * One row per **pair**, not per direction, and the pair is normalised so that
 * `userLowId < userHighId` (`friendshipPair()` in `@jeiger/contracts` is the
 * only place that ordering is applied). Three things follow from that and each
 * of them is why it is written this way:
 *
 *  - "Are we friends?" is one lookup on the primary key rather than two.
 *  - Two people cannot each hold a pending request to the other, because the
 *    second insert collides with the first.
 *  - Unfriending and re-requesting reuse the row, so `social.friend_request_
 *    cooloff_hours` has something to measure from.
 *
 * `state` carries `declined` and `removed` rather than the row being deleted:
 * a deleted row cannot say "you already turned this down an hour ago".
 */

import { Column, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { FriendshipState } from '@jeiger/contracts';

@Entity({ name: 'friendships' })
/** Requests and friendships seen from the high side of the pair. */
@Index('friendships_high_idx', ['userHighId', 'state'])
export class FriendshipRow {
  /** The lexicographically smaller of the two account ids. */
  @PrimaryColumn({ name: 'user_low_id', type: 'uuid' })
  userLowId!: string;

  @PrimaryColumn({ name: 'user_high_id', type: 'uuid' })
  userHighId!: string;

  @Column({ type: 'text', default: 'pending' })
  state!: FriendshipState;

  /**
   * Which of the two asked. A `CHECK` keeps it inside the pair.
   *
   * This is what decides who is shown "accept/decline" and who is shown
   * "requested" — so it is rewritten when a declined pair asks again in the
   * other direction.
   */
  @Column({ name: 'requested_by', type: 'uuid' })
  requestedBy!: string;

  @Column({ name: 'requested_at', type: 'timestamptz' })
  requestedAt!: Date;

  @Column({ name: 'responded_at', type: 'timestamptz', nullable: true })
  respondedAt!: Date | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
