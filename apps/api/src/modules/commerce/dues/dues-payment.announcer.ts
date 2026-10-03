/**
 * `dues.payment.updated` — how `modules/rsvp` hears that a dues payment
 * settled, failed, or that a card network took it back (P103a · `RSVP-5`;
 * ADR-150 §3).
 *
 * `TicketPaymentAnnouncer`'s arrangement, for its reason: PDD §4 files dues in
 * `rsvp`, so `commerce` announces rather than calls. The payload is the
 * transaction id and the status and nothing else — a dues charge cites its
 * transaction on the `member_dues_charges` row, so the charge is always findable
 * from the id, and a dispute (whose payload carries no metadata JEIGER set) uses
 * the same event.
 *
 * Best-effort: the dues sweep re-reads every in-flight charge through
 * `LEDGER.findById`, and that — not this — is the guarantee.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { Transaction, TransactionStatus } from '@jeiger/contracts';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';
import { DUES_TRANSACTION_TYPE } from './dues-billing.service.js';

@Injectable()
export class DuesPaymentAnnouncer {
  private readonly logger = new Logger(DuesPaymentAnnouncer.name);

  constructor(private readonly events: EventBusPublisher) {}

  async announce(row: Transaction, status: TransactionStatus): Promise<void> {
    if (row.type !== DUES_TRANSACTION_TYPE) return;
    try {
      await this.events.publish({
        name: 'dues.payment.updated',
        actor: { type: 'system' },
        subject: { type: 'transaction', id: row.id },
        payload: { transactionId: row.id, status },
      });
    } catch (error) {
      this.logger.warn(
        `dues.payment.updated for ${row.id} was not published: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
