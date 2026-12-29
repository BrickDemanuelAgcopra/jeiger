/**
 * The ads module's rows (P79 · `ADS-1`, `ADS-2`; migration
 * `1789006000000-CreateAds`). `bigint` columns are strings, the TypeORM
 * convention every money column in this repository follows; the stores convert
 * at the edge so no service does arithmetic on a string.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  AdActor,
  AdAdvertiserStatus,
  AdBidModel,
  AdCampaignKind,
  AdCampaignStatus,
  AdContractBillingStatus,
  AdContractStatus,
  AdEnterpriseCampaignProduct,
  AdInvoicePeriod,
  AdCta,
  AdInvoiceStatus,
  AdObjective,
  AdPacingMode,
  AdPlacement,
  AdPromotionKind,
  AdReviewReason,
  AdReviewStatus,
  AdSubjectType,
  AdTargeting,
  EnterpriseAdProduct,
  EnterprisePricing,
} from '@jeiger/contracts';

@Entity({ name: 'advertisers' })
export class AdvertiserRow {
  @PrimaryColumn({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ name: 'billing_user_id', type: 'uuid', nullable: true })
  billingUserId!: string | null;

  @Column({ type: 'text', default: 'active' })
  status!: AdAdvertiserStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'ad_packages' })
export class AdPackageRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text', unique: true })
  code!: string;

  @Column({ type: 'text' })
  kind!: AdPromotionKind;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ name: 'duration_days', type: 'int' })
  durationDays!: number;

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'ad_package_prices' })
export class AdPackagePriceRow {
  @PrimaryColumn({ name: 'package_id', type: 'uuid' })
  packageId!: string;

  /**
   * With `package_id`, the logical key — the table's unique index treats NULL
   * (the global price) as one value. Not a TypeORM primary column because a
   * primary may not be null; the store reads these rows and writes them with
   * SQL, never through `save`.
   */
  @Column({ type: 'char', length: 2, nullable: true })
  country!: string | null;

  @Column({ type: 'char', length: 3 })
  currency!: string;

  @Column({ name: 'amount_minor', type: 'bigint' })
  amountMinor!: string;
}

@Entity({ name: 'ad_campaigns' })
export class AdCampaignRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /**
   * The advertiser, when the buyer is a business.
   *
   * `ad_campaigns_owner_check` is "at most one owner, and a row with **none**
   * has been cancelled" rather than a plain exclusive-or: `AUTH-6` cannot
   * delete an organizer's row (the append-only transition log references it),
   * so erasure cancels the boost and then detaches. `campaignOwnerOf` is the
   * one reader of the pair, and it answers `null` for exactly that row.
   */
  @Column({ name: 'business_id', type: 'uuid', nullable: true })
  businessId!: string | null;

  /**
   * The organizer, when the buyer is a person (P87a · `EVT-10`).
   *
   * Only ever an `event_boost` of an event they organize, which a second CHECK
   * says. There is no `advertisers` row behind it and never an invoice: an
   * organizer's boost is prepaid on-session with their own card, the way a gift
   * or a ticket is.
   */
  @Column({ name: 'organizer_user_id', type: 'uuid', nullable: true })
  organizerUserId!: string | null;

  /** P101c · the third owner: an organization advertising under its contract (ADR-143). */
  @Column({ name: 'organization_id', type: 'uuid', nullable: true })
  organizationId!: string | null;

  /** P101c · the contract line an `enterprise` campaign is priced and capped by. */
  @Column({ name: 'contract_line_id', type: 'uuid', nullable: true })
  contractLineId!: string | null;

  @Column({ name: 'enterprise_product', type: 'text', nullable: true })
  enterpriseProduct!: AdEnterpriseCampaignProduct | null;

  /** P101g · the audience an `enterprise` campaign is served to; `null` is everybody (ADR-145). */
  @Column({ name: 'audience_id', type: 'uuid', nullable: true })
  audienceId!: string | null;

  @Column({ type: 'text' })
  kind!: AdCampaignKind;

  @Column({ type: 'text' })
  status!: AdCampaignStatus;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text' })
  objective!: AdObjective;

  @Column({ name: 'subject_type', type: 'text' })
  subjectType!: AdSubjectType;

  @Column({ name: 'subject_id', type: 'uuid' })
  subjectId!: string;

  @Column({ type: 'text', array: true })
  placements!: AdPlacement[];

  @Column({ type: 'jsonb' })
  targeting!: AdTargeting;

  @Column({ name: 'bid_model', type: 'text', nullable: true })
  bidModel!: AdBidModel | null;

  @Column({ name: 'bid_minor', type: 'bigint', nullable: true })
  bidMinor!: string | null;

  @Column({ name: 'daily_budget_minor', type: 'bigint', nullable: true })
  dailyBudgetMinor!: string | null;

  @Column({ name: 'monthly_budget_minor', type: 'bigint', nullable: true })
  monthlyBudgetMinor!: string | null;

  @Column({ type: 'text', default: 'asap' })
  pacing!: AdPacingMode;

  @Column({ name: 'impressions_per_day', type: 'int', nullable: true })
  impressionsPerDay!: number | null;

  @Column({ name: 'clicks_per_day', type: 'int', nullable: true })
  clicksPerDay!: number | null;

  @Column({ type: 'char', length: 3 })
  currency!: string;

  @Column({ type: 'text' })
  timezone!: string;

  @Column({ type: 'char', length: 2, nullable: true })
  region!: string | null;

  @Column({ name: 'starts_at', type: 'timestamptz', nullable: true })
  startsAt!: Date | null;

  @Column({ name: 'ends_at', type: 'timestamptz', nullable: true })
  endsAt!: Date | null;

  @Column({ name: 'package_id', type: 'uuid', nullable: true })
  packageId!: string | null;

  @Column({ name: 'price_minor', type: 'bigint', nullable: true })
  priceMinor!: string | null;

  @Column({ name: 'duration_days', type: 'int', nullable: true })
  durationDays!: number | null;

  @Column({ name: 'payment_transaction_id', type: 'uuid', nullable: true })
  paymentTransactionId!: string | null;

  @Column({ type: 'text' })
  headline!: string;

  @Column({ type: 'text', nullable: true })
  body!: string | null;

  @Column({ name: 'image_media_id', type: 'uuid', nullable: true })
  imageMediaId!: string | null;

  @Column({ type: 'text' })
  cta!: AdCta;

  @Column({ name: 'review_status', type: 'text', default: 'pending' })
  reviewStatus!: AdReviewStatus;

  @Column({ name: 'review_note', type: 'text', nullable: true })
  reviewNote!: string | null;

  /** TASK-319 · why the creative was rejected; `null` when it was not, or before the reason was kept. */
  @Column({ name: 'review_reason', type: 'text', nullable: true })
  reviewReason!: AdReviewReason | null;

  /** `numeric(4,3)`, read as a string by the driver. */
  @Column({ type: 'numeric', precision: 4, scale: 3, default: 1 })
  quality!: string;

  @Column({ name: 'status_note', type: 'text', nullable: true })
  statusNote!: string | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'ad_campaign_transitions' })
export class AdCampaignTransitionRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'campaign_id', type: 'uuid' })
  campaignId!: string;

  @Column({ name: 'from_status', type: 'text', nullable: true })
  fromStatus!: AdCampaignStatus | null;

  @Column({ name: 'to_status', type: 'text' })
  toStatus!: AdCampaignStatus;

  @Column({ name: 'actor_type', type: 'text' })
  actorType!: AdActor;

  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId!: string | null;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  at!: Date;
}

@Entity({ name: 'ad_invoices' })
export class AdInvoiceRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** `null` on an organization's invoice (P101c): exactly one of the two is set. */
  @Column({ name: 'business_id', type: 'uuid', nullable: true })
  businessId!: string | null;

  @Column({ name: 'organization_id', type: 'uuid', nullable: true })
  organizationId!: string | null;

  /** The contract an organization's invoice was raised under. */
  @Column({ name: 'contract_id', type: 'uuid', nullable: true })
  contractId!: string | null;

  /** Net terms: when the charge is made. `null` is P79's charge-at-once. */
  @Column({ name: 'due_at', type: 'timestamptz', nullable: true })
  dueAt!: Date | null;

  /** The flat monthly fees inside `amountMinor`; the rest is metered spend. */
  @Column({ name: 'fees_minor', type: 'bigint', default: 0 })
  feesMinor!: string;

  /**
   * TASK-318 · what an ad credit bought back of this invoice's auction spend.
   * `amountMinor` is already net of it, so it is what is charged.
   */
  @Column({ name: 'credit_minor', type: 'bigint', default: 0 })
  creditMinor!: string;

  /** TASK-318 · when the daily run charges a declined card again (q516); `null` is never. */
  @Column({ name: 'next_retry_at', type: 'timestamptz', nullable: true })
  nextRetryAt!: Date | null;

  @Column({ name: 'billing_user_id', type: 'uuid', nullable: true })
  billingUserId!: string | null;

  @Column({ type: 'char', length: 3 })
  currency!: string;

  @Column({ name: 'period_start', type: 'date' })
  periodStart!: string;

  @Column({ name: 'period_end', type: 'date' })
  periodEnd!: string;

  @Column({ name: 'amount_minor', type: 'bigint' })
  amountMinor!: string;

  @Column({ name: 'spend_millis', type: 'bigint' })
  spendMillis!: string;

  /** TASK-106k · email send groups billed, exact (`price × recipients`). */
  @Column({ name: 'email_millis', type: 'bigint', default: 0 })
  emailMillis!: string;

  /** TASK-106k · `email_millis` rounded down: the email part of `amountMinor`. */
  @Column({ name: 'email_minor', type: 'bigint', default: 0 })
  emailMinor!: string;

  /** TASK-106k · syndicated network gross billed: the third part of `amountMinor`. */
  @Column({ name: 'syndicated_minor', type: 'bigint', default: 0 })
  syndicatedMinor!: string;

  /** TASK-106k · what of `syndicatedMinor` JEIGER owes the networks (settled off-platform). */
  @Column({ name: 'syndicated_share_minor', type: 'bigint', default: 0 })
  syndicatedShareMinor!: string;

  @Column({ type: 'text', default: 'pending' })
  status!: AdInvoiceStatus;

  @Column({ name: 'transaction_id', type: 'uuid', nullable: true })
  transactionId!: string | null;

  @Column({ type: 'int', default: 0 })
  attempts!: number;

  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError!: string | null;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'ad_daily_stats' })
export class AdDailyStatRow {
  @PrimaryColumn({ name: 'campaign_id', type: 'uuid' })
  campaignId!: string;

  @PrimaryColumn({ type: 'date' })
  day!: string;

  @PrimaryColumn({ type: 'text' })
  placement!: AdPlacement;

  @Column({ type: 'bigint', default: 0 })
  impressions!: string;

  @Column({ type: 'bigint', default: 0 })
  clicks!: string;

  @Column({ name: 'invalid_clicks', type: 'bigint', default: 0 })
  invalidClicks!: string;

  @Column({ name: 'spend_millis', type: 'bigint', default: 0 })
  spendMillis!: string;

  @Column({ type: 'bigint', default: 0 })
  leads!: string;

  @Column({ type: 'bigint', default: 0 })
  conversions!: string;

  @Column({ name: 'invoice_id', type: 'uuid', nullable: true })
  invoiceId!: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** P101c · an organization's enterprise contract (ADR-143). */
@Entity({ name: 'ad_contracts' })
export class AdContractRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'text', default: 'offered' })
  status!: AdContractStatus;

  @Column({ name: 'billing_status', type: 'text', default: 'active' })
  billingStatus!: AdContractBillingStatus;

  @Column({ type: 'char', length: 3 })
  currency!: string;

  @Column({ type: 'text' })
  timezone!: string;

  @Column({ name: 'invoice_period', type: 'text' })
  invoicePeriod!: AdInvoicePeriod;

  @Column({ name: 'net_days', type: 'int' })
  netDays!: number;

  @Column({ name: 'starts_on', type: 'date' })
  startsOn!: string;

  @Column({ name: 'ends_on', type: 'date', nullable: true })
  endsOn!: string | null;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ name: 'billing_user_id', type: 'uuid', nullable: true })
  billingUserId!: string | null;

  @Column({ name: 'accepted_by', type: 'uuid', nullable: true })
  acceptedBy!: string | null;

  @Column({ name: 'accepted_at', type: 'timestamptz', nullable: true })
  acceptedAt!: Date | null;

  @Column({ name: 'ended_by', type: 'uuid', nullable: true })
  endedBy!: string | null;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt!: Date | null;

  @Column({ name: 'end_note', type: 'text', nullable: true })
  endNote!: string | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'ad_contract_lines' })
export class AdContractLineRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'contract_id', type: 'uuid' })
  contractId!: string;

  @Column({ type: 'text' })
  product!: EnterpriseAdProduct;

  @Column({ type: 'text' })
  pricing!: EnterprisePricing;

  @Column({ name: 'price_minor', type: 'bigint' })
  priceMinor!: string;

  @Column({ name: 'daily_cap_minor', type: 'bigint', nullable: true })
  dailyCapMinor!: string | null;

  @Column({ name: 'location_ids', type: 'uuid', array: true, default: () => "'{}'" })
  locationIds!: string[];
}

/** A flat monthly line's month, billed once. */
@Entity({ name: 'ad_contract_fees' })
export class AdContractFeeRow {
  @PrimaryColumn({ name: 'contract_line_id', type: 'uuid' })
  contractLineId!: string;

  @PrimaryColumn({ type: 'char', length: 7 })
  month!: string;

  @Column({ name: 'amount_minor', type: 'bigint' })
  amountMinor!: string;

  @Column({ name: 'invoice_id', type: 'uuid' })
  invoiceId!: string;
}

export const ADS_ENTITIES = [
  AdvertiserRow,
  AdPackageRow,
  AdPackagePriceRow,
  AdCampaignRow,
  AdCampaignTransitionRow,
  AdInvoiceRow,
  AdDailyStatRow,
  AdContractRow,
  AdContractLineRow,
  AdContractFeeRow,
];
