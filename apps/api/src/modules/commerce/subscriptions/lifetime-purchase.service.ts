/**
 * Lifetime plans — sold once, held for good (TASK-092b · `MON-3`; feature map
 * §39 "Subscription bundles & lifetime plans"; ADR-122).
 *
 * `POST /me/subscriptions` cannot sell one: it creates a Stripe subscription,
 * and Stripe refuses a subscription on a price with no `recurring`. So a
 * lifetime plan is a **payment** — the consumable pack's order (P68), each step
 * the cheapest thing that can still refuse:
 *
 * 1. a frozen account or an unconfigured deployment refuses first;
 * 2. the plan must be a sellable lifetime plan **priced where the payer is**
 *    (`PLAN_PRICING`, which also applies the plan's country eligibility);
 * 3. an account that already holds it is refused before anybody is charged;
 * 4. the ledger row is recorded **`pending` before Stripe is asked** — a
 *    `subscription` row attributed like any other (stream by the plan's
 *    audience, region, plan; P92a), the plan in its metadata;
 * 5. the PaymentIntent, the platform's `Idempotency-Key` passed through;
 * 6. the entitlement arrives **only when the money has**: `fulfil` makes the
 *    perpetual `billing_subscriptions` row, keyed by the charge, and projects
 *    it — `renews_at` and `ends_at` both null. A synchronous success fulfils at
 *    once; otherwise `payment_intent.succeeded` does, and a redelivery finds
 *    the row.
 *
 * ## Two charges for one plan
 *
 * Two tabs can each raise an intent and each be paid. The second `fulfil`
 * finds the first's row under the account-and-plan lock and **refunds its own
 * charge** (reason `duplicate`) rather than keeping money for something the
 * account already holds — the rule money arriving for something no longer
 * open has followed since P77.
 *
 * ## Refunds end it, through one rule
 *
 * {@link LifetimePurchaseService.reconcile} reads the charge's ledger status
 * and asks `lifetimePurchaseEntitles` whether it still entitles; every door a
 * reversal comes through — this module's self-service refund, the finance
 * console, a chargeback, a store refund — calls it after recording the
 * reversal. The statuses that end a lifetime plan (`refunded`, `reversed`, a
 * `partially_refunded` under `revokeOn: 'any_refund'`) are terminal in the
 * ledger, so it only ever revokes.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  lifetimePurchaseEntitles,
  lifetimeRefundClosesAt,
  subscriptionStreamOf,
  type BillingSubscription,
  type CurrencyCode,
  type LifetimePurchaseRequest,
  type LifetimePurchaseResult,
  type Transaction,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  PLAN_PRICING,
  type PlanPricingPort,
  type ResolvedPlanPrice,
} from '../../entitlement/subscriptions/plan-pricing.port.js';
import { BillingService } from '../billing/billing.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { LedgerStore } from '../ledger/ledger.store.js';
import { RefundService } from '../refunds/refund.service.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import {
  adPromptMetadata,
  SubscriptionAttributionService,
} from './subscription-attribution.service.js';
import { SubscriptionRejectedError, SubscriptionService } from './subscription.service.js';
import { SubscriptionStore, toBillingSubscription } from './subscription.store.js';

/** The metadata key that marks a `subscription` ledger row as a lifetime sale. */
export const LIFETIME_SALE_KEY = 'lifetime_plan_id';

@Injectable()
export class LifetimePurchaseService {
  private readonly logger = new Logger(LifetimePurchaseService.name);

  constructor(
    private readonly billing: BillingService,
    private readonly ledger: LedgerService,
    private readonly ledgerStore: LedgerStore,
    private readonly refunds: RefundService,
    private readonly rows: SubscriptionStore,
    private readonly subscriptions: SubscriptionService,
    private readonly config: ConfigStore,
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    @Inject(PLAN_PRICING) private readonly pricing: PlanPricingPort,
    // TASK-092g · optional for the suites that build the service by hand.
    @Optional() private readonly attribution?: SubscriptionAttributionService,
  ) {}

  /** `POST /me/lifetime-purchases`. */
  async purchase(args: {
    readonly userId: string;
    readonly request: LifetimePurchaseRequest;
    readonly region?: string | undefined;
    readonly idempotencyKey?: string | undefined;
  }): Promise<LifetimePurchaseResult> {
    const { userId, request, region } = args;

    // 1.
    await this.billing.assertNotFrozen(userId);
    this.billing.assertConfigured();

    // 2.
    const plan = await this.lifetimePlan(request.planId, region, userId);

    // 3. Cheap and not the guarantee — `fulfil`'s lock is.
    if ((await this.rows.findLive(userId, plan.planId)) !== null) {
      throw new SubscriptionRejectedError(
        'already_subscribed',
        'That plan is already active on this account.',
      );
    }

    const customerId = await this.billing.ensureCustomer(userId, region);
    let paymentMethodId: string | undefined;
    if (request.paymentMethodId != null) {
      const provider = await this.billing.providerIdFor(userId, request.paymentMethodId);
      if (provider === null) {
        throw new SubscriptionRejectedError('not_found', 'That payment method is not yours.');
      }
      paymentMethodId = provider;
    }

    // 4. TASK-092g · the sale row carries the "remove ads" prompt that sold it,
    //    when it counts — there is no later invoice to put it on.
    const adPrompt =
      this.attribution === undefined
        ? null
        : await this.attribution.resolvePrompt(userId, plan.planId, request.adPromptId);
    const transaction = await this.ledger.recordPriced({
      type: 'subscription',
      payerId: userId,
      amount: plan.amount,
      taxAmount: 0,
      currency: plan.currency,
      stream: subscriptionStreamOf(plan.audience),
      surface: request.surface,
      ...(region === undefined ? {} : { region }),
      planId: plan.planId,
      provider: 'stripe',
      status: 'pending',
      // TASK-092c · the price-book row and test variant it was sold on, which
      // `fulfil` copies onto the perpetual row.
      metadata: {
        [LIFETIME_SALE_KEY]: plan.planId,
        ...(plan.priceRowId === null ? {} : { price_row_id: plan.priceRowId }),
        ...(plan.priceTest === null
          ? {}
          : { price_test_id: plan.priceTest.testId, price_variant: plan.priceTest.variant }),
        ...adPromptMetadata(adPrompt),
      },
    });

    // 5.
    let intent;
    try {
      intent = await this.stripe.createPaymentIntent({
        customerId,
        amount: plan.amount,
        currency: plan.currency,
        ...(paymentMethodId === undefined ? {} : { paymentMethodId }),
        idempotencyKey: args.idempotencyKey ?? `lifetime:${transaction.id}`,
        metadata: {
          jeiger_user_id: userId,
          jeiger_transaction_id: transaction.id,
          jeiger_plan_id: plan.planId,
        },
      });
    } catch (error) {
      // No intent exists, so no webhook will ever settle this row.
      await this.ledger.advance(transaction.id, 'failed');
      throw error;
    }
    await this.ledger.attachProviderRef(transaction.id, intent.id);

    // 6.
    let status: LifetimePurchaseResult['status'] = 'pending';
    let subscription: BillingSubscription | null = null;
    if (intent.status === 'succeeded') {
      await this.ledger.advance(transaction.id, 'succeeded');
      subscription = await this.fulfil(transaction.id);
      status = 'succeeded';
    } else if (intent.status === 'requires_action') {
      await this.ledger.advance(transaction.id, 'requires_action');
      status = 'requires_action';
    } else if (intent.status === 'canceled') {
      await this.ledger.advance(transaction.id, 'cancelled');
      status = 'cancelled';
    }

    return {
      transactionId: transaction.id,
      status,
      clientSecret: intent.clientSecret,
      plan: {
        planId: plan.planId,
        name: plan.name,
        amount: plan.amount,
        currency: plan.currency,
      },
      subscription,
    };
  }

  /** Whether a ledger row is a lifetime sale this service fulfils. */
  async isLifetimeSale(transaction: Transaction): Promise<boolean> {
    if (transaction.type !== 'subscription') return false;
    const terms = await this.ledgerStore.metadataOf(transaction.id);
    return typeof terms?.[LIFETIME_SALE_KEY] === 'string';
  }

  /**
   * Make the perpetual row a succeeded lifetime sale bought. Safe to call any
   * number of times: only a `succeeded` lifetime `subscription` row is
   * fulfilled, and only once (`purchase_transaction_id` is unique, and read
   * under the account-and-plan lock first).
   *
   * @returns the row, or `null` when there is nothing to fulfil (not a
   *   lifetime sale, not paid, or a duplicate that was refunded instead).
   */
  async fulfil(transactionId: string): Promise<BillingSubscription | null> {
    const transaction = await this.ledger.findById(transactionId);
    if (transaction === null || transaction.status !== 'succeeded') return null;
    if (transaction.payerId === null || transaction.provider !== 'stripe') return null;
    const terms = await this.ledgerStore.metadataOf(transactionId);
    const planId = terms?.[LIFETIME_SALE_KEY];
    if (transaction.type !== 'subscription' || planId === undefined) return null;
    const payerId = transaction.payerId;

    const customerId = await this.billing.ensureCustomer(payerId).catch(() => null);
    const outcome = await this.dataSource.transaction(async (manager) => {
      const { bought, live } = await this.rows.lockPurchase(
        manager,
        payerId,
        planId,
        transactionId,
      );
      if (bought !== null) return { row: bought, created: false, duplicate: false };
      if (live !== null) return { row: live, created: false, duplicate: true };
      const row = await this.rows.createPerpetual(manager, {
        userId: payerId,
        planId,
        purchaseTransactionId: transactionId,
        purchasedAt: new Date(transaction.createdAt),
        currency: transaction.currency as CurrencyCode,
        region: transaction.region,
        stripeCustomerId: customerId,
        priceRowId: terms?.['price_row_id'] ?? null,
        priceTestId: terms?.['price_test_id'] ?? null,
        priceVariant: terms?.['price_variant'] ?? null,
      });
      return { row, created: true, duplicate: false };
    });

    if (outcome.duplicate) {
      // Money has arrived for a plan the account already holds: give it back
      // rather than keep it. After the commit, keyed on the charge, so a
      // redelivery asks Stripe for the same refund.
      this.logger.warn(
        `lifetime charge ${transactionId} duplicates subscription ${outcome.row.id}; refunding`,
      );
      await this.refunds.refund({
        transactionId,
        actorId: null,
        reason: 'duplicate',
        surface: 'system',
        enforceWindow: false,
        idempotencyKey: `lifetime-duplicate:${transactionId}`,
      });
      return null;
    }

    // The projection, after commit — idempotent, so it runs on a redelivery too
    // and repairs a projection an earlier delivery failed to write.
    await this.subscriptions.project(outcome.row.id);
    return toBillingSubscription((await this.rows.findById(outcome.row.id)) ?? outcome.row);
  }

  /**
   * Re-decide a lifetime purchase from its charge. Every door that records a
   * reversal against a charge calls this afterwards; for anything that is not
   * a lifetime purchase it reads one row and does nothing.
   */
  async reconcile(transactionId: string): Promise<void> {
    const row = await this.rows.findByPurchase(transactionId);
    if (row === null || row.status !== 'active') return;
    const transaction = await this.ledger.findById(transactionId);
    if (transaction === null) return;

    const policy = await this.config.get(
      'billing.lifetime_refund_policy',
      row.region === null ? {} : { region: row.region },
    );
    if (lifetimePurchaseEntitles(transaction.status, policy)) return;
    await this.end(row.id, `its charge ${transactionId} is ${transaction.status}`);
  }

  /**
   * End a lifetime purchase a store says was refunded or revoked. The store is
   * the authority, and a sandbox purchase's zero-amount row has nothing for the
   * ledger rule to read, so this does not ask {@link reconcile}'s question.
   */
  async revoke(transactionId: string): Promise<void> {
    const row = await this.rows.findByPurchase(transactionId);
    if (row === null || row.status !== 'active') return;
    await this.end(row.id, `the store revoked its charge ${transactionId}`);
  }

  /**
   * `cancelled`: the purchase was taken back. No `cancel_reason` — that column
   * is the subscriber's PLAN-3 reason for leaving, and nobody chose to leave.
   */
  private async end(rowId: string, why: string): Promise<void> {
    await this.rows.patch(rowId, { status: 'cancelled' });
    await this.subscriptions.project(rowId);
    this.logger.log(`lifetime subscription ${rowId} ended: ${why}`);
  }

  /**
   * `POST /me/subscriptions/:id/refund` — the self-service refund of a lifetime
   * purchase, inside `billing.lifetime_refund_policy.windowDays`. Refunds what
   * is left of the charge, which ends the plan.
   */
  async refund(args: {
    readonly userId: string;
    readonly subscriptionId: string;
    readonly idempotencyKey?: string | undefined;
  }): Promise<BillingSubscription> {
    const row = await this.rows.findOwned(args.subscriptionId, args.userId);
    if (row === null) {
      throw new SubscriptionRejectedError('not_found', 'There is no such subscription.');
    }
    if (!row.perpetual || row.purchaseTransactionId === null) {
      throw new SubscriptionRejectedError(
        'not_refundable',
        'Only a lifetime purchase can be refunded here.',
      );
    }
    if (row.store !== 'web') {
      throw new SubscriptionRejectedError(
        'managed_by_store',
        row.store === 'apple'
          ? 'Refunds for App Store purchases are requested from Apple.'
          : 'Refunds for Google Play purchases are requested from Google.',
        row.store,
      );
    }
    if (row.status !== 'active') {
      throw new SubscriptionRejectedError('not_refundable', 'This purchase has already ended.');
    }

    const policy = await this.config.get(
      'billing.lifetime_refund_policy',
      row.region === null ? {} : { region: row.region },
    );
    const closesAt = lifetimeRefundClosesAt(row.createdAt, policy);
    if (closesAt === null || Date.now() > closesAt.getTime()) {
      throw new SubscriptionRejectedError(
        'window_closed',
        policy.windowDays === 0
          ? 'Lifetime purchases are not refunded here. Contact support.'
          : `Lifetime purchases can be refunded for ${policy.windowDays} days. Contact support.`,
      );
    }

    await this.refunds.refund({
      transactionId: row.purchaseTransactionId,
      actorId: null,
      reason: 'requested_by_customer',
      surface: 'checkout',
      // The lifetime window was just applied; the recurring one is not this
      // purchase's rule.
      enforceWindow: false,
      ...(args.idempotencyKey === undefined ? {} : { idempotencyKey: args.idempotencyKey }),
    });
    await this.reconcile(row.purchaseTransactionId);
    return toBillingSubscription((await this.rows.findById(row.id)) ?? row);
  }

  private async lifetimePlan(
    planId: string,
    region: string | undefined,
    userId: string,
  ): Promise<ResolvedPlanPrice> {
    const plan = await this.pricing.quote(planId, { country: region, platform: 'web', userId });
    if (plan === null) {
      throw new SubscriptionRejectedError('not_sellable', 'That plan cannot be bought from here.');
    }
    if (plan.interval !== 'lifetime') {
      throw new SubscriptionRejectedError(
        'recurring_plan',
        'That plan renews; subscribe to it instead.',
      );
    }
    return plan;
  }
}
