/**
 * `search_featured_slots` — `SRCH-5`'s editorial sponsored results.
 *
 * A row is an administrator's decision to pin one entity into one kind of
 * search, with a window and a stated reason. The three scope columns are
 * nullable and **null means *any***: a row with all three null pins its entity
 * on every search of its type, and setting one narrows it. `featuredSlotMatches`
 * in `@jeiger/contracts` is the rule, shared with the admin console's preview.
 *
 * `entityId` deliberately carries no foreign key — it may name a business, a
 * product, a group or an event, and a column cannot reference four tables. The
 * migration explains what protects the reader instead: a slot is resolved
 * *through the index*, so one naming a deleted or unpublished entity finds no
 * document and simply does not appear.
 *
 * `query` is stored already normalised (`normaliseSearchText`), which the
 * database also checks, so matching a caller's phrase is an equality test
 * rather than a comparison that has to remember to fold case.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { SearchEntityType } from '@jeiger/contracts';

@Entity({ name: 'search_featured_slots' })
/** The query-time read: every slot for one entity type, in position order. */
@Index('search_featured_slots_type_idx', ['entityType', 'position'])
/** "Is this business pinned anywhere?" — the §40 console's entity view. */
@Index('search_featured_slots_entity_idx', ['entityId'])
export class SearchFeaturedSlotRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'entity_type', type: 'text' })
  entityType!: SearchEntityType;

  @Column({ name: 'entity_id', type: 'uuid' })
  entityId!: string;

  /** Normalised on write. Null pins the entity whatever the caller typed. */
  @Column({ type: 'text', nullable: true })
  query!: string | null;

  @Column({ name: 'category_id', type: 'uuid', nullable: true })
  categoryId!: string | null;

  @Column({ name: 'location_id', type: 'uuid', nullable: true })
  locationId!: string | null;

  /** Ties break on this; lower is higher on the page. */
  @Column({ type: 'integer', default: 0 })
  position!: number;

  @Column({ name: 'starts_at', type: 'timestamptz', nullable: true })
  startsAt!: Date | null;

  @Column({ name: 'ends_at', type: 'timestamptz', nullable: true })
  endsAt!: Date | null;

  /** Why it was pinned. Required — an unexplained placement is unreviewable. */
  @Column({ type: 'text' })
  note!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
