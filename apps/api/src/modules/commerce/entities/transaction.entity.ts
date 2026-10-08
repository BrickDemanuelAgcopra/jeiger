/**
 * `transactions(id, type, payer_id, payee_id, event_id, gift_id, amount,
 * fee_amount, currency, provider, provider_ref, status, created_at)` —
 * PDD §5.2, PDD §13 ("every money movement is a `transactions` row").
 *
 * **The money columns are immutable in the database**, not by convention: the
 * `transactions_no_money_edit` trigger refuses any UPDATE that touches `type`,
 * `amount`, `fee_amount`, `tax_amount`, `currency`, `stream`, `surface`,
 * `provider`, `parent_transaction_id` or `created_at` — and, since P92a, the
 * attribution (`region`, `plan_id`, `partner_id`, `fee_schedule_id`), which is
 * written once like the money it describes.
 * That is CLAUDE.md's "never mutate audit/ledger/game-log rows" made
 * enforceable while leaving `status` — which genuinely has a lifecycle — free to
 * move. Code here must therefore never `save()` a whole loaded entity back: a
 * full-row UPDATE re-sends every column and trips the trigger even when nothing
 * changed. `LedgerStore` writes with a narrowed `update()` for exactly this
 * reason.
 *
 * **Every amount is `bigint`**, which TypeORM hands back as a `string`. They are
 * read through `minorUnits()`, the same helper `fee_schedule` uses, because a
 * minor-unit amount that arrives as `"250"` and is added to a number is
 * `"0250"` — which is the failure mode integer money exists to avoid.
 *
 * **No foreign key to `users`.** `user_subscriptions` records the reason: an
 * `AUTH-6` erasure removes rows through the data-rights registry, in an order
 * that deletes the `users` row *last*, and a cascade would make this module's
 * rows the one thing that survives a partial erasure. What a `transactions` row
 * does at erasure is **not** to be deleted at all — it is a financial record
 * with its own statutory retention; see `CommerceDataRightsContributor`.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type {
  CommerceSurface,
  CurrencyCode,
  FeeStream,
  PaymentProvider,
  TransactionStatus,
  TransactionType,
} from '@jeiger/contracts';

export { minorUnits } from '../../monetization/entities/fee-schedule.entity.js';

@Entity({ name: 'transactions' })
@Index('transactions_payer_idx', ['payerId', 'createdAt'])
@Index('transactions_payee_idx', ['payeeId', 'createdAt'])
export class TransactionRow {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ type: 'text' })
  type!: TransactionType;

  @Column({ name: 'payer_id', type: 'uuid', nullable: true })
  payerId!: string | null;

  @Column({ name: 'payee_id', type: 'uuid', nullable: true })
  payeeId!: string | null;

  @Column({ name: 'event_id', type: 'uuid', nullable: true })
  eventId!: string | null;

  @Column({ name: 'gift_id', type: 'uuid', nullable: true })
  giftId!: string | null;

  @Column({ type: 'bigint' })
  amount!: string;

  /** PDD §13: "All charges record `fee_amount` for attribution". Never null. */
  @Column({ name: 'fee_amount', type: 'bigint', default: 0 })
  feeAmount!: string;

  @Column({ name: 'tax_amount', type: 'bigint', default: 0 })
  taxAmount!: string;

  /** Kept in step with the live children by `LedgerService.recordRefund`. */
  @Column({ name: 'refunded_amount', type: 'bigint', default: 0 })
  refundedAmount!: string;

  @Column({ type: 'char', length: 3 })
  currency!: CurrencyCode;

  /** `MON-5`'s revenue-by-stream split. Null for a payout or an adjustment. */
  @Column({ type: 'text', nullable: true })
  stream!: FeeStream | null;

  /** Feature map §39's "attribution (originating surface)". */
  @Column({ type: 'text' })
  surface!: CommerceSurface;

  @Column({ type: 'char', length: 2, nullable: true })
  region!: string | null;

  @Column({ name: 'plan_id', type: 'uuid', nullable: true })
  planId!: string | null;

  @Column({ type: 'text' })
  provider!: PaymentProvider;

  /** `pi_…`, `re_…`, `po_…`. Unique per provider, partial on non-null. */
  @Column({ name: 'provider_ref', type: 'text', nullable: true })
  providerRef!: string | null;

  @Column({ type: 'text' })
  status!: TransactionStatus;

  @Column({ name: 'parent_transaction_id', type: 'uuid', nullable: true })
  parentTransactionId!: string | null;

  /** The `fee_schedule` row that priced this, for "why was I charged this". */
  @Column({ name: 'fee_schedule_id', type: 'uuid', nullable: true })
  feeScheduleId!: string | null;

  /**
   * P92a · the partner the cited `fee_schedule` row is keyed on. No foreign key,
   * for `fee_schedule.partner_id`'s reason: there is no partner registry yet.
   */
  @Column({ name: 'partner_id', type: 'uuid', nullable: true })
  partnerId!: string | null;

  /**
   * TASK-107b · the white-label brand the movement went through; `null` is the
   * core (ADR-170 §4). Written once, like the rest of the attribution.
   */
  @Column({ name: 'brand_id', type: 'uuid', nullable: true })
  brandId!: string | null;

  @Column({ type: 'jsonb', default: () => `'{}'::jsonb` })
  metadata!: Record<string, string>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
