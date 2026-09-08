/**
 * `categories` — the one hierarchy `TAX-1` files businesses, groups, events and
 * products under.
 *
 * `kind` is a column rather than four tables: four would mean four sets of slug
 * rules, four tree walks and four consoles for one concept. A child always
 * shares its parent's kind, which a database trigger enforces because the rule
 * reads another row.
 *
 * `parentId` is `ON DELETE RESTRICT`, unlike everything that hangs off a
 * category: deleting *Food & Drink* out from under two hundred restaurants is
 * not something to discover after the fact.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { CategoryKind, CategorySeo, TaxonomyStatus } from '@jeiger/contracts';

@Entity({ name: 'categories' })
@Index('categories_parent_idx', ['parentId'])
@Index('categories_kind_status_idx', ['kind', 'status'])
export class CategoryRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  kind!: CategoryKind;

  /** `null` for a root, which is the only place a `kind` is chosen. */
  @Column({ name: 'parent_id', type: 'uuid', nullable: true })
  parentId!: string | null;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text' })
  slug!: string;

  /** An icon name from the design system, never a URL. */
  @Column({ type: 'text', nullable: true })
  icon!: string | null;

  @Column({ name: 'image_url', type: 'text', nullable: true })
  imageUrl!: string | null;

  /** What P21 expands a query against — "bar" finding "pub" is a row, not an analyzer. */
  @Column({ type: 'text', array: true, default: () => `'{}'` })
  synonyms!: string[];

  @Column({ name: 'seo_json', type: 'jsonb', default: () => `'{}'::jsonb` })
  seo!: CategorySeo;

  @Column({ type: 'text', default: 'active' })
  status!: TaxonomyStatus;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
