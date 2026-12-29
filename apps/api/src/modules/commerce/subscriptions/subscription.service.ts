/**
 * The subscription lifecycle — `PLAN-3` in full: "renewals, cancellation
 * reasons, upgrades/downgrades, refunds, failed-payment recovery, purchase
 * history", plus feature map §29's "grace period" and "snooze keeps
 * subscription".
 *
 * ## The two-row rule
 *
 * Every state change writes **two** rows in two modules, in this order:
 *
 * 1. `billing_subscriptions` here — Stripe ids, the cancellation reason, the
 *    dunning counter, the snooze window;
 * 2. `user_subscriptions` through `SUBSCRIPTION_WRITER` — the projection
 *    `modules/entitlement` resolves capabilities from, which publishes
 *    `subscription.changed` and therefore drops the account's entitlement
 *    cache.
 *
 * The order matters and is always this one. If step 2 fails, the account keeps
 * the entitlement it had for at most `entitlement.cache_ttl_seconds` and the
 * next webhook re-projects; if the order were reversed, a failure between them
 * would leave `user_subscriptions` claiming something `billing_subscriptions`
 * has no record of, and nothing would ever correct it.
 *
 * ## Stripe is the authority on *when*, JEIGER on *whether*
 *
 * This service does not decide that a renewal succeeded — `invoice.paid` does.
 * It does not decide that a subscription lapsed —
 * `customer.subscription.deleted` does. What it decides is whether somebody may
 * subscribe at all (frozen payments, plan eligibility, coupon validity) and
 * what JEIGER's own state should become given what Stripe says. Every method
 * here that changes Stripe re-projects from Stripe's answer rather than from
 * what it asked for.
 *
 * ## Upgrade and downgrade are one verb
 *
 * `changePlan` handles both. The difference between them is which plan costs
 * more, which is `PLAN_PRICING`'s answer rather than the client's, and how it
 * is billed is `billing.proration_behavior` — a policy, not a per-request
 * choice. A client that could pass its own proration behaviour could grant
 * itself a free upgrade.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  introDiscountOf,
  subscriptionStatusFromStripe,
  type BillingSubscription,
  type CancelSubscriptionInput,
  type CreateSubscriptionInput,
  type ListingPlans,
  type ListingSubscription,
  type SubscriptionStatus,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  PLAN_PRICING,
  type PlanPricingPort,
  type ResolvedPlanPrice,
} from '../../entitlement/subscriptions/plan-pricing.port.js';
import {
  SUBSCRIPTION_WRITER,
  type SubscriptionWriterPort,
} from '../../entitlement/subscriptions/subscription-writer.port.js';
import { BillingService } from '../billing/billing.service.js';
import { CouponService } from '../coupons/coupon.service.js';
import {
  STRIPE_GATEWAY,
  type GatewaySubscription,
  type StripeGatewayPort,
} from '../stripe/stripe.gateway.js';
import { OrganizerSeatsService } from './organizer-seats.service.js';
import { SubscriptionAttributionService } from './subscription-attribution.service.js';
import {
  PLAN_IN_FORCE,
  type PlanInForcePort,
} from '../../entitlement/subscriptions/plan-in-force.port.js';
import {
  SubscriptionStore,
  toBillingSubscription,
  toListingSubscription,
} from './subscription.store.js';

/** A refusal the controller renders as a 400, 402, 403, 409 or 503. */
export class SubscriptionRejectedError extends Error {
  constructor(
    readonly reason:
      | 'payments_frozen'
      | 'not_configured'
      | 'unknown_plan'
      | 'not_sellable'
      | 'already_subscribed'
      | 'no_payment_method'
      | 'coupon'
      | 'not_found'
      | 'same_plan'
      | 'snooze_too_long'
      | 'card_declined'
      | 'managed_by_store'
      // TASK-092b · a lifetime plan is bought, not subscribed to; a perpetual row
      // has nothing to cancel, pause or re-price; only it has a self-service refund.
      | 'one_off_plan'
      | 'recurring_plan'
      | 'not_renewing'
      | 'not_refundable'
      | 'window_closed',
    message: string,
    readonly detail: string | null = null,
  ) {
    super(message);
    this.name = 'SubscriptionRejectedError';
  }
}

@Injectable()
export class SubscriptionService {
  private readonly logger = new Logger(SubscriptionService.name);

  constructor(
    private readonly store: SubscriptionStore,
    private readonly billing: BillingService,
    private readonly coupons: CouponService,
    private readonly config: ConfigStore,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    @Inject(PLAN_PRICING) private readonly pricing: PlanPricingPort,
    @Inject(SUBSCRIPTION_WRITER) private readonly writer: SubscriptionWriterPort,
    private readonly seats: OrganizerSeatsService,
    // TASK-092g · optional so the suites that build the service by hand keep
    // working; without it nothing is attributed, exactly as before.
    @Optional() private readonly attribution?: SubscriptionAttributionService,
    // TASK-324 · which plans are add-ons. Optional for the same suites; without
    // it no plan can be bought for a listing.
    @Optional() @Inject(PLAN_IN_FORCE) private readonly plans?: PlanInForcePort,
  ) {}

  /** Feature map §29's "purchase history" — everything the account has held. */
  async historyFor(userId: string): Promise<readonly BillingSubscription[]> {
    return (await this.store.listFor(userId)).map(toBillingSubscription);
  }

  /**
   * Subscribe.
   *
   * The order of the seven steps is the order in which each can fail cheaply:
   * refuse a frozen account before a round trip, resolve the plan before the
   * customer, validate the coupon before Stripe is asked to apply it, and reach
   * Stripe last — because everything after the provider call has to be true
   * whatever happens, since by then somebody's card has been charged.
   */
  async subscribe(args: {
    readonly userId: string;
    readonly input: CreateSubscriptionInput;
    readonly region?: string | undefined;
    readonly idempotencyKey?: string | undefined;
    /**
     * TASK-324 · the listing an add-on is bought for. The caller has already
     * been checked as somebody who may spend for it; the plan is checked here.
     */
    readonly businessId?: string | undefined;
  }): Promise<BillingSubscription> {
    const { userId, input } = args;
    const businessId = args.businessId;

    // 1. Enforcement, first and cheapest. `RESTRICTIONS` fails closed.
    await this.billing.assertNotFrozen(userId);

    // 2. The plan, and what it costs this buyer here (TASK-092c: the price
    //    book, including their price-test variant).
    const plan = await this.resolvePlan(input.planId, args.region, userId);
    assertRecurring(plan);
    if (businessId !== undefined) await this.assertListingAddOn(plan);

    // TASK-092f · feature map §39's "Starter free-for-first-time": no provider,
    // no card, no coupon — and so no need for a payment provider to exist.
    if (
      businessId === undefined &&
      plan.firstTimeFree &&
      (await this.seats.isFirstTimeOrganizer(userId))
    ) {
      return this.grantFree(userId, plan, args.region);
    }
    this.billing.assertConfigured();

    // 3. One live subscription per account per plan. The database enforces it
    //    too (a partial unique index); this turns the race into a 409 rather
    //    than a constraint violation — but only after Stripe has been asked,
    //    which is why the pre-check exists as well.
    //    TASK-324: for a listing it is one per listing per plan, whoever pays.
    const live =
      businessId === undefined
        ? await this.store.findLive(userId, plan.planId)
        : await this.store.findLiveForListing(businessId, plan.planId);
    if (live !== null) {
      throw new SubscriptionRejectedError(
        'already_subscribed',
        businessId === undefined
          ? 'That plan is already active on this account.'
          : 'That add-on is already active on this listing.',
      );
    }

    // 4. The customer and the method to bill.
    const customerId = await this.billing.ensureCustomer(userId, args.region);
    const paymentMethodId =
      input.paymentMethodId == null
        ? await this.billing.defaultMethodProviderId(userId)
        : await this.billing.providerIdFor(userId, input.paymentMethodId);

    if (paymentMethodId === null && plan.trialDays === 0) {
      // A trial can start without a card; a charge cannot.
      throw new SubscriptionRejectedError(
        'no_payment_method',
        'Save a payment method before subscribing.',
      );
    }

    // 5. The coupon, validated then claimed. Two steps, so a validation from a
    //    checkout form does not consume a redemption.
    const coupon =
      input.couponCode == null
        ? null
        : await this.claimCoupon(input.couponCode, userId, plan, args.region);

    // 5b. TASK-092g · the "remove ads" prompt that brought them, when it counts.
    //     Never throws: attribution must not cost anybody their upgrade.
    const adPrompt =
      this.attribution === undefined
        ? null
        : await this.attribution.resolvePrompt(userId, plan.planId, input.adPromptId);

    // 6. Stripe. `idempotencyKey` reaches the provider as well as the platform's
    //    own interceptor — two different guarantees, both needed.
    //
    //    TASK-092c: the recurring price is the **list** price. An intro offer is
    //    a repeating discount on it for the offer's periods — before this, the
    //    intro amount was the Stripe price itself, so an intro subscriber paid
    //    the intro price for ever.
    const price = await this.stripe.ensurePrice({
      planId: plan.planId,
      planName: plan.name,
      amount: plan.listAmount,
      currency: plan.currency,
      interval: plan.interval,
    });
    const intro = await this.introCoupon(plan);
    // TASK-092f · a per-group plan is sold at the groups the buyer runs now;
    // every later group change is a recount (`OrganizerSeatsService`).
    const quantity = await this.seats.quantityFor(userId, plan.quantityRule);

    const couponIds = [intro, coupon?.stripeCouponId ?? null].filter(
      (id): id is string => id !== null,
    );
    const remote = await this.stripe.createSubscription({
      customerId,
      priceId: price.id,
      ...(quantity === 1 ? {} : { quantity }),
      ...(paymentMethodId === null ? {} : { paymentMethodId }),
      ...(couponIds.length === 0 ? {} : { couponIds }),
      ...(plan.trialDays === 0 ? {} : { trialDays: plan.trialDays }),
      ...(args.idempotencyKey === undefined ? {} : { idempotencyKey: args.idempotencyKey }),
      metadata: {
        jeiger_user_id: userId,
        jeiger_plan_id: plan.planId,
        ...(businessId === undefined ? {} : { jeiger_business_id: businessId }),
        ...(plan.priceTest === null
          ? {}
          : {
              jeiger_price_test: plan.priceTest.testId,
              jeiger_price_variant: plan.priceTest.variant,
            }),
      },
    });

    // 7. Both rows, in the fixed order.
    const row = await this.store.create({
      userId,
      planId: plan.planId,
      status: this.statusOf(remote, null),
      stripeSubscriptionId: remote.id,
      stripeCustomerId: customerId,
      currentPeriodStart: remote.currentPeriodStart,
      currentPeriodEnd: remote.currentPeriodEnd,
      trialEndsAt: remote.trialEnd,
      couponId: coupon?.couponId ?? null,
      currency: plan.currency,
      region: args.region ?? null,
      // TASK-092c · the terms it was sold on, so a test's results count sales.
      priceRowId: plan.priceRowId,
      priceTestId: plan.priceTest?.testId ?? null,
      priceVariant: plan.priceTest?.variant ?? null,
      quantity,
      businessId: businessId ?? null,
    });
    await this.attribution?.record(row.id, { surface: input.surface, prompt: adPrompt });

    await this.project(row.id);
    return toBillingSubscription((await this.store.findById(row.id)) ?? row);
  }

  /**
   * TASK-092f · a first-time organizer's free plan (q813, q814).
   *
   * A web row with no provider behind it: nothing renews it, charges it or
   * dunns it, and it entitles until it is cancelled. The database takes the
   * grant **once per account** (`billing_subscriptions_free_grant_once`), so
   * two tabs racing for it end as one row and one 409.
   */
  private async grantFree(
    userId: string,
    plan: ResolvedPlanPrice,
    region: string | undefined,
  ): Promise<BillingSubscription> {
    let row;
    try {
      row = await this.store.create({
        userId,
        planId: plan.planId,
        status: 'active',
        stripeSubscriptionId: null,
        stripeCustomerId: null,
        currentPeriodStart: new Date(),
        currentPeriodEnd: null,
        trialEndsAt: null,
        couponId: null,
        currency: plan.currency,
        region: region ?? null,
        priceRowId: plan.priceRowId,
        freeGrant: 'first_time_organizer',
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new SubscriptionRejectedError(
          'already_subscribed',
          'The free plan for first-time organizers has already been taken on this account.',
        );
      }
      throw error;
    }
    await this.project(row.id);
    return toBillingSubscription((await this.store.findById(row.id)) ?? row);
  }

  /**
   * Upgrade or downgrade — feature map §29's "upgrades/downgrades".
   *
   * One verb, because the direction is a consequence of the two prices rather
   * than a thing the client declares, and because proration is a policy the
   * request may not override.
   */
  async changePlan(args: {
    readonly userId: string;
    readonly subscriptionId: string;
    readonly planId: string;
    readonly region?: string | undefined;
  }): Promise<BillingSubscription> {
    const existing = await this.ownedAtStripe(args.userId, args.subscriptionId);
    assertBilled(existing);
    // `!= null`: a row read before the column existed in a fixture has no such field.
    if (existing.businessId != null) {
      // TASK-324 · an add-on is one plan on one listing: it is cancelled and
      // another bought, never turned into a different plan (which could be a
      // base plan, and a base plan is the account's).
      throw new SubscriptionRejectedError(
        'not_sellable',
        'An add-on cannot be changed to another plan. Cancel it and add the one you want.',
      );
    }
    if (existing.planId === args.planId) {
      throw new SubscriptionRejectedError(
        'same_plan',
        'That is already the plan on this subscription.',
      );
    }
    if (existing.stripeSubscriptionId === null) {
      throw new SubscriptionRejectedError(
        'not_configured',
        'This subscription is not held at a payment provider and cannot be changed here.',
      );
    }

    await this.billing.assertNotFrozen(args.userId);
    this.billing.assertConfigured();

    const plan = await this.resolvePlan(args.planId, args.region, args.userId);
    assertRecurring(plan);
    const prorationBehavior = await this.config.get('billing.proration_behavior', {
      planId: args.planId,
    });

    // TASK-092c: the list price. An intro offer is for somebody joining, not
    // somebody moving between plans.
    const price = await this.stripe.ensurePrice({
      planId: plan.planId,
      planName: plan.name,
      amount: plan.listAmount,
      currency: plan.currency,
      interval: plan.interval,
    });

    // TASK-092f · always sent: Stripe resets an item's quantity to 1 when its
    // price changes unless a quantity is given.
    const quantity = await this.seats.quantityFor(args.userId, plan.quantityRule);
    const remote = await this.stripe.changeSubscription({
      subscriptionId: existing.stripeSubscriptionId,
      priceId: price.id,
      prorationBehavior,
      quantity,
    });

    await this.store.patch(existing.id, {
      planId: plan.planId,
      // The new price was resolved for this country, so its renewals are sold here.
      ...(args.region === undefined ? {} : { region: args.region }),
      priceRowId: plan.priceRowId,
      priceTestId: plan.priceTest?.testId ?? null,
      priceVariant: plan.priceTest?.variant ?? null,
      quantity,
      status: this.statusOf(remote, existing.graceEndsAt),
      currentPeriodStart: remote.currentPeriodStart,
      currentPeriodEnd: remote.currentPeriodEnd,
    });

    await this.project(existing.id);
    return toBillingSubscription((await this.store.findById(existing.id)) ?? existing);
  }

  /**
   * Cancel, with a reason (`PLAN-3`).
   *
   * `immediate: false` — the default — keeps the capability until the period
   * the subscriber already paid for ends, which is what "cancel" means
   * everywhere it is offered without qualification. Immediate cancellation is
   * the finance console's path and refunds; a subscriber choosing it here gets
   * the same end date, so nobody can accidentally throw away three weeks they
   * paid for.
   */
  async cancel(args: {
    readonly userId: string;
    readonly subscriptionId: string;
    readonly input: CancelSubscriptionInput;
  }): Promise<BillingSubscription> {
    const existing = await this.ownedAtStripe(args.userId, args.subscriptionId);

    if (existing.stripeSubscriptionId !== null && this.stripe.isConfigured()) {
      const remote = await this.stripe.cancelSubscription(
        existing.stripeSubscriptionId,
        !args.input.immediate,
      );
      await this.store.patch(existing.id, {
        cancelAtPeriodEnd: remote.cancelAtPeriodEnd,
        status: subscriptionStatusFromStripe(remote.status, {
          graceEndsAt: existing.graceEndsAt,
        }),
        currentPeriodEnd: remote.currentPeriodEnd,
      });
    }

    await this.store.patch(existing.id, {
      cancelReason: args.input.reason,
      cancelComment: args.input.comment ?? null,
      cancelledAt: new Date(),
      // The retry schedule is abandoned: a cancelled subscription must not keep
      // being dunned, which is the most common complaint about a billing system
      // that treats the two states independently.
      nextRetryAt: null,
      dunningAttempt: 0,
      // TASK-092f · a free row has no period to run to the end of: it ends now.
      ...(args.input.immediate || existing.freeGrant !== null
        ? { status: 'cancelled' as SubscriptionStatus }
        : {}),
    });

    await this.project(existing.id);
    return toBillingSubscription((await this.store.findById(existing.id)) ?? existing);
  }

  /**
   * Snooze — feature map §29's "snooze keeps subscription".
   *
   * Billing pauses and the entitlement stays: `subscriptionStatusFromStripe`
   * maps Stripe's `paused` to `grace`, which is the one JEIGER status that
   * means "still entitled, not currently billing". Bounded by
   * `billing.snooze_max_days`, because an unbounded pause is a free plan with
   * extra steps.
   */
  async snooze(args: {
    readonly userId: string;
    readonly subscriptionId: string;
    readonly days: number;
  }): Promise<BillingSubscription> {
    const existing = await this.ownedAtStripe(args.userId, args.subscriptionId);
    assertBilled(existing);
    const max = await this.config.get('billing.snooze_max_days', { planId: existing.planId });
    if (args.days > max) {
      throw new SubscriptionRejectedError(
        'snooze_too_long',
        `Billing can be paused for at most ${max} days.`,
      );
    }

    const resumesAt = new Date(Date.now() + args.days * 24 * 60 * 60 * 1_000);

    if (existing.stripeSubscriptionId !== null && this.stripe.isConfigured()) {
      const remote = await this.stripe.pauseSubscription(existing.stripeSubscriptionId, resumesAt);
      await this.store.patch(existing.id, {
        status: subscriptionStatusFromStripe(remote.status, { graceEndsAt: resumesAt }),
      });
    } else {
      await this.store.patch(existing.id, { status: 'grace' });
    }

    await this.store.patch(existing.id, { snoozedUntil: resumesAt, graceEndsAt: resumesAt });
    await this.project(existing.id);
    return toBillingSubscription((await this.store.findById(existing.id)) ?? existing);
  }

  /** End a snooze early. */
  async resume(args: {
    readonly userId: string;
    readonly subscriptionId: string;
  }): Promise<BillingSubscription> {
    const existing = await this.ownedAtStripe(args.userId, args.subscriptionId);
    assertBilled(existing);

    if (existing.stripeSubscriptionId !== null && this.stripe.isConfigured()) {
      const remote = await this.stripe.resumeSubscription(existing.stripeSubscriptionId);
      await this.store.patch(existing.id, {
        status: subscriptionStatusFromStripe(remote.status, { graceEndsAt: null }),
        currentPeriodEnd: remote.currentPeriodEnd,
      });
    } else {
      await this.store.patch(existing.id, { status: 'active' });
    }

    await this.store.patch(existing.id, { snoozedUntil: null, graceEndsAt: null });
    await this.project(existing.id);
    return toBillingSubscription((await this.store.findById(existing.id)) ?? existing);
  }

  /**
   * Project `billing_subscriptions` onto `user_subscriptions`.
   *
   * The second half of the two-row rule, and the only place this module reaches
   * `modules/entitlement`. A projection that fails is logged and not rethrown:
   * the commerce row is committed and correct, the next webhook re-projects,
   * and the entitlement cache is wrong for at most its TTL. Throwing here would
   * fail a request whose money has already moved.
   */
  async project(subscriptionId: string): Promise<void> {
    const row = await this.store.findById(subscriptionId);
    if (row === null) return;

    try {
      await this.writer.project({
        userId: row.userId,
        planId: row.planId,
        status: row.status,
        renewsAt:
          row.cancelAtPeriodEnd || row.currentPeriodEnd === null
            ? null
            : row.currentPeriodEnd.toISOString(),
        // TASK-092b · a perpetual row ends only when its charge is taken back.
        endsAt: row.perpetual
          ? row.status === 'active'
            ? null
            : row.updatedAt.toISOString()
          : endsAtFor(row.status, row),
        // P78: a store row projects under its store and the store's own id, so
        // `(store, external_id)` is the same key whichever path wrote it.
        store: row.store,
        externalId:
          row.store === 'web'
            ? (row.stripeSubscriptionId ?? row.id)
            : (row.storeOriginalId ?? row.id),
        businessId: row.businessId ?? null,
      });
    } catch (error) {
      this.logger.error(
        `failed to project subscription ${subscriptionId} onto user_subscriptions: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /* ------------------------------------------------ TASK-324 · one listing's add-ons */

  /** The plans that may be bought for a listing, and what it holds now. */
  async listingPlans(businessId: string, callerId: string): Promise<ListingPlans> {
    const [addOnPlanIds, held] = await Promise.all([
      this.plans?.listingAddOnPlanIds('business') ?? [],
      this.store.listLiveForListing(businessId),
    ]);
    return { addOnPlanIds, held: held.map((row) => toListingSubscription(row, callerId)) };
  }

  /**
   * Cancel a listing's add-on, by anybody who may spend for the listing — not
   * only the member whose card pays, who may have left the business.
   */
  async cancelForListing(args: {
    readonly businessId: string;
    readonly subscriptionId: string;
    readonly callerId: string;
    readonly input: CancelSubscriptionInput;
  }): Promise<ListingSubscription> {
    const row = await this.store.findForListing(args.subscriptionId, args.businessId);
    if (row === null) {
      throw new SubscriptionRejectedError('not_found', 'There is no such add-on on this listing.');
    }
    await this.cancel({ userId: row.userId, subscriptionId: row.id, input: args.input });
    return toListingSubscription((await this.store.findById(row.id)) ?? row, args.callerId);
  }

  /** One subscription as that listing's, or `null`. The controller's read-back. */
  listingRow(businessId: string, subscriptionId: string) {
    return this.store.findForListing(subscriptionId, businessId);
  }

  /** A plan bought for a listing must be one an active plan names as an add-on. */
  private async assertListingAddOn(plan: ResolvedPlanPrice): Promise<void> {
    const allowed =
      plan.audience === 'business'
        ? ((await this.plans?.listingAddOnPlanIds('business')) ?? [])
        : [];
    if (!allowed.includes(plan.planId)) {
      throw new SubscriptionRejectedError(
        'not_sellable',
        'That plan cannot be added to one listing.',
      );
    }
  }

  /** Used by the webhook handlers, which own the provider's view of the truth. */
  findByStripeId(stripeSubscriptionId: string) {
    return this.store.findByStripeId(stripeSubscriptionId);
  }

  /**
   * `owned`, for the four verbs only Stripe can carry out (P78). A store
   * subscription is a billing agreement between the subscriber and Apple or
   * Google: JEIGER cannot cancel, pause or re-price it, and a local "cancelled"
   * would stop the entitlement while the store kept charging.
   */
  private async ownedAtStripe(userId: string, subscriptionId: string) {
    const row = await this.owned(userId, subscriptionId);
    if (row.perpetual) {
      // TASK-092b · a lifetime purchase has no period to end, no billing to
      // pause and no price to change. A local "cancelled" would throw away
      // something paid for once; its one verb is the refund.
      throw new SubscriptionRejectedError(
        'not_renewing',
        'A lifetime purchase does not renew, so it cannot be cancelled, paused or changed.',
      );
    }
    if (row.store !== 'web') {
      throw new SubscriptionRejectedError(
        'managed_by_store',
        row.store === 'apple'
          ? 'This subscription is managed in the App Store.'
          : 'This subscription is managed in Google Play.',
        row.store,
      );
    }
    return row;
  }

  private async owned(userId: string, subscriptionId: string) {
    const row = await this.store.findOwned(subscriptionId, userId);
    if (row === null) {
      // A 404 rather than a 403 for somebody else's subscription: telling a
      // caller that an id exists but is not theirs is an enumeration oracle.
      throw new SubscriptionRejectedError('not_found', 'There is no such subscription.');
    }
    return row;
  }

  private async resolvePlan(
    planId: string,
    region: string | undefined,
    userId: string,
  ): Promise<ResolvedPlanPrice> {
    const plan = await this.pricing.quote(planId, { country: region, platform: 'web', userId });
    if (plan === null) {
      throw new SubscriptionRejectedError(
        'not_sellable',
        'That plan cannot be subscribed to from here.',
      );
    }
    return plan;
  }

  /**
   * TASK-092c · the Stripe coupon that charges an intro offer: the list price
   * less the intro price, for the offer's periods expressed in months. Keyed by
   * everything that decides it, so every subscriber on the same offer shares
   * one Stripe coupon. `null` when there is no offer (or Stripe is not set up —
   * `assertConfigured` has already refused that on this path).
   */
  private async introCoupon(plan: ResolvedPlanPrice): Promise<string | null> {
    if (plan.introAmount === null) return null;
    const discount = introDiscountOf(
      {
        amount: plan.listAmount,
        currency: plan.currency,
        intro: { amount: plan.introAmount, periods: plan.introPeriods },
      },
      plan.interval,
    );
    if (discount === null) return null;
    return this.stripe.ensureCoupon({
      id: `jeiger_intro_${plan.planId}_${discount.currency}_${discount.amountOff}_${discount.months}m`,
      name: `${plan.name} intro offer`,
      kind: 'fixed',
      value: discount.amountOff,
      currency: plan.currency,
      duration: 'repeating',
      durationInMonths: discount.months,
    });
  }

  private async claimCoupon(
    code: string,
    userId: string,
    plan: ResolvedPlanPrice,
    country: string | undefined,
  ): Promise<{ couponId: string; stripeCouponId: string | null }> {
    const check = await this.coupons.validate({
      code,
      userId,
      planId: plan.planId,
      interval: plan.interval,
      ...(country === undefined ? {} : { country }),
    });
    if (!check.ok) {
      throw new SubscriptionRejectedError('coupon', 'That code cannot be used here.', check.reason);
    }

    const claimed = await this.coupons.redeem({
      coupon: check.coupon,
      userId,
      billingSubscriptionId: null,
      interval: plan.interval,
    });
    if (claimed === null) {
      // Somebody took the last redemption between the check and here.
      throw new SubscriptionRejectedError('coupon', 'That code has just run out.', 'exhausted');
    }
    return { couponId: check.coupon.id, stripeCouponId: claimed.stripeCouponId };
  }

  /**
   * The JEIGER status for what Stripe answered, given the plan's grace window.
   *
   * A method rather than a bare call so the two places that need it cannot
   * disagree about which window to pass — `grace` versus `past_due` is the
   * difference between an account that still has its capabilities and one that
   * does not.
   */
  private statusOf(remote: GatewaySubscription, graceEndsAt: Date | null): SubscriptionStatus {
    return subscriptionStatusFromStripe(remote.status, { graceEndsAt });
  }
}

/**
 * TASK-092b · a lifetime plan is sold by `LifetimePurchaseService` as one
 * payment: Stripe refuses `subscriptions.create` (and a plan change) onto a
 * price with no `recurring`, so the refusal here is the clear one rather than
 * the provider's.
 */
/**
 * TASK-092f · a free-granted row is not billed, so pausing it, resuming it or
 * re-pricing it means nothing; moving to another plan is subscribing to it and
 * cancelling this one. The lifetime row's refusal, for the same reason.
 */
function assertBilled(row: { readonly freeGrant: string | null }): void {
  if (row.freeGrant !== null) {
    throw new SubscriptionRejectedError(
      'not_renewing',
      'A free plan is not billed, so it cannot be paused or changed. Subscribe to the new plan and cancel this one.',
    );
  }
}

/** PostgreSQL's unique violation, raw or as TypeORM wraps it. */
function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const direct = (error as { code?: unknown }).code;
  const driver = (error as { driverError?: { code?: unknown } }).driverError?.code;
  return direct === '23505' || driver === '23505';
}

function assertRecurring(plan: ResolvedPlanPrice): void {
  if (plan.interval === 'lifetime') {
    throw new SubscriptionRejectedError(
      'one_off_plan',
      'That plan is bought once rather than subscribed to.',
      'lifetime',
    );
  }
}

/**
 * When a non-entitling-forever status stops entitling.
 *
 * `user_subscriptions.ends_at` is what the resolver treats as a hard stop
 * whatever the status says, so a missed lifecycle job cannot leave a capability
 * granted. It is the grace window for `grace`, the trial end for `trialing`,
 * and the paid-for period's end for a cancellation that has not taken effect
 * yet.
 */
function endsAtFor(
  status: SubscriptionStatus,
  row: {
    graceEndsAt: Date | null;
    trialEndsAt: Date | null;
    currentPeriodEnd: Date | null;
    cancelAtPeriodEnd: boolean;
    cancelledAt: Date | null;
  },
): string | null {
  if (status === 'grace') return row.graceEndsAt?.toISOString() ?? null;
  if (status === 'trialing') return row.trialEndsAt?.toISOString() ?? null;
  if (row.cancelAtPeriodEnd) return row.currentPeriodEnd?.toISOString() ?? null;
  if (status === 'cancelled' || status === 'expired') {
    return (row.currentPeriodEnd ?? row.cancelledAt)?.toISOString() ?? null;
  }
  return null;
}
