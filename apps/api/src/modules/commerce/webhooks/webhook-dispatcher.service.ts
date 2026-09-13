/**
 * Routing one verified Stripe event to the thing that acts on it.
 *
 * ## The claim happens before the dispatch, always
 *
 * {@link dispatch} claims the delivery in `webhook_events` first. A second
 * delivery of the same event id loses the claim and returns without touching
 * anything — that is the whole of TASK-026's fourth acceptance criterion, "a
 * replayed webhook is a no-op", and it holds across replicas because the claim
 * is a unique index rather than an in-memory set.
 *
 * ## A handler that throws produces a `failed` row, not a 500
 *
 * The controller answers 200 whatever happens, once the signature has verified.
 * That is deliberate and it is the opposite of what an API endpoint usually
 * does: a non-2xx tells Stripe to retry, and Stripe's retry schedule runs for
 * three days. An event this code cannot handle will not become handleable by
 * being sent again a thousand times — what it needs is an operator, and a
 * `failed` row in the webhook log with the error on it is how they find it.
 *
 * The genuinely transient case — the database being down — is the one where a
 * retry *would* help, and it is also the case where the claim itself fails, so
 * the controller never reaches this method and Stripe does retry. The split
 * falls out of the ordering rather than needing a rule.
 *
 * ## Everything outside the handled prefixes is `ignored`
 *
 * Stripe sends what the endpoint is subscribed to. An unexpected type is a
 * dashboard misconfiguration, not a bug, and recording it as `ignored` is how
 * somebody notices that the endpoint is subscribed to fifty events it does not
 * use.
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import { isHandledStripeEvent } from '@jeiger/contracts';

import { CommerceMetrics } from './commerce-metrics.js';
import { AccountWebhookHandler } from './handlers/account.handler.js';
import { DisputeWebhookHandler } from './handlers/dispute.handler.js';
import { InvoiceWebhookHandler } from './handlers/invoice.handler.js';
import { PaymentIntentWebhookHandler } from './handlers/payment-intent.handler.js';
import { SubscriptionWebhookHandler } from './handlers/subscription.handler.js';
import { WebhookLogStore } from './webhook-log.store.js';

/**
 * The only provider this dispatcher speaks for, named once.
 *
 * A constant rather than a literal in two places because it is now also a
 * Prometheus label, and a label that disagreed with the `webhook_events` row
 * would make the dashboard and the database describe different deliveries.
 */
const PROVIDER = 'stripe';

/** What one delivery did, for the controller's log line and the tests. */
export interface DispatchOutcome {
  readonly status: 'processed' | 'duplicate' | 'ignored' | 'failed';
  readonly webhookEventId: string;
}

@Injectable()
export class WebhookDispatcherService {
  private readonly logger = new Logger(WebhookDispatcherService.name);

  constructor(
    private readonly log: WebhookLogStore,
    private readonly invoices: InvoiceWebhookHandler,
    private readonly subscriptions: SubscriptionWebhookHandler,
    private readonly paymentIntents: PaymentIntentWebhookHandler,
    private readonly disputes: DisputeWebhookHandler,
    private readonly accounts: AccountWebhookHandler,
    /*
     * `@Optional()` with a default, the arrangement `NotificationMetrics` and
     * `EntitlementResolver` already use: a test that constructs this class with
     * six handlers still gets a working dispatcher, and the container still
     * injects the shared provider. Without `@Optional()` Nest would refuse to
     * build it rather than fall through to the default.
     */
    @Optional() private readonly metrics: CommerceMetrics = new CommerceMetrics(),
  ) {}

  /**
   * One verified delivery.
   *
   * A wrapper around {@link settleDelivery} for the reason
   * `EntitlementResolver.decide` is one: PDD §17's Commerce counter and the
   * "webhook failures" alert have to see every outcome, and there are four exits
   * — duplicate, ignored, processed, failed. Recording at each is four chances
   * to add a fifth and forget.
   */
  async dispatch(event: {
    readonly id: string;
    readonly type: string;
    readonly payload: Record<string, unknown>;
  }): Promise<DispatchOutcome> {
    const outcome = await this.settleDelivery(event);
    this.metrics.recordWebhook(PROVIDER, event.type, outcome.status);
    return outcome;
  }

  private async settleDelivery(event: {
    readonly id: string;
    readonly type: string;
    readonly payload: Record<string, unknown>;
  }): Promise<DispatchOutcome> {
    const claim = await this.log.claim({
      provider: PROVIDER,
      eventId: event.id,
      type: event.type,
      payload: event.payload,
    });

    if (!claim.won) {
      this.logger.debug(`stripe event ${event.id} (${event.type}) was already recorded; no-op`);
      return { status: 'duplicate', webhookEventId: claim.id };
    }

    if (!isHandledStripeEvent(event.type)) {
      await this.log.settle(claim.id, 'ignored');
      return { status: 'ignored', webhookEventId: claim.id };
    }

    try {
      await this.route(event.type, event.payload);
      await this.log.settle(claim.id, 'processed');
      return { status: 'processed', webhookEventId: claim.id };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`stripe event ${event.id} (${event.type}) failed: ${message}`);
      await this.log.settle(claim.id, 'failed', message.slice(0, 2_000));
      return { status: 'failed', webhookEventId: claim.id };
    }
  }

  /**
   * Prefix routing, matching `HANDLED_STRIPE_EVENT_PREFIXES`.
   *
   * Prefixes rather than an exhaustive list of types, because Stripe adds types
   * within a family and a closed list would silently start ignoring a new one
   * — which for `invoice.*` would mean missing a renewal.
   */
  private async route(type: string, payload: Record<string, unknown>): Promise<void> {
    if (type.startsWith('invoice.')) return this.invoices.handle(type, payload);
    if (type.startsWith('customer.subscription.')) return this.subscriptions.handle(type, payload);
    if (type.startsWith('payment_intent.')) return this.paymentIntents.handle(type, payload);
    if (type.startsWith('charge.dispute.')) return this.disputes.handle(type, payload);
    if (type === 'account.updated') return this.accounts.handleAccountUpdated(payload);
    if (type.startsWith('payout.')) return this.accounts.handlePayout(type, payload);
    // `radar.*` and `review.*` need no handler: the stored, verified payload
    // *is* the fraud-alert read model (see `WebhookLogStore.fraudAlerts`).
  }
}
