/**
 * TASK-243h acceptance (`REV-4`; PRD §12 q1350, ADR-181 §5): a verified golf
 * booking's writer rates the golf criteria; a bowling booking's the bowling
 * ones; a cancelled booking opens only the service criteria and is not marked
 * as played; a stranger, or a venue type with no criteria, gets none.
 */

import { GOLF_REVIEW_CRITERIA, BOWLING_REVIEW_CRITERIA } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { VenueReviewVerificationSource } from '../../../src/modules/restaurant/venue-review-verification.source.js';

const VENUE = 'dddddddd-0000-4000-8000-00000000d001';
const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000a001';
const GUEST = 'aaaaaaaa-0000-4000-8000-00000000a002';
const STRANGER = 'aaaaaaaa-0000-4000-8000-00000000a003';
const GOLF = 'eeeeeeee-0000-4000-8000-00000000e001';
const BOWLING = 'eeeeeeee-0000-4000-8000-00000000e002';
const COURT = 'eeeeeeee-0000-4000-8000-00000000e003';
const NOW = new Date('2026-12-01T12:00:00.000Z');

interface Row {
  readonly id: string;
  readonly event_id: string;
  readonly status: 'accepted' | 'cancelled';
}

function source(rows: Row[], setupOf: Record<string, string>, withOffers = true) {
  const asked: { sql: string; params: unknown[] }[] = [];
  const offers = {
    summariesFor: async () =>
      new Map([
        [
          VENUE,
          [
            { id: GOLF, key: 'golf-course' },
            { id: BOWLING, key: 'bowling-center' },
            { id: COURT, key: 'basketball-court' },
          ],
        ],
      ]),
  };
  const instance = new VenueReviewVerificationSource(
    {
      query: async (sql: string, params: unknown[]) => {
        asked.push({ sql, params });
        return rows;
      },
    } as never,
    {
      factsFor: async (eventId: string) => ({
        eventId,
        organizerUserId: ORGANIZER,
        venueSetupTypeId: setupOf[eventId] ?? null,
      }),
      titlesFor: async () => new Map(),
    } as never,
    { get: async () => 365 } as never,
    undefined,
    { eventIdsFor: async (userId: string) => (userId === GUEST ? ['event-1'] : []) } as never,
    withOffers ? (offers as never) : undefined,
  );
  return { instance, asked };
}

describe('sport review criteria (TASK-243h)', () => {
  it('a verified golf booking opens the golf criteria, played, to the organizer and an attendee', async () => {
    const { instance } = source([{ id: 'b1', event_id: 'event-1', status: 'accepted' }], {
      'event-1': GOLF,
    });
    const golf = { criteria: [...GOLF_REVIEW_CRITERIA], played: true };
    expect(await instance.criteriaFor(ORGANIZER, VENUE, NOW)).toEqual(golf);
    expect(await instance.criteriaFor(GUEST, VENUE, NOW)).toEqual(golf);
    expect(await instance.criteriaFor(STRANGER, VENUE, NOW)).toBeNull();
  });

  it('a bowling booking opens the bowling criteria', async () => {
    const { instance } = source([{ id: 'b1', event_id: 'event-1', status: 'accepted' }], {
      'event-1': BOWLING,
    });
    expect(await instance.criteriaFor(ORGANIZER, VENUE, NOW)).toEqual({
      criteria: [...BOWLING_REVIEW_CRITERIA],
      played: true,
    });
  });

  it('a cancelled booking opens only the service criteria, not played', async () => {
    const { instance } = source([{ id: 'b1', event_id: 'event-1', status: 'cancelled' }], {
      'event-1': GOLF,
    });
    expect(await instance.criteriaFor(ORGANIZER, VENUE, NOW)).toEqual({
      criteria: ['staff', 'booking_accuracy'],
      played: false,
    });
  });

  it('a played booking wins over a cancelled one', async () => {
    const { instance } = source(
      [
        { id: 'b1', event_id: 'event-1', status: 'accepted' },
        { id: 'b2', event_id: 'event-2', status: 'cancelled' },
      ],
      { 'event-1': BOWLING, 'event-2': GOLF },
    );
    expect(await instance.criteriaFor(ORGANIZER, VENUE, NOW)).toMatchObject({ played: true });
  });

  it('a venue type without criteria, or no set-up, opens none', async () => {
    const court = source([{ id: 'b1', event_id: 'event-1', status: 'accepted' }], {
      'event-1': COURT,
    });
    expect(await court.instance.criteriaFor(ORGANIZER, VENUE, NOW)).toBeNull();
    const bare = source([{ id: 'b1', event_id: 'event-1', status: 'accepted' }], {});
    expect(await bare.instance.criteriaFor(ORGANIZER, VENUE, NOW)).toBeNull();
  });

  it('asks for ended accepted and in-window cancelled bookings, played first', async () => {
    const { instance, asked } = source([], {});
    expect(await instance.criteriaFor(ORGANIZER, VENUE, NOW)).toBeNull();
    const [businessId, until, since] = (asked[0]?.params ?? []) as [string, Date, Date];
    expect(businessId).toBe(VENUE);
    expect(until).toEqual(NOW);
    expect(NOW.getTime() - since.getTime()).toBe(365 * 86_400_000);
    expect(asked[0]?.sql).toContain(`status = 'cancelled'`);
    expect(asked[0]?.sql).toContain(`ORDER BY (status = 'accepted') DESC`);
  });

  it('offers none without the venue offers (a hand-built source)', async () => {
    const { instance } = source(
      [{ id: 'b1', event_id: 'event-1', status: 'accepted' }],
      { 'event-1': GOLF },
      false,
    );
    expect(await instance.criteriaFor(ORGANIZER, VENUE, NOW)).toBeNull();
  });
});
