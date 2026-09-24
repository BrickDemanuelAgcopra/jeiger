/**
 * `ticket.payment.updated` — what `modules/commerce` tells this module when a
 * ticket charge settles, fails or is disputed (P86b · `RSVP-4`; ADR-104 §5).
 *
 * PDD §4 files tickets in `rsvp`, beside the `rsvps` row a ticket buys, so
 * `commerce` announces rather than calls — the P61 rule, and the arrangement
 * `modules/ads` has had since P79.
 *
 * ## It re-reads; it does not trust the payload
 *
 * The envelope carries the transaction id and the status, and the handler goes
 * straight to `TicketOrderService.settle`, which asks `LEDGER` what that
 * transaction says now. A message can arrive late, twice, or out of order with
 * a dispute, and the row is the truth either way.
 *
 * ## It rethrows, because the effect would otherwise be lost for good
 *
 * A notification listener logs and acknowledges; this one does not. Money has
 * arrived and somebody is owed a ticket, so a redelivery is exactly what is
 * wanted (the P61 rule). The redelivery is safe because `settle` is idempotent
 * on the order's status under its row lock — and even if every delivery were
 * lost, `ticket-order-settle` and `ticket-sweep` would find it.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { TicketOrderService } from './ticket-order.service.js';
import { TicketStore } from './ticket.store.js';

@Injectable()
export class TicketPaymentListener {
  private readonly logger = new Logger(TicketPaymentListener.name);

  constructor(
    private readonly store: TicketStore,
    private readonly orders: TicketOrderService,
  ) {}

  @OnDomainEvent('ticket.payment.updated')
  async onPayment(envelope: DomainEventEnvelope): Promise<void> {
    const payload = envelope.payload as { transactionId?: unknown; status?: unknown } | null;
    const transactionId =
      envelope.subject.type === 'transaction' ? envelope.subject.id : payload?.transactionId;
    if (typeof transactionId !== 'string') {
      // A malformed envelope will not become well-formed by being redelivered.
      this.logger.error(`${envelope.name} ${envelope.id} names no transaction; ignored`);
      return;
    }

    const order = await this.store.findOrderByTransaction(transactionId);
    if (order === null) {
      // A `ticket` charge with no order here is a row from another deployment
      // or one an erasure detached. Nothing to do, and nothing to retry.
      this.logger.warn(`${envelope.name}: no ticket order cites transaction ${transactionId}`);
      return;
    }

    const status = payload?.status;
    if (status === 'disputed') {
      await this.orders.disputeOpened(order.id);
      return;
    }
    if (status === 'reversed') {
      await this.orders.disputeClosed(order.id, false);
      return;
    }
    if (status === 'succeeded' && order.status === 'disputed') {
      // A won dispute leaves the charge standing (PRD §12 q472).
      await this.orders.disputeClosed(order.id, true);
      return;
    }
    // Everything else is a payment outcome, and `settle` asks the ledger rather
    // than believing the envelope.
    await this.orders.settle(order.id);
  }
}
