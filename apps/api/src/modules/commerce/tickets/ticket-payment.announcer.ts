/**
 * `ticket.payment.updated` — how `modules/rsvp` hears that a ticket payment
 * settled, or that a card network took it back (P86b · `RSVP-4`; ADR-104 §5).
 *
 * `AdPaymentAnnouncer`'s arrangement, for `AdPaymentAnnouncer`'s reason: PDD §4
 * files tickets in `rsvp`, beside the `rsvps` row a ticket buys, so `commerce`
 * must not import that module to tell it something. A separate class rather
 * than a table of two, because what each one announces is a name its *own*
 * consumer agreed to, and a shared table would put two modules' vocabularies in
 * one place where either could change the other's.
 *
 * **The payload is the transaction id and the status, and nothing else.** The
 * ads announcement carries a `reference` it reads back out of the intent's
 * metadata because an advertising invoice is cited on the row only after the
 * fact; a ticket order cites its transaction before the intent exists, so the
 * order is always findable from the id and a second identifier would be a
 * second thing that can disagree. It is also what lets a dispute — whose
 * payload carries no metadata JEIGER set — use the same event.
 *
 * Best-effort, like every commerce announcement: a publish that fails is logged
 * and `modules/rsvp`'s `ticket-order-settle` job re-reads the ledger row
 * through `LEDGER`. That job, and not this, is the guarantee.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { Transaction, TransactionStatus } from '@jeiger/contracts';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';

/** The ledger type this announcer speaks for. */
export const TICKET_TRANSACTION_TYPE: Transaction['type'] = 'ticket';

@Injectable()
export class TicketPaymentAnnouncer {
  private readonly logger = new Logger(TicketPaymentAnnouncer.name);

  constructor(private readonly events: EventBusPublisher) {}

  async announce(row: Transaction, status: TransactionStatus): Promise<void> {
    if (row.type !== TICKET_TRANSACTION_TYPE) return;
    try {
      await this.events.publish({
        name: 'ticket.payment.updated',
        actor: { type: 'system' },
        subject: { type: 'transaction', id: row.id },
        payload: { transactionId: row.id, status },
      });
    } catch (error) {
      this.logger.warn(
        `ticket.payment.updated for ${row.id} was not published: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
