/**
 * TASK-241c acceptance (`EVT-22`, PRD §12 q1348, ADR-180 §3–4): a verified club
 * offering pickleball for instant booking lets the organizer hold two courts
 * for the event's slot; Send confirms the hold with no venue decision; a hold
 * that lapses frees its courts and the venue is asked as before; inside the
 * notice window, below the tier or with the flag off, the hold is refused and
 * the form falls back to a request.
 */

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_VENUE_LANE_RULES,
  type VenueLaneRules,
  type VenueUnitFacts,
} from '../../../src/modules/business/venue/venue-units.service.js';
import type { EventBookingFacts } from '../../../src/modules/event/bookings/event-bookings.port.js';
import {
  VenueHoldRefusedError,
  VenueHoldService,
} from '../../../src/modules/restaurant/venue-hold.service.js';
import { VenueBookingEvents } from '../../../src/modules/restaurant/venue-booking.events.js';
import { EVENT, MANAGER, ORGANIZER, VENUE, facts, harness } from './support/restaurant-fakes.js';

const PICKLEBALL = '11111111-0000-4000-8000-000000000001';
const GYM = '22222222-0000-4000-8000-000000000001';
const HOUR = 3_600_000;
/*
 * Send confirms through `onTrigger`, which reads the real clock (a hold expires
 * by being read), so these holds are made at the real `now` for an event ten
 * days ahead — well outside a 24-hour notice.
 */
const NOW = new Date();
const STARTS = new Date(NOW.getTime() + 10 * 24 * HOUR);

const UNITS: VenueUnitFacts[] = [1, 2, 3, 4].map((cell) => ({
  id: `pb-${cell}`,
  venueTypeId: PICKLEBALL,
  spaceId: GYM,
  cellBase: 3,
  label: `Court ${cell}`,
  cells: [cell],
  status: 'active',
  position: cell,
}));

interface Options {
  readonly flag?: boolean;
  readonly instant?: boolean;
  readonly tier?: 'listed' | 'claimed' | 'verified' | 'licensed';
  readonly notice?: number;
  readonly facts?: Partial<EventBookingFacts>;
  /** TASK-243b: the offer's lane rules. */
  readonly rules?: Partial<VenueLaneRules>;
  /** TASK-243g: the offer's own booking page. */
  readonly external?: string;
}

function setup(options: Options = {}) {
  const h = harness({
    units: UNITS,
    unitsOn: true,
    ...(options.external === undefined ? {} : { externalBookingUrl: options.external }),
  });
  h.facts.set(
    EVENT,
    facts({
      venueSetupTypeId: PICKLEBALL,
      unitsRequested: 2,
      partySize: 4,
      startsAt: STARTS,
      ...options.facts,
    }),
  );
  const config: Record<string, unknown> = {
    'venue.hold_minutes': 10,
    'venue.instant_book_min_tier': 'verified',
  };
  const holds = new VenueHoldService(
    { transaction: async <T>(run: (manager: unknown) => Promise<T>) => run({}) } as never,
    h.store as never,
    {
      factsFor: async (id: string) => h.facts.get(id),
      titlesFor: async () => new Map(),
    },
    {
      instantOffer: async () => ({
        instantBook: options.instant ?? true,
        minNoticeHours: options.notice ?? 24,
        tier: options.tier ?? 'verified',
      }),
      externalBookingUrl: async () => options.external ?? null,
      courtRules: async () => [],
    } as never,
    {
      unitsOf: async () => UNITS,
      laneRules: async (): Promise<VenueLaneRules> => ({
        ...DEFAULT_VENUE_LANE_RULES,
        ...options.rules,
      }),
    } as never,
    {
      isOn: async (key: string) => key === 'venue_instant_book' && (options.flag ?? true),
    } as never,
    { get: async (key: string) => config[key] } as never,
    new VenueBookingEvents({ publish: async () => ({}) } as never),
  );
  return { ...h, holds };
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

describe('instant booking holds (TASK-241c)', () => {
  it('offers the free courts, then holds two of them for ten minutes', async () => {
    const { holds, store } = setup();

    const before = await holds.options(ORGANIZER, EVENT, NOW);
    expect(before).toMatchObject({ available: true, refusal: null, unitsRequested: 2, hold: null });
    expect(before.freeUnits.map((unit) => unit.id)).toEqual(['pb-1', 'pb-2', 'pb-3', 'pb-4']);

    const after = await holds.hold(ORGANIZER, EVENT, {}, NOW);
    expect(after.hold?.unitIds).toEqual(['pb-1', 'pb-2']);
    expect(after.hold?.expiresAt).toBe(new Date(NOW.getTime() + 10 * 60_000).toISOString());
    const [row] = store.active();
    expect(row).toMatchObject({ status: 'held', instant: true, capacityBlocked: false });
    expect(store.cells.every((cell) => cell.expiresAt !== null)).toBe(true);
  });

  it('holding again replaces the hold rather than adding a second', async () => {
    const { holds, store } = setup();
    await holds.hold(ORGANIZER, EVENT, {}, NOW);
    const again = await holds.hold(ORGANIZER, EVENT, { unitIds: ['pb-3', 'pb-4'] }, NOW);
    expect(again.hold?.unitIds).toEqual(['pb-3', 'pb-4']);
    expect(store.active()).toHaveLength(1);
    expect(store.cells.map((cell) => cell.cell).toSorted()).toEqual([3, 4]);
  });

  it('refuses with the reason the form words, and the form falls back to a request', async () => {
    expect(
      await refusalOf(() => setup({ flag: false }).holds.hold(ORGANIZER, EVENT, {}, NOW)),
    ).toBe('off');
    expect(
      await refusalOf(() => setup({ instant: false }).holds.hold(ORGANIZER, EVENT, {}, NOW)),
    ).toBe('not_instant');
    expect(
      await refusalOf(() => setup({ tier: 'claimed' }).holds.hold(ORGANIZER, EVENT, {}, NOW)),
    ).toBe('tier');
    expect(
      await refusalOf(() =>
        setup({ notice: 24 }).holds.hold(
          ORGANIZER,
          EVENT,
          {},
          new Date(STARTS.getTime() - 23 * HOUR),
        ),
      ),
    ).toBe('notice');
    expect(
      await refusalOf(() =>
        setup({ facts: { venueSetupTypeId: null } }).holds.hold(ORGANIZER, EVENT, {}, NOW),
      ),
    ).toBe('no_setup');
    expect(
      await refusalOf(() =>
        setup({ facts: { unitsRequested: 5 } }).holds.hold(ORGANIZER, EVENT, {}, NOW),
      ),
    ).toBe('unit_taken');
  });

  it('is the organizer’s alone', async () => {
    const { holds } = setup();
    await expect(holds.hold(MANAGER, EVENT, {}, NOW)).rejects.toThrow('No such event.');
  });

  it('Send confirms the hold with no venue decision, keeping its courts for good', async () => {
    const { holds, service, store, threads } = setup();
    await holds.hold(ORGANIZER, EVENT, {}, NOW);

    const confirmed = await service.onTrigger(EVENT, 'sent');

    expect(confirmed).toMatchObject({ status: 'accepted', capacityBlocked: true, decidedBy: null });
    expect(store.cells.every((cell) => cell.expiresAt === null)).toBe(true);
    expect(threads.lines.at(-1)?.body).toContain('Booked instantly');
  });

  it('a venue cannot answer a hold', async () => {
    const { holds, service, store } = setup();
    await holds.hold(ORGANIZER, EVENT, {}, NOW);
    const [row] = store.active();
    await expect(service.decide(VENUE, row!.id, 'accept', {}, MANAGER, NOW)).rejects.toThrow(
      'instant booking',
    );
  });

  it('a lapsed hold reads as expired, frees its courts, and the venue is asked as before', async () => {
    const { holds, service, store } = setup();
    // Held long enough ago that the ten minutes have passed by now.
    await holds.hold(ORGANIZER, EVENT, {}, new Date(Date.now() - 60 * 60_000));

    const options = await holds.options(ORGANIZER, EVENT, new Date());
    expect(options.hold).toBeNull();

    const booking = await service.onTrigger(EVENT, 'confirmed');
    expect(booking?.status).toBe('requested');
    expect([...store.rows.values()].map((row) => row.status).toSorted()).toEqual([
      'expired',
      'requested',
    ]);
    expect(store.cells).toHaveLength(0);
  });

  it('a released hold frees its courts', async () => {
    const { holds, store } = setup();
    await holds.hold(ORGANIZER, EVENT, {}, NOW);
    await holds.release(ORGANIZER, EVENT, NOW);
    expect(store.active()).toHaveLength(0);
    expect(store.cells).toHaveLength(0);
  });
});

/*
 * TASK-243a/b (`RST-6`, PRD §12 q1350, ADR-181): the same four courts read as
 * lanes in a row — a golf course is never held, a bowling group gets enough
 * lanes for its size, side by side when asked, and the lanes stay taken
 * through the turnaround.
 */
describe('golf and bowling rules on a hold (TASK-243a/b)', () => {
  it('never holds a type sold by player place (a golf course): the form sends a request', async () => {
    const { holds, store } = setup({ rules: { bookingModel: 'places' } });
    expect(await refusalOf(() => holds.hold(ORGANIZER, EVENT, {}, NOW))).toBe('not_instant');
    expect((await holds.options(ORGANIZER, EVENT, NOW)).refusal).toBe('not_instant');
    expect(store.active()).toHaveLength(0);
  });

  it('asks for ⌈party ÷ people per lane⌉ lanes: 7 bowlers at 3 a lane take 3', async () => {
    const { holds } = setup({
      rules: { maxPerUnit: 3 },
      facts: { unitsRequested: 1, partySize: 7 },
    });
    expect((await holds.options(ORGANIZER, EVENT, NOW)).unitsRequested).toBe(3);
    // Picking two by hand is below the floor of three.
    expect(
      await refusalOf(() => holds.hold(ORGANIZER, EVENT, { unitIds: ['pb-1', 'pb-2'] }, NOW)),
    ).toBe('unit_taken');
    const held = await holds.hold(ORGANIZER, EVENT, {}, NOW);
    expect(held.hold?.unitIds).toEqual(['pb-1', 'pb-2', 'pb-3']);
  });

  it('holds the lanes through the turnaround, leaving the booking’s own slot alone', async () => {
    const { holds, store } = setup({ rules: { turnaroundMinutes: 15 } });
    await holds.hold(ORGANIZER, EVENT, {}, NOW);
    const [row] = store.active();
    const end = new Date(STARTS.getTime() + 120 * 60_000);
    expect(row?.slotEnd.getTime()).toBe(end.getTime());
    expect(store.cells.every((cell) => cell.end.getTime() === end.getTime() + 15 * 60_000)).toBe(
      true,
    );
  });

  it('takes side-by-side lanes when the offer requires them, and refuses lanes that are not', async () => {
    const { holds } = setup({ rules: { adjacency: 'required' } });
    expect(
      await refusalOf(() => holds.hold(ORGANIZER, EVENT, { unitIds: ['pb-1', 'pb-3'] }, NOW)),
    ).toBe('unit_taken');
    const held = await holds.hold(ORGANIZER, EVENT, { unitIds: ['pb-2', 'pb-3'] }, NOW);
    expect(held.hold?.unitIds).toEqual(['pb-2', 'pb-3']);
  });
});

/*
 * TASK-243g acceptance (`BIZ-10`, ADR-181 §5): a venue in external mode shows
 * "Book on the venue's site" and takes no hold — and no request, so nothing is
 * charged — whether or not instant booking is open.
 */
describe('external booking mode (TASK-243g)', () => {
  const SITE = 'https://bookings.example-lanes.ph/reserve?lane=1';

  it('answers the venue’s own page instead of a hold, and refuses a hold', async () => {
    const { holds, store } = setup({ external: SITE });

    const options = await holds.options(ORGANIZER, EVENT, NOW);
    expect(options).toMatchObject({
      available: false,
      refusal: 'external',
      externalBookingUrl: SITE,
      freeUnits: [],
    });
    expect(await refusalOf(() => holds.hold(ORGANIZER, EVENT, {}, NOW))).toBe('external');
    expect(store.active()).toHaveLength(0);
    expect(store.cells).toHaveLength(0);
  });

  it('is external with instant booking off too', async () => {
    const { holds } = setup({ external: SITE, flag: false });
    expect(await refusalOf(() => holds.hold(ORGANIZER, EVENT, {}, NOW))).toBe('external');
  });

  it('never sends the venue a request at Send, so nothing is charged; the event keeps the venue', async () => {
    const { service, store, threads } = setup({ external: SITE });
    expect(await service.onTrigger(EVENT, 'confirmed')).toBeNull();
    expect(store.rows.size).toBe(0);
    expect(threads.lines).toHaveLength(0);
  });

  it('a venue booked through JEIGER is asked as before', async () => {
    const { service } = setup();
    expect((await service.onTrigger(EVENT, 'confirmed'))?.status).toBe('requested');
  });
});
