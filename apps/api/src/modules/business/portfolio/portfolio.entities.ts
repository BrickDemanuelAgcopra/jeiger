/**
 * `portfolio_albums` and `portfolio_items` — feature map §25 row 3
 * (P82 · `PAGE-1`).
 *
 * > "Portfolio: albums, title, description, photos, before/after, cost,
 * > timeline, CTA, AI organization"
 *
 * Two tables rather than one with a `photos jsonb`, because an item carries a
 * *role* and a caption and is ordered, and a rule about roles across an album
 * (a `before` needs an `after`) is one a database can hold with a constraint
 * later if it has to. The items cascade: an album is the thing a person made,
 * and a photo out of its album is not a portfolio entry.
 *
 * **Cost is a range in integer minor units, with the currency beside it.** A
 * single number reads as a quote; `MON-2` prices nothing here and no money
 * moves, so this is descriptive copy — but it is still money, so CLAUDE.md's
 * "no float money" applies and the column is `bigint`.
 *
 * **Timeline is days.** "Took three weeks" survives being read next year;
 * "March to April" does not.
 *
 * Whether a business may have a portfolio at all is `can('portfolio')`, which
 * is a plan cell *and* a `TAX-4` category rule — a landscaper has one and a
 * category may say a dentist does not. That question is asked on the route, not
 * enforced here.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { CustomCta, PortfolioAlbumStatus, PortfolioItemRole } from '@jeiger/contracts';

@Entity({ name: 'portfolio_albums' })
/** The public read and the dashboard list: this listing's albums, in its order. */
@Index('portfolio_albums_business_idx', ['businessId', 'status', 'position'])
export class PortfolioAlbumRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ type: 'text', default: 'draft' })
  status!: PortfolioAlbumStatus;

  @Column({ type: 'text' })
  title!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ name: 'cost_min_minor', type: 'bigint', nullable: true })
  costMinMinor!: string | null;

  @Column({ name: 'cost_max_minor', type: 'bigint', nullable: true })
  costMaxMinor!: string | null;

  @Column({ name: 'cost_currency', type: 'text', nullable: true })
  costCurrency!: string | null;

  @Column({ name: 'timeline_days', type: 'int', nullable: true })
  timelineDays!: number | null;

  /** The same `{ action, label }` the page's custom CTA uses. */
  @Column({ name: 'cta_json', type: 'jsonb', nullable: true })
  cta!: CustomCta | null;

  /**
   * Labels from `business.portfolio_labels`, which ships **empty**.
   *
   * §25 gives the Super Admin "labels" and names not one, so the column and the
   * editor are real and nothing is selectable until an administrator writes the
   * vocabulary — the `business.highlight_keys` posture.
   */
  @Column({ type: 'text', array: true, default: () => `'{}'::text[]` })
  labels!: string[];

  /** The business's own order. `AI organization` proposes one; it never applies it. */
  @Column({ type: 'int', default: 0 })
  position!: number;

  @Column({ name: 'removal_reason', type: 'text', nullable: true })
  removalReason!: string | null;

  @Column({ name: 'removed_by', type: 'uuid', nullable: true })
  removedBy!: string | null;

  @Column({ name: 'removed_at', type: 'timestamptz', nullable: true })
  removedAt!: Date | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'portfolio_items' })
/** An album's photos, in its order. */
@Index('portfolio_items_album_idx', ['albumId', 'position'])
export class PortfolioItemRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'album_id', type: 'uuid' })
  albumId!: string;

  @Column({ name: 'media_id', type: 'uuid' })
  mediaId!: string;

  @Column({ type: 'text', default: 'photo' })
  role!: PortfolioItemRole;

  @Column({ type: 'text', nullable: true })
  caption!: string | null;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
