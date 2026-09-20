/**
 * The reservation rules (P81 · `RST-1`; feature map §22; ADR-089): peak
 * occupancy, slots and the single-start refusal agreeing, capacity never
 * exceeded, area allocation, DST, the lifecycle and the policy. Properties
 * where the claim is general, examples where it is a specific decision.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  CancellationPolicySchema,
  RESERVATION_STATUSES,
  ReservationHoldRequestSchema,
  ReservationSettingsWriteSchema,
  allocateArea,
  canTransitionReservation,
  cancellationCharge,
  cardRequiredFor,
  durationFor,
  noShowAllowed,
  noShowCharge,
  normaliseReservationCode,
  peakOccupancy,
  reservationDates,
  reservationFit,
  reservationSlots,
  venueCeilingOf,
  type CancellationPolicy,
  type ReservationEngineContext,
  type ReservationHolding,
} from '../src/index.js';

const MINUTE = 60_000;
const ZONE = 'Europe/London';
/** Monday 2026-06-15, 09:00 London (08:00Z). */
const NOW = new Date('2026-06-15T08:00:00Z');
const DAY = '2026-06-16';
/** 2026-06-16 00:00 London as an instant. */
const DAY_START = new Date('2026-06-15T23:00:00Z').getTime();

const LUNCH_DINNER = {
  '2': [
    { opens: '12:00', closes: '15:00' },
    { opens: '18:00', closes: '22:00' },
  ],
};

function context(overrides: Partial<ReservationEngineContext> = {}): ReservationEngineContext {
  return {
    timezone: ZONE,
    shifts: [{ id: 'shift-a', windows: LUNCH_DINNER, intervalMinutes: 15, maxParty: null }],
    areas: [
      { id: 'area-main', covers: 20, minParty: 1, maxParty: null, sortOrder: 0 },
      { id: 'area-patio', covers: 8, minParty: 1, maxParty: 4, sortOrder: 1 },
    ],
    minParty: 1,
    maxParty: 10,
    durations: [
      { maxParty: 2, minutes: 90 },
      { maxParty: 10, minutes: 120 },
    ],
    minNoticeMinutes: 30,
    maxDaysAhead: 30,
    venueCeiling: null,
    holdings: [],
    now: NOW,
    ...overrides,
  };
}

/** A London wall-clock time on DAY. */
function at(hhmm: string): Date {
  const [hours, minutes] = hhmm.split(':').map(Number) as [number, number];
  return new Date(DAY_START + (hours * 60 + minutes) * MINUTE);
}

function holding(start: string, minutes: number, partySize: number, areaId: string | null) {
  const from = at(start);
  return { start: from, end: new Date(from.getTime() + minutes * MINUTE), partySize, areaId };
}

/** The obvious definition: the most guests covering any instant of the window. */
function naivePeak(holdings: readonly ReservationHolding[], start: Date, end: Date): number {
  const instants = [start.getTime(), ...holdings.map((h) => h.start.getTime())].filter(
    (time) => time >= start.getTime() && time < end.getTime(),
  );
  let peak = 0;
  for (const instant of instants) {
    const covering = holdings
      .filter((h) => h.start.getTime() <= instant && instant < h.end.getTime())
      .reduce((sum, h) => sum + h.partySize, 0);
    peak = Math.max(peak, covering);
  }
  return peak;
}

const holdingArbitrary = fc
  .record({
    startMinute: fc.integer({ min: 0, max: 600 }),
    minutes: fc.integer({ min: 5, max: 240 }),
    partySize: fc.integer({ min: 1, max: 12 }),
  })
  .map(({ startMinute, minutes, partySize }) => ({
    start: new Date(DAY_START + startMinute * MINUTE),
    end: new Date(DAY_START + (startMinute + minutes) * MINUTE),
    partySize,
    areaId: null,
  }));

describe('peakOccupancy', () => {
  it('agrees with the naive definition for any holdings and window', () => {
    fc.assert(
      fc.property(
        fc.array(holdingArbitrary, { maxLength: 25 }),
        fc.integer({ min: 0, max: 600 }),
        fc.integer({ min: 5, max: 300 }),
        (holdings, from, length) => {
          const start = new Date(DAY_START + from * MINUTE);
          const end = new Date(start.getTime() + length * MINUTE);
          expect(peakOccupancy(holdings, start, end)).toBe(naivePeak(holdings, start, end));
        },
      ),
      { numRuns: 400 },
    );
  });

  it('counts a table freed at 20:00 as free for a 20:00 booking (half-open)', () => {
    const holdings = [holding('18:00', 120, 6, null)];
    expect(peakOccupancy(holdings, at('20:00'), at('22:00'))).toBe(0);
    expect(peakOccupancy(holdings, at('19:59'), at('22:00'))).toBe(6);
  });

  it('does not add two dinners that are never in the room together', () => {
    const holdings = [holding('18:00', 90, 4, null), holding('19:30', 90, 5, null)];
    expect(peakOccupancy(holdings, at('19:00'), at('21:00'))).toBe(5);
  });
});

describe('reservationSlots and reservationFit agree', () => {
  /*
   * Twenty seconds, against vitest's five-second default.
   *
   * 150 runs × 156 minute-steps × a full `reservationSlots` computation is
   * genuinely 4.5–5.3 s on an idle machine, so under the CPU contention of a
   * parallel `turbo run test` it tips over the default and fails — recorded
   * as a flake by P83d and seen again by P84a, which is two prompts' worth of
   * a red gate nobody caused.
   *
   * A **timeout** rather than a smaller `numRuns`: the property is the one
   * thing holding "offered" and "accepted" together for arbitrary bookings,
   * and buying determinism by shrinking its search space would be paying for
   * a green suite with the coverage that makes it worth running.
   */
  it('offers exactly the starts reservationFit accepts, for any bookings already made', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            startMinute: fc.integer({ min: 12 * 60, max: 21 * 60 }),
            partySize: fc.integer({ min: 1, max: 8 }),
            area: fc.constantFrom('area-main', 'area-patio', null),
          }),
          { maxLength: 15 },
        ),
        fc.integer({ min: 1, max: 12 }),
        (bookings, partySize) => {
          const holdings = bookings.map((booking) => ({
            start: new Date(DAY_START + booking.startMinute * MINUTE),
            end: new Date(DAY_START + (booking.startMinute + 120) * MINUTE),
            partySize: booking.partySize,
            areaId: booking.area,
          }));
          const ctx = context({ holdings });
          const offered = new Set(
            reservationSlots(ctx, DAY, partySize).map((slot) => slot.startsAt.getTime()),
          );
          for (let minute = 10 * 60; minute < 23 * 60; minute += 5) {
            const start = new Date(DAY_START + minute * MINUTE);
            expect(offered.has(start.getTime())).toBe(reservationFit(ctx, start, partySize).ok);
          }
        },
      ),
      { numRuns: 150 },
    );
  }, 20_000);

  it('lists an area for a slot exactly when a guarantee of that area would be accepted', () => {
    const ctx = context({ holdings: [holding('19:00', 120, 7, 'area-patio')] });
    for (const slot of reservationSlots(ctx, DAY, 2)) {
      for (const areaId of ['area-main', 'area-patio']) {
        const fit = reservationFit(ctx, slot.startsAt, 2, { areaId, guaranteed: true });
        expect(fit.ok).toBe(slot.areaIds.includes(areaId));
      }
    }
  });

  it('lays lunch and dinner in 15-minute steps, the last start before each close', () => {
    const slots = reservationSlots(context(), DAY, 2);
    expect(slots[0]?.startsAt).toEqual(at('12:00'));
    expect(slots.map((slot) => slot.startsAt.getTime())).toContain(at('14:45').getTime());
    expect(slots.map((slot) => slot.startsAt.getTime())).not.toContain(at('15:00').getTime());
    expect(slots.at(-1)?.startsAt).toEqual(at('21:45'));
    expect(slots).toHaveLength(12 + 16);
  });
});

describe('capacity', () => {
  it('never lets a sequence of accepted bookings exceed an area or the venue', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            startMinute: fc.integer({ min: 18 * 4, max: 21 * 4 + 3 }).map((q) => q * 15),
            partySize: fc.integer({ min: 1, max: 10 }),
            area: fc.constantFrom('area-main', 'area-patio', null),
            guaranteed: fc.boolean(),
          }),
          { maxLength: 40 },
        ),
        fc.option(fc.integer({ min: 5, max: 30 }), { nil: null }),
        (requests, venueCeiling) => {
          const holdings: ReservationHolding[] = [];
          // One context whose holdings array grows as bookings are accepted.
          const ctx = context({ venueCeiling, holdings });
          for (const request of requests) {
            const start = new Date(DAY_START + request.startMinute * MINUTE);
            const fit = reservationFit(ctx, start, request.partySize, {
              areaId: request.area,
              guaranteed: request.guaranteed && request.area !== null,
            });
            if (!fit.ok) continue;
            if (request.guaranteed && request.area !== null) expect(fit.areaId).toBe(request.area);
            holdings.push({
              start,
              end: fit.end,
              partySize: request.partySize,
              areaId: fit.areaId,
            });
          }
          const dayStart = at('00:00');
          const dayEnd = new Date(dayStart.getTime() + 36 * 60 * MINUTE);
          expect(peakOccupancy(ctx.holdings, dayStart, dayEnd)).toBeLessThanOrEqual(
            venueCeilingOf(ctx),
          );
          for (const area of ctx.areas) {
            const inArea = ctx.holdings.filter((h) => h.areaId === area.id);
            expect(peakOccupancy(inArea, dayStart, dayEnd)).toBeLessThanOrEqual(area.covers);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('counts an accepted venue booking against the whole room', () => {
    const ctx = context({ holdings: [holding('19:00', 180, 26, null)] });
    // 28 covers in all, 26 taken by an event: a party of 2 fits, a party of 3 does not.
    expect(reservationFit(ctx, at('19:30'), 2).ok).toBe(true);
    expect(reservationFit(ctx, at('19:30'), 3)).toEqual({ ok: false, refusal: 'full' });
  });

  it('caps the room at the venue’s declared capacity when it is smaller than the covers', () => {
    const ctx = context({ venueCeiling: 10, holdings: [holding('19:00', 120, 8, 'area-main')] });
    expect(reservationFit(ctx, at('19:00'), 2).ok).toBe(true);
    expect(reservationFit(ctx, at('19:00'), 3)).toEqual({ ok: false, refusal: 'full' });
  });
});

describe('area allocation', () => {
  it('seats a soft preference where asked when it fits, and elsewhere when it does not', () => {
    const full = context({ holdings: [holding('19:00', 120, 8, 'area-patio')] });
    const soft = { areaId: 'area-patio', guaranteed: false };
    expect(reservationFit(context(), at('19:00'), 2, soft)).toMatchObject({ areaId: 'area-patio' });
    expect(reservationFit(full, at('19:00'), 2, soft)).toMatchObject({ areaId: 'area-main' });
  });

  it('refuses a guaranteed area that is full rather than seating the party elsewhere', () => {
    const full = context({ holdings: [holding('19:00', 120, 8, 'area-patio')] });
    expect(
      reservationFit(full, at('19:00'), 2, { areaId: 'area-patio', guaranteed: true }),
    ).toEqual({ ok: false, refusal: 'area_unavailable' });
  });

  it('respects an area’s party range', () => {
    expect(
      reservationFit(context(), at('19:00'), 6, { areaId: 'area-patio', guaranteed: true }),
    ).toEqual({ ok: false, refusal: 'area_unavailable' });
    expect(allocateArea(['area-main'], { areaId: 'area-patio', guaranteed: false })).toBe(
      'area-main',
    );
    expect(allocateArea([], { areaId: null, guaranteed: false })).toBeNull();
  });
});

describe('refusals, in the order a person fixes them', () => {
  it.each([
    [0, '19:00', 'party_too_small'],
    [11, '19:00', 'party_too_large'],
    [2, '16:00', 'not_in_shift'],
    [2, '19:05', 'misaligned'],
  ] as const)('a party of %i at %s is %s', (party, time, refusal) => {
    expect(reservationFit(context(), at(time), party)).toEqual({ ok: false, refusal });
  });

  it('refuses too soon and too far', () => {
    const soon = context({ now: new Date(at('18:50').getTime()) });
    expect(reservationFit(soon, at('19:00'), 2)).toEqual({ ok: false, refusal: 'too_soon' });
    const near = context({ maxDaysAhead: 0 });
    expect(reservationFit(near, at('19:00'), 2)).toEqual({ ok: false, refusal: 'too_far' });
  });

  it('applies a shift’s own largest party', () => {
    const ctx = context({
      shifts: [{ id: 's', windows: LUNCH_DINNER, intervalMinutes: 15, maxParty: 4 }],
    });
    expect(reservationFit(ctx, at('19:00'), 6)).toEqual({ ok: false, refusal: 'party_too_large' });
  });

  it('keeps a table for the duration of the party’s rule', () => {
    expect(durationFor(context().durations, 2)).toBe(90);
    expect(durationFor(context().durations, 3)).toBe(120);
    expect(durationFor(context().durations, 11)).toBeNull();
    expect(reservationFit(context(), at('19:00'), 3)).toMatchObject({ end: at('21:00') });
  });
});

describe('DST', () => {
  const daily = {
    '6': [{ opens: '18:00', closes: '19:00' }],
    '0': [{ opens: '18:00', closes: '19:00' }],
  };
  const ctx = context({
    shifts: [{ id: 's', windows: daily, intervalMinutes: 30, maxParty: null }],
    now: new Date('2026-03-20T12:00:00Z'),
  });

  it('keeps the wall-clock times across the March change', () => {
    // Saturday 28 March is GMT; Sunday 29 March is BST.
    expect(reservationSlots(ctx, '2026-03-28', 2).map((s) => s.startsAt.toISOString())).toEqual([
      '2026-03-28T18:00:00.000Z',
      '2026-03-28T18:30:00.000Z',
    ]);
    expect(reservationSlots(ctx, '2026-03-29', 2).map((s) => s.startsAt.toISOString())).toEqual([
      '2026-03-29T17:00:00.000Z',
      '2026-03-29T17:30:00.000Z',
    ]);
  });

  it('offers the dates from today in the venue’s zone', () => {
    const dates = reservationDates(ZONE, new Date('2026-06-15T23:30:00Z'), 2);
    expect(dates).toEqual(['2026-06-16', '2026-06-17', '2026-06-18']);
  });
});

describe('lifecycle', () => {
  it('lets nothing leave a closed status', () => {
    for (const closed of ['completed', 'cancelled', 'no_show', 'expired'] as const) {
      for (const to of RESERVATION_STATUSES)
        expect(canTransitionReservation(closed, to)).toBe(false);
    }
  });

  it('moves a hold forward and a seated party only to completed', () => {
    expect(canTransitionReservation('held', 'confirmed')).toBe(true);
    expect(canTransitionReservation('held', 'seated')).toBe(false);
    expect(canTransitionReservation('confirmed', 'no_show')).toBe(true);
    expect(canTransitionReservation('arrived', 'seated')).toBe(true);
    expect(canTransitionReservation('seated', 'cancelled')).toBe(false);
    expect(canTransitionReservation('seated', 'completed')).toBe(true);
  });
});

describe('policy', () => {
  const policy: CancellationPolicy = {
    freeCancelMinutes: 24 * 60,
    lateCancelFeeMinorPerPerson: 1000,
    noShowFeeMinorPerPerson: 2500,
    currency: 'GBP',
    cardRequired: 'from_party',
    cardRequiredFromParty: 6,
  };

  it('charges a late cancellation per person and a timely one nothing', () => {
    const start = at('19:00');
    const dayBefore = new Date(start.getTime() - 24 * 60 * MINUTE);
    expect(cancellationCharge(policy, 4, start, dayBefore)).toEqual({
      late: false,
      feeMinor: 0,
      currency: null,
    });
    expect(cancellationCharge(policy, 4, start, new Date(dayBefore.getTime() + 1))).toEqual({
      late: true,
      feeMinor: 4000,
      currency: 'GBP',
    });
    expect(noShowCharge(policy, 3)).toEqual({ late: true, feeMinor: 7500, currency: 'GBP' });
  });

  it('asks for a card from the party size the policy names', () => {
    expect(cardRequiredFor(policy, 5)).toBe(false);
    expect(cardRequiredFor(policy, 6)).toBe(true);
    expect(
      cardRequiredFor({ ...policy, cardRequired: 'always', cardRequiredFromParty: null }, 1),
    ).toBe(true);
    expect(
      cardRequiredFor({ ...policy, cardRequired: 'never', cardRequiredFromParty: null }, 20),
    ).toBe(false);
  });

  it('allows a no-show only after the grace period', () => {
    expect(noShowAllowed(at('19:00'), at('19:14'), 15)).toBe(false);
    expect(noShowAllowed(at('19:00'), at('19:15'), 15)).toBe(true);
  });

  it('refuses a fee without a currency and a party-size rule without a size', () => {
    expect(CancellationPolicySchema.safeParse({ ...policy, currency: null }).success).toBe(false);
    expect(
      CancellationPolicySchema.safeParse({ ...policy, cardRequiredFromParty: null }).success,
    ).toBe(false);
    expect(CancellationPolicySchema.safeParse(policy).success).toBe(true);
  });
});

describe('settings and requests', () => {
  const base = {
    accepting: true,
    waitlistOpen: true,
    minParty: 1,
    maxParty: 8,
    durations: [
      { maxParty: 2, minutes: 90 },
      { maxParty: 8, minutes: 120 },
    ],
    policy: {
      freeCancelMinutes: 0,
      lateCancelFeeMinorPerPerson: 0,
      noShowFeeMinorPerPerson: 0,
      cardRequired: 'never' as const,
    },
  };

  it('needs a duration for every party size taken, in ascending order', () => {
    expect(ReservationSettingsWriteSchema.safeParse(base).success).toBe(true);
    expect(
      ReservationSettingsWriteSchema.safeParse({
        ...base,
        durations: [{ maxParty: 4, minutes: 90 }],
      }).success,
    ).toBe(false);
    expect(
      ReservationSettingsWriteSchema.safeParse({
        ...base,
        durations: [
          { maxParty: 8, minutes: 120 },
          { maxParty: 2, minutes: 90 },
        ],
      }).success,
    ).toBe(false);
    expect(ReservationSettingsWriteSchema.safeParse({ ...base, minParty: 9 }).success).toBe(false);
  });

  it('needs an area to guarantee', () => {
    const request = { startsAt: '2026-06-16T18:00:00.000Z', partySize: 2, guaranteeArea: true };
    expect(ReservationHoldRequestSchema.safeParse(request).success).toBe(false);
  });

  it('reads a confirmation code the way a person types it', () => {
    expect(normaliseReservationCode('ab-c 2d3')).toBe('ABC2D3');
    expect(normaliseReservationCode('ABC0D3')).toBeNull();
    expect(normaliseReservationCode('ABC2D')).toBeNull();
  });
});
