/**
 * `holiday_templates` and `holiday_template_dates` — feature map §7's Super
 * Admin "Hours engine, **holiday templates**".
 *
 * A template is a named set of dated overrides — "UK bank holidays 2026" — that
 * a listing adopts with one column (`businesses.holiday_template_id`). Without
 * it, every business in a market writes the same eight dates by hand and gets
 * one of them wrong.
 *
 * **A business's own special hours beat the template it adopted**
 * (`resolveDay`'s precedence), because overriding one date is exactly why a
 * business would adopt a template and then edit it.
 *
 * **`country` is advisory, not a constraint.** A template says which market it
 * was written for so an administrator can find it, and nothing stops a listing
 * adopting another market's — a business near a border may legitimately keep
 * the neighbour's calendar, and refusing that would be a rule nobody asked for.
 *
 * **Nothing is seeded.** No document in this repository lists a single public
 * holiday, and seeding a national calendar would be inventing a set of dates
 * and then applying them to real businesses.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { HoursInterval, TaxonomyStatus } from '@jeiger/contracts';

@Entity({ name: 'holiday_templates' })
export class HolidayTemplateRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Stable and unique, so a template can be referenced from a seed or a script. */
  @Column({ type: 'text', unique: true })
  key!: string;

  @Column({ type: 'text' })
  name!: string;

  /** ISO-3166-1 alpha-2, or null for a template that is not market-specific. */
  @Column({ type: 'text', nullable: true })
  country!: string | null;

  /**
   * `active` or `disabled`, reusing the taxonomy vocabulary: a template that is
   * out of date is retired rather than deleted, because the listings that
   * adopted it would otherwise silently lose their holidays.
   */
  @Column({ type: 'text', default: 'active' })
  status!: TaxonomyStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'holiday_template_dates' })
@Index('holiday_template_dates_date_idx', ['date'])
export class HolidayTemplateDateRow {
  @PrimaryColumn({ name: 'template_id', type: 'uuid' })
  templateId!: string;

  /** `YYYY-MM-DD`; one row per date per template, as the primary key says. */
  @PrimaryColumn({ type: 'date' })
  date!: string;

  @Column({ type: 'boolean', default: true })
  closed!: boolean;

  @Column({ name: 'intervals_json', type: 'jsonb', default: () => `'[]'::jsonb` })
  intervals!: HoursInterval[];

  @Column({ type: 'text', nullable: true })
  label!: string | null;
}
