/**
 * `collection_editorial_slots` — featured and city collections, and Explore
 * Weekly (feature map §18 row 3).
 *
 * The same shape as `search_featured_slots`, and deliberately: it is the same
 * editorial idea one section along — a curator pins something, optionally to a
 * place, optionally for a window, and always with a stated reason. Two
 * different shapes for one idea would mean two consoles and two sets of rules
 * about what "live" means.
 *
 * What that row's Super Admin column also names — a "recommendation engine" —
 * is **not** here. P83 owns ranking and personalised discovery; inventing a
 * score now would be a weight no document states.
 *
 * `locationId` is nullable — null is a global slot — and a `city` slot must
 * have one, which is a `CHECK` rather than a service rule. Deleting the
 * location **cascades**: widening a city-scoped pick to the whole platform
 * would be a promotion nobody chose, and nulling the column would violate that
 * CHECK and make the location's own deletion fail. See the migration header.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { CollectionEditorialKind } from '@jeiger/contracts';

@Entity({ name: 'collection_editorial_slots' })
/** "What is featured here, right now" — the consumer read. */
@Index('collection_editorial_slots_live_idx', ['kind', 'locationId', 'position'])
export class CollectionEditorialSlotRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  kind!: CollectionEditorialKind;

  @Column({ name: 'collection_id', type: 'uuid' })
  collectionId!: string;

  /** A `locations` row. Null is a global slot; a `city` slot may not be null. */
  @Column({ name: 'location_id', type: 'uuid', nullable: true })
  locationId!: string | null;

  @Column({ type: 'int', default: 0 })
  position!: number;

  /** Required. An editorial decision with no reason is one nobody can review. */
  @Column({ type: 'text' })
  reason!: string;

  @Column({ name: 'starts_at', type: 'timestamptz', nullable: true })
  startsAt!: Date | null;

  @Column({ name: 'ends_at', type: 'timestamptz', nullable: true })
  endsAt!: Date | null;

  /** The administrator who pinned it. Null once that account has been erased. */
  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
