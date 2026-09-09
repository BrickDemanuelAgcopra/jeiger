/**
 * `business_special_hours` — `BIZ-1`'s "special/holiday hours" (feature map §7).
 *
 * A row per business per **local calendar date**, which is why `date` is a
 * `date` and not a `timestamptz`: "we close on the 25th" is a statement about
 * the business's own calendar, and storing it as an instant would make it
 * depend on the server's zone and drift across a DST boundary.
 *
 * The primary key is `(business_id, date)` for the reason
 * `business_attribute_values` gives — one answer per date, upsertable, and two
 * concurrent edits of Christmas cannot produce two Christmases.
 *
 * **`closed` and `intervals_json` cannot disagree.** A CHECK enforces that a
 * closed date carries no intervals, which is the same refusal `DatedHoursSchema`
 * makes at the boundary: "closed on the 25th" and "open 10–14 on the 25th" are
 * two decisions, and a row holding both is a bug in whatever wrote it.
 */

import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { HoursInterval } from '@jeiger/contracts';

@Entity({ name: 'business_special_hours' })
export class BusinessSpecialHoursRow {
  @PrimaryColumn({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  /**
   * `YYYY-MM-DD`. Typed `string` because `pg` hands a `date` back as one and
   * the hours engine compares dates as strings throughout — a `Date` here would
   * be converted to a calendar date and back on every read.
   */
  @PrimaryColumn({ type: 'date' })
  date!: string;

  @Column({ type: 'boolean', default: false })
  closed!: boolean;

  @Column({ name: 'intervals_json', type: 'jsonb', default: () => `'[]'::jsonb` })
  intervals!: HoursInterval[];

  @Column({ type: 'text', nullable: true })
  label!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
