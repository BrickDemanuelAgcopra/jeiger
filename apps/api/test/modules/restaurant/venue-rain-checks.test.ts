/**
 * TASK-243f acceptance (`RST-7`; PRD §12 q1350, ADR-181 §5): a course closure
 * issues a rain check to every booking it reaches — what each paid, otherwise
 * its places — and one is redeemed against a later booking of the same
 * organizer at the same course. A check is never a second refund, never spent
 * twice, never spent at another venue or by somebody else; lost lane time is
 * credited in minutes.
 */

import { describe, expect, it, vi } from 'vitest';
import type { VenueRainCheckClosure } from '@jeiger/contracts';

import type { EventBookingFacts } from '../../../src/modules/event/bookings/event-bookings.port.js';
import { VenueBookingRejectedError } from '../../../src/modules/restaurant/venue-booking-errors.js';
import { VenueRainCheckService } from '../../../src/modules/restaurant/venue-rain-check.service.js';
import type {
  NewVenueRainCheck,
  VenueRainCheckBookingFacts,
  VenueRainCheckRedemptionRow,
  VenueRainCheckRow,
} from '../../../src/modules/restaurant/venue-rain-check.store.js';
import { facts } from './support/restaurant-fakes.js';

const COURSE = '11111111-0000-4000-8000-000000000001';
const ALLEY = '11111111-0000-4000-8000-000000000002';
const ORGANIZER = '22222222-0000-4000-8000-000000000001';
const STRANGER = '22222222-0000-4000-8000-000000000002';
const STAFF = '22222222-0000-4000-8000-000000000003';
const HOUR = 3_600_000;
const NOW = new Date();
const SAT = new Date(NOW.getTime() + 3 * 24 * HOUR);
const LATER = new Date(NOW.getTime() + 20 * 24 * HOUR);

const booking = (
  n: number,
  over: Partial<VenueRainCheckBookingFacts> = {},
): VenueRainCheckBookingFacts => ({
  id: `33333333-0000-4000-8000-00000000000${String(n)}`,
  eventId: `44444444-0000-4000-8000-00000000000${String(n)}`,
  businessId: COURSE,
  slotStart: SAT,
  standing: true,
  partySize: 4,
  places: null,
  payment: null,
  ...over,
});

/** The rows `VenueRainCheckStore` keeps, in memory. */
class FakeRainCheckStore {
  readonly checks: VenueRainCheckRow[] = [];
  readonly used: VenueRainCheckRedemptionRow[] = [];
  readonly bookings = new Map<string, VenueRainCheckBookingFacts & { slotEnd: Date }>();
  refunded = new Set<string>();

  add(row: VenueRainCheckBookingFacts, hours = 4): void {
    this.bookings.set(row.id, {
      ...row,
      slotEnd: new Date(row.slotStart.getTime() + hours * HOUR),
    });
  }

  async bookingFacts(id: string): Promise<VenueRainCheckBookingFacts | null> {
    return this.bookings.get(id) ?? null;
  }

  async standingBetween(businessId: string, from: Date, to: Date) {
    return [...this.bookings.values()].filter(
      (row) =>
        row.businessId === businessId &&
        row.standing &&
        row.slotEnd.getTime() > from.getTime() &&
        row.slotStart.getTime() < to.getTime(),
    );
  }

  async insert(check: NewVenueRainCheck): Promise<string | null> {
    if (this.checks.some((row) => row.bookingId === check.bookingId && row.kind === check.kind)) {
      return null;
    }
    const id = `55555555-0000-4000-8000-00000000000${String(this.checks.length + 1)}`;
    this.checks.push({
      id,
      businessId: check.businessId,
      bookingId: check.bookingId,
      holderUserId: check.holderUserId,
      kind: check.kind,
      reason: check.reason,
      unit: check.unit,
      amount: check.amount,
      currency: check.currency,
      restrictions: check.restrictions,
      expiresAt: check.expiresAt,
      issuedAt: check.issuedAt,
      refunded: false,
    });
    return id;
  }

  private row(id: string): VenueRainCheckRow | null {
    const row = this.checks.find((check) => check.id === id);
    return row === undefined ? null : { ...row, refunded: this.refunded.has(row.bookingId) };
  }

  async findById(id: string) {
    return this.row(id);
  }

  async findForUpdate(id: string) {
    return this.row(id);
  }

  async forBusiness(businessId: string) {
    return this.checks
      .filter((row) => row.businessId === businessId)
      .flatMap((row) => this.row(row.id) ?? []);
  }

  async forHolder(holder: string, businessId: string) {
    return this.checks.filter(
      (row) => row.holderUserId === holder && row.businessId === businessId,
    );
  }

  async redemptionsOf(ids: readonly string[]) {
    return this.used.filter((row) => ids.includes(row.rainCheckId));
  }

  async addRedemption(input: {
    rainCheckId: string;
    bookingId: string;
    amount: number;
    redeemedAt: Date;
  }) {
    this.used.push({
      rainCheckId: input.rainCheckId,
      bookingId: input.bookingId,
      amount: input.amount,
      redeemedAt: input.redeemedAt,
    });
  }
}

function setup() {
  const store = new FakeRainCheckStore();
  const organizers = new Map<string, string>();
  const trigger = vi.fn(async () => ({ notificationId: 'n', enqueued: 1 }));
  const service = new VenueRainCheckService(
    { transaction: async <T>(run: (manager: unknown) => Promise<T>) => run({}) } as never,
    store as never,
    {
      factsFor: async (eventId: string): Promise<EventBookingFacts | undefined> =>
        facts({
          eventId,
          organizerUserId: organizers.get(eventId) ?? ORGANIZER,
          venueBusinessId: COURSE,
        }),
      titlesFor: async () => new Map(),
    } as never,
    { pricingCurrency: async () => 'PHP' } as never,
    { isOn: async (key: string) => key === 'venue_rain_checks' } as never,
    { trigger } as never,
  );
  return { store, service, organizers, trigger };
}

const CLOSURE: VenueRainCheckClosure = {
  from: SAT.toISOString(),
  to: new Date(SAT.getTime() + 10 * HOUR).toISOString(),
  reason: 'closure',
  restrictions: 'Weekdays only; not with other offers.',
  expiresAt: new Date(NOW.getTime() + 180 * 24 * HOUR).toISOString(),
};

async function refusalOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof VenueBookingRejectedError) {
      const refusal = error.details?.['refusal'];
      return typeof refusal === 'string' ? refusal : error.reason;
    }
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('rain checks (TASK-243f)', () => {
  it('a closure issues one to every affected booking, and one is redeemed later at the same course', async () => {
    const { store, service, trigger } = setup();
    const paid = booking(1, {
      payment: { status: 'paid', amountMinor: 1_000_000, currency: 'PHP' },
      places: 4,
    });
    const unpaid = booking(2, { places: 3 });
    const outside = booking(3, { slotStart: new Date(SAT.getTime() + 24 * HOUR) });
    const lapsed = booking(4, { standing: false });
    const later = booking(5, { slotStart: LATER, payment: null });
    for (const row of [paid, unpaid, outside, lapsed, later]) store.add(row);

    const result = await service.closure(COURSE, CLOSURE, STAFF, NOW);
    expect(result.alreadyIssued).toBe(0);
    expect(result.issued.map((check) => check.bookingId).toSorted()).toEqual(
      [paid.id, unpaid.id].toSorted(),
    );
    const money = result.issued.find((check) => check.bookingId === paid.id);
    const places = result.issued.find((check) => check.bookingId === unpaid.id);
    expect(money).toMatchObject({
      kind: 'rain_check',
      reason: 'closure',
      unit: 'value',
      amount: 1_000_000,
      currency: 'PHP',
      remaining: 1_000_000,
      status: 'open',
      restrictions: 'Weekdays only; not with other offers.',
    });
    expect(places).toMatchObject({ unit: 'places', amount: 3, currency: null, status: 'open' });
    expect(trigger).toHaveBeenCalledTimes(2);

    // Run again: nobody gets a second one.
    const again = await service.closure(COURSE, CLOSURE, STAFF, NOW);
    expect(again).toEqual({ issued: [], alreadyIssued: 2 });

    // Redeemed in part on the organizer's later booking at the same course.
    const spent = await service.redeem(
      COURSE,
      money?.id ?? '',
      { bookingId: later.id, amount: 600_000 },
      STAFF,
      NOW,
    );
    expect(spent).toMatchObject({ remaining: 400_000, status: 'open' });
    expect(spent.redemptions).toEqual([
      { bookingId: later.id, amount: 600_000, redeemedAt: NOW.toISOString() },
    ]);
    // The rest, and then nothing more.
    expect(
      await refusalOf(() =>
        service.redeem(
          COURSE,
          money?.id ?? '',
          { bookingId: later.id, amount: 400_001 },
          STAFF,
          NOW,
        ),
      ),
    ).toBe('too_much');
    const done = await service.redeem(
      COURSE,
      money?.id ?? '',
      { bookingId: later.id, amount: 400_000 },
      STAFF,
      NOW,
    );
    expect(done).toMatchObject({ remaining: 0, status: 'used' });
    expect(
      await refusalOf(() =>
        service.redeem(COURSE, money?.id ?? '', { bookingId: later.id, amount: 1 }, STAFF, NOW),
      ),
    ).toBe('used');

    // The organizer reads what they hold at the course.
    const held = await service.forOrganizer(ORGANIZER, later.eventId, NOW);
    expect(held.map((check) => check.status).toSorted()).toEqual(['open', 'used']);
  });

  it('is never spent elsewhere, by somebody else, on its own booking, or once refunded or expired', async () => {
    const { store, service, organizers } = setup();
    const paid = booking(1, {
      payment: { status: 'paid', amountMinor: 500_000, currency: 'PHP' },
    });
    const later = booking(2, { slotStart: LATER });
    const alley = booking(3, { slotStart: LATER, businessId: ALLEY });
    const strangers = booking(4, { slotStart: LATER });
    const cancelled = booking(5, { slotStart: LATER, standing: false });
    for (const row of [paid, later, alley, strangers, cancelled]) store.add(row);
    organizers.set(strangers.eventId, STRANGER);

    const [check] = (await service.closure(COURSE, CLOSURE, STAFF, NOW)).issued;
    const id = check?.id ?? '';
    const redeem =
      (bookingId: string, at = NOW) =>
      () =>
        service.redeem(COURSE, id, { bookingId, amount: 1 }, STAFF, at);

    expect(await refusalOf(redeem(alley.id))).toBe('other_venue');
    expect(await refusalOf(redeem(strangers.id))).toBe('other_holder');
    expect(await refusalOf(redeem(paid.id))).toBe('same_booking');
    expect(await refusalOf(redeem(cancelled.id))).toBe('not_standing');
    expect(await refusalOf(redeem(later.id, new Date(Date.parse(CLOSURE.expiresAt) + 1)))).toBe(
      'expired',
    );
    // Another venue's staff cannot even find it.
    expect(
      await refusalOf(() =>
        service.redeem(ALLEY, id, { bookingId: alley.id, amount: 1 }, STAFF, NOW),
      ),
    ).toBe('not_found');

    // The booking it was issued for is refunded after all: the check is void, never both.
    store.refunded.add(paid.id);
    store.add({ ...paid, payment: { status: 'refunded', amountMinor: 500_000, currency: 'PHP' } });
    expect(await refusalOf(redeem(later.id))).toBe('void');
    expect((await service.forBusiness(COURSE, undefined, NOW))[0]?.status).toBe('void');
    // And a refunded booking is issued none.
    expect(
      await refusalOf(() =>
        service.issue(
          COURSE,
          paid.id,
          {
            kind: 'lost_time',
            reason: 'lane_fault',
            unit: 'minutes',
            amount: 20,
            restrictions: null,
            expiresAt: CLOSURE.expiresAt,
          },
          STAFF,
          NOW,
        ),
      ),
    ).toBe('illegal_transition');
  });

  it('credits lost lane time in minutes, once per booking', async () => {
    const { store, service } = setup();
    const lanes = booking(1, { businessId: ALLEY, partySize: 6 });
    store.add(lanes, 2);
    const issue = {
      kind: 'lost_time' as const,
      reason: 'lane_fault' as const,
      unit: 'minutes' as const,
      amount: 25,
      restrictions: 'Same lane size.',
      expiresAt: CLOSURE.expiresAt,
    };
    const credit = await service.issue(ALLEY, lanes.id, issue, STAFF, NOW);
    expect(credit).toMatchObject({
      kind: 'lost_time',
      unit: 'minutes',
      amount: 25,
      currency: null,
      remaining: 25,
      status: 'open',
    });
    expect(await refusalOf(() => service.issue(ALLEY, lanes.id, issue, STAFF, NOW))).toBe(
      'illegal_transition',
    );
    expect(await refusalOf(() => service.issue(COURSE, lanes.id, issue, STAFF, NOW))).toBe(
      'not_found',
    );
  });

  it('is refused while the flag is off', async () => {
    const off = new VenueRainCheckService(
      { transaction: async () => undefined } as never,
      {} as never,
      { factsFor: async () => undefined } as never,
      {} as never,
      { isOn: async () => false } as never,
      { trigger: vi.fn() } as never,
    );
    expect(await refusalOf(() => off.closure(COURSE, CLOSURE, STAFF, NOW))).toBe('invalid');
  });
});
