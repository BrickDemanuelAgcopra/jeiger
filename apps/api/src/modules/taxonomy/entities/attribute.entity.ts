/**
 * `attributes` — the middle of `TAX-3`'s chain.
 *
 * `filterMapping` is the attribute's stored contract with `search`: P21 reads
 * `field` and `kind` to build a query clause, and `null` means the filter panel
 * does not offer it. Deriving the index field from the key would work right up
 * to the first attribute that has to be indexed under a name it does not have.
 *
 * `key` is unique **platform-wide**, not per group: the mapping's `field` and
 * every business's stored answer are keyed by it, and two groups owning `wifi`
 * would make "which wifi?" a question the indexer cannot answer.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { AttributeFilterMapping, AttributeType, TaxonomyStatus } from '@jeiger/contracts';

@Entity({ name: 'attributes' })
@Index('attributes_group_idx', ['groupId'])
export class AttributeRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'group_id', type: 'uuid' })
  groupId!: string;

  @Column({ type: 'text' })
  key!: string;

  @Column({ type: 'text' })
  label!: string;

  @Column({ type: 'text' })
  type!: AttributeType;

  @Column({ name: 'filter_mapping_json', type: 'jsonb', nullable: true })
  filterMapping!: AttributeFilterMapping | null;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @Column({ type: 'text', default: 'active' })
  status!: TaxonomyStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
