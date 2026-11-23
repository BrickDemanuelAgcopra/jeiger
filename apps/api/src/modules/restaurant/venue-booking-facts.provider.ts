/** `VENUE_BOOKING_FACTS` over `VenueBookingStore.latestForEvent` (P77). */

import { Injectable, Optional } from '@nestjs/common';

import type { VenueBookingFact, VenueBookingFactsPort } from './venue-booking-facts.port.js';
import { VenueBookingPaymentService } from './venue-booking-payment.service.js';
import { VenueBookingStore } from './venue-booking.store.js';

@Injectable()
export class VenueBookingFactsProvider implements VenueBookingFactsPort {
  constructor(
    private readonly store: VenueBookingStore,
    @Optional() private readonly payments?: VenueBookingPaymentService,
  ) {}

  async bookingFor(eventId: string): Promise<VenueBookingFact | null> {
    const row = await this.store.latestForEvent(eventId);
    if (row === null) return null;
    return {
      bookingId: row.id,
      businessId: row.businessId,
      status: row.status,
      decidedAt: row.decidedAt,
      prepaid: (await this.payments?.prepaid(row.id)) ?? false,
      court: (await this.payments?.courtCharge(row.id)) ?? null,
    };
  }
}
