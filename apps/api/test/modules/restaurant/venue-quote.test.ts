/**
 * TASK-243e acceptance (`RST-4`, `RST-6`, `RST-7`; PRD §12 q1350, ADR-181 §4):
 * a 40-golfer event is refused an instant hold as an outing and becomes one
 * request — never ten foursomes — which the course quotes (green fees, a
 * function room for its own interval, a deposit, a cancellation schedule); the
 * organizer accepting the quote accepts the booking and owes the deposit. An
 * expired quote cannot be accepted, a declined one leaves the request open, and
 * a new quote withdraws the one before.
 *
 * TASK-243l acceptance: a shotgun outing accepted for 08:00 removes that
 * morning's tee times from the sheet for the round's length, and the quote names
 * the starting holes.
 */

import { describe, expect, it, vi } from 'vitest';
import type {
  CalendarDate,
  VenueQuoteShotgun,
  VenueQuoteWrite,
  VenueTeeSheet,
} from '@jeiger/contracts';

import type { VenueTeeOffer } from '../../../src/modules/business/venue/tee-sheets.service.js';
import {
  DEFAULT_VENUE_LANE_RULES,
  type VenueLaneRules,
} from '../../../src/modules/business/venue/venue-units.service.js';
import { VenueBookingRejectedError } from '../../../src/modules/restaurant/venue-booking-errors.js';
import { VenueBookingPaymentService } from '../../../src/modules/restaurant/venue-booking-payment.service.js';
import { VenueBookingEvents } from '../../../src/modules/restaurant/venue-booking.events.js';
import {
  VenueHoldRefusedError,
  VenueHoldService,
} from '../../../src/modules/restaurant/venue-hold.service.js';
import { VenueQuoteService } from '../../../src/modules/restaurant/venue-quote.service.js';
import type { VenueQuoteRow } from '../../../src/modules/restaurant/venue-quote.store.js';
import { VenueTeeService } from '../../../src/modules/restaurant/venue-tee.service.js';
import { EVENT, ORGANIZER, VENUE, facts, harness } from './support/restaurant-fakes.js';

const GOLF = '33333333-0000-4000-8000-000000000001';
const HOUR = 3_600_000;
const NOW = new Date();
const DAY = new Date(NOW.getTime() + 30 * 24 * HOUR);
const EIGHT = new Date(Date.UTC(DAY.getUTCFullYear(), DAY.getUTCMonth(), DAY.getUTCDate(), 8));

const SHEET: VenueTeeSheet = {
  firstTee: '07:00',
  lastTee: '16:00',
  intervalMin: 10,
  days: [0, 1, 2, 3, 4, 5, 6],
  playersPerTeeTime: 4,
  minPlayers: 1,
  pairing: 'open',
  products: [{ holes: 18, pricePerPlayerMinor: 250_000 }],
};

const QUOTE: VenueQuoteWrite = {
  lines: [
    {
      label: 'Green fees, 18 holes',
      quantity: 40,
      unitPriceMinor: 250_000,
      startsAt: null,
      endsAt: null,
    },
    {
      label: 'Function room',
      quantity: 1,
      unitPriceMinor: 1_500_000,
      startsAt: new Date(EIGHT.getTime() + 5 * HOUR).toISOString(),
      endsAt: new Date(EIGHT.getTime() + 8 * HOUR).toISOString(),
    },
  ],
  depositMinor: 3_000_000,
  depositDueAt: null,
  balanceDueAt: new Date(EIGHT.getTime() - 7 * 24 * HOUR).toISOString(),
  finalHeadcountAt: new Date(EIGHT.getTime() - 3 * 24 * HOUR).toISOString(),
  cancellation: [
    { daysBefore: 14, refundPercent: 100 },
    { daysBefore: 7, refundPercent: 50 },
  ],
  expiresAt: new Date(NOW.getTime() + 3 * 24 * HOUR).toISOString(),
  note: 'Shotgun start not included.',
};

/** `venue_booking_quotes` in memory. */
class FakeQuoteStore {
  readonly rows: (VenueQuoteRow & { order: number })[] = [];

  async latestFor(bookingId: string): Promise<VenueQuoteRow | null> {
    return (
      this.rows
        .filter((row) => row.bookingId === bookingId)
        .toSorted((a, b) => b.order - a.order)[0] ?? null
    );
  }

  async replace(input: {
    bookingId: string;
    businessId: string;
    currency: string;
    write: VenueQuoteWrite;
    totalMinor: number;
    now: Date;
  }): Promise<void> {
    for (const [index, row] of this.rows.entries()) {
      if (row.bookingId === input.bookingId && row.status === 'sent') {
        this.rows[index] = { ...row, status: 'withdrawn' };
      }
    }
    const { write } = input;
    this.rows.push({
      id: `77777777-0000-4000-8000-00000000000${String(this.rows.length + 1)}`,
      order: this.rows.length,
      bookingId: input.bookingId,
      businessId: input.businessId,
      status: 'sent',
      currency: input.currency,
      lines: write.lines,
      totalMinor: input.totalMinor,
      depositMinor: write.depositMinor,
      depositDueAt: write.depositDueAt === null ? null : new Date(write.depositDueAt),
      balanceDueAt: write.balanceDueAt === null ? null : new Date(write.balanceDueAt),
      finalHeadcountAt: write.finalHeadcountAt === null ? null : new Date(write.finalHeadcountAt),
      cancellation: write.cancellation,
      expiresAt: new Date(write.expiresAt),
      note: write.note,
      shotgun: write.shotgun ?? null,
      sentAt: input.now,
      decidedAt: null,
    });
  }

  async decide(id: string, to: 'accepted' | 'declined', _actor: string, now: Date) {
    const index = this.rows.findIndex((row) => row.id === id && row.status === 'sent');
    const row = this.rows[index];
    if (row === undefined) return false;
    this.rows[index] = { ...row, status: to, decidedAt: now };
    return true;
  }

  async reopen(id: string): Promise<void> {
    const index = this.rows.findIndex((row) => row.id === id && row.status === 'accepted');
    const row = this.rows[index];
    if (row !== undefined) this.rows[index] = { ...row, status: 'sent', decidedAt: null };
  }

  async acceptedFor(bookingId: string): Promise<VenueQuoteRow | null> {
    return (
      this.rows.find((row) => row.bookingId === bookingId && row.status === 'accepted') ?? null
    );
  }
}

class FakePaymentRepository {
  readonly rows: Record<string, unknown>[] = [];

  createQueryBuilder() {
    let values: Record<string, unknown> = {};
    const builder = {
      insert: () => builder,
      values: (row: Record<string, unknown>) => {
        values = row;
        return builder;
      },
      orIgnore: () => builder,
      execute: async () => {
        this.rows.push({
          id: '66666666-0000-4000-8000-000000000001',
          ...values,
          paidAt: null,
          transactionId: null,
        });
      },
    };
    return builder;
  }

  async findOne({ where }: { where: { bookingId?: string; eventId?: string } }) {
    return (
      this.rows.find((row) =>
        where.bookingId === undefined
          ? row.eventId === where.eventId
          : row.bookingId === where.bookingId,
      ) ?? null
    );
  }
}

/** `venue_tee_blocks` in memory: the rows `blocksBetween` reads and a shotgun acceptance writes. */
interface FakeBlock {
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly reason: string;
  readonly bookingId: string | null;
}

function setup(sheet: VenueTeeSheet = SHEET) {
  const h = harness();
  h.facts.set(
    EVENT,
    facts({ venueSetupTypeId: GOLF, partySize: 40, startsAt: EIGHT, durationMin: 300 }),
  );
  const offer: VenueTeeOffer = {
    sheet,
    timezone: 'UTC',
    currency: 'PHP',
    cancelCutoffHours: null,
  };
  const teeRows: unknown[] = [];
  const blocks: FakeBlock[] = [];
  const tee = new VenueTeeService(
    {
      sheetFor: async () => offer,
      blocksBetween: async () => blocks,
      addShotgunBlock: async (input: { bookingId: string; startsAt: Date; endsAt: Date }) => {
        if (blocks.some((block) => block.bookingId === input.bookingId)) return;
        blocks.push({
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          reason: 'shotgun',
          bookingId: input.bookingId,
        });
      },
      removeShotgunBlock: async (bookingId: string) => {
        const index = blocks.findIndex((block) => block.bookingId === bookingId);
        if (index >= 0) blocks.splice(index, 1);
      },
    } as never,
    {
      heldBetween: async () => [],
      insert: async (row: unknown) => {
        teeRows.push(row);
      },
      forBooking: async () => null,
    } as never,
  );
  const flags = {
    isOn: async (key: string) =>
      ['venue_instant_book', 'venue_facility_payment', 'venue_quotes'].includes(key),
  };
  const config: Record<string, unknown> = {
    'venue.hold_minutes': 10,
    'venue.instant_book_min_tier': 'verified',
    'venue.payment_due_hours': 48,
  };
  const holds = new VenueHoldService(
    { transaction: async <T>(run: (manager: unknown) => Promise<T>) => run({}) } as never,
    h.store as never,
    { factsFor: async (id: string) => h.facts.get(id), titlesFor: async () => new Map() },
    {
      instantOffer: async () => ({ instantBook: true, minNoticeHours: 24, tier: 'verified' }),
      externalBookingUrl: async () => null,
      courtRules: async () => [],
    } as never,
    {
      unitsOf: async () => [],
      laneRules: async (): Promise<VenueLaneRules> => ({
        ...DEFAULT_VENUE_LANE_RULES,
        bookingModel: 'places',
      }),
    } as never,
    flags as never,
    { get: async (key: string) => config[key] } as never,
    new VenueBookingEvents({ publish: async () => ({}) } as never),
    undefined,
    tee,
  );
  const quoteStore = new FakeQuoteStore();
  const quotes = new VenueQuoteService(
    { transaction: async <T>(run: (manager: unknown) => Promise<T>) => run({}) } as never,
    quoteStore as never,
    h.store as never,
    h.service,
    { factsFor: async (id: string) => h.facts.get(id), titlesFor: async () => new Map() },
    { pricingCurrency: async () => 'PHP' } as never,
    flags as never,
    { trigger: vi.fn(async () => ({ notificationId: 'n', enqueued: 1 })) } as never,
    tee,
  );
  const repository = new FakePaymentRepository();
  const payments = new VenueBookingPaymentService(
    { getRepository: () => repository } as never,
    h.store as never,
    h.service as never,
    { factsFor: async (id: string) => h.facts.get(id), titlesFor: async () => new Map() } as never,
    { courtPrice: async () => undefined } as never,
    flags as never,
    { get: async (key: string) => config[key] } as never,
    {} as never,
    {} as never,
    { resolveFee: async () => ({ feeAmount: 0, row: null }) } as never,
    {} as never,
    {} as never,
    undefined,
    undefined,
    tee,
    undefined,
    quoteStore as never,
  );
  return { ...h, holds, quotes, quoteStore, payments, teeRows, tee, offer, blocks };
}

async function refusalOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof VenueHoldRefusedError) return error.refusal;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('outings: one request, quoted (TASK-243e)', () => {
  it('a 40-golfer request becomes one outing request with a quote, never ten foursomes', async () => {
    const { holds, quotes, payments, service, store, teeRows } = setup();

    // No instant hold of a foursome: the form offers the outing request instead.
    expect((await holds.options(ORGANIZER, EVENT, NOW)).refusal).toBe('outing');
    expect(await refusalOf(() => holds.hold(ORGANIZER, EVENT, {}, NOW))).toBe('outing');

    const request = await service.requestFor(
      facts({ venueSetupTypeId: GOLF, partySize: 40, startsAt: EIGHT, durationMin: 300 }),
    );
    expect(request?.partySize).toBe(40);
    expect(store.active()).toHaveLength(1);

    const sent = await quotes.send(VENUE, request?.id ?? '', QUOTE, 'venue-manager', NOW);
    expect(sent).toMatchObject({
      status: 'sent',
      currency: 'PHP',
      totalMinor: 40 * 250_000 + 1_500_000,
      depositMinor: 3_000_000,
      expired: false,
    });

    const accepted = await quotes.accept(ORGANIZER, EVENT, NOW);
    expect(accepted.status).toBe('accepted');
    expect(store.active()).toHaveLength(1);
    expect(store.active()[0]?.status).toBe('accepted');
    expect(teeRows).toHaveLength(0);

    const booking = store.active()[0];
    if (booking === undefined) throw new Error('no booking');
    await payments.onAccepted(booking, NOW);
    const payment = await payments.forOrganizer(ORGANIZER, EVENT);
    expect(payment).toMatchObject({
      basis: 'quote',
      amountMinor: 3_000_000,
      quoteTotalMinor: 11_500_000,
      currency: 'PHP',
    });
  });

  it('refuses an expired quote, keeps a declined request open, and replaces a quote', async () => {
    const { quotes, quoteStore, service } = setup();
    const request = await service.requestFor(
      facts({ venueSetupTypeId: GOLF, partySize: 40, startsAt: EIGHT, durationMin: 300 }),
    );
    const bookingId = request?.id ?? '';

    await quotes.send(VENUE, bookingId, QUOTE, 'venue-manager', NOW);
    const later = new Date(NOW.getTime() + 4 * 24 * HOUR);
    await expect(quotes.accept(ORGANIZER, EVENT, later)).rejects.toBeInstanceOf(
      VenueBookingRejectedError,
    );
    expect((await quotes.forOrganizer(ORGANIZER, EVENT, later))?.expired).toBe(true);

    await quotes.send(VENUE, bookingId, QUOTE, 'venue-manager', NOW);
    expect(quoteStore.rows.map((row) => row.status)).toEqual(['withdrawn', 'sent']);

    const declined = await quotes.decline(ORGANIZER, EVENT, NOW);
    expect(declined.status).toBe('declined');
    expect((await service.forOrganizer(EVENT, ORGANIZER)).row.status).toBe('requested');
  });

  it('only the organizer answers, and only a request still waiting is quoted', async () => {
    const { quotes, service } = setup();
    const request = await service.requestFor(
      facts({ venueSetupTypeId: GOLF, partySize: 40, startsAt: EIGHT, durationMin: 300 }),
    );
    await quotes.send(VENUE, request?.id ?? '', QUOTE, 'venue-manager', NOW);
    await expect(quotes.accept('someone-else', EVENT, NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
    await quotes.accept(ORGANIZER, EVENT, NOW);
    await expect(
      quotes.send(VENUE, request?.id ?? '', QUOTE, 'venue-manager', NOW),
    ).rejects.toMatchObject({ reason: 'illegal_transition' });
  });
});

describe('shotgun starts (TASK-243l)', () => {
  const SHOTGUN: VenueQuoteShotgun = {
    holes: 18,
    starts: [
      { hole: 1, groups: 2 },
      { hole: 2, groups: 2 },
      { hole: 10, groups: 1 },
    ],
  };
  const DATE = EIGHT.toISOString().slice(0, 10) as CalendarDate;
  const at = (hours: number, minutes: number): string =>
    new Date(EIGHT.getTime() + ((hours - 8) * 60 + minutes) * 60_000).toISOString();
  const outing = () =>
    facts({ venueSetupTypeId: GOLF, partySize: 40, startsAt: EIGHT, durationMin: 300 });

  it('a shotgun outing accepted for 08:00 removes that morning’s tee times for the round’s length, and the quote names the starting holes', async () => {
    const { quotes, service, tee, offer, blocks } = setup({ ...SHEET, turnMin: 130 });
    const request = await service.requestFor(outing());

    const sent = await quotes.send(
      VENUE,
      request?.id ?? '',
      { ...QUOTE, shotgun: SHOTGUN },
      'venue-manager',
      NOW,
    );
    expect(sent.shotgun?.holes).toBe(18);
    expect(sent.shotgun?.starts.map((start) => start.hole)).toEqual([1, 2, 10]);
    const before = (await tee.teeTimesOn(VENUE, GOLF, offer, DATE, NOW)).map((time) => time.at);
    expect(before).toContain(at(8, 0));
    expect(blocks).toHaveLength(0);

    await quotes.accept(ORGANIZER, EVENT, NOW);
    expect(blocks).toEqual([
      expect.objectContaining({ reason: 'shotgun', startsAt: EIGHT, bookingId: request?.id }),
    ]);
    // 18 holes at a 130-minute turn: two nines, 08:00 to 12:20.
    const after = (await tee.teeTimesOn(VENUE, GOLF, offer, DATE, NOW)).map((time) => time.at);
    expect(after.filter((time) => time >= at(8, 0) && time < at(12, 20))).toEqual([]);
    expect(after).toContain(at(7, 50));
    expect(after).toContain(at(12, 20));
    expect((await quotes.forOrganizer(ORGANIZER, EVENT, NOW))?.shotgun).toEqual(SHOTGUN);
  });

  it('a nine-hole shotgun closes one turn', async () => {
    const { quotes, service, tee, offer } = setup({ ...SHEET, turnMin: 130 });
    const request = await service.requestFor(outing());
    await quotes.send(
      VENUE,
      request?.id ?? '',
      { ...QUOTE, shotgun: { ...SHOTGUN, holes: 9 } },
      'venue-manager',
      NOW,
    );
    await quotes.accept(ORGANIZER, EVENT, NOW);
    const after = (await tee.teeTimesOn(VENUE, GOLF, offer, DATE, NOW)).map((time) => time.at);
    expect(after).not.toContain(at(10, 0));
    expect(after).toContain(at(10, 10));
  });

  it('refuses a shotgun quote on a course whose sheet states no turn', async () => {
    const { quotes, service, quoteStore } = setup();
    const request = await service.requestFor(outing());
    await expect(
      quotes.send(VENUE, request?.id ?? '', { ...QUOTE, shotgun: SHOTGUN }, 'venue-manager', NOW),
    ).rejects.toMatchObject({ reason: 'invalid' });
    expect(quoteStore.rows).toHaveLength(0);
  });

  it('reopens the sheet when the acceptance is refused', async () => {
    const h = setup({ ...SHEET, turnMin: 130 });
    const request = await h.service.requestFor(outing());
    await h.quotes.send(
      VENUE,
      request?.id ?? '',
      { ...QUOTE, shotgun: SHOTGUN },
      'venue-manager',
      NOW,
    );
    vi.spyOn(h.service, 'decide').mockRejectedValueOnce(
      new VenueBookingRejectedError('invalid', 'The course is full.'),
    );
    await expect(h.quotes.accept(ORGANIZER, EVENT, NOW)).rejects.toBeInstanceOf(
      VenueBookingRejectedError,
    );
    expect(h.blocks).toHaveLength(0);
    expect(h.quoteStore.rows.map((row) => row.status)).toEqual(['sent']);
  });
});
