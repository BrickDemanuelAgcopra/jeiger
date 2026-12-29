/**
 * `user_subscriptions(user_id, plan_id, status, renews_at, store, external_id)`
 * — PDD §5.2, PRD `PLAN-1`.
 *
 * An account may hold several at once: PDD §5.3 says "`User *..* Plan` via
 * `user_subscriptions`; effective entitlements = union of active plans +
 * add-ons", so this is a join table with state, not a column on `users`. A
 * consumer on Premium who also bought the Ads add-on has two rows and the
 * resolver merges both.
 *
 * **`user_id` has no foreign key**, for the reason `user_roles.user_id` has
 * none: `AUTH-6` erasure removes these rows through the data-rights registry,
 * not through a cascade, because `ErasureService` deletes the `users` row
 * *last* on purpose. A cascade would make this module's rows the one thing that
 * survives a partial erasure.
 *
 * **`status` decides entitlement, and `past_due` does not entitle.** Feature
 * map §29 lists "failed-payment recovery" as a lifecycle feature; a
 * subscription in dunning that still granted every capability would make
 * recovery optional. `grace` is the plan's own `grace_days` window and does
 * entitle. `subscriptionEntitles` in `@jeiger/contracts` is the single
 * statement of which is which, so `commerce` (P26) and this module cannot
 * disagree.
 *
 * **P14 writes these rows only from the admin console.** The lifecycle —
 * renewals, cancellation, upgrades, refunds, dunning — is `PLAN-3` and belongs
 * to P26, which owns Stripe and the store webhooks. What P14 needs is to
 * *read* them correctly and to invalidate a cache when they change.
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
import type { SubscriptionStatus, SubscriptionStore } from '@jeiger/contracts';

import { Plan } from './plan.entity.js';

@Entity({ name: 'user_subscriptions' })
@Index('user_subscriptions_user_status_idx', ['userId', 'status'])
@Index('user_subscriptions_plan_idx', ['planId'])
export class UserSubscriptionRow {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'plan_id', type: 'uuid' })
  planId!: string;

  /**
   * TASK-324 · the one listing this was bought for; `null` is the account's own
   * plan. A listing's row is read at that listing whoever paid for it.
   */
  @Column({ name: 'business_id', type: 'uuid', nullable: true })
  businessId!: string | null;

  /** `trialing | active | grace | past_due | cancelled | expired`; CHECK-constrained. */
  @Column({ type: 'text' })
  status!: SubscriptionStatus;

  /** Null for a lifetime plan and for a grant made from the console. */
  @Column({ name: 'renews_at', type: 'timestamptz', nullable: true })
  renewsAt!: Date | null;

  /**
   * When a `trialing`, `grace` or `cancelled` row stops entitling.
   *
   * Not in PDD §5.2's abridged column list and load-bearing anyway: without it
   * a cancelled subscription either entitles forever or stops the instant it is
   * cancelled, and neither is what "cancel at period end" means. The resolver
   * treats a past `ends_at` as not entitling whatever the status says, so a
   * missed lifecycle job cannot leave a capability granted.
   */
  @Column({ name: 'ends_at', type: 'timestamptz', nullable: true })
  endsAt!: Date | null;

  /** `web | apple | google | admin`; CHECK-constrained. */
  @Column({ type: 'text', default: 'web' })
  store!: SubscriptionStore;

  /** The provider's own id — a Stripe subscription, a store transaction. */
  @Column({ name: 'external_id', type: 'text', nullable: true })
  externalId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  /** `RESTRICT`: a plan with subscribers cannot be deleted, only retired. */
  @ManyToOne(() => Plan, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'plan_id' })
  plan?: Plan;
}
