/**
 * The court payment's two inputs — TASK-241d (`EVT-22`, ADR-180 §5).
 *
 * - `venue.booking.payment.updated` (commerce): a charge moved; `settle`
 *   re-reads the ledger row rather than trusting the payload, and **rethrows**,
 *   because money has arrived and somebody is owed something.
 * - `venue.booking.updated` (this module): a priced request the venue accepted
 *   opens its payment; a booking that stopped standing voids or refunds it.
 *
 * The sweep re-reads every open payment, so a lost envelope costs minutes.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../infra/event-bus/on-domain-event.decorator.js';
import { VenueBookingPaymentService } from './venue-booking-payment.service.js';
import { VenueBookingStore } from './venue-booking.store.js';

const ENDED = new Set(['cancelled', 'declined', 'expired']);

@Injectable()
export class VenueBookingPaymentListener {
  private readonly logger = new Logger(VenueBookingPaymentListener.name);

  constructor(
    private readonly payments: VenueBookingPaymentService,
    private readonly store: VenueBookingStore,
  ) {}

  @OnDomainEvent('venue.booking.payment.updated')
  async onPayment(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as { transactionId?: unknown };
    if (typeof payload.transactionId !== 'string') return;
    await this.payments.settle(payload.transactionId);
  }

  @OnDomainEvent('venue.booking.updated')
  async onBooking(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as { bookingId?: unknown; status?: unknown };
    if (typeof payload.bookingId !== 'string' || typeof payload.status !== 'string') return;
    try {
      if (payload.status === 'accepted') {
        const booking = await this.store.findById(payload.bookingId);
        if (booking !== null) await this.payments.onAccepted(booking);
      } else if (ENDED.has(payload.status)) {
        await this.payments.onBookingEnded(payload.bookingId, payload.status);
      }
    } catch (error) {
      // The sweep settles what this missed; a booking update is not money arriving.
      this.logger.error(
        `venue payment for booking ${payload.bookingId} (${payload.status}) not updated: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}
