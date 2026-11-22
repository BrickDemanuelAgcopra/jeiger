/**
 * TASK-241g acceptance (`REV-4`, PRD §12 q1348, ADR-180 §7): after an event at
 * a venue, the organizer's and an attendee's reviews are verified by the
 * booking; a stranger's is not; a booking outside the window verifies nobody.
 */

import { describe, expect, it } from 'vitest';

import { VenueReviewVerificationSource } from '../../../src/modules/restaurant/venue-review-verification.source.js';

const VENUE = 'dddddddd-0000-4000-8000-00000000d001';
const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000a001';
const GUEST = 'aaaaaaaa-0000-4000-8000-00000000a002';
const STRANGER = 'aaaaaaaa-0000-4000-8000-00000000a003';
const NOW = new Date('2026-12-01T12:00:00.000Z');

function source(rows: { id: string; event_id: string }[]) {
  const asked: unknown[][] = [];
  const instance = new VenueReviewVerificationSource(
    {
      query: async (_sql: string, params: unknown[]) => {
        asked.push(params);
        return rows;
      },
    } as never,
    {
      factsFor: async (eventId: string) => ({ eventId, organizerUserId: ORGANIZER }),
      titlesFor: async () => new Map(),
    } as never,
    { get: async () => 365 } as never,
    undefined,
    { eventIdsFor: async (userId: string) => (userId === GUEST ? ['event-1'] : []) } as never,
  );
  return { instance, asked };
}

describe('verified-booking reviews (TASK-241g)', () => {
  it('verifies the organizer and an attendee, and nobody else', async () => {
    const { instance } = source([{ id: 'booking-1', event_id: 'event-1' }]);
    expect(await instance.verifiedBookingFor(ORGANIZER, VENUE, NOW)).toBe('booking-1');
    expect(await instance.verifiedBookingFor(GUEST, VENUE, NOW)).toBe('booking-1');
    expect(await instance.verifiedBookingFor(STRANGER, VENUE, NOW)).toBeNull();
  });

  it('asks only for bookings that ended within the window', async () => {
    const { instance, asked } = source([]);
    expect(await instance.verifiedBookingFor(ORGANIZER, VENUE, NOW)).toBeNull();
    const [businessId, until, since] = asked[0] as [string, Date, Date];
    expect(businessId).toBe(VENUE);
    expect(until).toEqual(NOW);
    expect(NOW.getTime() - since.getTime()).toBe(365 * 86_400_000);
  });
});
