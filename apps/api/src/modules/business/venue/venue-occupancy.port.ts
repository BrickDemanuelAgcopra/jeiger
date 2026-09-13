/**
 * `VENUE_OCCUPANCY` — how many places are already promised for a slot
 * (`RST-4`, "block tables/rooms"; P44).
 *
 * Asked by `VenueService.search` to turn a venue's capacity into the
 * `remainingCapacity` of an availability hint. Answered by
 * `modules/restaurant`, which owns `venue_bookings` — the same shape as
 * `RESTRICTIONS` between `social` and `trust`: the module with the policy
 * defines the question, the module with the rows answers it, and neither
 * imports the other.
 *
 * Injected `@Optional()`: a process without the restaurant module (the
 * indexer) has no answer, and the hint then says the remaining capacity is
 * unknown rather than pretending the venue is empty.
 */

export interface VenueOccupancyPort {
  /**
   * Places held by accepted bookings whose slot overlaps `[slotStart, slotEnd)`,
   * per business. A business with none is absent from the map.
   */
  blockedPlaces(
    businessIds: readonly string[],
    slotStart: Date,
    slotEnd: Date,
  ): Promise<ReadonlyMap<string, number>>;
}

export const VENUE_OCCUPANCY = Symbol.for('jeiger:business:venue-occupancy');
