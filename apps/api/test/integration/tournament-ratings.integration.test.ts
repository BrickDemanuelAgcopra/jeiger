/**
 * DUPR / USATT files and the JEIGER rating against a real PostgreSQL —
 * TASK-248d (`TRN-12`; PRD §12 q1450–q1453).
 *
 * What only the tables can prove: a single-elimination division of three (one
 * bye, which is no match row) whose semi-final is played and whose final is a
 * forfeit exports exactly one row in each body's layout — DUPR's 27 columns for
 * pickleball, USATT's six for table tennis — read from the stored members,
 * matches and result log; a `tournament.match.final` delivered twice records the
 * match once (the queue collapses the job on its id, and a job that slips
 * through meets the table's key), the period is rated once when it has ended
 * and never again, the forfeit is marked excluded with why, a final match no
 * event announced is recorded by the sweep, and erasure deletes the account's
 * ratings.
 */

import { randomUUID } from 'node:crypto';

import {
  configKey,
  ratingPeriodOf,
  type ConfigKey,
  type FlagKey,
  type MatchOutcome,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { TournamentStore } from '../../src/modules/tournament/tournament.store.js';
import { TournamentAdmissionService } from '../../src/modules/tournament/tournament-admission.service.js';
import { TournamentDataRightsContributor } from '../../src/modules/tournament/tournament-data-rights.contributor.js';
import { TournamentExportService } from '../../src/modules/tournament/tournament-export.service.js';
import { TournamentFeeBillService } from '../../src/modules/tournament/tournament-fee-bill.service.js';
import { TournamentFeeBillStore } from '../../src/modules/tournament/tournament-fee-bill.store.js';
import {
  TournamentGate,
  type TournamentActor,
} from '../../src/modules/tournament/tournament-gate.service.js';
import { TournamentMatchService } from '../../src/modules/tournament/tournament-match.service.js';
import { TournamentMatchStore } from '../../src/modules/tournament/tournament-match.store.js';
import { TournamentNotifier } from '../../src/modules/tournament/tournament-notifier.service.js';
import { TournamentOrganizerService } from '../../src/modules/tournament/tournament-organizer.service.js';
import { TournamentPaymentService } from '../../src/modules/tournament/tournament-payment.service.js';
import {
  TOURNAMENT_RATING_RECORD_JOB,
  type TournamentRatingRecordJob,
} from '../../src/modules/tournament/tournament-queue.js';
import { TournamentRatingListener } from '../../src/modules/tournament/tournament-rating.listener.js';
import { TournamentRatingService } from '../../src/modules/tournament/tournament-rating.service.js';
import { TournamentRatingStore } from '../../src/modules/tournament/tournament-rating.store.js';
import { TournamentRegistrationService } from '../../src/modules/tournament/tournament-registration.service.js';
import { TournamentScorecardStore } from '../../src/modules/tournament/tournament-scorecard.store.js';
import { FakeVault } from '../modules/tournament/fake-notifier.js';
import { FakeMoney } from '../modules/tournament/fake-payment-ports.js';
import { applyFullSchema } from './support/full-schema.js';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const NEXT_DAY = new Date(NOW.getTime() + 24 * 3_600_000);

const actorOf = (userId: string): TournamentActor => ({
  userId,
  entitlement: { userId, audience: 'organizer' },
  flags: {},
});

const twoNil = {
  outcome: 'played' as const,
  games: [
    { a: 11, b: 6 },
    { a: 11, b: 6 },
  ],
  winner: null,
};
const threeNil = {
  outcome: 'played' as const,
  games: [
    { a: 11, b: 6 },
    { a: 11, b: 8 },
    { a: 11, b: 9 },
  ],
  winner: null,
};
const forfeit = { outcome: 'forfeit' as MatchOutcome, games: [], winner: 'a' as const };

describe('rating-body files and the JEIGER rating (TASK-248d)', () => {
  let dataSource: DataSource;
  let store: TournamentStore;
  let matchStore: TournamentMatchStore;
  let organizer: TournamentOrganizerService;
  let registration: TournamentRegistrationService;
  let scoring: TournamentMatchService;
  let exports: TournamentExportService;
  let ratings: TournamentRatingService;
  let ratingStore: TournamentRatingStore;
  let contributor: TournamentDataRightsContributor;
  /** What the match service announced. */
  const announced: { name: string; payload: { matchId: string } }[] = [];
  /** A queue that keeps one job per idempotency key, as BullMQ keeps one per job id. */
  const jobIds = new Set<string>();
  const queues = {
    add: async (
      _queue: string,
      name: string,
      data: unknown,
      options: { idempotencyKey?: string },
    ) => {
      if (options.idempotencyKey !== undefined) {
        if (jobIds.has(options.idempotencyKey)) return {};
        jobIds.add(options.idempotencyKey);
      }
      // The worker runs a record job at once; a delayed close waits for the test.
      if (name === TOURNAMENT_RATING_RECORD_JOB) {
        await ratings.record((data as TournamentRatingRecordJob).matchId, NOW);
      }
      return {};
    },
  };
  const organizerId = randomUUID();

  beforeAll(async () => {
    await applyFullSchema();
    dataSource = new DataSource(
      dataSourceOptionsFrom({
        DATABASE_URL: process.env['DATABASE_URL'] ?? '',
        DATABASE_POOL_MAX: 4,
        OTEL_SERVICE_NAME: 'jeiger-api-integration',
      }),
    );
    await dataSource.initialize();
    store = new TournamentStore(dataSource);
    matchStore = new TournamentMatchStore(dataSource);
    const flags = new Set<FlagKey>([
      'tournaments',
      'tournaments_pickleball',
      'tournaments_table_tennis',
      'tournament_rating_exports',
      'tournament_ratings',
    ]);
    const gate = new TournamentGate(
      { can: async () => ({ allowed: true }) } as never,
      { isOn: async (key: FlagKey) => flags.has(key) } as never,
    );
    const config = { get: async (key: string) => configKey(key as ConfigKey)?.default };
    const admission = new TournamentAdmissionService(store, config as never);
    const names = { displayNamesOf: async () => new Map<string, string>() };
    const notifier = new TournamentNotifier(
      store,
      { trigger: async () => ({ notificationId: randomUUID(), enqueued: 1 }) } as never,
      config as never,
      names,
      matchStore,
    );
    const money = new FakeMoney();
    const payments = new TournamentPaymentService(
      store,
      admission,
      gate,
      config as never,
      money.fees as never,
      money.payouts as never,
      money.billing as never,
      money.ledger as never,
      money.stripe as never,
      notifier,
    );
    const billStore = new TournamentFeeBillStore(dataSource);
    organizer = new TournamentOrganizerService(
      store,
      gate,
      admission,
      payments,
      new TournamentFeeBillService(
        billStore,
        payments,
        config as never,
        { record: async () => undefined } as never,
        money.billing as never,
        money.ledger as never,
        notifier,
      ),
      names,
      notifier,
      { record: async () => undefined } as never,
    );
    registration = new TournamentRegistrationService(
      store,
      gate,
      admission,
      config as never,
      names,
      payments,
      new FakeVault(),
      notifier,
    );
    scoring = new TournamentMatchService(
      store,
      matchStore,
      gate,
      config as never,
      notifier,
      null,
      null,
      null,
      {
        publish: async (input: (typeof announced)[number]) => {
          announced.push(input);
          return {};
        },
      } as never,
    );
    exports = new TournamentExportService(store, matchStore, gate);
    ratingStore = new TournamentRatingStore(dataSource);
    ratings = new TournamentRatingService(
      store,
      matchStore,
      ratingStore,
      gate,
      config as never,
      queues as never,
      { isBlockedEitherWay: async () => false } as never,
    );
    contributor = new TournamentDataRightsContributor(
      { register: () => undefined } as never,
      store,
      billStore,
      new TournamentScorecardStore(dataSource),
    );
  }, 240_000);

  afterAll(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
  });

  /** Three singles players drawn into single elimination: one bye, a semi-final and a final. */
  async function threeDrawn(sport: 'pickleball' | 'table_tennis') {
    const created = await organizer.create(actorOf(organizerId), {
      sport,
      title: `Cup ${randomUUID().slice(0, 8)}`,
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-01-16T14:00:00.000Z'),
      endsAt: new Date('2027-01-16T22:00:00.000Z'),
    });
    const view = await organizer.addDivision(actorOf(organizerId), created.id, {
      name: 'Open Singles',
      entryKind: 'singles',
      format: 'single_elimination',
      formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
      capacity: 8,
      entryFeeMinor: 0,
    });
    await organizer.publish(actorOf(organizerId), created.id, NOW);
    await organizer.openRegistration(actorOf(organizerId), created.id);
    const players = [randomUUID(), randomUUID(), randomUUID()];
    for (const player of players) {
      // oxlint-disable-next-line no-await-in-loop -- registration order is the seed order
      await registration.register(
        { userId: player, flags: {} },
        created.id,
        view.divisions[0]?.id ?? '',
        {},
        NOW,
      );
    }
    await organizer.closeRegistration(actorOf(organizerId), created.id);
    await organizer.lockDraw(actorOf(organizerId), created.id, NOW);
    return { id: created.id, players };
  }

  const captainOf = async (entryId: string | null): Promise<string> =>
    (await store.entryById(store.pool, entryId ?? ''))?.captainUserId ?? '';

  /** The semi-final played, the final a forfeit the losing side confirms. */
  async function playOut(tournamentId: string, played: typeof twoNil) {
    const before = await matchStore.matchesOfTournament(matchStore.pool, tournamentId);
    const semi = before.find((match) => match.entryA !== null && match.entryB !== null);
    if (semi === undefined) throw new Error('a playable semi-final');
    await scoring.report(actorOf(await captainOf(semi.entryA)), tournamentId, semi.id, played, NOW);
    await scoring.confirm(actorOf(await captainOf(semi.entryB)), tournamentId, semi.id, NOW);
    const final = (await matchStore.matchesOfTournament(matchStore.pool, tournamentId)).find(
      (match) => match.id !== semi.id,
    );
    if (final === undefined || final.entryA === null || final.entryB === null) {
      throw new Error('the final is seated');
    }
    await scoring.report(actorOf(organizerId), tournamentId, final.id, forfeit, NOW);
    await scoring.confirm(actorOf(await captainOf(final.entryB)), tournamentId, final.id, NOW);
    return { semi, final, matchCount: before.length };
  }

  it('exports the played pickleball semi-final once in DUPR’s layout — no bye, no forfeit', async () => {
    const t = await threeDrawn('pickleball');
    const { semi, final, matchCount } = await playOut(t.id, twoNil);
    // A bye is never a match row.
    expect(matchCount).toBe(2);
    const file = await exports.export(actorOf(organizerId), t.id, 'dupr');
    expect(file.rows).toBe(1);
    expect(file.excluded).toEqual([{ matchId: final.id, reason: 'not_played' }]);
    const lines = file.csv.trimEnd().split('\r\n');
    expect(lines).toHaveLength(2);
    const cells = lines[1]?.split(',') ?? [];
    expect(cells).toHaveLength(27);
    const winner = (await store.membersOf(store.pool, [semi.entryA ?? ''])).find(
      (member) => member.role === 'captain',
    );
    expect(cells[0]).toBe('"S"');
    expect(cells[3]).toBe(`"${winner?.displayName ?? ''}"`);
    expect(cells.slice(15, 19)).toEqual(['"11"', '"6"', '"11"', '"6"']);
    expect(cells[26]).toBe('"SIDEOUT"');
  });

  it('exports the played table tennis semi-final once in USATT’s layout', async () => {
    const t = await threeDrawn('table_tennis');
    const { final } = await playOut(t.id, threeNil);
    const file = await exports.export(actorOf(organizerId), t.id, 'usatt');
    expect(file.rows).toBe(1);
    expect(file.excluded).toEqual([{ matchId: final.id, reason: 'not_played' }]);
    const [header, row] = file.csv.trimEnd().split('\r\n');
    expect(header).toBe(
      '"Winner Name","Winner Membership#","Loser Name","Loser Membership#","Scores","Event"',
    );
    expect(row?.endsWith('"11-6, 11-8, 11-9","Open Singles"')).toBe(true);
  });

  it('rates a redelivered match once, leaves the forfeit out, and rates the period only once', async () => {
    const t = await threeDrawn('pickleball');
    announced.length = 0;
    const { semi, final } = await playOut(t.id, twoNil);
    const listener = new TournamentRatingListener(ratings);
    const semiEvent = announced.find((event) => event.payload.matchId === semi.id);
    expect(semiEvent?.name).toBe('tournament.match.final');
    // Delivered twice: the queue keeps one job for the match id.
    await listener.onFinal({ payload: semiEvent?.payload } as never);
    await listener.onFinal({ payload: semiEvent?.payload } as never);
    // And a job that slipped through meets the table's key.
    expect(await ratings.record(semi.id, NOW)).toBe(false);
    const recorded = (await dataSource.query(
      `SELECT match_id, period, rated_at FROM tournament_rating_matches WHERE match_id = ANY($1::uuid[])`,
      [[semi.id, final.id]],
    )) as { match_id: string; period: string; rated_at: Date | null }[];
    expect(recorded).toHaveLength(1);
    expect(Number(recorded[0]?.period)).toBe(ratingPeriodOf(NOW, 24));
    // The final's announcement was "lost": the sweep records it.
    // A batch large enough for every final match the other suites left in this database.
    await ratings.sweep(NEXT_DAY, 100_000);
    const rows = (await dataSource.query(
      `SELECT match_id, rated_at, excluded FROM tournament_rating_matches
        WHERE match_id = ANY($1::uuid[]) ORDER BY match_id`,
      [[semi.id, final.id]],
    )) as { match_id: string; rated_at: Date | null; excluded: string | null }[];
    expect(rows.find((row) => row.match_id === semi.id)).toMatchObject({ excluded: null });
    expect(rows.find((row) => row.match_id === semi.id)?.rated_at).not.toBeNull();
    // Recorded in the sweep's period, which has not ended yet.
    expect(rows.find((row) => row.match_id === final.id)).toMatchObject({ rated_at: null });
    const winner = await captainOf(semi.entryA);
    const loser = await captainOf(semi.entryB);
    const read = async (userId: string) =>
      (
        (await dataSource.query(
          `SELECT rating, rd, volatility, matches FROM tournament_ratings
            WHERE user_id = $1 AND sport = 'pickleball'`,
          [userId],
        )) as { rating: number; rd: number; volatility: number; matches: number }[]
      )[0];
    const won = await read(winner);
    const lost = await read(loser);
    expect(won?.matches).toBe(1);
    expect(lost?.matches).toBe(1);
    expect(Number(won?.rating)).toBeGreaterThan(1500);
    expect(Number(lost?.rating)).toBeLessThan(1500);
    // Closing again changes nothing: the period is rated once.
    await ratings.closeDue(NEXT_DAY, 500);
    expect(await read(winner)).toEqual(won);
    // The final's period ends a day later; the forfeit is then marked, counting for nobody.
    await ratings.closeDue(new Date(NEXT_DAY.getTime() + 24 * 3_600_000), 500);
    const [finalRow] = (await dataSource.query(
      `SELECT excluded FROM tournament_rating_matches WHERE match_id = $1`,
      [final.id],
    )) as { excluded: string | null }[];
    expect(finalRow?.excluded).toBe('not_played');
    expect((await read(winner))?.matches).toBe(1);
    // The read rounds, and names the sport.
    const view = await ratings.ratingsFor(actorOf(winner), winner, NEXT_DAY);
    expect(view.ratings).toEqual([
      expect.objectContaining({
        sport: 'pickleball',
        matches: 1,
        rating: Math.round(Number(won?.rating)),
      }),
    ]);
    // Erasure deletes the account's ratings.
    const erased = await contributor.erase(winner, NEXT_DAY);
    expect(erased.removed['tournament_ratings']).toBe(1);
    expect(await read(winner)).toBeUndefined();
  });
});
