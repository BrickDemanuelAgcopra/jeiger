import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { venueCellHoldsFor, type VenueCellHold } from '../src/venue-units.js';
import {
  LIVE_VENUE_WAITLIST_STATUSES,
  VENUE_WAITLIST_STATUSES,
  VenueWaitlistViewSchema,
  venueWaitlistLine,
  venueWaitlistOfferOutcome,
  venueWaitlistOffers,
  type VenueWaitlistCandidate,
} from '../src/venue-waitlist.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = new Date('2030-06-07T19:00:00.000Z');
const LANES = '22222222-0000-4000-8000-000000000001';
const SLOT = { start: START, end: new Date(START.getTime() + 2 * HOUR + 15 * MINUTE) };

const lane = (n: number) => ({
  id: `33333333-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`,
  spaceId: LANES,
  cells: [n],
});
const LANE_1 = lane(1);
const LANE_2 = lane(2);

const candidate = (
  id: string,
  count: number,
  units = [LANE_1, LANE_2],
): VenueWaitlistCandidate<ReturnType<typeof lane>> => ({ id, cellSlot: SLOT, count, units });

describe('venueWaitlistLine (TASK-243n)', () => {
  it('is the waiting entries, first come first served, the id breaking a tie', () => {
    const at = (minutes: number) => new Date(START.getTime() - 24 * HOUR + minutes * MINUTE);
    const line = venueWaitlistLine([
      { id: 'c', status: 'waiting' as const, joinedAt: at(5) },
      { id: 'b', status: 'waiting' as const, joinedAt: at(1) },
      { id: 'a', status: 'waiting' as const, joinedAt: at(1) },
      { id: 'x', status: 'offered' as const, joinedAt: at(0) },
      { id: 'y', status: 'lapsed' as const, joinedAt: at(0) },
    ]);
    expect(line.map((entry) => entry.id)).toEqual(['a', 'b', 'c']);
  });

  it('orders any set of entries the same whatever order they arrive in', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.uuid(),
            status: fc.constantFrom('waiting' as const, 'offered' as const, 'left' as const),
            joinedAt: fc.integer({ min: 0, max: 50 }).map((n) => new Date(START.getTime() + n)),
          }),
          { maxLength: 12 },
        ),
        (entries) => {
          const once = venueWaitlistLine(entries).map((entry) => entry.id);
          const reversed = venueWaitlistLine(entries.toReversed()).map((entry) => entry.id);
          expect(reversed).toEqual(once);
          expect(once).toHaveLength(entries.filter((entry) => entry.status === 'waiting').length);
        },
      ),
    );
  });
});

describe('venueWaitlistOffers (TASK-243n)', () => {
  const heldOn = (unit: ReturnType<typeof lane>): VenueCellHold[] => venueCellHoldsFor(unit, SLOT);

  it('offers a freed lane to the head of the line, and nobody else', () => {
    const offers = venueWaitlistOffers(
      [candidate('first', 1), candidate('second', 1)],
      heldOn(LANE_2),
    );
    expect(offers).toEqual([{ entryId: 'first', units: [LANE_1] }]);
  });

  it('never offers a lane that is still held', () => {
    expect(
      venueWaitlistOffers([candidate('first', 1)], [...heldOn(LANE_1), ...heldOn(LANE_2)]),
    ).toEqual([]);
  });

  it('passes over an entry that needs more lanes than are free, keeping its place', () => {
    const offers = venueWaitlistOffers(
      [candidate('pair', 2), candidate('single', 1)],
      heldOn(LANE_2),
    );
    expect(offers).toEqual([{ entryId: 'single', units: [LANE_1] }]);
  });

  it('a hold that ends before the slot (turnaround included) does not take the lane', () => {
    const earlier: VenueCellHold = {
      spaceId: LANES,
      cell: 1,
      start: new Date(START.getTime() - 2 * HOUR),
      end: START,
    };
    expect(venueWaitlistOffers([candidate('first', 1, [LANE_1])], [earlier])).toEqual([
      { entryId: 'first', units: [LANE_1] },
    ]);
  });

  it('never offers one cell twice, nor a cell a hold covers, over any line and holds', () => {
    const units = [lane(1), lane(2), lane(3), lane(4)];
    fc.assert(
      fc.property(
        fc.subarray(units),
        fc.array(fc.integer({ min: 1, max: 3 }), { maxLength: 6 }),
        (held, counts) => {
          const holds = held.flatMap((unit) => venueCellHoldsFor(unit, SLOT));
          const offers = venueWaitlistOffers(
            counts.map((count, index) => candidate(`e${index}`, count, units)),
            holds,
          );
          const offered = offers.flatMap((offer) => offer.units.map((unit) => unit.id));
          expect(new Set(offered).size).toBe(offered.length);
          for (const id of offered) expect(held.some((unit) => unit.id === id)).toBe(false);
          for (const offer of offers) {
            const index = Number(offer.entryId.slice(1));
            expect(offer.units).toHaveLength(counts[index] ?? 0);
          }
        },
      ),
    );
  });
});

describe('venueWaitlistOfferOutcome (TASK-243n)', () => {
  const now = START;
  const later = new Date(START.getTime() + MINUTE);
  const earlier = new Date(START.getTime() - MINUTE);

  it('reads a standing offer, a claim, a lapse and a hand-back from the booking', () => {
    expect(venueWaitlistOfferOutcome({ status: 'held', holdExpiresAt: later }, now)).toBe(
      'offered',
    );
    expect(venueWaitlistOfferOutcome({ status: 'held', holdExpiresAt: now }, now)).toBe('lapsed');
    expect(venueWaitlistOfferOutcome({ status: 'held', holdExpiresAt: earlier }, now)).toBe(
      'lapsed',
    );
    expect(venueWaitlistOfferOutcome({ status: 'expired', holdExpiresAt: earlier }, now)).toBe(
      'lapsed',
    );
    for (const status of ['requested', 'accepted', 'proposed_time'] as const) {
      expect(venueWaitlistOfferOutcome({ status, holdExpiresAt: null }, now), status).toBe(
        'claimed',
      );
    }
    for (const status of ['cancelled', 'declined'] as const) {
      expect(venueWaitlistOfferOutcome({ status, holdExpiresAt: null }, now), status).toBe('left');
    }
    expect(venueWaitlistOfferOutcome(null, now)).toBe('left');
  });
});

describe('the live statuses (TASK-243n)', () => {
  it('are the two the migration writes literally into its index and CHECK', () => {
    // `1789016200000-VenueWaitlist` names them in `venue_waitlist_entries_live_key`,
    // the line index and `venue_waitlist_entries_ended_check`: changing them needs a migration.
    expect([...LIVE_VENUE_WAITLIST_STATUSES]).toEqual(['waiting', 'offered']);
    expect(VENUE_WAITLIST_STATUSES.slice(0, 2)).toEqual(['waiting', 'offered']);
  });
});

describe('VenueWaitlistViewSchema (TASK-243n)', () => {
  it('takes a waiting entry and refuses anything else', () => {
    const view = {
      entry: {
        id: '44444444-0000-4000-8000-000000000001',
        status: 'waiting',
        joinedAt: '2030-06-06T10:00:00.000Z',
        slotStart: '2030-06-07T19:00:00.000Z',
        slotEnd: '2030-06-07T21:00:00.000Z',
        unitsRequested: 2,
        position: 1,
        offerExpiresAt: null,
      },
      joinable: false,
      refusal: null,
      claimMinutes: 15,
    };
    expect(VenueWaitlistViewSchema.parse(view)).toEqual(view);
    expect(VenueWaitlistViewSchema.safeParse({ ...view, extra: true }).success).toBe(false);
    expect(
      VenueWaitlistViewSchema.safeParse({ ...view, entry: { ...view.entry, position: 0 } }).success,
    ).toBe(false);
  });
});
