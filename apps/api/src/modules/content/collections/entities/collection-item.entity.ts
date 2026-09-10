/**
 * `collection_items` — the P22 prompt's
 * `collection_items(entity_type business|product|event, entity_id)`.
 *
 * `(entityType, entityId)` is polymorphic and carries no foreign key: two of
 * the three tables it can point at do not exist yet, and `modules/content` may
 * not read any of them anyway. `ContentSubjectRegistry` answers "does this
 * exist and may this person see it" before a row is written, and an entity type
 * nobody has claimed refuses every save. See the migration header.
 *
 * `addedBy` is not redundant with the collection's owner: on a collaborative
 * collection the whole point is that somebody else put it there, and §18 asks
 * for collaboration without asking for anonymity.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { CollectionEntityType } from '@jeiger/contracts';

@Entity({ name: 'collection_items' })
/** Saving the same thing twice is idempotent, not a second card. */
@Index('collection_items_entity_key', ['collectionId', 'entityType', 'entityId'], { unique: true })
/** Reading one collection in its display order. */
@Index('collection_items_order_idx', ['collectionId', 'position', 'createdAt'])
/** "Which of my collections is this product already in?" — the card's state. */
@Index('collection_items_entity_idx', ['entityType', 'entityId'])
export class CollectionItemRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'collection_id', type: 'uuid' })
  collectionId!: string;

  @Column({ name: 'entity_type', type: 'text' })
  entityType!: CollectionEntityType;

  @Column({ name: 'entity_id', type: 'uuid' })
  entityId!: string;

  /** Feature map §18's "notes". */
  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ name: 'added_by', type: 'uuid' })
  addedBy!: string;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
