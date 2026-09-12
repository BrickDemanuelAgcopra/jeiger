/**
 * `customer.subscription.*` — Stripe telling JEIGER what a subscription now is.
 *
 * This is the event that makes `PLAN-3`'s renewals real: nothing in JEIGER
 * decides that a period rolled over, and a scheduler that tried to would drift
 * from the thing actually billing. The handler's whole job is to write what
 * Stripe says into `billing_subscriptions` and re-project it onto
 * `user_subscriptions`, which publishes `subscription.changed` and drops the
 * account's entitlement cache — the chain TASK-026's first acceptance criterion
 * exercises end to end.
 *
 * ## Stripe's status is translated, never stored
 *
 * `subscriptionStatusFromStripe` is the single translation, and it takes the
 * plan's grace window — so a `past_due` subscription inside `plans.grace_days`
 * becomes `grace` (which entitles) and one past it becomes `past_due` (which
 * does not). That is feature map §29's "grace period", and it is the reason
 * this handler reads `PLAN_PRICING` rather than mapping the status alone.
 *
 * ## A subscription Stripe knows about and JEIGER does not is not an error
 *
 * It is logged and dropped. Creating a `billing_subscriptions` row from a
 * webhook would mean inventing a `plan_id` from a Stripe price, and a wrong
 * guess there grants somebody the wrong capabilities. The subscription was
 * created either in the Stripe dashboard (in which case an operator should
 * attach it deliberately) or by a JEIGER request that failed after the provider
 * call — which the reconciliation report surfaces.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { subscriptionStatusFromStripe } from '@jeiger/contracts';

import {
  PLAN_PRICING,
  type PlanPricingPort,
} from '../../../entitlement/subscriptions/plan-pricing.port.js';
import { SubscriptionService } from '../../subscriptions/subscription.service.js';
import { SubscriptionStore } from '../../subscriptions/subscription.store.js';
import { bool, objectOf, seconds, str, subscriptionPeriod } from '../stripe-events.js';

@Injectable()
export class SubscriptionWebhookHandler {
  private readonly logger = new Logger(SubscriptionWebhookHandler.name);

  constructor(
    private readonly store: SubscriptionStore,
    private readonly lifecycle: SubscriptionService,
    @Inject(PLAN_PRICING) private readonly pricing: PlanPricingPort,
  ) {}

  async handle(type: string, payload: Record<string, unknown>): Promise<void> {
    const subscription = objectOf(payload);
    const stripeSubscriptionId = str(subscription, 'id');
    if (stripeSubscriptionId === null) return;

    const row = await this.store.findByStripeId(stripeSubscriptionId);
    if (row === null) {
      this.logger.warn(
        `${type} for ${stripeSubscriptionId}, which this platform has no billing_subscriptions row for`,
      );
      return;
    }

    if (type === 'customer.subscription.deleted') {
      await this.store.patch(row.id, {
        status: 'cancelled',
        cancelAtPeriodEnd: false,
        nextRetryAt: null,
        dunningAttempt: 0,
        // A subscription Stripe deleted with no JEIGER-side cancellation has no
        // reason, and the CHECK pairs `cancelled_at` with `cancel_reason`. It is
        // set only when the reason is already there — a subscriber who cancelled
        // through JEIGER — so a provider-side deletion cannot violate it.
        ...(row.cancelReason === null ? {} : { cancelledAt: row.cancelledAt ?? new Date() }),
      });
      await this.lifecycle.project(row.id);
      return;
    }

    const plan = await this.pricing.priceFor(row.planId);
    const period = subscriptionPeriod(subscription);
    const stripeStatus = str(subscription, 'status') ?? 'incomplete';
    const graceEndsAt = row.graceEndsAt ?? graceFrom(stripeStatus, plan?.graceDays ?? 0);

    await this.store.patch(row.id, {
      status: subscriptionStatusFromStripe(stripeStatus, { graceEndsAt }),
      currentPeriodStart: period.start,
      currentPeriodEnd: period.end,
      trialEndsAt: seconds(subscription, 'trial_end'),
      cancelAtPeriodEnd: bool(subscription, 'cancel_at_period_end'),
      graceEndsAt,
    });

    await this.lifecycle.project(row.id);
  }
}

/**
 * Open the grace window on the first event that reports a failed state.
 *
 * Only for the statuses that mean "payment is behind": a healthy subscription
 * must not carry a window, or the next failure would find one already expired.
 */
function graceFrom(stripeStatus: string, graceDays: number): Date | null {
  if (graceDays <= 0) return null;
  if (stripeStatus !== 'past_due' && stripeStatus !== 'unpaid') return null;
  return new Date(Date.now() + graceDays * 24 * 60 * 60 * 1_000);
}
