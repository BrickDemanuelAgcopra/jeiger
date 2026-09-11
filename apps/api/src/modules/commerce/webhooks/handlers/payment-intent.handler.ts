/**
 * `payment_intent.*` — the outcome of a charge that is **not** a subscription
 * invoice.
 *
 * Subscription money arrives through `invoice.*`, which knows the plan and the
 * period; this handler exists for everything else that will move money through
 * Stripe — gifts (P76), settlements and the RPS-loser charge (P77), tickets
 * (P86), boosts (P87), virtual goods (P102). Each of those records its
 * `transactions` row as `pending` when it creates the PaymentIntent, and this
 * is what moves it to `succeeded` or `failed` when Stripe decides.
 *
 * ## It advances a row; it never creates one
 *
 * A PaymentIntent JEIGER has no ledger row for is logged and ignored. Creating
 * one here would mean inventing a `type`, a `stream` and a `surface` from a
 * payload that carries none of them — and a `transactions` row with a guessed
 * stream is worse than no row, because it lands in a revenue report as
 * something it is not. The reconciliation report counts these instead.
 *
 * As of P26 the only producer of PaymentIntents is Stripe's own subscription
 * billing, whose intents belong to invoices, so this handler's ordinary state
 * is "nothing to advance" — and it logs at `debug` rather than `warn` for
 * exactly that reason.
 */

import { Injectable, Logger } from '@nestjs/common';

import { LedgerService } from '../../ledger/ledger.service.js';
import { idOf, nested, objectOf, str } from '../stripe-events.js';

@Injectable()
export class PaymentIntentWebhookHandler {
  private readonly logger = new Logger(PaymentIntentWebhookHandler.name);

  constructor(private readonly ledger: LedgerService) {}

  async handle(type: string, payload: Record<string, unknown>): Promise<void> {
    const intent = objectOf(payload);
    const intentId = str(intent, 'id');
    if (intentId === null) return;

    // An intent raised for an invoice is the invoice handler's; advancing it
    // here as well would be two writers on one row.
    if (idOf(intent, 'invoice') !== null) return;

    const existing = await this.ledger.findByProviderRef('stripe', intentId);
    if (existing === null) {
      this.logger.debug(`${type} for ${intentId}, which has no ledger row here`);
      return;
    }

    if (type === 'payment_intent.succeeded') {
      await this.ledger.advance(existing.id, 'succeeded');
      return;
    }
    if (type === 'payment_intent.payment_failed') {
      await this.ledger.advance(existing.id, 'failed');
      this.logger.warn(
        `payment ${intentId} failed: ${str(nested(intent, 'last_payment_error'), 'code') ?? 'no code'}`,
      );
      return;
    }
    if (type === 'payment_intent.canceled') {
      await this.ledger.advance(existing.id, 'cancelled');
      return;
    }
    if (type === 'payment_intent.requires_action') {
      await this.ledger.advance(existing.id, 'requires_action');
    }
  }
}
