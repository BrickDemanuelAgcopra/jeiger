/**
 * `topic_assignments` — the reference a merge has to preserve (`TAX-2`).
 *
 * `entityId` carries **no foreign key**: it points at `events` (P43) or
 * `groups` (P42) depending on `entityType`, and a polymorphic reference is not
 * something a database can constrain. The `service_areas.owner_id` precedent,
 * with the same consequence — the owning module deletes its own rows.
 *
 * The primary key is the triple, which is what makes a merge's de-duplication a
 * defined outcome: an event carrying both the source and the target topic ends
 * up with one row, and the service counts that rather than failing on it.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';
import type { TopicEntityType } from '@jeiger/contracts';

@Entity({ name: 'topic_assignments' })
@Index('topic_assignments_entity_idx', ['entityType', 'entityId'])
@Index('topic_assignments_created_idx', ['createdAt'])
export class TopicAssignmentRow {
  @PrimaryColumn({ name: 'topic_id', type: 'uuid' })
  topicId!: string;

  @PrimaryColumn({ name: 'entity_type', type: 'text' })
  entityType!: TopicEntityType;

  @PrimaryColumn({ name: 'entity_id', type: 'uuid' })
  entityId!: string;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
