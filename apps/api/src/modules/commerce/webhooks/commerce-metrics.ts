/**
 * PDD §17's Commerce row, and the "webhook failures" alert (P40 · TASK-040).
 *
 * ## One counter for two panels
 *
 * The §17 table asks for "PaymentIntent success/failure" and the alert list asks
 * for "webhook failures". Those look like two instruments and are one, because a
 * Stripe webhook *is* how JEIGER learns that a PaymentIntent succeeded — nothing
 * in this codebase observes a charge any other way. So
 * `payment_intent.succeeded` and `payment_intent.payment_failed` are values of
 * `event_type` on the same series that carries `outcome=failed`, and the two
 * panels are two queries over it.
 *
 * The other two Commerce signals §17 names — settlement lag and payout status —
 * belong to work that does not exist yet (P77 · `CS-8`, `PAY-3`). Their panels
 * ship empty and say so; inventing counters for code that is not written would
 * be inventing the code's shape.
 *
 * ## Why `event_type` is not simply the Stripe type
 *
 * Because the Stripe type is not a closed set. `HANDLED_STRIPE_EVENT_PREFIXES`
 * is deliberately prefix-based — `WebhookDispatcherService` explains that Stripe
 * adds types within a family and a closed list "would silently start ignoring a
 * new one" — which is right for routing and wrong for a Prometheus label: the
 * provider would then decide how many time series this platform stores.
 *
 * {@link webhookEventLabel} resolves that: a type the dashboards plot by name
 * keeps its name, anything else collapses to its family (`invoice.*`), and an
 * unhandled type is `other`. Bounded by a list in this repository, and the
 * families still make "the endpoint is subscribed to fifty events it does not
 * use" visible, which is the observation `dispatch` records `ignored` for.
 */

import { HANDLED_STRIPE_EVENT_PREFIXES } from '@jeiger/contracts';
import { Injectable, Optional } from '@nestjs/common';
import { metrics, type Counter, type Histogram, type Meter } from '@opentelemetry/api';

import { METER_NAMES, METRICS } from '../../../telemetry/metrics.constants.js';

/**
 * The event types a dashboard names individually.
 *
 * Short on purpose. Each entry is a line on a panel; a type that is not on one
 * is better served by its family, where it is still counted.
 */
export const PLOTTED_STRIPE_EVENT_TYPES: readonly string[] = [
  // PDD §17: "PaymentIntent success/failure".
  'payment_intent.succeeded',
  'payment_intent.payment_failed',
  // The renewal path, which is the other thing whose failure costs money.
  'invoice.paid',
  'invoice.payment_failed',
  // A dispute puts a payout on hold (P26 `RefundService`), so it earns a line.
  'charge.dispute.created',
];

/** What the label is when a type matches no handled prefix at all. */
export const OTHER_EVENT_LABEL = 'other';

/**
 * The bounded `event_type` label for a Stripe event type.
 *
 * Exported because `test/modules/commerce/commerce-metrics.test.ts` asserts the
 * bound directly — that is the property worth testing, not the mapping.
 */
export function webhookEventLabel(type: string): string {
  if (PLOTTED_STRIPE_EVENT_TYPES.includes(type)) return type;

  const family = HANDLED_STRIPE_EVENT_PREFIXES.find((prefix) => type.startsWith(prefix));
  if (family === undefined) return OTHER_EVENT_LABEL;

  /*
   * `account.updated` is in the prefix list as a whole type rather than a
   * prefix, so it has no trailing dot to turn into a star. Using the prefix
   * verbatim in that case keeps the label readable (`account.updated`) instead
   * of producing `account.updated*`.
   */
  return family.endsWith('.') ? `${family}*` : family;
}

@Injectable()
export class CommerceMetrics {
  private readonly webhooks: Counter;
  private readonly settlementLag: Histogram;
  private readonly settlementPayouts: Counter;
  private readonly storePriceParity: Counter;
  private readonly ledgerUnattributed: Counter;

  /**
   * @param meter injected by the tests; `@Optional()` is what makes the default
   * reachable through Nest's container. See `NotificationMetrics` for why.
   */
  constructor(@Optional() meter: Meter = metrics.getMeter(METER_NAMES.commerce)) {
    this.webhooks = meter.createCounter(METRICS.commerceWebhooks.name, {
      description:
        'Provider webhook deliveries by event type and outcome. "Webhook failures" is ' +
        'this counter at outcome=failed; "PaymentIntent success/failure" is it at the ' +
        'two payment_intent event types.',
    });
    // P77 · PDD §17's settlement lag and payout status.
    this.settlementLag = meter.createHistogram(METRICS.settlementLag.name, {
      description:
        'Seconds from an event being confirmed to its money moving: a share charged, the venue paid.',
      unit: METRICS.settlementLag.unit,
    });
    this.settlementPayouts = meter.createCounter(METRICS.settlementPayouts.name, {
      description: 'Settlement payouts to venues by outcome: paid, failed, held.',
    });
    // P78 · store-price parity: what the store charged against the catalogue.
    this.storePriceParity = meter.createCounter(METRICS.storePriceParity.name, {
      description:
        'App Store and Play charges by whether the store charged the catalogue price: match, mismatch, unknown.',
    });
    // P92a · `MON-5`: ledger rows missing a dimension their type requires.
    this.ledgerUnattributed = meter.createCounter(METRICS.ledgerUnattributed.name, {
      description:
        'Ledger rows written without a dimension their type requires, one per missing dimension. ' +
        'Zero is "every transaction attributed".',
    });
  }

  /** P92a · both labels are closed catalogues (`TRANSACTION_TYPES`, `ATTRIBUTION_DIMENSIONS`). */
  recordUnattributed(type: string, dimension: string): void {
    this.ledgerUnattributed.add(1, { type, dimension });
  }

  /**
   * P78 · a store delivery. The label is bounded by the caller — Apple's closed
   * `NotificationTypeV2` enum (else `other`), Play's four notification kinds —
   * so the stores, like Stripe, cannot decide how many series exist.
   */
  recordStoreWebhook(provider: 'apple' | 'google', label: string, outcome: string): void {
    this.webhooks.add(1, { provider, event_type: label, outcome });
  }

  recordStorePriceParity(
    store: 'apple' | 'google',
    result: 'match' | 'mismatch' | 'unknown',
  ): void {
    this.storePriceParity.add(1, { store, result });
  }

  /** One share was taken, or the venue was paid, `seconds` after confirmation. */
  recordSettlementLag(stage: 'charged' | 'paid_out', seconds: number): void {
    this.settlementLag.record(Math.max(0, seconds), { stage });
  }

  recordSettlementPayout(outcome: 'paid' | 'failed' | 'held'): void {
    this.settlementPayouts.add(1, { outcome });
  }

  /** One delivery reached a terminal outcome. Called from the dispatcher only. */
  recordWebhook(provider: string, type: string, outcome: string): void {
    this.webhooks.add(1, {
      provider,
      event_type: webhookEventLabel(type),
      outcome,
    });
  }
}
