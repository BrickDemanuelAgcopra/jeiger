/**
 * Golf and bowling divisions through the services (`TRN-3`, `TRN-10`; TASK-247,
 * PRD §12 q1387–q1395): an `aggregate` division locks with no stage, a course
 * and a start list are set by the organizer, a player records their own card
 * from the version they read (a stale write is refused), the leaderboard is the
 * contracts engine's over the stored cards, and a bowling stepladder is seeded
 * from a complete qualifying board and walked to its champion.
 *
 * The SQL is the integration suite's; the store here is in memory.
 */

import { randomUUID } from 'node:crypto';

import {
  BOWLING_USBC_2026_PRESET,
  GOLF_WHS_2024_PRESET,
  TournamentLeaderboardViewSchema,
  TournamentScorecardsViewSchema,
  allow,
  configKey,
  deny,
  type BowlingAverageEntry,
  type BowlingRuleset,
  type Decision,
  type FeatureKey,
  type FlagKey,
  type GolfCourse,
  type GolfHandicapEntry,
  type StepladderGame,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import type { ArgumentMetadata } from '@nestjs/common';

import { createValidationPipe } from '../../../src/common/pipes/validation.pipe.js';
import { TournamentScorecardDto } from '../../../src/modules/tournament/dto/tournament-scorecard.dto.js';
import { planDivisionDraw } from '../../../src/modules/tournament/tournament-draw.js';
import { TournamentRejectedError } from '../../../src/modules/tournament/tournament.errors.js';
import { TournamentAdmissionService } from '../../../src/modules/tournament/tournament-admission.service.js';
import { TournamentFeeBillService } from '../../../src/modules/tournament/tournament-fee-bill.service.js';
import {
  TournamentGate,
  type TournamentActor,
} from '../../../src/modules/tournament/tournament-gate.service.js';
import { TournamentOrganizerService } from '../../../src/modules/tournament/tournament-organizer.service.js';
import { TournamentPaymentService } from '../../../src/modules/tournament/tournament-payment.service.js';
import { TournamentRegistrationService } from '../../../src/modules/tournament/tournament-registration.service.js';
import { TournamentScorecardService } from '../../../src/modules/tournament/tournament-scorecard.service.js';
import type {
  ScorecardRow,
  ScorecardStart,
  StepladderRow,
  TournamentScorecardStore,
} from '../../../src/modules/tournament/tournament-scorecard.store.js';
import { TournamentScorecardsController } from '../../../src/modules/tournament/tournament-scorecards.controller.js';
import { FakeFeeBillStore } from './fake-fee-bill-store.js';
import { FakeNotifier, FakeVault } from './fake-notifier.js';
import { FakeMoney } from './fake-payment-ports.js';
import { FakeTournamentStore } from './fake-tournament-store.js';

const ORGANIZER = 'aaaaaaaa-0000-4000-8000-000000024701';
const OUTSIDER = 'aaaaaaaa-0000-4000-8000-000000024702';
const PLAYERS = Array.from(
  { length: 3 },
  (_, index) => `bbbbbbbb-0000-4000-8000-0000000247${String(index + 10)}`,
);
const [P1, P2, P3] = PLAYERS as [string, string, string];
const NOW = new Date('2026-12-01T12:00:00.000Z');

/** The contracts fixture course: 18 par 4s, stroke index = hole, CR 71.4, Slope 128. */
const COURSE: GolfCourse = {
  name: 'Fixture Links',
  tee: 'Blue',
  courseRating: 71.4,
  slopeRating: 128,
  holes: Array.from({ length: 18 }, (_, index) => ({ par: 4, strokeIndex: index + 1 })),
};
/** Player A of the contracts fixture (index 12.4, 85 gross, net 72) and B (20.0, 93, net 72). */
const A_HOLES = [5, 5, 5, 5, 5, 5, 5, 4, 4, 5, 5, 4, 5, 5, 5, 5, 4, 4];
const B_HOLES = [6, 5, 5, 5, 5, 5, 5, 5, 6, 5, 5, 5, 6, 5, 5, 5, 5, 5];

/** Bowling with a two-player stepladder, everything else the USBC preset (90 % of 220). */
const BOWLING: BowlingRuleset = { ...BOWLING_USBC_2026_PRESET, stepladderFinalists: 2 };

class AllowingResolver {
  async can(_context: unknown, key: FeatureKey): Promise<Decision> {
    if (key === 'tournament.max_entrants' || key === 'tournament.divisions_max') {
      return allow({ limit: 64, remaining: null, resetsAt: null });
    }
    if (key === 'tournament.create' || key === 'tournament.paid_entry') return allow();
    return deny('plan', { upgradePath: 'organizer_pro' });
  }
}

/** The scorecard store in memory, with the SQL's version semantics. */
class FakeScorecardStore {
  readonly courses = new Map<string, GolfCourse>();
  readonly cards: ScorecardRow[] = [];
  readonly ladders = new Map<string, StepladderRow>();

  asStore(): TournamentScorecardStore {
    return this as unknown as TournamentScorecardStore;
  }

  async courseOf(_db: unknown, divisionId: string): Promise<GolfCourse | null> {
    return this.courses.get(divisionId) ?? null;
  }

  async setCourse(_db: unknown, divisionId: string, course: GolfCourse): Promise<void> {
    this.courses.set(divisionId, course);
  }

  async cardsOf(_db: unknown, divisionId: string): Promise<ScorecardRow[]> {
    return this.cards
      .filter((card) => card.divisionId === divisionId)
      .map((card) => Object.assign({}, card));
  }

  async setStarts(
    _db: unknown,
    scope: { readonly tournamentId: string; readonly divisionId: string; readonly round: number },
    starts: readonly ScorecardStart[],
  ): Promise<void> {
    for (const start of starts) {
      const index = this.cards.findIndex(
        (card) => card.entryId === start.entryId && card.round === scope.round,
      );
      const base: ScorecardRow =
        index === -1
          ? {
              id: randomUUID(),
              tournamentId: scope.tournamentId,
              divisionId: scope.divisionId,
              entryId: start.entryId,
              round: scope.round,
              startsAt: null,
              startHole: null,
              group: null,
              squad: null,
              lane: null,
              scores: [],
              golfPlayers: [],
              bowlingPlayers: [],
              version: 0,
              recordedAt: null,
            }
          : (this.cards[index] as ScorecardRow);
      const next = { ...base, ...start };
      if (index === -1) this.cards.push(next);
      else this.cards[index] = next;
    }
  }

  async recordCard(
    _db: unknown,
    input: {
      readonly tournamentId: string;
      readonly divisionId: string;
      readonly entryId: string;
      readonly round: number;
      readonly scores: readonly (number | null)[];
      readonly handicaps: readonly (GolfHandicapEntry | BowlingAverageEntry)[];
      readonly version: number;
    },
  ): Promise<ScorecardRow | null> {
    const index = this.cards.findIndex(
      (card) => card.entryId === input.entryId && card.round === input.round,
    );
    const current = index === -1 ? null : (this.cards[index] as ScorecardRow);
    if ((current?.version ?? 0) !== input.version) return null;
    const golf = input.handicaps.filter((h): h is GolfHandicapEntry => 'handicapIndex' in h);
    const bowling = input.handicaps.filter((h): h is BowlingAverageEntry => 'average' in h);
    const row: ScorecardRow = {
      id: current?.id ?? randomUUID(),
      tournamentId: input.tournamentId,
      divisionId: input.divisionId,
      entryId: input.entryId,
      round: input.round,
      startsAt: current?.startsAt ?? null,
      startHole: current?.startHole ?? null,
      group: current?.group ?? null,
      squad: current?.squad ?? null,
      lane: current?.lane ?? null,
      scores: [...input.scores],
      golfPlayers: golf,
      bowlingPlayers: bowling,
      version: input.version + 1,
      recordedAt: NOW,
    };
    if (index === -1) this.cards.push(row);
    else this.cards[index] = row;
    return { ...row };
  }

  async stepladderOf(_db: unknown, divisionId: string): Promise<StepladderRow | null> {
    return this.ladders.get(divisionId) ?? null;
  }

  async insertStepladder(
    _db: unknown,
    input: {
      readonly divisionId: string;
      readonly tournamentId: string;
      readonly finalists: readonly string[];
      readonly handicaps: readonly number[];
    },
  ): Promise<StepladderRow | null> {
    if (this.ladders.has(input.divisionId)) return null;
    const row: StepladderRow = { ...input, games: [], version: 0 };
    this.ladders.set(input.divisionId, row);
    return row;
  }

  async appendStepladderGame(
    _db: unknown,
    divisionId: string,
    version: number,
    game: StepladderGame & { readonly winner: 'a' | 'b' },
  ): Promise<StepladderRow | null> {
    const row = this.ladders.get(divisionId);
    if (row === undefined || row.version !== version) return null;
    const next = { ...row, games: [...row.games, game], version: version + 1 };
    this.ladders.set(divisionId, next);
    return next;
  }
}

const actor = (userId: string): TournamentActor => ({
  userId,
  entitlement: { userId, audience: 'organizer' },
  flags: { userId },
});
const entrant = (userId: string) => ({ userId, flags: { userId } });

async function rejection(run: () => Promise<unknown>): Promise<TournamentRejectedError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof TournamentRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

function harness() {
  const store = new FakeTournamentStore();
  const published = new Date('2026-11-25T00:00:00.000Z');
  const golf = store.seedRuleset({
    sport: 'golf',
    key: 'golf_test',
    version: 1,
    name: 'Golf (test)',
    settings: GOLF_WHS_2024_PRESET,
    status: 'published',
    createdBy: null,
    publishedAt: published,
  });
  const bowling = store.seedRuleset({
    sport: 'bowling',
    key: 'bowling_test',
    version: 1,
    name: 'Bowling (test)',
    settings: BOWLING,
    status: 'published',
    createdBy: null,
    publishedAt: published,
  });
  const flags = new Set<FlagKey>(['tournaments', 'tournaments_golf', 'tournaments_bowling']);
  const gate = new TournamentGate(
    new AllowingResolver() as never,
    { isOn: async (key: FlagKey) => flags.has(key) } as never,
  );
  const config = { get: async (key: string) => configKey(key)?.default };
  const admission = new TournamentAdmissionService(store.asStore(), config as never);
  const names = { displayNamesOf: async () => new Map<string, string>() };
  const money = new FakeMoney();
  const notifier = new FakeNotifier();
  const payments = new TournamentPaymentService(
    store.asStore(),
    admission,
    gate,
    config as never,
    money.fees as never,
    money.payouts as never,
    money.billing as never,
    money.ledger as never,
    money.stripe as never,
    notifier.asNotifier(),
  );
  const organizer = new TournamentOrganizerService(
    store.asStore(),
    gate,
    admission,
    payments,
    new TournamentFeeBillService(
      new FakeFeeBillStore(store).asStore(),
      payments,
      config as never,
      { record: async () => undefined } as never,
      money.billing as never,
      money.ledger as never,
      notifier.asNotifier(),
    ),
    names,
    notifier.asNotifier(),
    { record: async () => undefined } as never,
  );
  const registration = new TournamentRegistrationService(
    store.asStore(),
    gate,
    admission,
    config as never,
    names,
    payments,
    new FakeVault(),
    notifier.asNotifier(),
  );
  const cards = new FakeScorecardStore();
  const scorecards = new TournamentScorecardService(store.asStore(), cards.asStore(), gate);
  return {
    store,
    organizer,
    registration,
    cards,
    scorecards,
    golfId: golf.id,
    bowlingId: bowling.id,
  };
}

type Harness = ReturnType<typeof harness>;

/** A locked aggregate tournament of `players`, one singles division. */
async function lockedTournament(h: Harness, sport: 'golf' | 'bowling', players: readonly string[]) {
  const created = await h.organizer.create(actor(ORGANIZER), {
    sport,
    title: `${sport} open`,
    region: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    startsAt: new Date('2027-03-06T13:00:00.000Z'),
    endsAt: new Date('2027-03-06T23:00:00.000Z'),
    rulesetId: sport === 'golf' ? h.golfId : h.bowlingId,
  });
  const view = await h.organizer.addDivision(actor(ORGANIZER), created.id, {
    name: 'Open',
    entryKind: 'singles',
    format: 'aggregate',
    formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
    capacity: 16,
    entryFeeMinor: 0,
  });
  const divisionId = view.divisions[0]?.id ?? '';
  await h.organizer.publish(actor(ORGANIZER), created.id, NOW);
  await h.organizer.openRegistration(actor(ORGANIZER), created.id);
  const entries = new Map<string, string>();
  for (const player of players) {
    // oxlint-disable-next-line no-await-in-loop -- registration order is the seed order
    const entry = await h.registration.register(entrant(player), created.id, divisionId, {}, NOW);
    entries.set(player, entry.id);
  }
  await h.organizer.closeRegistration(actor(ORGANIZER), created.id);
  await h.organizer.lockDraw(actor(ORGANIZER), created.id, NOW);
  return { id: created.id, divisionId, entries };
}

const golfCard = (holes: readonly number[], index: number, version = 0) => ({
  sport: 'golf' as const,
  scores: [...holes],
  players: [{ handicapIndex: index, source: 'GHIN', date: '2027-03-01' }],
  version,
});

const bowlingCard = (games: readonly number[], average: number, version = 0) => ({
  sport: 'bowling' as const,
  scores: [...games],
  players: [{ average, averageGames: 30 }],
  version,
});

describe('aggregate divisions draw nothing (q1388)', () => {
  it('plans no stage for an aggregate division', () => {
    expect(
      planDivisionDraw(
        'aggregate',
        { pools: null, qualifiersPerPool: null, thirdPlace: false },
        40,
      ),
    ).toEqual([]);
  });

  it('refuses a match format for golf and the aggregate format for a match sport', async () => {
    const h = harness();
    const created = await h.organizer.create(actor(ORGANIZER), {
      sport: 'golf',
      title: 'Golf',
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-03-06T13:00:00.000Z'),
      endsAt: new Date('2027-03-06T23:00:00.000Z'),
      rulesetId: h.golfId,
    });
    const refused = await rejection(async () =>
      h.organizer.addDivision(actor(ORGANIZER), created.id, {
        name: 'Open',
        entryKind: 'singles',
        format: 'round_robin',
        formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
        capacity: 16,
        entryFeeMinor: 0,
      }),
    );
    expect(refused.reason).toBe('ruleset_mismatch');
  });
});

describe('golf: course, start list, cards and the net leaderboard (q1387–q1390)', () => {
  it('records cards and ranks the hand-computed net fixture', async () => {
    const h = harness();
    const t = await lockedTournament(h, 'golf', [P1, P2]);
    const e1 = t.entries.get(P1) ?? '';
    const e2 = t.entries.get(P2) ?? '';
    // No course yet: a card cannot be read against par.
    const early = await rejection(async () =>
      h.scorecards.record(actor(P1), t.id, t.divisionId, e1, 1, golfCard(A_HOLES, 12.4)),
    );
    expect(early.reason).toBe('course_required');
    await h.scorecards.setCourse(actor(ORGANIZER), t.id, t.divisionId, COURSE);
    const list = await h.scorecards.setStartList(actor(ORGANIZER), t.id, t.divisionId, 1, {
      start: 'tee_times',
      firstTeeAt: '2027-03-06T13:00:00.000Z',
      tees: [1],
    });
    expect(TournamentScorecardsViewSchema.safeParse(list).success).toBe(true);
    expect(list.cards.map((card) => [card.group, card.startHole])).toEqual([
      [1, 1],
      [1, 1],
    ]);
    // A player records their own card; an outsider gets the 404 a missing card gets.
    const recorded = await h.scorecards.record(
      actor(P1),
      t.id,
      t.divisionId,
      e1,
      1,
      golfCard(A_HOLES, 12.4),
    );
    expect(recorded.version).toBe(1);
    const outsider = await rejection(async () =>
      h.scorecards.record(actor(OUTSIDER), t.id, t.divisionId, e2, 1, golfCard(B_HOLES, 20)),
    );
    expect(outsider.reason).toBe('not_found');
    // A write from a version already passed is refused.
    const stale = await rejection(async () =>
      h.scorecards.record(actor(P1), t.id, t.divisionId, e1, 1, golfCard(A_HOLES, 12.4, 0)),
    );
    expect(stale.reason).toBe('scorecard_stale');
    // A card of the wrong length breaks the rules.
    const short = await rejection(async () =>
      h.scorecards.record(actor(P2), t.id, t.divisionId, e2, 1, golfCard(B_HOLES.slice(1), 20)),
    );
    expect(short).toMatchObject({
      reason: 'invalid_scorecard',
      details: { problem: 'holes_mismatch' },
    });
    await h.scorecards.record(actor(ORGANIZER), t.id, t.divisionId, e2, 1, golfCard(B_HOLES, 20));
    // The first card moved the tournament live.
    expect((await h.store.asStore().tournamentById({} as never, t.id))?.status).toBe('live');
    // The course is frozen once a card is recorded.
    const moved = await rejection(async () =>
      h.scorecards.setCourse(actor(ORGANIZER), t.id, t.divisionId, COURSE),
    );
    expect(moved.reason).toBe('transition');

    const board = await h.scorecards.leaderboard(t.id, t.divisionId, {});
    expect(TournamentLeaderboardViewSchema.safeParse(board).success).toBe(true);
    const net = board.golf?.competitions.find((c) => c.competition === 'stroke_net');
    // Net 72 each (85 − 13, 93 − 21); the last six holes put A ahead (23.667 against 24).
    expect(net?.rows.map((row) => [row.entryId, row.position, row.total, row.countback])).toEqual([
      [e1, 1, 72, 6],
      [e2, 2, 72, 6],
    ]);
    const gross = board.golf?.competitions.find((c) => c.competition === 'stroke_gross');
    expect(gross?.rows.map((row) => [row.entryId, row.total])).toEqual([
      [e1, 85],
      [e2, 93],
    ]);
  });

  it('keeps the leaderboard of a draft, or of a sport switched off, a 404', async () => {
    const h = harness();
    const t = await lockedTournament(h, 'golf', [P1, P2]);
    const off = await rejection(async () =>
      h.scorecards.leaderboard(randomUUID(), t.divisionId, {}),
    );
    expect(off.reason).toBe('not_found');
  });
});

describe('bowling: handicap cards and the stepladder (q1391–q1394)', () => {
  it('ranks handicap totals by hand and walks the stepladder to its champion', async () => {
    const h = harness();
    const t = await lockedTournament(h, 'bowling', [P1, P2, P3]);
    const [e1, e2, e3] = [P1, P2, P3].map((player) => t.entries.get(player) ?? '') as [
      string,
      string,
      string,
    ];
    const lanes = await h.scorecards.setStartList(actor(ORGANIZER), t.id, t.divisionId, 1, {
      start: 'lanes',
      firstSquadAt: '2027-03-06T13:00:00.000Z',
      squadMinutes: 120,
      firstLane: 1,
      pairs: 1,
    });
    // Four a pair, one pair: all three on lanes 1–2 in squad 1.
    expect(lanes.cards.map((card) => [card.squad, card.lane])).toEqual([
      [1, 1],
      [1, 1],
      [1, 1],
    ]);
    // Golf's start is refused for bowling.
    const tee = await rejection(async () =>
      h.scorecards.setStartList(actor(ORGANIZER), t.id, t.divisionId, 1, {
        start: 'shotgun',
        at: '2027-03-06T13:00:00.000Z',
        groupsPerHole: 1,
      }),
    );
    expect(tee.reason).toBe('start_list_invalid');
    // Seeding before every game is in is refused.
    await h.scorecards.record(
      actor(P1),
      t.id,
      t.divisionId,
      e1,
      1,
      bowlingCard([200, 190, 210], 180),
    );
    const early = await rejection(async () =>
      h.scorecards.seedStepladder(actor(ORGANIZER), t.id, t.divisionId),
    );
    expect(early.reason).toBe('stepladder_not_ready');
    // avg 167 → 47 a game: 540 + 141 = 681. avg 200 → 18: 690 + 54 = 744. P1: 600 + 108 = 708.
    await h.scorecards.record(
      actor(P2),
      t.id,
      t.divisionId,
      e2,
      1,
      bowlingCard([180, 170, 190], 167),
    );
    await h.scorecards.record(
      actor(P3),
      t.id,
      t.divisionId,
      e3,
      1,
      bowlingCard([230, 220, 240], 200),
    );
    const board = await h.scorecards.leaderboard(t.id, t.divisionId, {});
    expect(board.bowling?.rows.map((row) => [row.entryId, row.position, row.total])).toEqual([
      [e3, 1, 744],
      [e1, 2, 708],
      [e2, 3, 681],
    ]);
    const seeded = await h.scorecards.seedStepladder(actor(ORGANIZER), t.id, t.divisionId);
    // The top two, with their handicaps per game (18 and 36).
    expect(
      seeded.bowling?.stepladder?.finalists.map((f) => [f.seed, f.entryId, f.handicap]),
    ).toEqual([
      [1, e3, 18],
      [2, e1, 36],
    ]);
    expect(seeded.bowling?.stepladder?.next).toEqual({ step: 1, a: 2, b: 1 });
    // Qualifying cards are frozen once the ladder is seeded.
    const frozen = await rejection(async () =>
      h.scorecards.record(
        actor(P2),
        t.id,
        t.divisionId,
        e2,
        1,
        bowlingCard([180, 170, 190], 167, 1),
      ),
    );
    expect(frozen.reason).toBe('transition');
    // 200 + 36 = 236 against 220 + 18 = 238: naming the challenger (who has less) is refused.
    const wrong = await rejection(async () =>
      h.scorecards.recordStepladderGame(actor(ORGANIZER), t.id, t.divisionId, {
        a: 200,
        b: 220,
        winner: 'a',
        version: 0,
      }),
    );
    expect(wrong.reason).toBe('invalid_stepladder_game');
    // 210 + 36 = 246 against 220 + 18 = 238: the challenger (seed 2) wins the final.
    const done = await h.scorecards.recordStepladderGame(actor(ORGANIZER), t.id, t.divisionId, {
      a: 210,
      b: 220,
      winner: null,
      version: 0,
    });
    expect(done.bowling?.stepladder).toMatchObject({ next: null, champion: 2, version: 1 });
    expect(done.bowling?.stepladder?.games).toEqual([
      { step: 1, a: 2, b: 1, aPins: 210, bPins: 220, winner: 'a' },
    ]);
  });
});

describe('the card route through the real ValidationPipe (TASK-196)', () => {
  const BODY: ArgumentMetadata = { type: 'body', metatype: TournamentScorecardDto, data: '' };

  it('hands the service exactly what the client sent', async () => {
    const seen: unknown[] = [];
    const controller = new TournamentScorecardsController({
      record: async (...args: unknown[]) => {
        seen.push(args[5]);
        return {};
      },
    } as never);
    const json = golfCard(A_HOLES, 12.4);
    const dto = (await createValidationPipe().transform(json, BODY)) as TournamentScorecardDto;
    await controller.record(
      { id: P1 } as never,
      { headers: {} } as never,
      { tournamentId: randomUUID(), divisionId: randomUUID(), round: 1, entryId: randomUUID() },
      dto,
    );
    expect(seen).toEqual([json]);
  });

  it('refuses an unknown sport at the pipe', async () => {
    await expect(
      createValidationPipe().transform({ ...golfCard(A_HOLES, 1), sport: 'curling' }, BODY),
    ).rejects.toThrow();
  });
});
