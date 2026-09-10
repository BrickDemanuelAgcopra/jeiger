/**
 * `follows` — `SOC-1`, feature map §19 row 2.
 *
 * One row per direction, which is the difference between following and
 * befriending: a follow is something one account does and the other is not
 * asked about, so there is no state and no negotiation. Unfollowing is a
 * delete, unlike unfriending — there is nothing to remember, because there is
 * no cool-off on something nobody was asked to agree to.
 *
 * `targetType` is polymorphic across three tables and carries no foreign key;
 * `FollowTargetRegistry` is where "does this exist and may this person see it"
 * is answered, the `ContentSubjectRegistry` arrangement.
 */

import { CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';
import type { FollowTargetType } from '@jeiger/contracts';

@Entity({ name: 'follows' })
/** "Who follows this", newest first — the follower list and its count. */
@Index('follows_target_idx', ['targetType', 'targetId', 'createdAt'])
export class FollowRow {
  @PrimaryColumn({ name: 'follower_id', type: 'uuid' })
  followerId!: string;

  @PrimaryColumn({ name: 'target_type', type: 'text' })
  targetType!: FollowTargetType;

  @PrimaryColumn({ name: 'target_id', type: 'uuid' })
  targetId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
