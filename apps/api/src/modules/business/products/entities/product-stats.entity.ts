/**
 * `product_stats` and `product_stats_daily` — the aggregate counters PDD §7
 * step 4 asks for, and `HOME-6`'s numbers.
 *
 * Two rows for one set of counters, because the job that writes them has to be
 * safe to run twice. The daily row is *recomputed* from one Cassandra partition
 * and overwritten; the total is moved by the **delta** between the daily row's
 * old and new values, in the same statement. A redelivered BullMQ job then
 * rewrites the same daily row to the same numbers and moves the total by zero.
 *
 * A single totals row incremented by "the counts I just read" would double
 * every time a worker died mid-run — and would be wrong in a way nothing
 * detects, because nothing else knows what the number should have been.
 *
 * Every counter is a `bigint`, so they are `string` here for the reason
 * `ProductRow.priceMinor` is: `node-postgres` returns `int8` as a string, and
 * a transformer to `number` would be a silent precision loss. `ProductStore`
 * converts at the edge.
 */

import { Column, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity({ name: 'product_stats' })
export class ProductStatsRow {
  @PrimaryColumn({ name: 'product_id', type: 'uuid' })
  productId!: string;

  @Column({ type: 'bigint', default: 0 })
  likes!: string;

  @Column({ type: 'bigint', default: 0 })
  wishlists!: string;

  @Column({ type: 'bigint', default: 0 })
  rates!: string;

  @Column({ type: 'bigint', default: 0 })
  gifts!: string;

  @Column({ name: 'create_events', type: 'bigint', default: 0 })
  createEvents!: string;

  @Column({ type: 'bigint', default: 0 })
  shares!: string;

  @Column({ type: 'bigint', default: 0 })
  visits!: string;

  /** When the debounced job last ran for this product. Null until it has. */
  @Column({ name: 'last_aggregated_at', type: 'timestamptz', nullable: true })
  lastAggregatedAt!: Date | null;
}

/**
 * One product's counts for one day.
 *
 * `day` is a `date` and is the same day the Cassandra partition is keyed by —
 * UTC, decided once at write time by `ProductActionService`, never re-derived
 * from a timestamp here. Two processes deriving "today" from a local clock is
 * how a day's counts end up split across two rows.
 */
@Entity({ name: 'product_stats_daily' })
/** "Every product's numbers for this week" — the §40 and dashboard charts. */
@Index('product_stats_daily_day_idx', ['day'])
export class ProductStatsDailyRow {
  @PrimaryColumn({ name: 'product_id', type: 'uuid' })
  productId!: string;

  @PrimaryColumn({ type: 'date' })
  day!: string;

  @Column({ type: 'bigint', default: 0 })
  likes!: string;

  @Column({ type: 'bigint', default: 0 })
  wishlists!: string;

  @Column({ type: 'bigint', default: 0 })
  rates!: string;

  @Column({ type: 'bigint', default: 0 })
  gifts!: string;

  @Column({ name: 'create_events', type: 'bigint', default: 0 })
  createEvents!: string;

  @Column({ type: 'bigint', default: 0 })
  shares!: string;

  @Column({ type: 'bigint', default: 0 })
  visits!: string;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
