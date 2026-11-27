/**
 * TASK-247b (`TRN-6`, `TRN-10`, `RST-7`; PRD §12 q1408–q1413): the API halves
 * of golf match play and a tournament's tee-sheet hold.
 *
 * - The golf card's rules (players per side, holes, the entered index), the
 *   strokes each player receives and the better seed, worked by hand.
 * - The window a round's start list asks the course for.
 * - `TournamentVenueHoldService`: refused without the restaurant's port, the
 *   switch, a start list, or for a bowling round (no lane model, q1413).
 * - `VenueTournamentHoldService`: the course's acceptance closes the window on
 *   its sheet only when nothing stands inside it, a refused acceptance writes
 *   nothing, and a withdrawal reopens the sheet.
 *
 * The SQL is the integration suite's; the stores here are in memory.
 */

import {
  BOWLING_USBC_2026_PRESET,
  GOLF_WHS_2024_PRESET,
  canTransitionVenueBooking,
  type GolfCourse,
  type VenueBookingStatus,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { VenueBookingRejectedError } from '../../../src/modules/restaurant/venue-booking-errors.js';
import { VenueTournamentHoldService } from '../../../src/modules/restaurant/venue-tournament-hold.service.js';
import type {
  VenueTournamentHoldAsk,
  VenueTournamentHoldFact,
  VenueTournamentHoldsPort,
} from '../../../src/modules/restaurant/venue-tournament-holds.port.js';
import { TournamentRejectedError } from '../../../src/modules/tournament/tournament.errors.js';
import {
  betterSeedSide,
  golfMatchCardProblem,
  golfMatchCardState,
} from '../../../src/modules/tournament/tournament-golf-match.service.js';
import {
  TournamentVenueHoldService,
  isShotgun,
  roundOfHoldKey,
  startListWindow,
  venueHoldKey,
} from '../../../src/modules/tournament/tournament-venue-hold.service.js';

/** Course Handicap = index: Slope 113, Course Rating = Par (18 par-4 holes, SI n on hole n). */
const NEUTRAL: GolfCourse = {
  name: 'Neutral Links',
  tee: 'White',
  courseRating: 72,
  slopeRating: 113,
  holes: Array.from({ length: 18 }, (_, index) => ({ par: 4, strokeIndex: index + 1 })),
};

const PLAY = {
  competitions: ['singles', 'four_ball'] as ('singles' | 'four_ball')[],
  singlesAllowancePercent: 100,
  fourBallAllowancePercent: 90,
  halvedMatch: 'extra_holes' as const,
};

const player = (handicapIndex: number, holes: (number | null)[]) => ({
  handicapIndex,
  source: 'GHIN',
  date: '2027-03-01',
  holes,
});

const fours = (count: number): number[] => Array.from({ length: count }, () => 4);

/** 13:00 UTC on 6 March 2027, plus minutes. */
const at = (minutes: number): Date => new Date(Date.UTC(2027, 2, 6, 13, minutes));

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

describe('the golf match card (q1408, q1409)', () => {
  const rules = { maxHandicapIndex: 54, matchPlay: PLAY };

  it('takes one player a side in singles and two in four-ball', () => {
    const one = { a: [player(10, fours(18))], b: [player(12, fours(18))] };
    expect(golfMatchCardProblem(rules, 'singles', NEUTRAL, one)).toBeNull();
    expect(golfMatchCardProblem(rules, 'four_ball', NEUTRAL, one)).toBe('players_mismatch');
  });

  it('takes the same holes from every player, at most a round of extra holes', () => {
    expect(
      golfMatchCardProblem(rules, 'singles', NEUTRAL, {
        a: [player(10, fours(18))],
        b: [player(12, fours(17))],
      }),
    ).toBe('holes_mismatch');
    expect(
      golfMatchCardProblem(rules, 'singles', NEUTRAL, {
        a: [player(10, fours(37))],
        b: [player(12, fours(37))],
      }),
    ).toBe('holes_mismatch');
    // Under `higher_seed` nobody plays an extra hole.
    expect(
      golfMatchCardProblem(
        { ...rules, matchPlay: { ...PLAY, halvedMatch: 'higher_seed' } },
        'singles',
        NEUTRAL,
        { a: [player(10, fours(19))], b: [player(12, fours(19))] },
      ),
    ).toBe('holes_mismatch');
  });

  it('refuses an index over the ruleset’s maximum or not in tenths', () => {
    expect(
      golfMatchCardProblem({ ...rules, maxHandicapIndex: 36 }, 'singles', NEUTRAL, {
        a: [player(36.1, [])],
        b: [player(12, [])],
      }),
    ).toBe('index_over_max');
    expect(
      golfMatchCardProblem(rules, 'singles', NEUTRAL, {
        a: [player(10.25, [])],
        b: [player(12, [])],
      }),
    ).toBe('index_tenths');
  });

  it('gives strokes on the difference and decides the match from the card', () => {
    // Indexes 10 and 15 on the neutral course: Course Handicaps 10 and 15; singles 100 %
    // of the difference → 0 and 5. Side b receives a stroke on SI 1–5 (holes 1–5).
    // Holes 1–5: a 4, b 5 net 4 → halved. Holes 6–8: a 4, b 5 (no stroke) → a.
    // Holes 9–16 halved: a 3 up with two to play after the 16th → "3&2", no extra.
    const b = [5, 5, 5, 5, 5, 5, 5, 5, ...fours(10)];
    const state = golfMatchCardState(
      NEUTRAL,
      PLAY,
      100,
      [player(10, fours(18))],
      [player(15, b)],
      'a',
    );
    expect(state.strokesA).toEqual([0]);
    expect(state.strokesB).toEqual([5]);
    expect(state.decision.round.result).toBe('3&2');
    expect(state.decision.holesWon).toEqual({ a: 3, b: 0 });
    expect(state.decision.winner).toBe('a');
  });

  it('names the better (lower) seed, side a when neither or both are seeded alike', () => {
    expect(betterSeedSide(1, 8)).toBe('a');
    expect(betterSeedSide(8, 1)).toBe('b');
    expect(betterSeedSide(null, 3)).toBe('b');
    expect(betterSeedSide(3, null)).toBe('a');
    expect(betterSeedSide(null, null)).toBe('a');
  });
});

describe('the window a start list asks for (q1412)', () => {
  it('runs tee times from the first to the last plus the gap between groups', () => {
    // 13:00, 13:10, 13:20 (two players at 13:20): the groups' gap is 10 and the
    // ruleset's interval 8 — the shorter, 8, closes it → 13:00–13:28.
    expect(startListWindow([at(0), at(10), at(20), at(20)], false, 8, 270)).toEqual({
      startsAt: at(0),
      endsAt: at(28),
    });
  });

  it('takes the ruleset’s interval for one tee time, and the round for a shotgun', () => {
    expect(startListWindow([at(0)], false, 10, 270)).toEqual({ startsAt: at(0), endsAt: at(10) });
    expect(startListWindow([at(0), at(0)], true, 10, 270)).toEqual({
      startsAt: at(0),
      endsAt: at(270),
    });
    expect(startListWindow([], false, 10, 270)).toBeNull();
  });

  it('reads a shotgun from one instant and holes other than the 1st and 10th', () => {
    const start = at(0);
    expect(
      isShotgun([
        { startsAt: start, startHole: 1 },
        { startsAt: start, startHole: 2 },
      ]),
    ).toBe(true);
    // Tees 1 and 10 at once are two-tee tee times, not a shotgun.
    expect(
      isShotgun([
        { startsAt: start, startHole: 1 },
        { startsAt: start, startHole: 10 },
      ]),
    ).toBe(false);
    expect(
      isShotgun([
        { startsAt: start, startHole: 1 },
        { startsAt: at(10), startHole: 2 },
      ]),
    ).toBe(false);
  });

  it('names a round by an opaque key and reads it back', () => {
    const key = venueHoldKey('5d7a0f3e-2c1b-4f8a-9e6d-1a2b3c4d5e6f', 2);
    expect(roundOfHoldKey(key)).toBe(2);
    expect(roundOfHoldKey('nonsense')).toBeNull();
  });
});

/* ------------------------------------------------- the tournament's request */

const TOURNAMENT = '11111111-0000-4000-8000-000000002471';
const DIVISION = '22222222-0000-4000-8000-000000002471';
const ORGANIZER = '33333333-0000-4000-8000-000000002471';
const COURSE_ID = '44444444-0000-4000-8000-000000002471';
const TEE_TYPE = '55555555-0000-4000-8000-000000002471';
const BOOKING = '66666666-0000-4000-8000-000000002471';

const actor = {
  userId: ORGANIZER,
  entitlement: { userId: ORGANIZER, audience: 'organizer' as const },
  flags: { userId: ORGANIZER },
};

function tournamentHarness(options: {
  readonly rules?: unknown;
  readonly starts?: readonly Date[];
  readonly flag?: boolean;
  readonly port?: VenueTournamentHoldsPort | null;
}) {
  const audits: string[] = [];
  const tournament = {
    id: TOURNAMENT,
    organizerUserId: ORGANIZER,
    sport: 'golf',
    title: 'Spring Open',
    status: 'live',
    rulesetSnapshot: options.rules ?? GOLF_WHS_2024_PRESET,
    completionGrantAt: null,
  };
  const store = {
    pool: {},
    tournamentById: async () => tournament,
    divisionById: async () => ({
      id: DIVISION,
      tournamentId: TOURNAMENT,
      name: 'Men',
      entryKind: 'singles',
      teamSize: 1,
      format: 'aggregate',
      status: 'drawn',
    }),
    staffOf: async () => [],
    insertAudit: async (_db: unknown, input: { readonly action: string }) => {
      audits.push(input.action);
    },
  };
  const cards = {
    cardsOf: async () =>
      (options.starts ?? []).map((startsAt, index) => ({
        round: 1,
        startsAt,
        startHole: 1,
        group: index + 1,
        lane: null,
      })),
  };
  const gate = {
    assertMayRun: async () => undefined,
    sportIsOn: async () => true,
    assertFeatureOn: async () => {
      if (options.flag === false) {
        throw new TournamentRejectedError('capability', 'off', { featureKey: 'tournament.create' });
      }
    },
  };
  const service = new TournamentVenueHoldService(
    store as never,
    cards as never,
    gate as never,
    options.port === undefined ? null : options.port,
  );
  return { service, audits };
}

function fakePort(answer: 'ok' | 'already_held' | 'no_tee_sheet') {
  const asks: VenueTournamentHoldAsk[] = [];
  const port: VenueTournamentHoldsPort = {
    request: async (ask) => {
      asks.push(ask);
      if (answer !== 'ok') return { ok: false, refusal: answer };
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
        },
      };
    },
    holdsFor: async () => [],
    withdraw: async () => ({ ok: false, refusal: 'not_found' }),
  };
  return { port, asks };
}

const INPUT = { businessId: COURSE_ID, venueTypeId: TEE_TYPE };

describe('a tournament asks a course to keep a round (q1412, q1413)', () => {
  it('asks for the start list’s window with every player, and audits it', async () => {
    const { port, asks } = fakePort('ok');
    const h = tournamentHarness({ starts: [at(0), at(10), at(20)], port });
    const view = await h.service.request(actor, TOURNAMENT, DIVISION, 1, INPUT);
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({
      tournamentId: TOURNAMENT,
      holdKey: `${DIVISION}:1`,
      label: 'Spring Open — Men, round 1',
      start: 'tee_times',
      startsAt: at(0),
      endsAt: at(30),
      players: 3,
    });
    expect(view).toMatchObject({ round: 1, status: 'requested', held: false });
    expect(h.audits).toEqual(['venue_hold_requested']);
  });

  it('refuses without the restaurant’s port rather than guessing', async () => {
    const h = tournamentHarness({ starts: [at(0)], port: null });
    const refused = await rejection(TournamentRejectedError, async () =>
      h.service.request(actor, TOURNAMENT, DIVISION, 1, INPUT),
    );
    expect(refused.reason).toBe('venue_hold_invalid');
    expect(refused.details).toEqual({ problem: 'unavailable' });
  });

  it('refuses with the switch off, before asking anybody', async () => {
    const { port, asks } = fakePort('ok');
    const h = tournamentHarness({ starts: [at(0)], port, flag: false });
    const refused = await rejection(TournamentRejectedError, async () =>
      h.service.request(actor, TOURNAMENT, DIVISION, 1, INPUT),
    );
    expect(refused.reason).toBe('capability');
    expect(asks).toEqual([]);
  });

  it('refuses a round with no start list, and a bowling round with no lanes yet', async () => {
    const { port } = fakePort('ok');
    const empty = tournamentHarness({ starts: [], port });
    expect(
      (
        await rejection(TournamentRejectedError, async () =>
          empty.service.request(actor, TOURNAMENT, DIVISION, 1, INPUT),
        )
      ).details,
    ).toEqual({ problem: 'no_start_list' });
    const bowling = tournamentHarness({ starts: [at(0)], port, rules: BOWLING_USBC_2026_PRESET });
    expect(
      (
        await rejection(TournamentRejectedError, async () =>
          bowling.service.request(actor, TOURNAMENT, DIVISION, 1, INPUT),
        )
      ).details,
      // TASK-247c (q1416): lanes are modelled now; a bowling start list with no lane is none.
    ).toEqual({ problem: 'no_start_list' });
  });

  it('answers a second request for the same round 409 `venue_hold_exists`', async () => {
    const { port } = fakePort('already_held');
    const h = tournamentHarness({ starts: [at(0)], port });
    const refused = await rejection(TournamentRejectedError, async () =>
      h.service.request(actor, TOURNAMENT, DIVISION, 1, INPUT),
    );
    expect(refused.reason).toBe('venue_hold_exists');
  });
});

/* ---------------------------------------------------- the course's answer */

/** `venue_bookings` + `venue_tournament_holds` + `venue_tee_blocks` in memory. */
function courseHarness(occupied: { readonly places: number; readonly blocks: number }) {
  let status: VenueBookingStatus = 'requested';
  const blocks = new Set<string>();
  const published: string[] = [];
  // TASK-247c: the store answers the record (a tee-sheet hold: no lanes, nobody to tell).
  const fact = (): VenueTournamentHoldFact & {
    readonly laneRange: null;
    readonly requestedBy: null;
    readonly conversationId: null;
  } => ({
    bookingId: BOOKING,
    tournamentId: TOURNAMENT,
    holdKey: `${DIVISION}:1`,
    label: 'Spring Open — Men, round 1',
    businessId: COURSE_ID,
    venueTypeId: TEE_TYPE,
    start: 'tee_times',
    startsAt: at(0),
    endsAt: at(30),
    players: 12,
    status,
    held: blocks.has(BOOKING),
    decidedAt: null,
    notes: null,
    laneRange: null,
    requestedBy: null,
    conversationId: null,
  });
  const dataSource = { transaction: async <T>(run: (manager: unknown) => Promise<T>) => run({}) };
  const holdStore = { byId: async () => fact() };
  const bookings = {
    lockVenue: async () => undefined,
    findForUpdate: async () => ({ id: BOOKING, status }),
    update: async (_id: string, patch: { readonly status?: VenueBookingStatus }) => {
      if (patch.status !== undefined) {
        if (!canTransitionVenueBooking(status, patch.status)) throw new Error('illegal');
        status = patch.status;
      }
    },
  };
  const events = {
    updated: async (row: { readonly status: VenueBookingStatus }) => {
      published.push(row.status);
    },
  };
  const tee = {
    offerFor: async () => ({}),
    occupiedBetween: async () => occupied,
    blockShotgun: async (input: { readonly bookingId: string; readonly reason?: string }) => {
      expect(input.reason).toBe('tournament');
      blocks.add(input.bookingId);
    },
    releaseShotgun: async (bookingId: string, reason: string) => {
      expect(reason).toBe('tournament');
      blocks.delete(bookingId);
    },
  };
  const service = new VenueTournamentHoldService(
    dataSource as never,
    holdStore as never,
    bookings as never,
    events as never,
    tee as never,
  );
  return { service, blocks, published, status: () => status };
}

describe('the course decides a tournament’s request (q1412)', () => {
  it('accepts onto an empty stretch of the sheet and closes it', async () => {
    const h = courseHarness({ places: 0, blocks: 0 });
    const accepted = await h.service.decide(COURSE_ID, BOOKING, 'accept', null, ORGANIZER);
    expect(h.status()).toBe('accepted');
    expect(accepted.held).toBe(true);
    expect([...h.blocks]).toEqual([BOOKING]);
    expect(h.published).toEqual(['accepted']);
  });

  it('refuses `unit_taken` when places are held inside the window, writing nothing', async () => {
    const h = courseHarness({ places: 1, blocks: 0 });
    const refused = await rejection(VenueBookingRejectedError, async () =>
      h.service.decide(COURSE_ID, BOOKING, 'accept', null, ORGANIZER),
    );
    expect(refused.reason).toBe('unit_taken');
    expect(h.status()).toBe('requested');
    expect(h.blocks.size).toBe(0);
  });

  it('refuses another business’s request as not found', async () => {
    const h = courseHarness({ places: 0, blocks: 0 });
    const refused = await rejection(VenueBookingRejectedError, async () =>
      h.service.decide('77777777-0000-4000-8000-000000002471', BOOKING, 'accept', null, ORGANIZER),
    );
    expect(refused.reason).toBe('not_found');
  });

  it('reopens the sheet when the tournament withdraws an accepted hold', async () => {
    const h = courseHarness({ places: 0, blocks: 0 });
    await h.service.decide(COURSE_ID, BOOKING, 'accept', null, ORGANIZER);
    const answer = await h.service.withdraw(TOURNAMENT, BOOKING, ORGANIZER);
    expect(answer.ok).toBe(true);
    expect(h.status()).toBe('cancelled');
    expect(h.blocks.size).toBe(0);
    // Declined or cancelled, nothing moves again.
    const again = await h.service.withdraw(TOURNAMENT, BOOKING, ORGANIZER);
    expect(again).toEqual({ ok: false, refusal: 'illegal_transition' });
  });

  it('declines without touching the sheet', async () => {
    const h = courseHarness({ places: 0, blocks: 0 });
    await h.service.decide(COURSE_ID, BOOKING, 'decline', 'Course closed', ORGANIZER);
    expect(h.status()).toBe('declined');
    expect(h.blocks.size).toBe(0);
  });
});
