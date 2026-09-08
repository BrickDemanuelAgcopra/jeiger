/**
 * `category_attribute_groups` — the `categories → attribute_groups` edge.
 *
 * Many-to-many, which is why it is a join table and not a column on either
 * side: *Parking* applies to restaurants and to hotels, and a restaurant has
 * amenities as well as parking.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'category_attribute_groups' })
@Index('category_attribute_groups_group_idx', ['groupId'])
export class CategoryAttributeGroupRow {
  @PrimaryColumn({ name: 'category_id', type: 'uuid' })
  categoryId!: string;

  @PrimaryColumn({ name: 'group_id', type: 'uuid' })
  groupId!: string;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
