/**
 * `fee_schedule(id, stream, region, plan_id, partner_id, effective_date,
 * fee_type, value, currency, min, max, active)` — PDD §5.2, PRD `MON-1`.
 *
 * The single place a fee may live. CLAUDE.md: "every charge resolves via
 * `fee_schedule` (partner > plan > region > global, effective-dated)", and
 * feature map §39 closes with the rule that makes it worth the table — "so
 * JEIGER can change monetization without redeploying".
 *
 * **Rows are never edited into a new price; a new row is written.** Nothing in
 * the database stops an UPDATE, and the console deliberately does not offer
 * one: `effective_date` is what makes "the commission was 5% until March"
 * answerable, and editing the March row in place erases the question's answer
 * along with the evidence for every invoice raised under it. Deactivating and
 * inserting is the supported edit, and it is what `FeeService.replace` does.
 *
 * **`plan_id` and `partner_id` have no foreign key.** `plan_id` could have one
 * and does not, for symmetry with `partner_id`, which cannot: there is no
 * `partners` table until P106. A dangling dimension is a row that matches
 * nothing, which is the right behaviour for a partner nobody has onboarded and
 * for a plan that was deleted — neither should silently start pricing the
 * global case.
 *
 * **`min` and `max` are `bigint`**, which TypeORM maps to `string` in JS. They
 * are read through {@link minorUnits} rather than used raw: a minor-unit amount
 * that arrives as `"250"` and is added to a number is `"0250"`, and that class
 * of bug is exactly what the integer-money rule exists to prevent.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { CurrencyCode, FeeStream, FeeTier, FeeType } from '@jeiger/contracts';

/**
 * A `bigint` column as a number.
 *
 * `node-postgres` hands `int8` back as a string to avoid losing precision past
 * 2^53, and JEIGER's amounts are minor units — a nine-trillion-cent transaction
 * is not a thing this platform will see, so the conversion is safe and the
 * alternative (string arithmetic everywhere) is not. `null` passes through.
 */
export function minorUnits(value: string | number | null): number | null {
  if (value === null) return null;
  return typeof value === 'number' ? value : Number.parseInt(value, 10);
}

@Entity({ name: 'fee_schedule' })
@Index('fee_schedule_lookup_idx', ['stream', 'effectiveDate'])
export class FeeScheduleRowEntity {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  /** A `FEE_STREAMS` value; CHECK-constrained. */
  @Column({ type: 'text' })
  stream!: FeeStream;

  /** ISO-3166-1 alpha-2, or null when the row is not region-scoped. */
  @Column({ type: 'char', length: 2, nullable: true })
  region!: string | null;

  @Column({ name: 'plan_id', type: 'uuid', nullable: true })
  planId!: string | null;

  @Column({ name: 'partner_id', type: 'uuid', nullable: true })
  partnerId!: string | null;

  @Column({ name: 'effective_date', type: 'timestamptz' })
  effectiveDate!: Date;

  /** `pct | fixed | tiered`; CHECK-constrained. */
  @Column({ name: 'fee_type', type: 'text' })
  feeType!: FeeType;

  /** Basis points for `pct`, minor units for `fixed`, null for `tiered`. */
  @Column({ type: 'int', nullable: true })
  value!: number | null;

  @Column({ name: 'tiers_json', type: 'jsonb', nullable: true })
  tiersJson!: FeeTier[] | null;

  @Column({ type: 'char', length: 3 })
  currency!: CurrencyCode;

  @Column({ type: 'bigint', nullable: true })
  min!: string | null;

  @Column({ type: 'bigint', nullable: true })
  max!: string | null;

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
