/**
 * The price book (TASK-092c · `MON-3`; ADR-123): `plan_prices` and `price_tests`.
 * Owned by `modules/entitlement`, beside `plans`; `modules/commerce` reads a
 * price only through `PLAN_PRICING`. See `1789008700000-PriceBooks` for the
 * constraints and the trigger that freezes a price once written.
 */

import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { PricePlatform, PriceTestStatus, PriceTestVariant } from '@jeiger/contracts';

/** `bigint` columns arrive as strings; amounts here fit a JS number (≤ 10^8 minor units). */
const bigintAsNumber = {
  to: (value: number | null) => value,
  from: (value: string | null) => (value === null ? null : Number(value)),
};

@Entity({ name: 'plan_prices' })
export class PlanPriceRow {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'plan_id', type: 'uuid' })
  planId!: string;

  @Column({ type: 'char', length: 2, nullable: true })
  country!: string | null;

  @Column({ type: 'text', nullable: true })
  platform!: PricePlatform | null;

  @Column({ type: 'char', length: 3 })
  currency!: string;

  @Column({ type: 'bigint', transformer: bigintAsNumber })
  amount!: number;

  @Column({ name: 'intro_amount', type: 'bigint', nullable: true, transformer: bigintAsNumber })
  introAmount!: number | null;

  @Column({ name: 'intro_periods', type: 'smallint', nullable: true })
  introPeriods!: number | null;

  @Column({ name: 'price_test_id', type: 'uuid', nullable: true })
  priceTestId!: string | null;

  @Column({ type: 'text', nullable: true })
  variant!: string | null;

  @Column({ name: 'effective_from', type: 'timestamptz' })
  effectiveFrom!: Date;

  @Column({ name: 'effective_until', type: 'timestamptz', nullable: true })
  effectiveUntil!: Date | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

@Entity({ name: 'price_tests' })
export class PriceTestRow {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ type: 'text', unique: true })
  key!: string;

  @Column({ name: 'plan_id', type: 'uuid' })
  planId!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', default: 'draft' })
  status!: PriceTestStatus;

  @Column({ name: 'variants_json', type: 'jsonb' })
  variants!: PriceTestVariant[];

  @Column({ name: 'started_at', type: 'timestamptz', nullable: true })
  startedAt!: Date | null;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt!: Date | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
