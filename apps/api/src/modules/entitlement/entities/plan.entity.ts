/**
 * `plans` — PDD §5.2, PRD `PLAN-1`, feature map §29's "one plan builder for all
 * modes".
 *
 * PDD §5.2 abridges the row to
 * `(id, audience, name, price_json, interval, geo_pricing_json, trial_days, status)`;
 * feature map §29 names the rest of the builder's fields in prose — "description,
 * price, weekly/monthly/annual, geo pricing, trial, intro offers, add-ons,
 * upgrade path, grace period, tax" and "category & country eligibility" — and
 * the P14 prompt lists them as columns. They are columns here rather than a
 * `settings_json` blob because an administrator filters and sorts on most of
 * them, and because a blob makes "which plans have no price" a question nobody
 * can ask in `psql`.
 *
 * **`slug` is identity; `name` is a label.** A `plan` denial reports an
 * upgrade path, and a client caches it; renaming "Premium+" must not invalidate
 * that. The slug is set at creation from the catalogue and is not editable.
 *
 * **`is_default` is the Free tier.** `PLAN-1` names a Free consumer plan and a
 * Free page business plan, and every account of that audience holds it without
 * a `user_subscriptions` row — a row per user for a plan nobody bought would be
 * millions of rows encoding a constant. A partial unique index allows exactly
 * one per audience, so the resolver's "the default plan" is a lookup that
 * cannot return two answers.
 *
 * **A plan is never deleted.** `status = 'retired'` removes it from the price
 * list and leaves existing subscribers entitled; deleting the row would revoke
 * a capability somebody paid for, and would orphan the `entitlements` rows that
 * explain what they were paying for.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type {
  FeatureAudience,
  GeoPricing,
  IntroOffer,
  PlanInterval,
  PlanPrice,
  PlanQuantityRule,
  PlanStatus,
  PlanTax,
  StoreProducts,
} from '@jeiger/contracts';

@Entity({ name: 'plans' })
@Index('plans_audience_status_idx', ['audience', 'status'])
export class Plan {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  /** Stable identity, unique platform-wide. What an `upgradePath` names. */
  @Column({ type: 'text', unique: true })
  slug!: string;

  /** `consumer | business | organizer`; a CHECK constraint mirrors `FEATURE_AUDIENCES`. */
  @Column({ type: 'text' })
  audience!: FeatureAudience;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  /**
   * `{amount, currency}` in integer minor units (CLAUDE.md: never a float).
   *
   * Nullable because the catalogue seeds every plan as a `draft` with no price
   * — pricing is a commercial decision nobody has made — and because the
   * audience default is free by definition. A CHECK constraint refuses an
   * `active`, non-default plan with no price, so "sellable" is a database fact.
   */
  @Column({ name: 'price_json', type: 'jsonb', nullable: true })
  priceJson!: PlanPrice | null;

  /** `weekly | monthly | annual | lifetime`; CHECK-constrained. */
  @Column({ type: 'text' })
  interval!: PlanInterval;

  /** Country → price, overriding `price_json`. `{}` means one price everywhere. */
  @Column({ name: 'geo_pricing_json', type: 'jsonb', default: () => `'{}'::jsonb` })
  geoPricingJson!: GeoPricing;

  @Column({ name: 'trial_days', type: 'smallint', default: 0 })
  trialDays!: number;

  @Column({ name: 'intro_offer_json', type: 'jsonb', nullable: true })
  introOfferJson!: IntroOffer | null;

  /**
   * Plan ids that may be bought alongside this one.
   *
   * No foreign key: it is an array, and PostgreSQL cannot constrain the
   * elements of one. What keeps it honest is the builder, which checks every id
   * exists and shares this plan's audience before writing.
   */
  @Column({ name: 'addons_json', type: 'uuid', array: true, default: () => `'{}'::uuid[]` })
  addonsJson!: string[];

  /**
   * The plan a denial points at.
   *
   * `ON DELETE SET NULL` would be the obvious foreign key and there is none,
   * for the same reason as `addons_json`: a plan is never deleted, so the
   * dangling reference this would protect against cannot occur, and a self-
   * referencing FK on a table the seeder fills in one statement is a needless
   * ordering constraint.
   */
  @Column({ name: 'upgrade_path', type: 'uuid', nullable: true })
  upgradePath!: string | null;

  /** How long a failed renewal keeps entitling — the `grace` subscription status. */
  @Column({ name: 'grace_days', type: 'smallint', default: 0 })
  graceDays!: number;

  /** A tax *category*, never a rate: rates are `tax.default_rate_bps` and its overrides. */
  @Column({ name: 'tax_json', type: 'jsonb', nullable: true })
  taxJson!: PlanTax | null;

  /** Business categories this plan may be sold to. Empty means every category. */
  @Column({
    name: 'category_eligibility',
    type: 'uuid',
    array: true,
    default: () => `'{}'::uuid[]`,
  })
  categoryEligibility!: string[];

  /** ISO-3166-1 alpha-2. Empty means every country. */
  @Column({ name: 'country_eligibility', type: 'text', array: true, default: () => `'{}'::text[]` })
  countryEligibility!: string[];

  /** `PAY-1`'s Apple and Google product identifiers; P78 fills it. */
  @Column({ name: 'store_products_json', type: 'jsonb', nullable: true })
  storeProductsJson!: StoreProducts | null;

  /** `draft | active | retired`; CHECK-constrained. Seeded `draft`. */
  @Column({ type: 'text', default: 'draft' })
  status!: PlanStatus;

  /** The audience's free tier. At most one per audience, enforced by a partial unique index. */
  @Column({ name: 'is_default', type: 'boolean', default: false })
  isDefault!: boolean;

  /** TASK-092f · how the price is multiplied; `null` is a flat plan (`PlanQuantityRuleSchema`). */
  @Column({ name: 'quantity_rule_json', type: 'jsonb', nullable: true })
  quantityRuleJson!: PlanQuantityRule | null;

  /** TASK-092f · free for an account that has never held an organizer subscription. */
  @Column({ name: 'first_time_free', type: 'boolean', default: false })
  firstTimeFree!: boolean;

  /**
   * Nullable for the same reason as `feature_flags.updated_by`: the seed writes
   * these rows and no human did that, and naming a system user that does not
   * exist in `users` would be a lie the audit log then repeats.
   */
  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
