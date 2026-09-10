/**
 * `collections` — `COL-1`, PDD §5.1 ("collections" under PostgreSQL).
 *
 * The three counters are denormalised deliberately. A collection card renders
 * "12 places · 4 followers" in a list of twenty collections, and three
 * correlated sub-queries per card is the shape that makes a list page slow for
 * no benefit — the numbers are maintained in the same transaction as the write
 * that moves them, so they cannot drift from the rows they count.
 *
 * `kind` is the identity of the two defaults and `name` is only their label —
 * see `packages/contracts/src/collections.ts` and the migration's property 1.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { CollectionKind, CollectionVisibility } from '@jeiger/contracts';

@Entity({ name: 'collections' })
/** "My collections", newest first. */
@Index('collections_owner_idx', ['ownerId', 'createdAt'])
export class CollectionRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** The account that made it. Never a row in `collection_collaborators`. */
  @Column({ name: 'owner_id', type: 'uuid' })
  ownerId!: string;

  @Column({ type: 'text', default: 'custom' })
  kind!: CollectionKind;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'text', default: 'private' })
  visibility!: CollectionVisibility;

  /**
   * The opaque half of the share URL.
   *
   * Null on a `private` collection, enforced by a `CHECK`. Regenerated rather
   * than reused when a link is revoked, so somebody who kept the old URL cannot
   * get back in.
   */
  @Column({ name: 'share_slug', type: 'text', nullable: true })
  shareSlug!: string | null;

  @Column({ name: 'item_count', type: 'int', default: 0 })
  itemCount!: number;

  @Column({ name: 'follower_count', type: 'int', default: 0 })
  followerCount!: number;

  @Column({ name: 'collaborator_count', type: 'int', default: 0 })
  collaboratorCount!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
