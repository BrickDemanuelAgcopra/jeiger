/**
 * The six operational tables: invoices, coupons and their redemptions, Connect
 * payout accounts and their payouts, disputes, and the webhook log.
 *
 * Grouped in one file because each is small and none of them is a domain of its
 * own — they are the projections and records the finance console (feature map
 * §28, last row) is built from. Splitting them into six files would be six
 * headers restating "this mirrors a Stripe object".
 *
 * Two of them carry a rule worth reading before the columns:
 *
 * - **`webhook_events` is what makes a replay a no-op.** `UNIQUE (provider,
 *   event_id)`, and the handler inserts *before* it dispatches. Two deliveries
 *   racing resolve to one dispatch rather than two, and a redelivery weeks
 *   later is recorded as `duplicate` rather than silently doing nothing — an
 *   operator has to be able to see that a replay was *recognised*.
 * - **`disputes.transaction_id` is nullable on purpose.** A dispute can arrive
 *   for a charge JEIGER has no ledger row for. A NOT NULL would fail the
 *   webhook and make Stripe retry it for ever; the reconciliation report counts
 *   these instead, which is the outcome an operator can act on.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  ConnectAccountStatus,
  CouponDuration,
  CouponKind,
  CurrencyCode,
  DisputeStatus,
  InvoiceStatus,
  PayoutAccountOwner,
  PayoutStatus,
  WebhookProvider,
  WebhookStatus,
} from '@jeiger/contracts';

@Entity({ name: 'invoices' })
@Index('invoices_user_idx', ['userId', 'createdAt'])
export class InvoiceRow {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  /** Nulled by an `AUTH-6` erasure; the document itself is retained. */
  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ name: 'stripe_invoice_id', type: 'text', unique: true })
  stripeInvoiceId!: string;

  /** The number printed on the document. Stripe assigns it; JEIGER never invents one. */
  @Column({ type: 'text', nullable: true })
  number!: string | null;

  @Column({ type: 'text' })
  status!: InvoiceStatus;

  @Column({ name: 'amount_due', type: 'bigint', default: 0 })
  amountDue!: string;

  @Column({ name: 'amount_paid', type: 'bigint', default: 0 })
  amountPaid!: string;

  /** Feature map §28's "taxes". */
  @Column({ name: 'tax_amount', type: 'bigint', default: 0 })
  taxAmount!: string;

  /** Feature map §28's "credits" — customer balance applied to this invoice. */
  @Column({ name: 'credit_amount', type: 'bigint', default: 0 })
  creditAmount!: string;

  @Column({ type: 'char', length: 3 })
  currency!: CurrencyCode;

  @Column({ name: 'period_start', type: 'timestamptz', nullable: true })
  periodStart!: Date | null;

  @Column({ name: 'period_end', type: 'timestamptz', nullable: true })
  periodEnd!: Date | null;

  /**
   * The archived copy in the private bucket; null until the worker has fetched
   * it. JEIGER archives Stripe's document rather than rendering one — see
   * `invoice-pdf.processor.ts`.
   */
  @Column({ name: 'pdf_object_key', type: 'text', nullable: true })
  pdfObjectKey!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'coupons' })
export class CouponRow {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  /** Stored upper-cased, so `welcome` and `WELCOME` are one coupon rather than two. */
  @Column({ type: 'text', unique: true })
  code!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text' })
  kind!: CouponKind;

  /** Basis points for `pct`, minor units for `fixed` — the `fees.ts` rule. */
  @Column({ type: 'int' })
  value!: number;

  @Column({ type: 'char', length: 3, nullable: true })
  currency!: CurrencyCode | null;

  @Column({ type: 'text' })
  duration!: CouponDuration;

  @Column({ name: 'duration_in_periods', type: 'int', nullable: true })
  durationInPeriods!: number | null;

  @Column({ name: 'max_redemptions', type: 'int', nullable: true })
  maxRedemptions!: number | null;

  @Column({ name: 'redeemed_count', type: 'int', default: 0 })
  redeemedCount!: number;

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  /** Empty means every plan. A uuid array, so no join table for a list of at most a hundred. */
  @Column({ name: 'plan_ids', type: 'uuid', array: true, default: () => `'{}'` })
  planIds!: string[];

  /** Empty means every country. */
  @Column({ type: 'char', length: 2, array: true, default: () => `'{}'` })
  countries!: string[];

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  /** Mirrored into Stripe so the discount is applied by the thing that bills. */
  @Column({ name: 'stripe_coupon_id', type: 'text', nullable: true })
  stripeCouponId!: string | null;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'coupon_redemptions' })
export class CouponRedemptionRow {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'coupon_id', type: 'uuid' })
  couponId!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'billing_subscription_id', type: 'uuid', nullable: true })
  billingSubscriptionId!: string | null;

  @CreateDateColumn({ name: 'redeemed_at', type: 'timestamptz' })
  redeemedAt!: Date;

  @ManyToOne(() => CouponRow, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'coupon_id' })
  coupon?: CouponRow;
}

@Entity({ name: 'payout_accounts' })
export class PayoutAccountRow {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'owner_type', type: 'text' })
  ownerType!: PayoutAccountOwner;

  @Column({ name: 'owner_id', type: 'uuid' })
  ownerId!: string;

  /** `acct_…`. */
  @Column({ name: 'stripe_account_id', type: 'text', unique: true })
  stripeAccountId!: string;

  /**
   * Fixed at creation and never changed.
   *
   * Stripe does not permit a connected account's country to change, which is
   * the same reason JEIGER does not: the country decides which entity holds the
   * funds and under whose licence. Moving is a new account.
   */
  @Column({ type: 'char', length: 2 })
  country!: string;

  @Column({ name: 'default_currency', type: 'char', length: 3, nullable: true })
  defaultCurrency!: CurrencyCode | null;

  /** Derived from the three booleans by `connectStatusOf`, never read from Stripe. */
  @Column({ type: 'text', default: 'pending' })
  status!: ConnectAccountStatus;

  @Column({ name: 'charges_enabled', type: 'boolean', default: false })
  chargesEnabled!: boolean;

  @Column({ name: 'payouts_enabled', type: 'boolean', default: false })
  payoutsEnabled!: boolean;

  @Column({ name: 'details_submitted', type: 'boolean', default: false })
  detailsSubmitted!: boolean;

  /** Stripe's `requirements.currently_due`, so the dashboard says what is missing. */
  @Column({ name: 'currently_due', type: 'text', array: true, default: () => `'{}'` })
  currentlyDue!: string[];

  /** Set when the account is retired; the partial unique index keys on it being null. */
  @Column({ name: 'disabled_at', type: 'timestamptz', nullable: true })
  disabledAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'payouts' })
@Index('payouts_account_idx', ['payoutAccountId', 'createdAt'])
export class PayoutRow {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'payout_account_id', type: 'uuid' })
  payoutAccountId!: string;

  @Column({ name: 'stripe_payout_id', type: 'text', unique: true })
  stripePayoutId!: string;

  @Column({ type: 'bigint' })
  amount!: string;

  @Column({ type: 'char', length: 3 })
  currency!: CurrencyCode;

  @Column({ type: 'text' })
  status!: PayoutStatus;

  @Column({ name: 'arrival_date', type: 'timestamptz', nullable: true })
  arrivalDate!: Date | null;

  @Column({ name: 'failure_code', type: 'text', nullable: true })
  failureCode!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'disputes' })
export class DisputeRow {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  /** Nullable on purpose — see the file header. */
  @Column({ name: 'transaction_id', type: 'uuid', nullable: true })
  transactionId!: string | null;

  @Column({ name: 'stripe_dispute_id', type: 'text', unique: true })
  stripeDisputeId!: string;

  @Column({ type: 'bigint' })
  amount!: string;

  @Column({ type: 'char', length: 3 })
  currency!: CurrencyCode;

  /** The network's reason code, passed through. Not an enum: the networks add to it. */
  @Column({ type: 'text' })
  reason!: string;

  @Column({ type: 'text' })
  status!: DisputeStatus;

  @Column({ name: 'evidence_due_at', type: 'timestamptz', nullable: true })
  evidenceDueAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'webhook_events' })
@Index('webhook_events_recent_idx', ['receivedAt'])
export class WebhookEventRow {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ type: 'text' })
  provider!: WebhookProvider;

  /** The provider's own event id. The whole of "a replayed webhook is a no-op". */
  @Column({ name: 'event_id', type: 'text' })
  eventId!: string;

  @Column({ type: 'text' })
  type!: string;

  /**
   * The verified payload, kept so a handler can be re-run against exactly what
   * arrived rather than against a reconstruction.
   *
   * It contains no card data — Stripe never sends one — and it is served only
   * to `permission.finance.manage`.
   */
  @Column({ name: 'payload_json', type: 'jsonb' })
  payloadJson!: Record<string, unknown>;

  @Column({ type: 'text', default: 'received' })
  status!: WebhookStatus;

  @Column({ type: 'int', default: 0 })
  attempts!: number;

  @Column({ type: 'text', nullable: true })
  error!: string | null;

  @CreateDateColumn({ name: 'received_at', type: 'timestamptz' })
  receivedAt!: Date;

  @Column({ name: 'processed_at', type: 'timestamptz', nullable: true })
  processedAt!: Date | null;
}
