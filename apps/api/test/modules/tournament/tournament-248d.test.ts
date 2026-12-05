/**
 * DUPR / USATT files and the JEIGER rating — TASK-248d (`TRN-12`; PRD §12
 * q1450–q1453).
 *
 * The services over the in-memory stores: a pickleball single-elimination
 * division of three (one bye) whose semi-final is played and whose final is a
 * forfeit exports one DUPR row — no bye, no forfeit — and only to the organizer
 * or a director with the switch on; a table tennis singles result is a USATT
 * row and a pickleball tournament refuses one. The match service announces
 * `tournament.match.final` for each final result. The rating records a match
 * once however often it is delivered, rates a period only once it has ended
 * (winner up, loser down, a forfeit left out with why), enqueues one job per
 * match keyed on its id, and is not shown across a block. The SQL is the
 * integration suite's.
 */

import { randomUUID } from 'node:crypto';

import {
  PICKLEBALL_USAP_2026_PRESET,
  TABLE_TENNIS_ITTF_2026_PRESET,
  allow,
  configKey,
  deny,
  ratingPeriodOf,
  type Decision,
  type FeatureKey,
  type FlagKey,
  type MatchOutcome,
  type RatingExclusion,
  type TournamentSport,
} from '@jeiger/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import { TournamentRejectedError } from '../../../src/modules/tournament/tournament.errors.js';
import type { Db } from '../../../src/modules/tournament/tournament.store.js';
import { TournamentAdmissionService } from '../../../src/modules/tournament/tournament-admission.service.js';
import {
  TournamentExportService,
  localDateOf,
} from '../../../src/modules/tournament/tournament-export.service.js';
import { TournamentFeeBillService } from '../../../src/modules/tournament/tournament-fee-bill.service.js';
import {
  TournamentGate,
  type TournamentActor,
} from '../../../src/modules/tournament/tournament-gate.service.js';
import { TournamentMatchService } from '../../../src/modules/tournament/tournament-match.service.js';
import { TournamentOrganizerService } from '../../../src/modules/tournament/tournament-organizer.service.js';
import { TournamentPaymentService } from '../../../src/modules/tournament/tournament-payment.service.js';
import { ratingRecordJobKey } from '../../../src/modules/tournament/tournament-queue.js';
import { TournamentRatingListener } from '../../../src/modules/tournament/tournament-rating.listener.js';
import { TournamentRatingService } from '../../../src/modules/tournament/tournament-rating.service.js';
import type {
  PendingRatingMatch,
  RatingMatchFacts,
  StoredRatingRow,
  TournamentRatingStore,
} from '../../../src/modules/tournament/tournament-rating.store.js';
import { TournamentRegistrationService } from '../../../src/modules/tournament/tournament-registration.service.js';
import { FakeFeeBillStore } from './fake-fee-bill-store.js';
import { FakeMatchStore } from './fake-match-store.js';
import { FakeNotifier, FakeVault } from './fake-notifier.js';
import { FakeMoney } from './fake-payment-ports.js';
import { FakeTournamentStore } from './fake-tournament-store.js';

const ORGANIZER = 'aaaaaaaa-0000-4000-8000-000000248d01';
const DIRECTOR = 'aaaaaaaa-0000-4000-8000-000000248d02';
const STRANGER = 'aaaaaaaa-0000-4000-8000-000000248d03';
const [ANA, BEN, CY] = ['b1', 'b2', 'b3'].map(
  (suffix) => `bbbbbbbb-0000-4000-8000-000000248d${suffix}`,
) as [string, string, string];
const NOW = new Date('2027-01-16T15:00:00.000Z');

class ScriptedResolver {
  async can(_context: unknown, key: FeatureKey): Promise<Decision> {
    if (key === 'tournament.max_entrants' || key === 'tournament.divisions_max') {
      return allow({ limit: 64, remaining: null, resetsAt: null });
    }
    if (key === 'tournament.create' || key === 'tournament.paid_entry') return allow();
    return deny('plan', { upgradePath: 'organizer_pro' });
  }
}

/** `tournament_rating_matches` and `tournament_ratings` in memory, over the fake match store. */
class FakeRatingStore {
  readonly recorded = new Map<
    string,
    PendingRatingMatch & { ratedAt: Date | null; excluded: RatingExclusion | null }
  >();
  readonly ratings = new Map<string, StoredRatingRow>();
  /** Set by the test: the match rows as the SQL would join them. */
  facts: (matchId: string) => Promise<RatingMatchFacts | null> = async () => null;
  sport: TournamentSport = 'pickleball';

  asStore(): TournamentRatingStore {
    return this as unknown as TournamentRatingStore;
  }

  get pool(): Db {
    return {} as Db;
  }

  async sportOfMatch(_db: Db, matchId: string): Promise<TournamentSport | null> {
    return (await this.facts(matchId)) === null ? null : this.sport;
  }

  async recordMatch(_db: Db, matchId: string, sport: TournamentSport, period: number) {
    if (this.recorded.has(matchId)) return false;
    this.recorded.set(matchId, { matchId, sport, period, ratedAt: null, excluded: null });
    return true;
  }

  async recordUnrecordedFinals(): Promise<number> {
    return 0;
  }

  async oldestPendingPeriod(_db: Db, before: number) {
    const pending = [...this.recorded.values(), ...this.games.values()]
      .filter((row) => row.ratedAt === null && row.period < before)
      .toSorted((x, y) => x.period - y.period);
    const first = pending[0];
    return first === undefined ? null : { sport: first.sport, period: first.period };
  }

  async pendingOf(_db: Db, sport: TournamentSport, period: number) {
    return [...this.recorded.values()].filter(
      (row) => row.ratedAt === null && row.sport === sport && row.period === period,
    );
  }

  /** TASK-262b: competitive friendly games, as the SQL would hold them. */
  readonly games = new Map<
    string,
    {
      resultId: string;
      sport: TournamentSport;
      period: number;
      sideA: string[];
      sideB: string[];
      winner: 'a' | 'b';
      ratedAt: Date | null;
    }
  >();

  async recordGame(
    _db: Db,
    input: {
      readonly resultId: string;
      readonly sport: TournamentSport;
      readonly period: number;
      readonly sideA: readonly string[];
      readonly sideB: readonly string[];
      readonly winner: 'a' | 'b';
    },
  ): Promise<boolean> {
    if (this.games.has(input.resultId)) return false;
    this.games.set(input.resultId, {
      resultId: input.resultId,
      sport: input.sport,
      period: input.period,
      sideA: [...input.sideA],
      sideB: [...input.sideB],
      winner: input.winner,
      ratedAt: null,
    });
    return true;
  }

  async pendingGamesOf(_db: Db, sport: TournamentSport, period: number) {
    return [...this.games.values()].filter(
      (game) => game.ratedAt === null && game.sport === sport && game.period === period,
    );
  }

  async markGameRated(_db: Db, resultId: string, at: Date): Promise<void> {
    const game = this.games.get(resultId);
    if (game !== undefined && game.ratedAt === null)
      this.games.set(resultId, { ...game, ratedAt: at });
  }

  async matchFacts(_db: Db, ids: readonly string[]): Promise<RatingMatchFacts[]> {
    const rows = await Promise.all(ids.map(async (id) => this.facts(id)));
    return rows.filter((row): row is RatingMatchFacts => row !== null);
  }

  async markRated(_db: Db, matchId: string, excluded: RatingExclusion | null, at: Date) {
    const row = this.recorded.get(matchId);
    if (row !== undefined && row.ratedAt === null) {
      this.recorded.set(matchId, { ...row, ratedAt: at, excluded });
    }
  }

  async ratingsOf(_db: Db, sport: TournamentSport | null, userIds: readonly string[]) {
    return [...this.ratings.values()].filter(
      (row) => userIds.includes(row.userId) && (sport === null || row.sport === sport),
    );
  }

  async upsertRating(_db: Db, row: StoredRatingRow): Promise<void> {
    this.ratings.set(`${row.userId}:${row.sport}`, row);
  }
}

function harness(
  options: {
    readonly flagsOn?: readonly FlagKey[];
    readonly blocked?: boolean;
  } = {},
) {
  const store = new FakeTournamentStore();
  store.seedRuleset({
    sport: 'pickleball',
    key: 'pickleball_usap_2026',
    version: 1,
    name: 'USA Pickleball 2026',
    settings: PICKLEBALL_USAP_2026_PRESET,
    status: 'published',
    createdBy: null,
    publishedAt: new Date('2026-11-25T00:00:00.000Z'),
  });
  store.seedRuleset({
    sport: 'table_tennis',
    key: 'table_tennis_ittf_2026',
    version: 1,
    name: 'ITTF 2026',
    settings: TABLE_TENNIS_ITTF_2026_PRESET,
    status: 'published',
    createdBy: null,
    publishedAt: new Date('2026-11-25T00:00:00.000Z'),
  });
  const flags = new Set<FlagKey>([
    'tournaments',
    'tournaments_pickleball',
    'tournaments_table_tennis',
    ...(options.flagsOn ?? ['tournament_rating_exports', 'tournament_ratings']),
  ]);
  const gate = new TournamentGate(
    new ScriptedResolver() as never,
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
  const matchStore = new FakeMatchStore(store);
  const queued: { name: string; key: string | undefined }[] = [];
  const queues = {
    add: async (
      _queue: string,
      name: string,
      _data: unknown,
      jobOptions: { idempotencyKey?: string },
    ) => {
      queued.push({ name, key: jobOptions.idempotencyKey });
      return {};
    },
  };
  const published: { name: string; subject: { id: string }; payload: unknown }[] = [];
  const events = {
    publish: async (input: (typeof published)[number]) => {
      published.push(input);
      return {};
    },
  };
  const matches = new TournamentMatchService(
    store.asStore(),
    matchStore.asStore(),
    gate,
    config as never,
    notifier.asNotifier(),
    queues as never,
    null,
    null,
    events as never,
  );
  const exports = new TournamentExportService(store.asStore(), matchStore.asStore(), gate);
  const ratingStore = new FakeRatingStore();
  const ratings = new TournamentRatingService(
    store.asStore(),
    matchStore.asStore(),
    ratingStore.asStore(),
    gate,
    config as never,
    queues as never,
    { isBlockedEitherWay: async () => options.blocked === true } as never,
  );
  return {
    store,
    matchStore,
    organizer,
    registration,
    matches,
    exports,
    ratings,
    ratingStore,
    queued,
    published,
  };
}
type Harness = ReturnType<typeof harness>;

const actor = (userId: string): TournamentActor => ({
  userId,
  entitlement: { userId, audience: 'organizer' },
  flags: { userId },
});

async function rejection(run: () => Promise<unknown>): Promise<TournamentRejectedError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof TournamentRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

const twoNil = (side: 'a' | 'b') => ({
  outcome: 'played' as const,
  games:
    side === 'a'
      ? [
          { a: 11, b: 6 },
          { a: 11, b: 6 },
        ]
      : [
          { a: 6, b: 11 },
          { a: 6, b: 11 },
        ],
  winner: null,
});

/** A drawn singles division of `players` in `sport`, the draw locked. */
async function drawn(
  h: Harness,
  sport: 'pickleball' | 'table_tennis',
  format: 'single_elimination' | 'round_robin',
  players: readonly string[],
) {
  const created = await h.organizer.create(actor(ORGANIZER), {
    sport,
    title: 'Winter Open',
    region: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    startsAt: new Date('2027-01-16T14:00:00.000Z'),
    endsAt: new Date('2027-01-16T23:00:00.000Z'),
  });
  const view = await h.organizer.addDivision(actor(ORGANIZER), created.id, {
    name: 'Open Singles',
    entryKind: 'singles',
    format,
    formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
    capacity: 8,
    entryFeeMinor: 0,
  });
  const divisionId = view.divisions[0]?.id ?? '';
  await h.organizer.publish(actor(ORGANIZER), created.id, new Date('2026-12-01T12:00:00.000Z'));
  await h.organizer.openRegistration(actor(ORGANIZER), created.id);
  for (const player of players) {
    // oxlint-disable-next-line no-await-in-loop -- registration order is the seed order
    await h.registration.register(
      { userId: player, flags: { userId: player } },
      created.id,
      divisionId,
      {},
      new Date('2026-12-02T12:00:00.000Z'),
    );
  }
  await h.organizer.closeRegistration(actor(ORGANIZER), created.id);
  await h.organizer.lockDraw(actor(ORGANIZER), created.id, new Date('2026-12-03T12:00:00.000Z'));
  return { id: created.id, divisionId };
}

async function captainOf(h: Harness, entryId: string | null): Promise<string> {
  const entry = await h.store.entryById({} as Db, entryId ?? '');
  return entry?.captainUserId ?? '';
}

/** Three players, one bye: the semi-final played 2–0, the final a forfeit. */
async function playedWithByeAndForfeit(h: Harness) {
  const t = await drawn(h, 'pickleball', 'single_elimination', [ANA, BEN, CY]);
  const all = await h.matchStore.matchesOfDivision({} as Db, t.divisionId);
  const semi = all.find((match) => match.entryA !== null && match.entryB !== null);
  if (semi === undefined) throw new Error('the bracket has a playable first-round match');
  await h.matches.report(actor(await captainOf(h, semi.entryA)), t.id, semi.id, twoNil('a'), NOW);
  await h.matches.confirm(actor(await captainOf(h, semi.entryB)), t.id, semi.id, NOW);
  const final = (await h.matchStore.matchesOfDivision({} as Db, t.divisionId)).find(
    (match) => match.id !== semi.id && match.entryA !== null && match.entryB !== null,
  );
  if (final === undefined) throw new Error('the final is seated');
  const forfeit = { outcome: 'forfeit' as MatchOutcome, games: [], winner: 'a' as const };
  await h.matches.report(actor(ORGANIZER), t.id, final.id, forfeit, NOW);
  await h.matches.confirm(actor(await captainOf(h, final.entryB)), t.id, final.id, NOW);
  return { ...t, semi, final, matchCount: all.length };
}

describe('the DUPR file (q1451)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('writes the played semi-final once, never the bye or the forfeited final', async () => {
    const t = await playedWithByeAndForfeit(h);
    // Three players: two matches and a bye, which is no match.
    expect(t.matchCount).toBe(2);
    const file = await h.exports.export(actor(ORGANIZER), t.id, 'dupr');
    expect(file.filename).toBe(`tournament-${t.id}-dupr.csv`);
    expect(file.rows).toBe(1);
    expect(file.excluded).toEqual([{ matchId: t.final.id, reason: 'not_played' }]);
    const [header, row, extra] = file.csv.trimEnd().split('\r\n');
    expect(header?.startsWith('"matchType","event","date","playerA1"')).toBe(true);
    expect(extra).toBeUndefined();
    const cells = row?.split(',') ?? [];
    expect(cells[0]).toBe('"S"');
    expect(cells[1]).toBe('"Winter Open — Open Singles"');
    // The fake log's clock starts at 2026-11-20T00:00Z: still the 19th in New York.
    expect(cells[2]).toBe('"2026-11-19"');
    expect(localDateOf(new Date('2026-11-20T00:00:04.000Z'), 'America/New_York')).toBe(
      '2026-11-19',
    );
    // Neither DUPR ID is known to JEIGER: blank for the director.
    expect(cells[4]).toBe('""');
    expect(cells.slice(15, 19)).toEqual(['"11"', '"6"', '"11"', '"6"']);
    expect(cells[26]).toBe('"SIDEOUT"');
  });

  it('is the organizer’s or a director’s, and only with the switch on', async () => {
    const t = await playedWithByeAndForfeit(h);
    expect(
      (await rejection(async () => h.exports.export(actor(STRANGER), t.id, 'dupr'))).reason,
    ).toBe('not_found');
    await h.store.upsertStaff({} as Db, { tournamentId: t.id, userId: DIRECTOR, role: 'director' });
    expect((await h.exports.export(actor(DIRECTOR), t.id, 'dupr')).rows).toBe(1);
    await h.store.upsertStaff({} as Db, { tournamentId: t.id, userId: STRANGER, role: 'scorer' });
    expect(
      (await rejection(async () => h.exports.export(actor(STRANGER), t.id, 'dupr'))).reason,
    ).toBe('not_found');
    const off = harness({ flagsOn: [] });
    const offT = await drawn(off, 'pickleball', 'round_robin', [ANA, BEN]);
    expect(
      await rejection(async () => off.exports.export(actor(ORGANIZER), offT.id, 'dupr')),
    ).toMatchObject({ reason: 'capability', details: { flag: 'tournament_rating_exports' } });
  });

  it('refuses a USATT file for pickleball', async () => {
    const t = await drawn(h, 'pickleball', 'round_robin', [ANA, BEN]);
    expect(
      await rejection(async () => h.exports.export(actor(ORGANIZER), t.id, 'usatt')),
    ).toMatchObject({ reason: 'export_unavailable' });
  });
});

describe('the USATT file (q1452)', () => {
  it('writes a table tennis singles result winner first, games from the winner’s side', async () => {
    const h = harness();
    const t = await drawn(h, 'table_tennis', 'round_robin', [ANA, BEN]);
    const [match] = await h.matchStore.matchesOfDivision({} as Db, t.divisionId);
    if (match === undefined) throw new Error('two players play once');
    const report = {
      outcome: 'played' as const,
      games: [
        { a: 5, b: 11 },
        { a: 11, b: 9 },
        { a: 11, b: 7 },
        { a: 11, b: 4 },
      ],
      winner: null,
    };
    await h.matches.report(actor(await captainOf(h, match.entryA)), t.id, match.id, report, NOW);
    await h.matches.confirm(actor(await captainOf(h, match.entryB)), t.id, match.id, NOW);
    const file = await h.exports.export(actor(ORGANIZER), t.id, 'usatt');
    const [header, row] = file.csv.trimEnd().split('\r\n');
    expect(header).toBe(
      '"Winner Name","Winner Membership#","Loser Name","Loser Membership#","Scores","Event"',
    );
    expect(row?.endsWith('"5-11, 11-9, 11-7, 11-4","Open Singles"')).toBe(true);
    expect(file.rows).toBe(1);
  });
});

describe('the JEIGER rating (q1453)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  /** The fake rating store reads the fake match store's rows, as the SQL joins them. */
  function wire(tournamentId: string): void {
    h.ratingStore.facts = async (matchId) => {
      const match = await h.matchStore.matchById({} as Db, tournamentId, matchId);
      if (match === null) return null;
      return {
        id: match.id,
        status: match.status,
        outcome: match.outcome,
        winnerSide: match.winnerSide,
        rulingRequired: match.rulingRequiredAt !== null,
        entryA: match.entryA,
        entryB: match.entryB,
        entryKind: 'singles',
      };
    };
  }

  it('announces tournament.match.final for each final result', async () => {
    const t = await playedWithByeAndForfeit(h);
    expect(
      h.published
        .filter((event) => event.name === 'tournament.match.final')
        .map((event) => event.subject.id),
    ).toEqual([t.semi.id, t.final.id]);
  });

  it('enqueues one record job per match, keyed on the match id', async () => {
    const listener = new TournamentRatingListener(h.ratings);
    const envelope = { payload: { matchId: 'm-1' } } as never;
    await listener.onFinal(envelope);
    await listener.onFinal(envelope);
    expect(h.queued.filter((job) => job.name === 'tournament-rating-record')).toEqual([
      { name: 'tournament-rating-record', key: ratingRecordJobKey('m-1') },
      { name: 'tournament-rating-record', key: ratingRecordJobKey('m-1') },
    ]);
  });

  it('records a redelivered match once and rates it when its period ends', async () => {
    const t = await playedWithByeAndForfeit(h);
    wire(t.id);
    expect(await h.ratings.record(t.semi.id, NOW)).toBe(true);
    expect(await h.ratings.record(t.semi.id, NOW)).toBe(false);
    expect(await h.ratings.record(t.final.id, NOW)).toBe(true);
    // The period is still open: nothing is rated.
    expect(await h.ratings.closeDue(NOW, 10)).toBe(0);
    const nextDay = new Date(NOW.getTime() + 24 * 3_600_000);
    expect(await h.ratings.closeDue(nextDay, 10)).toBe(1);
    expect(await h.ratings.closeDue(nextDay, 10)).toBe(0);
    const winner = await captainOf(h, t.semi.entryA);
    const loser = await captainOf(h, t.semi.entryB);
    const won = h.ratingStore.ratings.get(`${winner}:pickleball`);
    const lost = h.ratingStore.ratings.get(`${loser}:pickleball`);
    expect(won?.matches).toBe(1);
    expect(won?.rating).toBeGreaterThan(1500);
    expect(lost?.rating).toBeLessThan(1500);
    expect(won?.period).toBe(ratingPeriodOf(NOW, 24));
    // The forfeited final counted for nobody, and says why.
    expect(h.ratingStore.recorded.get(t.final.id)?.excluded).toBe('not_played');
    expect(h.ratingStore.ratings.size).toBe(2);
  });

  it('rates a competitive friendly game’s confirmed result with its period (TASK-262b)', async () => {
    const result = {
      id: randomUUID(),
      round: 1,
      sides: [
        { label: 'Ana', userIds: [ANA] },
        { label: 'Ben', userIds: [BEN] },
      ] as [{ label: string; userIds: string[] }, { label: string; userIds: string[] }],
      score: [11, 4] as [number, number],
      enteredBy: ANA,
      confirmedBy: BEN,
      confirmedAt: NOW.toISOString(),
      createdAt: NOW.toISOString(),
    };
    const input = { eventId: randomUUID(), sport: 'pickleball', result };
    expect(await h.ratings.recordGame(input, NOW)).toBe(true);
    expect(await h.ratings.recordGame(input, NOW)).toBe(false);
    // A sport the rating does not keep, or a tie, is never recorded.
    expect(await h.ratings.recordGame({ ...input, sport: 'padel' }, NOW)).toBe(false);
    expect(
      await h.ratings.recordGame(
        { ...input, result: { ...result, id: randomUUID(), score: [9, 9] } },
        NOW,
      ),
    ).toBe(false);
    const nextDay = new Date(NOW.getTime() + 24 * 3_600_000);
    expect(await h.ratings.closeDue(nextDay, 10)).toBe(1);
    expect(h.ratingStore.ratings.get(`${ANA}:pickleball`)?.rating).toBeGreaterThan(1500);
    expect(h.ratingStore.ratings.get(`${BEN}:pickleball`)?.rating).toBeLessThan(1500);
    expect(h.ratingStore.games.get(result.id)?.ratedAt).toEqual(nextDay);
  });

  it('records nothing with the switch off', async () => {
    const off = harness({ flagsOn: ['tournament_rating_exports'] });
    expect(await off.ratings.record(randomUUID(), NOW)).toBe(false);
    expect(await off.ratings.closeDue(NOW, 10)).toBe(0);
    expect((await rejection(async () => off.ratings.ratingsFor(actor(ANA), ANA, NOW))).reason).toBe(
      'not_found',
    );
  });

  it('shows a rating rounded, with the RD grown for periods sat out, and never across a block', async () => {
    h.ratingStore.ratings.set(`${ANA}:pickleball`, {
      userId: ANA,
      sport: 'pickleball',
      rating: 1612.4,
      rd: 80.2,
      volatility: 0.06,
      matches: 9,
      period: ratingPeriodOf(NOW, 24) - 30,
      ratedAt: new Date('2026-12-17T00:00:00.000Z'),
    });
    const view = await h.ratings.ratingsFor(actor(BEN), ANA, NOW);
    expect(view.ratings).toHaveLength(1);
    expect(view.ratings[0]).toMatchObject({ sport: 'pickleball', rating: 1612, matches: 9 });
    expect(view.ratings[0]?.rd).toBeGreaterThan(80);
    const blocked = harness({ blocked: true });
    expect(
      (await rejection(async () => blocked.ratings.ratingsFor(actor(BEN), ANA, NOW))).reason,
    ).toBe('not_found');
    // One's own is never a block question.
    expect((await blocked.ratings.ratingsFor(actor(ANA), ANA, NOW)).ratings).toEqual([]);
  });
});
