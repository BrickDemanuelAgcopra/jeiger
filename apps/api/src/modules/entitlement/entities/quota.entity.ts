/**
 * `quotas(user_id, feature_key, used, resets_at)` — PDD §5.2, PRD `PLAN-2`.
 *
 * **This table is the durable copy, not the counter.** PDD §6 is explicit:
 * "Quotas live in Redis with a weekly/daily reset scheduler; the durable copy in
 * `quotas` is reconciled nightly." Consumption is an `INCR` against
 * `quota:{userId}:{featureKey}:{periodStart}`, and the period start is *in the
 * key* — so a period rolling over is a key that does not exist yet, and credit
 * expiry is the absence of carry-over rather than a job that has to run on
 * time.
 *
 * What the table is for is everything Redis is bad at: the admin console's
 * "Subscriptions → Quotas" screen (feature map §40), a support question about
 * why somebody ran out, and survival of a Redis flush. `QuotaProcessor` writes
 * it nightly and rolls expired rows to the next period.
 *
 * The composite primary key `(user_id, feature_key)` holds **one row per
 * account per capability**, carrying the current period only. A history of
 * every period would be a table that grows without bound for a screen that asks
 * about today; P89's analytics rollups are where a history belongs.
 *
 * `user_id` has no foreign key, for the reason `user_subscriptions.user_id` has
 * none: erasure removes these rows through the data-rights registry, and
 * `ErasureService` deletes the `users` row last.
 */

import { Column, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity({ name: 'quotas' })
@Index('quotas_resets_at_idx', ['resetsAt'])
export class QuotaRowEntity {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** A `FeatureKey`; `text` for the reason `entitlements.feature_key` is. */
  @PrimaryColumn({ name: 'feature_key', type: 'text' })
  featureKey!: string;

  /**
   * How much of the allowance this period has been spent.
   *
   * `integer` and CHECK-constrained non-negative. It can lag the Redis counter
   * between reconciliations by design; nothing reads it to make an
   * authorization decision, which is what keeps a stale value harmless.
   */
  @Column({ type: 'integer', default: 0 })
  used!: number;

  /**
   * The end of the current period — when `used` returns to zero.
   *
   * Indexed because the reset sweep's whole query is `WHERE resets_at <= now()`.
   */
  @Column({ name: 'resets_at', type: 'timestamptz' })
  resetsAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
