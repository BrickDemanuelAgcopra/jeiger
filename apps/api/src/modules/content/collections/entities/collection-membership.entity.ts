/**
 * The two ways an account is attached to somebody else's collection —
 * `COL-1`, feature map §18 ("collaborative (invite/remove)", "follow").
 *
 * Two tables in one file because they are the same idea seen from two sides and
 * are always read together on a collection page, and because keeping them apart
 * in separate files would suggest a relationship that does not exist: a
 * follower is not a lesser collaborator. A follower reads a **public**
 * collection and is notified when it changes; a collaborator was invited to a
 * collection of any visibility and may add and remove items in it.
 *
 * Neither carries a foreign key to `users`, for the reason the migration header
 * gives: erasure deletes PostgreSQL last, deliberately, and a cascade would
 * make the deletion order the database's decision.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';
import type { CollectionInviteStatus } from '@jeiger/contracts';

/**
 * `collection_collaborators` — an invitation and its answer.
 *
 * There is no `role` column. The owner is `collections.owner_id` and is never a
 * row here; a stored role would have one legal value today and would be an
 * invitation to add a co-owner nobody asked for. See
 * `packages/contracts/src/collections.ts`.
 *
 * The row survives a `declined` or `revoked` answer rather than being deleted,
 * so a second invitation to somebody who has already said no is visible to the
 * owner rather than silently identical to a first one.
 */
@Entity({ name: 'collection_collaborators' })
/** "Collections shared with me" — the invitee's side. */
@Index('collection_collaborators_user_idx', ['userId', 'status'])
export class CollectionCollaboratorRow {
  @PrimaryColumn({ name: 'collection_id', type: 'uuid' })
  collectionId!: string;

  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text', default: 'pending' })
  status!: CollectionInviteStatus;

  @Column({ name: 'invited_by', type: 'uuid' })
  invitedBy!: string;

  @CreateDateColumn({ name: 'invited_at', type: 'timestamptz' })
  invitedAt!: Date;

  /** Null exactly while `status` is `pending`, enforced by a `CHECK`. */
  @Column({ name: 'responded_at', type: 'timestamptz', nullable: true })
  respondedAt!: Date | null;
}

/**
 * `collection_follows` — feature map §18's "follow", and §19's "Follow
 * collections".
 *
 * The row lives here rather than in `modules/social` (P24) because it hangs off
 * a collection: following a *user* or a *business* is a relationship between
 * two accounts and is P24's, while this is a subscription to one list, whose
 * visibility rule this module is the only one that can enforce.
 */
@Entity({ name: 'collection_follows' })
/** "Collections I follow", newest first. */
@Index('collection_follows_user_idx', ['userId', 'createdAt'])
export class CollectionFollowRow {
  @PrimaryColumn({ name: 'collection_id', type: 'uuid' })
  collectionId!: string;

  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
