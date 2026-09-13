/**
 * `VENUE_OCCUPANCY`, answered from `venue_bookings`. See the port in
 * `modules/business/venue` for why the business module asks and this one
 * answers.
 */

import { Injectable } from '@nestjs/common';

import type { VenueOccupancyPort } from '../business/venue/venue-occupancy.port.js';
import { VenueBookingStore } from './venue-booking.store.js';

@Injectable()
export class VenueOccupancyProvider implements VenueOccupancyPort {
  constructor(private readonly store: VenueBookingStore) {}

  blockedPlaces(
    businessIds: readonly string[],
    slotStart: Date,
    slotEnd: Date,
  ): Promise<ReadonlyMap<string, number>> {
    return this.store.placesHeldByVenue(businessIds, slotStart, slotEnd);
  }
}
