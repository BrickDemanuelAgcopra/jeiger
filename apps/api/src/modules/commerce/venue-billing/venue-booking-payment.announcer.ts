/**
 * `venue.booking.payment.updated` — how `modules/restaurant` hears that an
 * organizer's court payment settled, failed, or that a card network took it
 * back (TASK-241d · `EVT-22`; ADR-180 §5).
 *
 * `DonationPaymentAnnouncer`'s arrangement, for its reason: PDD §4 files venue
 * bookings in `restaurant`, so `commerce` announces rather than calls. The
 * payload is the transaction id and the status. Best-effort: the restaurant's
 * payment sweep re-reads every open payment through `LEDGER.findById`.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { Transaction, TransactionStatus } from '@jeiger/contracts';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';
import { VENUE_BOOKING_TRANSACTION_TYPE } from './venue-booking-billing.service.js';

@Injectable()
export class VenueBookingPaymentAnnouncer {
  private readonly logger = new Logger(VenueBookingPaymentAnnouncer.name);

  constructor(private readonly events: EventBusPublisher) {}

  async announce(row: Transaction, status: TransactionStatus): Promise<void> {
    if (row.type !== VENUE_BOOKING_TRANSACTION_TYPE) return;
    try {
      await this.events.publish({
        name: 'venue.booking.payment.updated',
        actor: { type: 'system' },
        subject: { type: 'transaction', id: row.id },
        payload: { transactionId: row.id, status },
      });
    } catch (error) {
      this.logger.warn(
        `venue.booking.payment.updated for ${row.id} was not published: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
