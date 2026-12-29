/**
 * The payer's side of `PAY-1`: `billing_profiles`, `payment_methods` and
 * `billing_subscriptions`.
 *
 * **No card data, and that is a hard boundary rather than a preference.**
 * CLAUDE.md: "no card data touches JEIGER (Stripe Elements / store billing)".
 * `payment_methods` holds the brand, the last four digits and the expiry —
 * which is what Stripe returns *about* a saved method, is outside PCI scope,
 * and is the minimum a client needs to render "Visa ···· 4242". The number, the
 * CVC and the billing address are not here and never arrive: Elements exchanges
 * a SetupIntent client secret with Stripe directly and JEIGER sees the
 * resulting `pm_…` id and nothing else.
 *
 * **`billing_subscriptions` is commerce's own row, beside `user_subscriptions`
 * rather than instead of it.** The projection `modules/entitlement` owns answers
 * one question — is this account entitled — and has columns for exactly that.
 * Stripe identifiers, a cancellation reason, a dunning counter, a snooze window
 * and a coupon binding are commerce facts with no entitlement meaning, and
 * growing that table six columns it never reads would put two modules' concerns
 * in one row. The flow between them is one-directional: this module decides,
 * `SUBSCRIPTION_WRITER` projects. PRD §12 records the split.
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
  BillingStore,
  CurrencyCode,
  FreeGrant,
  StoreEnvironment,
  SubscriptionCancelReason,
  SubscriptionStatus,
} from '@jeiger/contracts';

import { Plan } from '../../entitlement/entities/plan.entity.js';

@Entity({ name: 'billing_profiles' })
export class BillingProfileRow {
  /** The account. One profile per account, so the account id *is* the key. */
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** `cus_…`. A pointer; erasure detaches it rather than deleting data JEIGER never had. */
  @Column({ name: 'stripe_customer_id', type: 'text', nullable: true, unique: true })
  stripeCustomerId!: string | null;

  @Column({ name: 'default_payment_method_id', type: 'uuid', nullable: true })
  defaultPaymentMethodId!: string | null;

  @Column({ type: 'char', length: 2, nullable: true })
  country!: string | null;

  @Column({ type: 'char', length: 3, nullable: true })
  currency!: CurrencyCode | null;

  /**
   * A jurisdiction's VAT/GST registration number the payer supplied.
   *
   * Not a national identifier and never used as one: it goes to Stripe Tax and
   * onto the invoice, and nowhere else. It is *not* column-encrypted, unlike
   * `users.email_encrypted` — a business registration number is public
   * information in every jurisdiction that issues one, and encrypting it would
   * imply a confidentiality it does not have while making the invoice job
   * decrypt on every render.
   */
  @Column({ name: 'tax_id', type: 'text', nullable: true })
  taxId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'payment_methods' })
@Index('payment_methods_user_idx', ['userId', 'createdAt'])
export class PaymentMethodRow {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** `pm_…`. Unique, so attaching the same method twice is refused by the database. */
  @Column({ name: 'stripe_payment_method_id', type: 'text', unique: true })
  stripePaymentMethodId!: string;

  /** `card`, `sepa_debit`, `link`… Stripe's own word, passed through unmapped. */
  @Column({ type: 'text' })
  kind!: string;

  @Column({ type: 'text', nullable: true })
  brand!: string | null;

  @Column({ type: 'char', length: 4, nullable: true })
  last4!: string | null;

  @Column({ name: 'exp_month', type: 'smallint', nullable: true })
  expMonth!: number | null;

  @Column({ name: 'exp_year', type: 'smallint', nullable: true })
  expYear!: number | null;

  /** At most one true per account — a partial unique index, not a convention. */
  @Column({ name: 'is_default', type: 'boolean', default: false })
  isDefault!: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

@Entity({ name: 'billing_subscriptions' })
@Index('billing_subscriptions_user_idx', ['userId', 'createdAt'])
export class BillingSubscriptionRow {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'plan_id', type: 'uuid' })
  planId!: string;

  /**
   * P92a · `MON-5`: the country the subscription was priced and sold for, so a
   * renewal nobody was on a screen for is attributed where it was sold. `null`
   * for a row older than the column and for a buyer who could not be placed.
   */
  @Column({ type: 'char', length: 2, nullable: true })
  region!: string | null;

  /** The JEIGER vocabulary, not Stripe's — `subscriptionStatusFromStripe` translates. */
  @Column({ type: 'text' })
  status!: SubscriptionStatus;

  @Column({ name: 'stripe_subscription_id', type: 'text', nullable: true, unique: true })
  stripeSubscriptionId!: string | null;

  @Column({ name: 'stripe_customer_id', type: 'text', nullable: true })
  stripeCustomerId!: string | null;

  @Column({ name: 'current_period_start', type: 'timestamptz', nullable: true })
  currentPeriodStart!: Date | null;

  @Column({ name: 'current_period_end', type: 'timestamptz', nullable: true })
  currentPeriodEnd!: Date | null;

  @Column({ name: 'trial_ends_at', type: 'timestamptz', nullable: true })
  trialEndsAt!: Date | null;

  /**
   * When the plan's own `grace_days` window closes after a failed renewal.
   *
   * Stored rather than recomputed, because it is the input to
   * `subscriptionStatusFromStripe` and therefore decides whether the account is
   * still entitled. Recomputing it from `plans.grace_days` on every read would
   * mean an administrator shortening the window retroactively lapsed people who
   * were inside the old one.
   */
  @Column({ name: 'grace_ends_at', type: 'timestamptz', nullable: true })
  graceEndsAt!: Date | null;

  @Column({ name: 'cancel_at_period_end', type: 'boolean', default: false })
  cancelAtPeriodEnd!: boolean;

  /** `PLAN-3`'s "cancellation reasons". Paired with `cancelledAt` by a CHECK. */
  @Column({ name: 'cancel_reason', type: 'text', nullable: true })
  cancelReason!: SubscriptionCancelReason | null;

  @Column({ name: 'cancel_comment', type: 'text', nullable: true })
  cancelComment!: string | null;

  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt!: Date | null;

  /** Feature map §29's "snooze keeps subscription". Bounded by `billing.snooze_max_days`. */
  @Column({ name: 'snoozed_until', type: 'timestamptz', nullable: true })
  snoozedUntil!: Date | null;

  @Column({ name: 'coupon_id', type: 'uuid', nullable: true })
  couponId!: string | null;

  /** How many recovery attempts have been made on the *current* failure. */
  @Column({ name: 'dunning_attempt', type: 'int', default: 0 })
  dunningAttempt!: number;

  @Column({ name: 'next_retry_at', type: 'timestamptz', nullable: true })
  nextRetryAt!: Date | null;

  @Column({ type: 'char', length: 3 })
  currency!: CurrencyCode;

  /**
   * Who bills it (P78): `web` is Stripe, `apple` and `google` the stores. A CHECK
   * pairs each with its identifiers — a store row carries no Stripe id and a web
   * row no store id.
   */
  @Column({ type: 'text', default: 'web' })
  store!: 'web' | BillingStore;

  /** Apple's `originalTransactionId`, Play's first purchase token. Unique per store. */
  @Column({ name: 'store_original_id', type: 'text', nullable: true })
  storeOriginalId!: string | null;

  @Column({ name: 'store_product_id', type: 'text', nullable: true })
  storeProductId!: string | null;

  @Column({ name: 'store_environment', type: 'text', nullable: true })
  storeEnvironment!: StoreEnvironment | null;

  /** The signed instant of the store snapshot last applied; an older one is skipped. */
  @Column({ name: 'store_state_at', type: 'timestamptz', nullable: true })
  storeStateAt!: Date | null;

  /** Whether the store will renew it. Stripe rows mirror `!cancelAtPeriodEnd`. */
  @Column({ name: 'auto_renew', type: 'boolean', default: true })
  autoRenew!: boolean;

  /**
   * TASK-092b · a lifetime plan's purchase: held for good, never billed again.
   * `billing_subscriptions_perpetual_check` refuses every column a renewal
   * would write (a period end, a trial, a grace window, a retry, a snooze, a
   * Stripe subscription, auto-renewal), so nothing can renew one.
   */
  @Column({ type: 'boolean', default: false })
  perpetual!: boolean;

  /**
   * TASK-092c · the price-book row it was sold on (`null`: the plan's own
   * fields, or a sale older than the book), and the price test and variant the
   * buyer was in — copied at the sale, so a later price change or a test that
   * has ended cannot rewrite what was sold. No foreign key: the book is
   * `modules/entitlement`'s table.
   */
  @Column({ name: 'price_row_id', type: 'uuid', nullable: true })
  priceRowId!: string | null;

  @Column({ name: 'price_test_id', type: 'uuid', nullable: true })
  priceTestId!: string | null;

  @Column({ name: 'price_variant', type: 'text', nullable: true })
  priceVariant!: string | null;

  /** The charge a perpetual row was bought with. Unique; set exactly when `perpetual`. */
  @Column({ name: 'purchase_transaction_id', type: 'uuid', nullable: true, unique: true })
  purchaseTransactionId!: string | null;

  /**
   * TASK-092f · the units the price is billed at — Stripe's subscription item
   * `quantity`. The groups a per-group plan charges for (`planQuantity`); `1`
   * on every other plan.
   */
  @Column({ type: 'integer', default: 1 })
  quantity!: number;

  /**
   * TASK-092f · why the row costs nothing (`FREE_GRANTS`), or `null`. A
   * free-granted row has no provider behind it, so nothing renews, charges or
   * dunns it; each grant is taken once per account (a partial unique index).
   */
  @Column({ name: 'free_grant', type: 'text', nullable: true })
  freeGrant!: FreeGrant | null;

  /** TASK-324 · the listing an add-on was bought for; `null` is the account's own plan. */
  @Column({ name: 'business_id', type: 'uuid', nullable: true })
  businessId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  /**
   * `RESTRICT`, mirroring `user_subscriptions`: a plan with subscribers is
   * retired, never deleted, because deleting it would revoke a capability
   * somebody paid for.
   *
   * It is the one foreign key this module holds into another module's table,
   * and it is the same one `modules/entitlement` already holds — a shared
   * constraint on a shared fact, not a read of another module's rows.
   */
  @ManyToOne(() => Plan, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'plan_id' })
  plan?: Plan;
}

/**
 * P78 · the UUID an account's store purchases carry (StoreKit `appAccountToken`,
 * Play `obfuscatedAccountId`) — see the `StoreBilling` migration.
 */
@Entity({ name: 'store_accounts' })
export class StoreAccountRow {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'app_account_token', type: 'uuid', unique: true })
  appAccountToken!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
