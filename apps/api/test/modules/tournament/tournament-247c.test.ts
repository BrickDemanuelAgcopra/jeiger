/**
 * TASK-247c (`TRN-6`, `RST-7`; PRD §12 q1416, q1417): a bowling round's lanes
 * asked of a centre and held on its units once it accepts, the request's inbox
 * thread and the notice to whoever asked — the restaurant module's half over
 * in-memory stores, and the tournament module's ask from a bowling start list.
 *
 * Every expected instant and lane is worked by hand beside it.
 */

import {
  BOWLING_USBC_2026_PRESET,
  canTransitionVenueBooking,
  type VenueBookingStatus,
  type VenueCellHold,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { VenueBookingRejectedError } from '../../../src/modules/restaurant/venue-booking-errors.js';
import {
  VenueTournamentHoldService,
  tournamentHoldRequestLine,
} from '../../../src/modules/restaurant/venue-tournament-hold.service.js';
import type { VenueTournamentHoldRecord } from '../../../src/modules/restaurant/venue-tournament-hold.store.js';
import type {
  VenueTournamentHoldAsk,
  VenueTournamentHoldsPort,
} from '../../../src/modules/restaurant/venue-tournament-holds.port.js';
import { TournamentVenueHoldService } from '../../../src/modules/tournament/tournament-venue-hold.service.js';

const TOURNAMENT = '11111111-0000-4000-8000-000000002473';
const DIVISION = '22222222-0000-4000-8000-000000002473';
const ORGANIZER = '33333333-0000-4000-8000-000000002473';
const CENTRE = '44444444-0000-4000-8000-000000002473';
const LANE_TYPE = '55555555-0000-4000-8000-000000002473';
const BOOKING = '66666666-0000-4000-8000-000000002473';
const MANAGER = '77777777-0000-4000-8000-000000002473';
const THREAD = '88888888-0000-4000-8000-000000002473';

/** 18:00 UTC on 2 March 2027, plus minutes. */
const at = (minutes: number): Date => new Date(Date.UTC(2027, 2, 2, 18, minutes));

async function rejection<T extends Error>(
  kind: new (...args: never[]) => T,
  run: () => Promise<unknown>,
): Promise<T> {
  try {
    await run();
  } catch (error) {
    if (error instanceof kind) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

/** Four lanes, each its own cell of one hall, in the centre's order. */
const LANES = [1, 2, 3, 4].map((n) => ({
  id: `lane-${String(n)}`,
  venueTypeId: LANE_TYPE,
  spaceId: 'hall',
  cellBase: 7,
  label: `Lane ${String(n)}`,
  cells: [n],
  status: 'active' as const,
  position: n,
}));

const ASK: VenueTournamentHoldAsk = {
  tournamentId: TOURNAMENT,
  holdKey: `${DIVISION}:1`,
  label: 'Spring Rollers — Open, round 1',
  businessId: CENTRE,
  venueTypeId: LANE_TYPE,
  start: 'lanes',
  startsAt: at(0),
  endsAt: at(90),
  players: 6,
  actorUserId: ORGANIZER,
  lanes: { first: 2, last: 3 },
};

/**
 * `venue_bookings`, `venue_tournament_holds` and `venue_cell_holds` in memory,
 * the centre's units, its inbox and the notices.
 */
function centreHarness(
  options: {
    readonly taken?: readonly VenueCellHold[];
    readonly bookingModel?: 'exclusive' | 'places';
  } = {},
) {
  let status: VenueBookingStatus = 'requested';
  let conversationId: string | null = null;
  let notes: string | null = null;
  const held = new Map<string, { readonly start: Date; readonly end: Date }>();
  const record = (): VenueTournamentHoldRecord => ({
    bookingId: BOOKING,
    tournamentId: TOURNAMENT,
    holdKey: ASK.holdKey,
    label: ASK.label,
    businessId: CENTRE,
    venueTypeId: LANE_TYPE,
    start: 'lanes',
    startsAt: ASK.startsAt,
    endsAt: ASK.endsAt,
    players: ASK.players,
    status,
    held: held.size > 0,
    decidedAt: null,
    notes,
    laneRange: { first: 2, last: 3 },
    requestedBy: ORGANIZER,
    conversationId,
  });
  const dataSource = { transaction: async <T>(run: (manager: unknown) => Promise<T>) => run({}) };
  const store = {
    standing: async () => null,
    insert: async () => BOOKING,
    byId: async () => record(),
    forTournament: async () => [record()],
    forBusiness: async () => [record()],
    heldUnitIds: async () => [...held.keys()],
  };
  const bookings = {
    lockVenue: async () => undefined,
    findForUpdate: async () => ({ id: BOOKING, status }),
    deleteLapsedHolds: async () => undefined,
    cellHolds: async () => options.taken ?? [],
    holdUnits: async (
      _booking: unknown,
      units: readonly { readonly id: string }[],
      slot: { readonly start: Date; readonly end: Date },
    ) => {
      for (const unit of units) held.set(unit.id, slot);
    },
    releaseCells: async () => {
      held.clear();
    },
    update: async (
      _id: string,
      patch: {
        readonly status?: VenueBookingStatus;
        readonly conversationId?: string;
        readonly notes?: string | null;
      },
    ) => {
      if (patch.status !== undefined) {
        if (!canTransitionVenueBooking(status, patch.status)) throw new Error('illegal');
        status = patch.status;
      }
      if (patch.conversationId !== undefined) conversationId = patch.conversationId;
      if (patch.notes !== undefined) notes = patch.notes;
    },
  };
  const events = { updated: async () => undefined };
  const units = {
    laneRules: async () => ({
      turnaroundMinutes: 15,
      maxPerUnit: null,
      adjacency: 'none',
      bookingModel: options.bookingModel ?? 'exclusive',
    }),
    unitsOf: async () => LANES,
  };
  const threads = {
    opened: [] as { readonly subjectType: string; readonly customerId: string }[],
    lines: [] as string[],
    openSystemThread: async (input: {
      readonly subjectType: string;
      readonly customerId: string;
    }) => {
      threads.opened.push(input);
      return { conversationId: THREAD, created: true };
    },
    postSystemLine: async (_conversation: string, body: string) => {
      threads.lines.push(body);
    },
    businessTeam: async () => [MANAGER],
  };
  const notifications = {
    sent: [] as {
      readonly templateKey: string;
      readonly recipients: readonly { readonly userId: string }[];
      readonly idempotencyKey: string;
    }[],
    trigger: async (input: {
      readonly templateKey: string;
      readonly recipients: readonly { readonly userId: string }[];
      readonly idempotencyKey: string;
    }) => {
      notifications.sent.push(input);
    },
  };
  const venues = { bookingProfile: async () => ({ name: 'Strike Hall' }) };
  const service = new VenueTournamentHoldService(
    dataSource as never,
    store as never,
    bookings as never,
    events as never,
    undefined,
    units as never,
    threads as never,
    notifications as never,
    venues as never,
  );
  return { service, held, threads, notifications, status: () => status };
}

describe('a centre is asked for a bowling round’s lanes (q1416, q1417)', () => {
  it('binds lanes 2–3 to the centre’s 2nd and 3rd lanes, and opens a Tournament request thread', async () => {
    const h = centreHarness();
    const answer = await h.service.request(ASK);
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.hold.lanes).toEqual([
      { lane: 2, unitId: 'lane-2', label: 'Lane 2' },
      { lane: 3, unitId: 'lane-3', label: 'Lane 3' },
    ]);
    expect(h.threads.opened).toEqual([
      expect.objectContaining({ subjectType: 'tournament_hold', customerId: ORGANIZER }),
    ]);
    expect(h.notifications.sent).toEqual([
      expect.objectContaining({
        templateKey: 'business.tournament_hold_request',
        recipients: [{ userId: MANAGER }],
        idempotencyKey: `tournament-hold-request:${BOOKING}`,
      }),
    ]);
  });

  it('refuses lanes the centre does not have, and an offer not booked by the lane', async () => {
    const h = centreHarness();
    // Four lanes: lanes 4–5 are not all there.
    expect(await h.service.request({ ...ASK, lanes: { first: 4, last: 5 } })).toEqual({
      ok: false,
      refusal: 'no_lanes',
    });
    expect(await h.service.request({ ...ASK, lanes: undefined })).toEqual({
      ok: false,
      refusal: 'no_lanes',
    });
    const places = centreHarness({ bookingModel: 'places' });
    expect(await places.service.request(ASK)).toEqual({ ok: false, refusal: 'no_lanes' });
    expect(places.threads.opened).toEqual([]);
  });

  it('holds the lanes’ cells for the window and the turnaround once the centre accepts', async () => {
    const h = centreHarness();
    const accepted = await h.service.decide(
      CENTRE,
      BOOKING,
      'accept',
      'Shoes at the desk',
      MANAGER,
    );
    expect(h.status()).toBe('accepted');
    expect(accepted.held).toBe(true);
    // 18:00 to 19:30, plus the offer's 15-minute turnaround: 19:45.
    expect([...h.held.entries()]).toEqual([
      ['lane-2', { start: at(0), end: at(105) }],
      ['lane-3', { start: at(0), end: at(105) }],
    ]);
    expect(accepted.lanes?.map((lane) => [lane.lane, lane.label])).toEqual([
      [2, 'Lane 2'],
      [3, 'Lane 3'],
    ]);
    expect(h.notifications.sent).toEqual([
      expect.objectContaining({
        templateKey: 'events.tournament_venue_hold_decision',
        recipients: [{ userId: ORGANIZER }],
        idempotencyKey: `tournament-hold-decision:${BOOKING}:accepted`,
      }),
    ]);
  });

  it('refuses `unit_taken` when a lane is booked inside the window, holding nothing', async () => {
    // Lane 3's cell taken 19:00–20:00: it overlaps 18:00–19:45.
    const h = centreHarness({
      taken: [{ spaceId: 'hall', cell: 3, start: at(60), end: at(120) }],
    });
    const refused = await rejection(VenueBookingRejectedError, async () =>
      h.service.decide(CENTRE, BOOKING, 'accept', null, MANAGER),
    );
    expect(refused.reason).toBe('unit_taken');
    expect(refused.details).toEqual({ lanes: [3] });
    expect(h.status()).toBe('requested');
    expect(h.held.size).toBe(0);
    expect(h.notifications.sent).toEqual([]);
  });

  it('frees the lanes when the tournament withdraws an accepted hold', async () => {
    const h = centreHarness();
    await h.service.decide(CENTRE, BOOKING, 'accept', null, MANAGER);
    const answer = await h.service.withdraw(TOURNAMENT, BOOKING, ORGANIZER);
    expect(answer.ok).toBe(true);
    expect(h.status()).toBe('cancelled');
    expect(h.held.size).toBe(0);
  });

  it('says what is asked in the thread’s first line', () => {
    const line = tournamentHoldRequestLine({
      bookingId: BOOKING,
      tournamentId: TOURNAMENT,
      holdKey: ASK.holdKey,
      label: ASK.label,
      businessId: CENTRE,
      venueTypeId: LANE_TYPE,
      start: 'lanes',
      startsAt: at(0),
      endsAt: at(90),
      players: 6,
      status: 'requested',
      held: false,
      decidedAt: null,
      notes: null,
      laneRange: { first: 2, last: 3 },
      requestedBy: ORGANIZER,
      conversationId: null,
    });
    expect(line).toContain('lanes 2–3');
    expect(line).toContain('2027-03-02T18:00:00.000Z');
    expect(line).toContain('6 players');
  });
});

/* ----------------------------------------- the tournament's bowling ask */

describe('a bowling round asks for the lanes its start list names (q1416)', () => {
  it('asks lanes 1–4 from the first squad to the last squad’s end', async () => {
    const asks: VenueTournamentHoldAsk[] = [];
    const port: VenueTournamentHoldsPort = {
      request: async (ask) => {
        asks.push(ask);
        return {
          ok: true,
          hold: {
            bookingId: BOOKING,
            tournamentId: ask.tournamentId,
            holdKey: ask.holdKey,
            label: ask.label,
            businessId: ask.businessId,
            venueTypeId: ask.venueTypeId,
            start: ask.start,
            startsAt: ask.startsAt,
            endsAt: ask.endsAt,
            players: ask.players,
            status: 'requested',
            held: false,
            decidedAt: null,
            notes: null,
            lanes: [],
          },
        };
      },
      holdsFor: async () => [],
      withdraw: async () => ({ ok: false, refusal: 'not_found' }),
    };
    const store = {
      pool: {},
      tournamentById: async () => ({
        id: TOURNAMENT,
        organizerUserId: ORGANIZER,
        sport: 'bowling',
        title: 'Spring Rollers',
        status: 'live',
        rulesetSnapshot: BOWLING_USBC_2026_PRESET,
        completionGrantAt: null,
      }),
      divisionById: async () => ({
        id: DIVISION,
        tournamentId: TOURNAMENT,
        name: 'Open',
        entryKind: 'singles',
        teamSize: 1,
        format: 'aggregate',
        status: 'drawn',
      }),
      staffOf: async () => [],
      insertAudit: async () => undefined,
    };
    // Squad 1 at 18:00 on pairs 1–2 and 3–4; squad 2 two hours later on pair 1–2.
    const cards = {
      cardsOf: async () => [
        { round: 1, startsAt: at(0), startHole: null, lane: 1 },
        { round: 1, startsAt: at(0), startHole: null, lane: 3 },
        { round: 1, startsAt: at(120), startHole: null, lane: 1 },
      ],
    };
    const gate = {
      assertMayRun: async () => undefined,
      sportIsOn: async () => true,
      assertFeatureOn: async () => undefined,
    };
    const service = new TournamentVenueHoldService(
      store as never,
      cards as never,
      gate as never,
      port,
    );
    const actor = {
      userId: ORGANIZER,
      entitlement: { userId: ORGANIZER, audience: 'organizer' as const },
      flags: { userId: ORGANIZER },
    };
    const view = await service.request(actor, TOURNAMENT, DIVISION, 1, {
      businessId: CENTRE,
      venueTypeId: LANE_TYPE,
    });
    // Lanes 1 (pair 1–2) to 4 (pair 3–4); 18:00 to the last squad (20:00) plus the
    // shorter of the gap between squads (120 min) and a series (`matchMinutes`, 90): 21:30.
    expect(asks).toEqual([
      expect.objectContaining({
        start: 'lanes',
        lanes: { first: 1, last: 4 },
        startsAt: at(0),
        endsAt: at(210),
        players: 3,
      }),
    ]);
    expect(view).toMatchObject({ start: 'lanes', lanes: [] });
  });
});
