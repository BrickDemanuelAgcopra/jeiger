/**
 * `attribute_options` — the leaf of `TAX-3`'s chain.
 *
 * `key` is unique per attribute rather than platform-wide, unlike the attribute
 * key itself: an option is only ever read in the context of its attribute, so
 * `parking.free` and `wifi.free` are two different things and both are `free`.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { TaxonomyStatus } from '@jeiger/contracts';

@Entity({ name: 'attribute_options' })
@Index('attribute_options_attribute_idx', ['attributeId'])
export class AttributeOptionRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'attribute_id', type: 'uuid' })
  attributeId!: string;

  @Column({ type: 'text' })
  key!: string;

  @Column({ type: 'text' })
  label!: string;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @Column({ type: 'text', default: 'active' })
  status!: TaxonomyStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
