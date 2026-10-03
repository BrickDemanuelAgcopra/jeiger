/**
 * `donation.payment.updated` — how `modules/rsvp` hears that a donation
 * settled, failed, or that a card network took it back (P103b · `RSVP-5`;
 * ADR-151 §3).
 *
 * `DuesPaymentAnnouncer`'s arrangement, for its reason: PDD §4 files
 * fundraising in `rsvp`, so `commerce` announces rather than calls. The payload
 * is the transaction id and the status; a donation cites its transaction, so it
 * is always findable from the id, and a dispute uses the same event.
 *
 * Best-effort: the fundraising sweep re-reads every open donation through
 * `LEDGER.findById`, and that — not this — is the guarantee.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { Transaction, TransactionStatus } from '@jeiger/contracts';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';
import { DONATION_TRANSACTION_TYPE } from './donation-billing.service.js';

@Injectable()
export class DonationPaymentAnnouncer {
  private readonly logger = new Logger(DonationPaymentAnnouncer.name);

  constructor(private readonly events: EventBusPublisher) {}

  async announce(row: Transaction, status: TransactionStatus): Promise<void> {
    if (row.type !== DONATION_TRANSACTION_TYPE) return;
    try {
      await this.events.publish({
        name: 'donation.payment.updated',
        actor: { type: 'system' },
        subject: { type: 'transaction', id: row.id },
        payload: { transactionId: row.id, status },
      });
    } catch (error) {
      this.logger.warn(
        `donation.payment.updated for ${row.id} was not published: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
