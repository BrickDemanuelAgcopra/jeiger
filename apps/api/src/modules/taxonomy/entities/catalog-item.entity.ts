/**
 * `catalog_items` — feature map §35's nine curated lists in one table.
 *
 * The discriminator is closed (`CONTENT_CATALOGS`), so "one table" is a shape
 * rather than a `catalog` column anybody can type into. Localisation is a row
 * per key per locale, so adding a language never alters the table.
 *
 * `metadata` is deliberately loose: a snooze status has a duration, a report
 * reason has a severity, an Opening Move has a medium, and ten optional columns
 * of which nine are null on any row is the alternative. The consuming module
 * (P25, P71) is the one that knows the shape.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { ContentCatalog, TaxonomyStatus } from '@jeiger/contracts';

@Entity({ name: 'catalog_items' })
@Index('catalog_items_catalog_locale_idx', ['catalog', 'locale', 'status', 'position'])
export class CatalogItemRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  catalog!: ContentCatalog;

  @Column({ type: 'text' })
  key!: string;

  /** A BCP-47 tag. `(catalog, key, locale)` is the row's identity. */
  @Column({ type: 'text' })
  locale!: string;

  @Column({ type: 'text' })
  label!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @Column({ type: 'text', default: 'active' })
  status!: TaxonomyStatus;

  @Column({ name: 'metadata_json', type: 'jsonb', default: () => "'{}'::jsonb" })
  metadata!: Record<string, unknown>;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
