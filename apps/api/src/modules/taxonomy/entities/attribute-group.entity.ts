/**
 * `attribute_groups` — the eleven families `TAX-3` names, seeded by
 * `insertAttributeGroupDefaults`.
 *
 * The groups are seeded because the requirement enumerates them; their
 * attributes and options are not, because no document names one.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { TaxonomyStatus } from '@jeiger/contracts';

@Entity({ name: 'attribute_groups' })
export class AttributeGroupRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Snake case and unique platform-wide; what a seed and a console refer to. */
  @Column({ type: 'text' })
  key!: string;

  @Column({ type: 'text' })
  label!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @Column({ type: 'text', default: 'active' })
  status!: TaxonomyStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
