/**
 * TASK-284–288 (PRD §12 q1498): the pure rules behind the venue's desk —
 * blocks shown on the calendar, court rules, promo codes and references.
 */

import { describe, expect, it } from 'vitest';

import {
  blockedUnits,
  EMPTY_SCHEDULE,
  venueBookingReference,
  venueBookingReferencePrefix,
  VenueBlockWriteSchema,
  venueCalendarDays,
  venueCourtRulesOf,
  VenueHoldWriteSchema,
  venuePromoCodeKey,
  VenuePromoCodeSchema,
  venuePromoDiscount,
  venuePromoRefusal,
  VenuePromoWriteSchema,
  VENUE_COURT_RULES_MAX,
  type BusinessSchedule,
  type VenueCellHold,
  type VenueUnitCells,
} from '../src/index.js';

const COURTS: VenueUnitCells[] = [
  { id: 'c1', spaceId: 's1', cells: [0] },
  { id: 'c2', spaceId: 's1', cells: [1] },
];
const SLOT = {
  start: new Date('2026-12-14T00:00:00Z'),
  end: new Date('2026-12-14T01:00:00Z'),
};
const ID = '1a2b3c4d-0000-4000-8000-000000000001';

describe('blocks on the calendar (TASK-284)', () => {
  it('names the kind of a block on a taken court, and nothing for a booking', () => {
    const holds: VenueCellHold[] = [
      { spaceId: 's1', cell: 0, ...SLOT, blockKind: 'coaching' },
      { spaceId: 's1', cell: 1, ...SLOT },
    ];
    expect(blockedUnits(COURTS, [], holds, SLOT)).toEqual([{ unitId: 'c1', kind: 'coaching' }]);
  });

  it('lists no free court, and no block outside the slot', () => {
    const later = {
      start: new Date('2026-12-14T01:00:00Z'),
      end: new Date('2026-12-14T02:00:00Z'),
    };
    const holds: VenueCellHold[] = [{ spaceId: 's1', cell: 0, ...later, blockKind: 'blocked' }];
    expect(blockedUnits(COURTS, [COURTS[0]!], holds, SLOT)).toEqual([]);
    expect(blockedUnits(COURTS, [], holds, SLOT)).toEqual([]);
  });

  it('a block takes the court in the day grid as a booking does, and says why', () => {
    // Manila (UTC+8) open Monday 08:00–10:00: 2026-12-14 08:00 is 00:00Z.
    const schedule: BusinessSchedule = {
      ...EMPTY_SCHEDULE,
      weekly: { '1': [{ opens: '08:00', closes: '10:00' }] },
    };
    const [day] = venueCalendarDays({
      schedule,
      timezone: 'Asia/Manila',
      from: '2026-12-14',
      days: 1,
      slotMinutes: 60,
      durationMin: 60,
      turnaroundMinutes: 0,
      adjacency: 'none',
      unitsNeeded: 1,
      units: COURTS,
      holds: [{ spaceId: 's1', cell: 0, ...SLOT, blockKind: 'open_play' }],
      minNoticeHours: null,
      maxAdvanceDays: null,
      now: new Date('2026-12-01T00:00:00Z'),
      withSlots: true,
    });
    const first = day?.slots?.[0];
    expect(first?.freeUnitIds).toEqual(['c2']);
    expect(first?.blocks).toEqual([{ unitId: 'c1', kind: 'open_play' }]);
    expect(day?.slots?.[1]?.blocks).toBeUndefined();
  });

  it('refuses a block that ends before it starts, runs past two weeks or names a unit twice', () => {
    const base = {
      venueTypeId: ID,
      unitIds: [ID],
      start: '2026-12-14T00:00:00.000Z',
      end: '2026-12-14T02:00:00.000Z',
      kind: 'blocked',
    };
    expect(VenueBlockWriteSchema.safeParse(base).success).toBe(true);
    expect(VenueBlockWriteSchema.safeParse({ ...base, end: base.start }).success).toBe(false);
    expect(
      VenueBlockWriteSchema.safeParse({ ...base, end: '2026-12-29T00:00:00.001Z' }).success,
    ).toBe(false);
    expect(VenueBlockWriteSchema.safeParse({ ...base, unitIds: [ID, ID] }).success).toBe(false);
  });
});

describe('court rules (TASK-286)', () => {
  it('reads one rule per line, dropping bullets, numbers and blanks', () => {
    expect(
      venueCourtRulesOf('- Non-marking shoes\n\n2) Arrive 10 minutes early\r\n• No food'),
    ).toEqual(['Non-marking shoes', 'Arrive 10 minutes early', 'No food']);
  });

  it('keeps at most the cap, and reads anything but text as none', () => {
    const many = Array.from({ length: 12 }, (_, index) => `Rule ${String(index)}`).join('\n');
    expect(venueCourtRulesOf(many)).toHaveLength(VENUE_COURT_RULES_MAX);
    expect(venueCourtRulesOf(null)).toEqual([]);
    expect(venueCourtRulesOf(42)).toEqual([]);
  });

  it('a hold agrees with `true` only', () => {
    expect(VenueHoldWriteSchema.safeParse({ acceptRules: true }).success).toBe(true);
    expect(VenueHoldWriteSchema.safeParse({ acceptRules: false }).success).toBe(false);
  });
});

const at = (iso: string, used = 0, venueTypeId = 'court') => ({
  now: new Date(iso),
  venueTypeId,
  used,
});

describe('promo codes (TASK-287)', () => {
  const promo = {
    active: true,
    startsAt: new Date('2026-12-01T00:00:00Z'),
    endsAt: new Date('2027-01-01T00:00:00Z'),
    venueTypeId: 'court',
    maxUses: 2,
  };

  it('answers each refusal in order, and none for a usable code', () => {
    expect(venuePromoRefusal(promo, at('2026-12-14T00:00:00Z'))).toBeNull();
    expect(venuePromoRefusal({ ...promo, active: false }, at('2026-12-14T00:00:00Z'))).toBe(
      'inactive',
    );
    expect(venuePromoRefusal(promo, at('2026-11-30T23:59:59Z'))).toBe('not_started');
    expect(venuePromoRefusal(promo, at('2027-01-01T00:00:00Z'))).toBe('ended');
    expect(venuePromoRefusal(promo, at('2026-12-14T00:00:00Z', 0, 'lane'))).toBe('other_offer');
    expect(venuePromoRefusal(promo, at('2026-12-14T00:00:00Z', 2))).toBe('used_up');
    expect(
      venuePromoRefusal(
        { ...promo, startsAt: null, endsAt: null, venueTypeId: null, maxUses: null },
        at('2030-01-01T00:00:00Z', 999, 'lane'),
      ),
    ).toBeNull();
  });

  it('takes a percentage rounded down, an amount, and never more than the courts cost', () => {
    const percent = { kind: 'percent' as const, percentBp: 1_250, amountMinor: null };
    const amount = { kind: 'amount' as const, percentBp: null, amountMinor: 50_000 };
    expect(venuePromoDiscount(90_000, percent)).toBe(11_250);
    expect(venuePromoDiscount(99, percent)).toBe(12);
    expect(venuePromoDiscount(90_000, amount)).toBe(50_000);
    expect(venuePromoDiscount(30_000, amount)).toBe(30_000);
    expect(venuePromoDiscount(0, amount)).toBe(0);
    // Whatever the amount, the discount is a whole, non-negative minor unit within it.
    for (let base = 0; base < 5_000; base += 37) {
      const off = venuePromoDiscount(base, percent);
      expect(Number.isInteger(off) && off >= 0 && off <= base).toBe(true);
    }
  });

  it('stores a code in upper case, and refuses one with other characters', () => {
    expect(venuePromoCodeKey(' summer-10 ')).toBe('SUMMER-10');
    expect(VenuePromoCodeSchema.safeParse('SUMMER 10').success).toBe(false);
    expect(VenuePromoCodeSchema.safeParse('ab').success).toBe(false);
  });

  it('asks how much off for the kind chosen, and an end after the start', () => {
    const base = {
      code: 'SUMMER10',
      kind: 'percent',
      percentBp: 1_000,
      amountMinor: null,
      venueTypeId: null,
      startsAt: null,
      endsAt: null,
      maxUses: null,
    };
    expect(VenuePromoWriteSchema.safeParse(base).success).toBe(true);
    expect(VenuePromoWriteSchema.safeParse({ ...base, percentBp: null }).success).toBe(false);
    expect(VenuePromoWriteSchema.safeParse({ ...base, kind: 'amount' }).success).toBe(false);
    expect(
      VenuePromoWriteSchema.safeParse({
        ...base,
        startsAt: '2026-12-02T00:00:00.000Z',
        endsAt: '2026-12-01T00:00:00.000Z',
      }).success,
    ).toBe(false);
  });
});

describe('booking references (TASK-288)', () => {
  it('reads the id’s first eight digits back as the prefix it names', () => {
    const reference = venueBookingReference(ID);
    expect(reference).toBe('JB-1A2B3C4D');
    expect(venueBookingReferencePrefix(reference)).toBe('1a2b3c4d');
    expect(venueBookingReferencePrefix(' jb-1a2b 3c4d ')).toBe('1a2b3c4d');
    expect(venueBookingReferencePrefix('1A2B3C4D')).toBe('1a2b3c4d');
    expect(venueBookingReferencePrefix('JB-1A2B3C4')).toBeNull();
    expect(venueBookingReferencePrefix('JB-1A2B3C4G')).toBeNull();
  });
});
