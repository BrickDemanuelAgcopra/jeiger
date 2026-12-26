/**
 * Tournaments against a real PostgreSQL — TASK-244b (`TRN-1`–`TRN-4`; PDD §8.14).
 *
 * The unit suite reads through `FakeTournamentStore`; this proves what only the
 * tables can: the migration seeds the USA Pickleball 2026 ruleset published, a
 * published ruleset is frozen by its trigger, the acceptance flow (publish a
 * doubles division, two free entries, partners accept, the draw locks) writes
 * the rows the store reads back, concurrent registrations confirm exactly the
 * capacity under the division's **advisory lock** (pool size > 1, so the
 * requests really overlap), the audit log is append-only except for erasure,
 * and the erasure contributor detaches a player.
 *
 * TASK-244c (`TRN-5`): paid entry against the same tables, with the money ports
 * faked (`fake-payment-ports.ts`, the ledger's status set by the test as the
 * webhook would): six players racing for the last paid place leave exactly one
 * holding it, a card payment that lands after its hold lapsed is refunded and
 * never overfills, a doubles entry is confirmed only when both shares are paid,
 * an offline share is marked paid with an audit row, and the new CHECKs refuse
 * a `pending_payment` entry without a deadline and a share whose terms do not
 * add up.
 *
 * TASK-244h (q1362, q1363): a captain pays a partner's share and the share
 * records whose card paid it (`paid_by_user_id`); an ended tournament's
 * offline-fee bill is written once from the shares that ended paid and charged,
 * and the new tables' CHECKs refuse a `none` bill that owes money, a second
 * bill for one tournament, a waiver with no reason and an unknown standing.
 *
 * TASK-244d (`TRN-6`, `TRN-7`, q1370): a reported score is confirmed by the
 * other side into the append-only log and the match row (whose CHECK refuses a
 * confirmation deadline outside `awaiting_confirmation`); an unanswered report
 * is found and confirmed by the sweep's SQL; a player in two divisions is
 * refused a double booking by the schedule's cross-division read; and a
 * correction that would change a final already called is recorded, flagged and
 * refused with `ruling_required`, the final keeping its players.
 *
 * TASK-245a (`TRN-3`, `TRN-10`, q1374, q1375, q1377): the R2 rulesets are seeded
 * published; a tennis double-elimination division is drawn into bracketed rows
 * (the position key holds a winners' and a losers' round 1 apart), scored to a
 * grand-final reset and finished; and a USTA-seeded draw stores the lot's seed
 * in its stage, from which the sheet draws again identically.
 *
 * TASK-246 (`TRN-4`, `TRN-6`, `TRN-10`, q1383–q1385): a volleyball team's roster
 * is member rows the widened role CHECK takes (`coach`), bounded by the snapshot
 * and one team per division for a player; and a work team assigned to a match is
 * refused a match of its own at that time by the schedule's whole-tournament
 * read (`work_entry_id` stored, shown on the match), beside a shared floor
 * (`tournaments.court_groups`) read back from its column.
 *
 * TASK-247 (`TRN-3`, `TRN-10`, q1387–q1394): a golf division (`aggregate`, the
 * widened format CHECK) locks with no stage, takes its course and a two-tee start
 * list (cards created at version 0), a player's card upserts that row from version
 * 0 and a second write from 0 is stale, the net leaderboard ranks the hand-computed
 * fixture, the scores CHECK refuses 301, the new audit actions pass their
 * CHECK, and erasure detaches the recorder; a bowling stepladder is seeded once from
 * the handicap leaderboard and its game appended in jsonb.
 *
 * TASK-248 (`TRN-3`, `TRN-6`, q1396–q1402): a Swiss division (the widened format
 * and stage CHECKs) is paired over three rounds with no rematch, its byes and
 * rounds kept in the stage's settings jsonb and every pairing audited; a queued
 * offline score is applied once by its client id (a replay records nothing), a
 * stale one is kept as a conflict the CHECKs describe, and a refused one rolls
 * back with nothing stored; a circuit scores a finished stop's players and an
 * erased organizer's circuit is kept without them.
 * TASK-246a (`TRN-2`, `TRN-10`, q1386): the four R3 presets are listed published
 * at version 1 by the public ruleset read, each equal to its contracts preset.
 * TASK-247a (`TRN-2`, `TRN-10`, q1403): the four R4 golf and bowling presets are
 * listed the same way, parse with the strict union and name only `aggregate`.
 * TASK-248b (`TRN-3`, `RST-6`, q1420, q1426): a rotating game's partners are told
 * its schedule and asked to confirm, and the schedule refuses a partner on two
 * courts at once; a circuit stop names a week of its venue league, read through
 * the restaurant module's real port (`weekOf`: the accepted booking's units in
 * layout order and its slot), its matches are held to those courts and that
 * window, a cancelled booking refuses rather than guessing, and no venue row is
 * written.
 */

import { randomUUID } from 'node:crypto';

import {
  BASKETBALL_FIBA_2026_PRESET,
  BASKETBALL_FIBA_3X3_2026_PRESET,
  BOWLING_BAKER_2026_PRESET,
  BOWLING_SUMMED_TEAM_2026_PRESET,
  BOWLING_USBC_2026_PRESET,
  GOLF_FOUR_BALL_STROKE_WHS_2024_PRESET,
  GOLF_MATCH_PLAY_WHS_2024_PRESET,
  GOLF_SCRAMBLE_WHS_2024_PRESET,
  GOLF_WHS_2024_PRESET,
  PICKLEBALL_USAP_2026_PRESET,
  TABLE_TENNIS_ITTF_2026_PRESET,
  TOURNAMENT_CIRCUIT_POINTS_DEFAULT,
  pairKey,
  TENNIS_USTA_FAC_2025_PRESET,
  VOLLEYBALL_FIVB_2025_PRESET,
  VOLLEYBALL_USAV_2026_PRESET,
  TournamentRulesetSettingsSchema,
  configKey,
  ustaDrawSheet,
  type ConfigKey,
  type FlagKey,
  type MatchReport,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { TournamentStore } from '../../src/modules/tournament/tournament.store.js';
import { TournamentAdmissionService } from '../../src/modules/tournament/tournament-admission.service.js';
import { TournamentCircuitService } from '../../src/modules/tournament/tournament-circuit.service.js';
import { TournamentCircuitStore } from '../../src/modules/tournament/tournament-circuit.store.js';
import { TournamentOfflineScoreService } from '../../src/modules/tournament/tournament-offline.service.js';
import { TournamentOfflineStore } from '../../src/modules/tournament/tournament-offline.store.js';
import { TournamentSwissService } from '../../src/modules/tournament/tournament-swiss.service.js';
import { TournamentRotatingService } from '../../src/modules/tournament/tournament-rotating.service.js';
import { TournamentFeeBillService } from '../../src/modules/tournament/tournament-fee-bill.service.js';
import { TournamentFeeBillStore } from '../../src/modules/tournament/tournament-fee-bill.store.js';
import {
  FORMER_PLAYER,
  TournamentDataRightsContributor,
} from '../../src/modules/tournament/tournament-data-rights.contributor.js';
import {
  TournamentGate,
  type TournamentActor,
} from '../../src/modules/tournament/tournament-gate.service.js';
import { TournamentMatchService } from '../../src/modules/tournament/tournament-match.service.js';
import { TournamentMatchStore } from '../../src/modules/tournament/tournament-match.store.js';
import { TournamentOrganizerService } from '../../src/modules/tournament/tournament-organizer.service.js';
import { TournamentPaymentService } from '../../src/modules/tournament/tournament-payment.service.js';
import { TournamentNotifier } from '../../src/modules/tournament/tournament-notifier.service.js';
import { TournamentReadService } from '../../src/modules/tournament/tournament-read.service.js';
import { TournamentRosterService } from '../../src/modules/tournament/tournament-roster.service.js';
import { TournamentScorecardService } from '../../src/modules/tournament/tournament-scorecard.service.js';
import { TournamentScorecardStore } from '../../src/modules/tournament/tournament-scorecard.store.js';
import {
  TournamentRegistrationService,
  inviteTokenHash,
} from '../../src/modules/tournament/tournament-registration.service.js';
import { TeeSheetsService } from '../../src/modules/business/venue/tee-sheets.service.js';
import { VenueUnitsService } from '../../src/modules/business/venue/venue-units.service.js';
import { VenueBookingStore } from '../../src/modules/restaurant/venue-booking.store.js';
import { VenueLeagueFactsProvider } from '../../src/modules/restaurant/venue-league-facts.provider.js';
import { VenueLeagueStore } from '../../src/modules/restaurant/venue-league.store.js';
import { VenueTeeService } from '../../src/modules/restaurant/venue-tee.service.js';
import { VenueTeeStore } from '../../src/modules/restaurant/venue-tee.store.js';
import { VenueTournamentHoldService } from '../../src/modules/restaurant/venue-tournament-hold.service.js';
import { VenueTournamentHoldStore } from '../../src/modules/restaurant/venue-tournament-hold.store.js';
import { TournamentGolfMatchService } from '../../src/modules/tournament/tournament-golf-match.service.js';
import { TournamentGolfMatchStore } from '../../src/modules/tournament/tournament-golf-match.store.js';
import { TournamentVenueHoldService } from '../../src/modules/tournament/tournament-venue-hold.service.js';
import { TournamentTieService } from '../../src/modules/tournament/tournament-tie.service.js';
import { TournamentTieStore } from '../../src/modules/tournament/tournament-tie.store.js';
import { FakeVault } from '../modules/tournament/fake-notifier.js';
import { FakeMoney } from '../modules/tournament/fake-payment-ports.js';
import { applyFullSchema } from './support/full-schema.js';

const NOW = new Date('2026-12-01T12:00:00.000Z');

/** TASK-246: an instant `minutes` after 15:00 UTC on the tournament day. */
const minutesPast15 = (minutes: number): Date =>
  new Date(Date.parse('2027-01-16T15:00:00.000Z') + minutes * 60_000);

const entrant = (userId: string) => ({ userId, flags: {} });

/** TASK-244d: a 2–0 win for one side. */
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

/** TASK-245a: a tennis 2–0 in sets for one side. */
const straightSets = (side: 'a' | 'b') => ({
  outcome: 'played' as const,
  games:
    side === 'a'
      ? [
          { a: 6, b: 3 },
          { a: 6, b: 4 },
        ]
      : [
          { a: 3, b: 6 },
          { a: 4, b: 6 },
        ],
  winner: null,
});

/** TASK-248: a score queued offline against a match as the phone showed it. */
const queuedItem = (
  match:
    | { readonly id: string; readonly entryA: string | null; readonly entryB: string | null }
    | undefined,
  report: MatchReport,
) => ({
  clientId: randomUUID(),
  matchId: match?.id ?? '',
  seenResultId: null,
  entryA: match?.entryA ?? '',
  entryB: match?.entryB ?? '',
  report,
  recordedAt: '2026-12-01T11:00:00.000Z',
});

const playerActor = (userId: string): TournamentActor => ({
  userId,
  entitlement: { userId, audience: 'consumer' },
  flags: {},
});

/** TASK-247: a golf card as a client sends it — one player's entered index. */
const integrationGolfCard = (holes: number[], index: number, version: number) => ({
  sport: 'golf' as const,
  scores: holes,
  players: [{ handicapIndex: index, source: 'GHIN', date: '2027-03-01' }],
  version,
});

/** TASK-247: a bowling card of game totals with an entered 30-game average. */
const integrationBowlingCard = (games: number[], average: number) => ({
  sport: 'bowling' as const,
  scores: games,
  players: [{ average, averageGames: 30 }],
  version: 0,
});

/** TASK-247b: count holes of 4. */
const fours = (count: number): number[] => Array.from({ length: count }, () => 4);

/** TASK-247b: one player's side of a golf match card, index 10 as entered. */
const matchCardPlayer = (holes: number[]) => ({
  handicapIndex: 10,
  source: 'GHIN',
  date: '2027-03-01',
  holes,
});

/** The SQLSTATE a statement failed with, or undefined when it succeeded. */
/** TASK-245b: one rubber of a tie, won by `side` in four or three games. */
const tieRubber = (index: number, side: 'a' | 'b') => ({
  rubber: index,
  outcome: 'played' as const,
  games:
    side === 'a'
      ? [
          { a: 11, b: 6 },
          { a: 9, b: 11 },
          { a: 11, b: 8 },
          { a: 12, b: 10 },
        ]
      : [
          { a: 4, b: 11 },
          { a: 8, b: 11 },
          { a: 13, b: 15 },
        ],
  winner: null,
});

async function sqlstate(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    return (
      (error as { code?: string; driverError?: { code?: string } }).driverError?.code ??
      (error as { code?: string }).code
    );
  }
}

describe('tournaments (TASK-244b, TASK-244i)', () => {
  let dataSource: DataSource;
  let store: TournamentStore;
  let organizer: TournamentOrganizerService;
  let registration: TournamentRegistrationService;
  let payments: TournamentPaymentService;
  let contributor: TournamentDataRightsContributor;
  let feeBills: TournamentFeeBillService;
  let reads: TournamentReadService;
  let matchStore: TournamentMatchStore;
  let scoring: TournamentMatchService;
  let roster: TournamentRosterService;
  let scorecards: TournamentScorecardService;
  // TASK-248.
  let swiss: TournamentSwissService;
  // TASK-248a.
  let rotating: TournamentRotatingService;
  let offline: TournamentOfflineScoreService;
  let circuits: TournamentCircuitService;
  /** TASK-244i: every trigger the real notifier enqueued, as the engine received it. */
  const triggers: {
    templateKey: string;
    idempotencyKey?: string;
    recipients: unknown[];
    variables?: Record<string, unknown>;
  }[] = [];
  const vault = new FakeVault();
  const money = new FakeMoney();
  /** The region rows an administrator writes (q1357): both rails. */
  const overrides = new Map<string, unknown>([['tournament.payment_rails', ['card', 'offline']]]);
  const organizerId = randomUUID();
  const actor: TournamentActor = {
    userId: organizerId,
    entitlement: { userId: organizerId, audience: 'organizer' },
    flags: {},
  };

  beforeAll(async () => {
    await applyFullSchema();
    dataSource = new DataSource(
      dataSourceOptionsFrom({
        DATABASE_URL: process.env['DATABASE_URL'] ?? '',
        DATABASE_POOL_MAX: 8,
        OTEL_SERVICE_NAME: 'jeiger-api-integration',
      }),
    );
    await dataSource.initialize();
    store = new TournamentStore(dataSource);
    // TASK-245a: tennis too, for the double-elimination division.
    // TASK-246: volleyball, for the team division.
    const flags = new Set<FlagKey>([
      'tournaments',
      'tournaments_pickleball',
      'tournaments_tennis',
      'tournaments_volleyball',
      // TASK-247: golf and bowling, for the aggregate divisions.
      'tournaments_golf',
      'tournaments_bowling',
      // TASK-248: Swiss, offline replay and circuits.
      'tournaments_swiss',
      'tournaments_offline_scoring',
      'tournaments_circuits',
      // TASK-247b: a round's tee sheet held at the course.
      'tournament_venue_holds',
      // TASK-248a: rotating-partner divisions.
      'tournaments_rotating',
      // TASK-245b: table tennis team ties.
      'tournaments_table_tennis',
      'tournaments_team_ties',
    ]);
    const gate = new TournamentGate(
      { can: async () => ({ allowed: true }) } as never,
      { isOn: async (key: FlagKey) => flags.has(key) } as never,
    );
    const config = {
      get: async (key: string) =>
        overrides.has(key) ? overrides.get(key) : configKey(key as ConfigKey)?.default,
    };
    const admission = new TournamentAdmissionService(store, config as never);
    const names = { displayNamesOf: async () => new Map<string, string>() };
    const notifier = new TournamentNotifier(
      store,
      {
        trigger: async (trigger: (typeof triggers)[number]) => {
          triggers.push(trigger);
          return { notificationId: randomUUID(), enqueued: 1 };
        },
      } as never,
      config as never,
      names,
      new TournamentMatchStore(dataSource),
    );
    matchStore = new TournamentMatchStore(dataSource);
    scoring = new TournamentMatchService(store, matchStore, gate, config as never, notifier, null);
    payments = new TournamentPaymentService(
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
    feeBills = new TournamentFeeBillService(
      billStore,
      payments,
      config as never,
      { record: async () => undefined } as never,
      money.billing as never,
      money.ledger as never,
      notifier,
    );
    // A saved card, so a priced division with an offline fee publishes (TASK-244h).
    money.savedCards.add(organizerId);
    organizer = new TournamentOrganizerService(
      store,
      gate,
      admission,
      payments,
      feeBills,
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
      vault,
      notifier,
    );
    reads = new TournamentReadService(store, gate, names);
    roster = new TournamentRosterService(store, gate, config as never, names);
    scorecards = new TournamentScorecardService(
      store,
      new TournamentScorecardStore(dataSource),
      gate,
    );
    swiss = new TournamentSwissService(store, matchStore, gate);
    rotating = new TournamentRotatingService(store, matchStore, gate);
    offline = new TournamentOfflineScoreService(
      store,
      matchStore,
      new TournamentOfflineStore(dataSource),
      scoring,
      gate,
    );
    circuits = new TournamentCircuitService(
      new TournamentCircuitStore(dataSource),
      store,
      matchStore,
      gate,
      rotating,
      scorecards,
      null,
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

  async function openDivision(input: {
    readonly entryKind: 'singles' | 'doubles';
    readonly capacity: number;
    readonly entryFeeMinor?: number;
  }): Promise<{ id: string; divisionId: string }> {
    const created = await organizer.create(actor, {
      sport: 'pickleball',
      title: `Open ${randomUUID().slice(0, 8)}`,
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-01-16T14:00:00.000Z'),
      endsAt: new Date('2027-01-16T22:00:00.000Z'),
    });
    const withDivision = await organizer.addDivision(actor, created.id, {
      name: input.entryKind,
      entryKind: input.entryKind,
      format: 'round_robin',
      formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
      capacity: input.capacity,
      entryFeeMinor: input.entryFeeMinor ?? 0,
    });
    await organizer.publish(actor, created.id, NOW);
    await organizer.openRegistration(actor, created.id);
    return { id: created.id, divisionId: withDivision.divisions[0]?.id ?? '' };
  }

  it('seeds the USA Pickleball 2026 ruleset, published, and freezes it', async () => {
    const [row] = (await dataSource.query(
      `SELECT id, version, status, settings FROM tournament_rulesets WHERE key = 'pickleball_usap_2026'`,
    )) as { id: string; version: number; status: string; settings: { pointsToWin: number } }[];
    expect(row).toMatchObject({ version: 1, status: 'published' });
    expect(row?.settings.pointsToWin).toBe(11);
    expect(
      await sqlstate(() =>
        dataSource.query(
          `UPDATE tournament_rulesets SET settings = settings || '{"pointsToWin": 15}' WHERE id = $1`,
          [row?.id],
        ),
      ),
    ).toBe('0A000');
    expect(
      await sqlstate(() =>
        dataSource.query(`DELETE FROM tournament_rulesets WHERE id = $1`, [row?.id]),
      ),
    ).toBe('0A000');
  });

  it('publishes a doubles division, registers two teams, and locks the draw', async () => {
    const t = await openDivision({ entryKind: 'doubles', capacity: 8 });
    const [ana, ben, cy, dee] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const first = await registration.register(
      entrant(ana),
      t.id,
      t.divisionId,
      { partnerUserId: ben },
      NOW,
    );
    const second = await registration.register(
      entrant(cy),
      t.id,
      t.divisionId,
      { partnerUserId: dee },
      NOW,
    );
    expect(first.admission).toBe('pending_partner');
    await registration.answerPartner(entrant(ben), t.id, first.id, true, NOW);
    const confirmed = await registration.answerPartner(entrant(dee), t.id, second.id, true, NOW);
    expect(confirmed.admission).toBe('confirmed');

    await organizer.closeRegistration(actor, t.id);
    const locked = await organizer.lockDraw(actor, t.id, NOW);
    expect(locked.status).toBe('draw_locked');
    expect(locked.rulesetSnapshot).toMatchObject({ sport: 'pickleball', pointsToWin: 11 });
    expect(locked.completionGrantAt).toBe(NOW.toISOString());

    const stages = await store.stagesOf(store.pool, t.divisionId);
    expect(stages.map((stage) => [stage.kind, stage.status])).toEqual([
      ['round_robin', 'generated'],
    ]);
    const matches = await store.matchesOf(
      store.pool,
      stages.map((stage) => stage.id),
    );
    expect(matches).toHaveLength(1);
    expect(new Set([matches[0]?.entryA, matches[0]?.entryB])).toEqual(
      new Set([first.id, second.id]),
    );
    expect(matches[0]?.sourceA).toEqual({ kind: 'seed', seed: 1 });
  });

  it('confirms exactly the capacity when six players register at once', async () => {
    const t = await openDivision({ entryKind: 'singles', capacity: 2 });
    // Registrations hold the tournament row FOR SHARE, so they overlap; only the
    // division's advisory lock serialises the capacity count.
    const answers = await Promise.allSettled(
      Array.from({ length: 6 }, async () =>
        registration.register(entrant(randomUUID()), t.id, t.divisionId, {}, NOW),
      ),
    );
    const entries = (await store.entriesOfDivision(store.pool, t.divisionId)).map(
      (entry) => entry.admission,
    );
    expect(answers.every((answer) => answer.status === 'fulfilled')).toBe(true);
    expect(entries.filter((admission) => admission === 'confirmed')).toHaveLength(2);
    expect(entries.filter((admission) => admission === 'waitlisted')).toHaveLength(4);
  });

  it('keeps the audit log append-only, except for erasure forgetting the actor', async () => {
    const t = await openDivision({ entryKind: 'singles', capacity: 4 });
    expect(
      await sqlstate(() =>
        dataSource.query(
          `UPDATE tournament_audit SET action = 'cancelled' WHERE tournament_id = $1`,
          [t.id],
        ),
      ),
    ).toBe('0A000');
    expect(
      await sqlstate(() =>
        dataSource.query(`DELETE FROM tournament_audit WHERE tournament_id = $1`, [t.id]),
      ),
    ).toBe('0A000');
    expect(
      await sqlstate(() =>
        dataSource.query(
          `UPDATE tournament_audit SET actor_user_id = NULL WHERE tournament_id = $1`,
          [t.id],
        ),
      ),
    ).toBeUndefined();
  });

  it('refuses an offered entry with no deadline, and an unknown admission', async () => {
    const t = await openDivision({ entryKind: 'singles', capacity: 4 });
    const entry = await registration.register(entrant(randomUUID()), t.id, t.divisionId, {}, NOW);
    expect(
      await sqlstate(() =>
        dataSource.query(`UPDATE tournament_entries SET admission = 'offered' WHERE id = $1`, [
          entry.id,
        ]),
      ),
    ).toBe('23514');
    expect(
      await sqlstate(() =>
        dataSource.query(`UPDATE tournament_entries SET admission = 'lapsed' WHERE id = $1`, [
          entry.id,
        ]),
      ),
    ).toBe('23514');
  });

  it('exports a player’s entries, then erasure withdraws and detaches them', async () => {
    const t = await openDivision({ entryKind: 'doubles', capacity: 4 });
    const [ana, ben] = [randomUUID(), randomUUID()];
    const entry = await registration.register(
      entrant(ana),
      t.id,
      t.divisionId,
      { partnerUserId: ben },
      NOW,
    );
    await registration.answerPartner(entrant(ben), t.id, entry.id, true, NOW);

    const exported = await contributor.exportFor(ana);
    expect(exported.entries.map((row) => row.entry.id)).toEqual([entry.id]);

    const outcome = await contributor.erase(ana, NOW);
    expect(outcome.retained).toMatchObject({ tournament_entry_members: 1, tournament_entries: 1 });
    const [after] = await store.entriesOfDivision(store.pool, t.divisionId);
    expect(after).toMatchObject({
      admission: 'withdrawn',
      captainUserId: null,
      displayName: FORMER_PLAYER,
    });
    const members = await store.membersOf(store.pool, [entry.id]);
    expect(new Set(members.map((member) => member.userId))).toEqual(new Set([null, ben]));
    // Idempotent: a redelivered erasure finds nothing left to do.
    expect((await contributor.erase(ana, NOW)).retained).toMatchObject({
      tournament_entry_members: 0,
    });
  });

  /** A card checkout for a share, then the processor's yes. */
  async function payByCard(
    userId: string,
    tournamentId: string,
    entryId: string,
    at: Date,
  ): Promise<string> {
    const checkout = await payments.checkout(entrant(userId), tournamentId, entryId, at);
    const share = await store.paymentById(store.pool, checkout.paymentId);
    const transactionId = share?.transactionId ?? '';
    money.decide(transactionId, 'succeeded');
    await payments.settle(transactionId, at);
    return transactionId;
  }

  it('leaves exactly one of six racing players holding the last paid place (TASK-244c)', async () => {
    // A division holds at least two (`tournament_divisions_capacity_check`, the
    // contract's `capacity: min(2)`), so one place is taken before the race.
    const t = await openDivision({ entryKind: 'singles', capacity: 2, entryFeeMinor: 2500 });
    const early = await registration.register(entrant(randomUUID()), t.id, t.divisionId, {}, NOW);
    expect(early.admission).toBe('pending_payment');
    const answers = await Promise.allSettled(
      Array.from({ length: 6 }, async () =>
        registration.register(entrant(randomUUID()), t.id, t.divisionId, {}, NOW),
      ),
    );
    expect(answers.every((answer) => answer.status === 'fulfilled')).toBe(true);
    const entries = (await store.entriesOfDivision(store.pool, t.divisionId)).filter(
      (entry) => entry.id !== early.id,
    );
    const holding = entries.filter((entry) => entry.admission === 'pending_payment');
    expect(holding).toHaveLength(1);
    expect(entries.filter((entry) => entry.admission === 'waitlisted')).toHaveLength(5);
    expect(await store.paymentsOf(store.pool, [holding[0]?.id ?? ''])).toHaveLength(1);
  });

  it('refunds a card payment that lands after its hold lapsed, never overfilling (TASK-244c)', async () => {
    // Capacity two (the CHECK's floor), the other place confirmed by a paid entry.
    const t = await openDivision({ entryKind: 'singles', capacity: 2, entryFeeMinor: 2500 });
    const [ana, ben, cal] = [randomUUID(), randomUUID(), randomUUID()];
    const paid = await registration.register(entrant(cal), t.id, t.divisionId, {}, NOW);
    await payByCard(cal, t.id, paid.id, NOW);
    const first = await registration.register(entrant(ana), t.id, t.divisionId, {}, NOW);
    const checkout = await payments.checkout(entrant(ana), t.id, first.id, NOW);
    const charge = (await store.paymentById(store.pool, checkout.paymentId))?.transactionId ?? '';

    const after = new Date(NOW.getTime() + 20 * 60_000);
    const second = await registration.register(entrant(ben), t.id, t.divisionId, {}, after);
    expect(second.admission).toBe('pending_payment');

    money.decide(charge, 'succeeded');
    await payments.settle(charge, new Date(after.getTime() + 60_000));
    expect(money.refunds).toContainEqual({ transactionId: charge, amount: 2500 });
    const share = await store.paymentById(store.pool, checkout.paymentId);
    expect(share).toMatchObject({ status: 'refunded', refundMinor: 2500 });
    const entries = await store.entriesOfDivision(store.pool, t.divisionId);
    expect(
      entries.filter((entry) => ['pending_payment', 'confirmed'].includes(entry.admission)),
    ).toHaveLength(2);
    expect(entries.find((entry) => entry.id === first.id)?.admission).not.toBe('confirmed');
  });

  it('confirms a paid doubles entry only when both shares are paid (TASK-244c)', async () => {
    const t = await openDivision({ entryKind: 'doubles', capacity: 4, entryFeeMinor: 1500 });
    const [ana, ben] = [randomUUID(), randomUUID()];
    const entry = await registration.register(
      entrant(ana),
      t.id,
      t.divisionId,
      { partnerUserId: ben },
      NOW,
    );
    const accepted = await registration.answerPartner(entrant(ben), t.id, entry.id, true, NOW);
    expect(accepted.admission).toBe('pending_payment');
    expect(accepted.payments).toHaveLength(2);

    await payByCard(ana, t.id, entry.id, NOW);
    expect((await store.entryById(store.pool, entry.id))?.admission).toBe('pending_payment');
    await payByCard(ben, t.id, entry.id, NOW);
    expect(await store.entryById(store.pool, entry.id)).toMatchObject({
      admission: 'confirmed',
      payment: 'paid',
      paymentDueAt: null,
    });
  });

  it('marks an offline share paid with an audit row (TASK-244c)', async () => {
    overrides.set('tournament.payment_rails', ['offline']);
    try {
      const t = await openDivision({ entryKind: 'singles', capacity: 4, entryFeeMinor: 50_000 });
      const entry = await registration.register(entrant(randomUUID()), t.id, t.divisionId, {}, NOW);
      const share = entry.payments[0];
      expect(share).toMatchObject({ rail: 'offline', amountMinor: 50_000 });
      const marked = await payments.markPaid(
        actor,
        t.id,
        entry.id,
        share?.id ?? '',
        'Cash at the desk, receipt 0042',
        NOW,
      );
      expect(marked).toMatchObject({ admission: 'confirmed', payment: 'paid' });
      const audit = (await dataSource.query(
        `SELECT actor_user_id, action, entry_id, reason FROM tournament_audit
          WHERE tournament_id = $1 AND action = 'payment_marked_paid'`,
        [t.id],
      )) as Record<string, unknown>[];
      expect(audit).toEqual([
        {
          actor_user_id: organizerId,
          action: 'payment_marked_paid',
          entry_id: entry.id,
          reason: 'Cash at the desk, receipt 0042',
        },
      ]);
    } finally {
      overrides.set('tournament.payment_rails', ['card', 'offline']);
    }
  });

  it('refuses a held entry with no deadline, and a share whose terms do not add up (TASK-244c)', async () => {
    const t = await openDivision({ entryKind: 'singles', capacity: 4, entryFeeMinor: 2500 });
    const entry = await registration.register(entrant(randomUUID()), t.id, t.divisionId, {}, NOW);
    expect(
      await sqlstate(() =>
        dataSource.query(`UPDATE tournament_entries SET payment_due_at = NULL WHERE id = $1`, [
          entry.id,
        ]),
      ),
    ).toBe('23514');
    expect(
      await sqlstate(() =>
        dataSource.query(
          `UPDATE tournament_entry_payments SET amount_minor = amount_minor + 1 WHERE entry_id = $1`,
          [entry.id],
        ),
      ),
    ).toBe('23514');
  });

  it('records the captain as the payer of a partner’s share (TASK-244h, q1362)', async () => {
    const t = await openDivision({ entryKind: 'doubles', capacity: 4, entryFeeMinor: 1500 });
    const [ana, ben] = [randomUUID(), randomUUID()];
    const entry = await registration.register(
      entrant(ana),
      t.id,
      t.divisionId,
      { partnerUserId: ben },
      NOW,
    );
    const accepted = await registration.answerPartner(entrant(ben), t.id, entry.id, true, NOW);
    const bens = accepted.payments.find((share) => share.userId === ben);
    const checkout = await payments.checkout(entrant(ana), t.id, entry.id, NOW, bens?.id);
    const charge = (await store.paymentById(store.pool, checkout.paymentId))?.transactionId ?? '';
    money.decide(charge, 'succeeded');
    await payments.settle(charge, NOW);
    const [row] = (await dataSource.query(
      `SELECT payer_user_id, paid_by_user_id, status FROM tournament_entry_payments WHERE id = $1`,
      [bens?.id],
    )) as Record<string, unknown>[];
    expect(row).toEqual({ payer_user_id: ben, paid_by_user_id: ana, status: 'paid' });
    // Half paid: the hold now runs `tournament.partner_payment_hours` (24) from the payment.
    expect((await store.entryById(store.pool, entry.id))?.paymentDueAt).toEqual(
      new Date(NOW.getTime() + 24 * 3_600_000),
    );
  });

  it('bills an ended tournament once, from the offline shares that ended paid (TASK-244h, q1363)', async () => {
    overrides.set('tournament.payment_rails', ['offline']);
    money.fee = 300;
    try {
      const t = await openDivision({ entryKind: 'singles', capacity: 4, entryFeeMinor: 2500 });
      const paid = await registration.register(entrant(randomUUID()), t.id, t.divisionId, {}, NOW);
      await registration.register(entrant(randomUUID()), t.id, t.divisionId, {}, NOW);
      await payments.markPaid(actor, t.id, paid.id, paid.payments[0]?.id ?? '', 'cash', NOW);

      const after = new Date('2027-01-17T00:00:00.000Z');
      await feeBills.sweep(after, 1000);
      await feeBills.sweep(after, 1000);
      const bills = (await dataSource.query(
        `SELECT id, organizer_user_id, amount_minor, status, attempts, transaction_id
           FROM tournament_fee_bills WHERE tournament_id = $1`,
        [t.id],
      )) as Record<string, unknown>[];
      expect(bills).toHaveLength(1);
      expect(bills[0]).toMatchObject({
        organizer_user_id: organizerId,
        amount_minor: '300',
        status: 'paid',
        attempts: 1,
      });
      const billId = String(bills[0]?.['id']);
      expect(money.feeCharges.filter((charge) => charge.reference === billId)).toEqual([
        expect.objectContaining({
          payerUserId: organizerId,
          amount: 300,
          idempotencyKey: `tournament-fee-bill:${billId}:0`,
        }),
      ]);

      // One bill per tournament; `none` owes nothing; a waiver names its reason.
      expect(
        await sqlstate(() =>
          dataSource.query(
            `INSERT INTO tournament_fee_bills (tournament_id, currency, amount_minor, status)
             VALUES ($1, 'USD', 0, 'none')`,
            [t.id],
          ),
        ),
      ).toBe('23505');
      expect(
        await sqlstate(() =>
          dataSource.query(`UPDATE tournament_fee_bills SET status = 'none' WHERE id = $1`, [
            billId,
          ]),
        ),
      ).toBe('23514');
      expect(
        await sqlstate(() =>
          dataSource.query(
            `UPDATE tournament_fee_bills SET status = 'waived', waived_reason = NULL WHERE id = $1`,
            [billId],
          ),
        ),
      ).toBe('23514');
      expect(
        await sqlstate(() =>
          dataSource.query(
            `INSERT INTO tournament_organizer_standings (user_id, standing) VALUES ($1, 'bogus')`,
            [randomUUID()],
          ),
        ),
      ).toBe('23514');
    } finally {
      money.fee = 0;
      overrides.set('tournament.payment_rails', ['card', 'offline']);
    }
  });

  /*
   * TASK-244i · `TRN-4`, `TRN-9` (PRD §12 q1365, q1366, q1368).
   */

  /** The token an emailed invitation carried, from the link the notifier built. */
  function tokenFromTrigger(memberId: string): string {
    const sent = triggers.find(
      (trigger) => trigger.idempotencyKey === `tournament-partner-invite-email:${memberId}`,
    );
    const url = String(sent?.variables?.['inviteUrl'] ?? '');
    return new URL(url).searchParams.get('t') ?? '';
  }

  it('browses published tournaments by region and dates, soonest first, in keyset pages', async () => {
    const make = async (day: string): Promise<string> => {
      const created = await organizer.create(actor, {
        sport: 'pickleball',
        title: `Browse ${day}`,
        region: 'NZ',
        currency: 'NZD',
        timezone: 'Pacific/Auckland',
        startsAt: new Date(`2031-03-${day}T01:00:00.000Z`),
        endsAt: new Date(`2031-03-${day}T09:00:00.000Z`),
      });
      await organizer.addDivision(actor, created.id, {
        name: 'Singles',
        entryKind: 'singles',
        format: 'round_robin',
        formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
        capacity: 8,
        entryFeeMinor: 0,
      });
      return created.id;
    };
    const third = await make('03');
    const first = await make('01');
    const draftOnly = await make('02');
    await organizer.publish(actor, first, NOW);
    await organizer.publish(actor, third, NOW);
    await organizer.openRegistration(actor, third);
    const window = {
      region: 'NZ',
      from: new Date('2031-01-01T00:00:00.000Z'),
      to: new Date('2032-01-01T00:00:00.000Z'),
    };

    const all = await reads.browse(window, {});
    expect(all.items.map((item) => item.id)).toEqual([first, third]);
    expect(all.items.map((item) => item.id)).not.toContain(draftOnly);
    expect(all.nextCursor).toBeNull();

    const page = await reads.browse({ ...window, limit: 1 }, {});
    expect(page.items.map((item) => item.id)).toEqual([first]);
    expect(page.nextCursor).toBe(first);
    const next = await reads.browse({ ...window, limit: 1, cursor: page.nextCursor ?? '' }, {});
    expect(next.items.map((item) => item.id)).toEqual([third]);
    expect(next.nextCursor).toBeNull();

    expect((await reads.browse({ ...window, open: true }, {})).items.map((i) => i.id)).toEqual([
      third,
    ]);
    expect((await reads.browse({ ...window, cursor: draftOnly }, {})).items).toEqual([]);
    expect((await reads.publishedRulesets('pickleball')).length).toBeGreaterThan(0);
  });

  it('invites a partner by email: hash and sealed address at rest, claimed once, then forgotten', async () => {
    const t = await openDivision({ entryKind: 'doubles', capacity: 4 });
    const captain = randomUUID();
    const partner = randomUUID();
    const entry = await registration.register(
      entrant(captain),
      t.id,
      t.divisionId,
      { partnerEmail: 'Partner@Example.com' },
      NOW,
    );
    const invited = entry.members.find((member) => member.role === 'partner');
    expect(invited).toMatchObject({ userId: null, status: 'invited' });
    const [row] = (await dataSource.query(
      `SELECT id, invite_token_hash, invite_email_encrypted, invite_email_index
         FROM tournament_entry_members WHERE entry_id = $1 AND role = 'partner'`,
      [entry.id],
    )) as {
      id: string;
      invite_token_hash: string;
      invite_email_encrypted: Buffer;
      invite_email_index: string;
    }[];
    const token = tokenFromTrigger(String(row?.id));
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(row?.invite_token_hash).toBe(inviteTokenHash(token));
    expect(row?.invite_token_hash).not.toContain(token);
    expect(row?.invite_email_index).toBe('index:partner@example.com');
    expect(
      vault.open('tournament_entry_members.email', row?.invite_email_encrypted as Buffer),
    ).toBe('partner@example.com');

    const claimed = await registration.claim(entrant(partner), t.id, token, NOW);
    expect(claimed.admission).toBe('confirmed');
    const [after] = (await dataSource.query(
      `SELECT user_id, status, invite_token_hash, invite_email_encrypted, invite_email_index
         FROM tournament_entry_members WHERE id = $1`,
      [row?.id],
    )) as Record<string, unknown>[];
    expect(after).toEqual({
      user_id: partner,
      status: 'accepted',
      invite_token_hash: null,
      invite_email_encrypted: null,
      invite_email_index: null,
    });

    // A token works once.
    await expect(registration.claim(entrant(randomUUID()), t.id, token, NOW)).rejects.toMatchObject(
      { reason: 'not_found' },
    );
    // The confirmation was enqueued exactly once, keyed on the entry.
    expect(
      triggers.filter((trigger) => trigger.idempotencyKey === `tournament-confirmed:${entry.id}`),
    ).toHaveLength(1);
    expect(
      triggers.filter(
        (trigger) => trigger.idempotencyKey === `tournament-partner-invite-email:${row?.id}`,
      ),
    ).toEqual([
      expect.objectContaining({
        templateKey: 'events.tournament_partner_invited_email',
        recipients: [{ email: 'partner@example.com' }],
      }),
    ]);

    // An address is held only on a row with no account.
    expect(
      await sqlstate(() =>
        dataSource.query(
          `UPDATE tournament_entry_members SET invite_email_encrypted = '\\x00', invite_email_index = 'x'
            WHERE id = $1`,
          [row?.id],
        ),
      ),
    ).toBe('23514');
  });

  it('refuses a lapsed emailed invitation, and erasing the captain forgets the address', async () => {
    const t = await openDivision({ entryKind: 'doubles', capacity: 4 });
    const captain = randomUUID();
    const entry = await registration.register(
      entrant(captain),
      t.id,
      t.divisionId,
      { partnerEmail: 'late@example.com' },
      NOW,
    );
    const [row] = (await dataSource.query(
      `SELECT id FROM tournament_entry_members WHERE entry_id = $1 AND role = 'partner'`,
      [entry.id],
    )) as { id: string }[];
    const token = tokenFromTrigger(String(row?.id));
    const later = new Date(NOW.getTime() + 30 * 24 * 3_600_000);
    await expect(
      registration.claim(entrant(randomUUID()), t.id, token, later),
    ).rejects.toMatchObject({ reason: 'invite_expired' });

    await contributor.erase(captain, NOW);
    const [forgotten] = (await dataSource.query(
      `SELECT status, invite_token_hash, invite_email_encrypted FROM tournament_entry_members
        WHERE id = $1`,
      [row?.id],
    )) as Record<string, unknown>[];
    expect(forgotten).toEqual({
      status: 'declined',
      invite_token_hash: null,
      invite_email_encrypted: null,
    });
  });

  it('cancels a published division nobody holds a place in, and refuses one with entries', async () => {
    const t = await openDivision({ entryKind: 'singles', capacity: 4 });
    const empty = await organizer.removeDivision(actor, t.id, t.divisionId, NOW);
    expect(empty.divisions[0]?.status).toBe('cancelled');

    const busy = await openDivision({ entryKind: 'singles', capacity: 4 });
    await registration.register(entrant(randomUUID()), busy.id, busy.divisionId, {}, NOW);
    await registration.register(entrant(randomUUID()), busy.id, busy.divisionId, {}, NOW);
    await expect(
      organizer.removeDivision(actor, busy.id, busy.divisionId, NOW),
    ).rejects.toMatchObject({ reason: 'division_has_entries' });
    await expect(
      organizer.updateDivision(actor, busy.id, busy.divisionId, { capacity: 1 }),
    ).rejects.toMatchObject({ reason: 'capacity_below_held' });
    const raised = await organizer.updateDivision(actor, busy.id, busy.divisionId, {
      name: 'Singles, renamed',
      capacity: 6,
    });
    expect(raised.divisions[0]).toMatchObject({ name: 'Singles, renamed', capacity: 6 });
  });

  /* ------------------------------------------------------- TASK-244d */

  /** A drawn singles tournament: one division per list of players, in that order. */
  async function drawnSingles(
    format: 'round_robin' | 'single_elimination',
    divisions: readonly (readonly string[])[],
  ): Promise<{ id: string; divisionIds: string[] }> {
    const created = await organizer.create(actor, {
      sport: 'pickleball',
      title: `Scored ${randomUUID().slice(0, 8)}`,
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-01-16T14:00:00.000Z'),
      endsAt: new Date('2027-01-16T22:00:00.000Z'),
    });
    let divisionIds: string[] = [];
    for (const [index] of divisions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- divisions in order
      const view = await organizer.addDivision(actor, created.id, {
        name: `Singles ${String(index + 1)}`,
        entryKind: 'singles',
        format,
        formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
        capacity: 8,
        entryFeeMinor: 0,
      });
      divisionIds = view.divisions.map((division) => division.id);
    }
    await organizer.publish(actor, created.id, NOW);
    await organizer.openRegistration(actor, created.id);
    for (const [index, players] of divisions.entries()) {
      for (const player of players) {
        // oxlint-disable-next-line no-await-in-loop -- registration order is the seed order
        await registration.register(entrant(player), created.id, divisionIds[index] ?? '', {}, NOW);
      }
    }
    await organizer.closeRegistration(actor, created.id);
    await organizer.lockDraw(actor, created.id, NOW);
    return { id: created.id, divisionIds };
  }

  it('confirms a reported score into the log and the match row (TASK-244d)', async () => {
    const [ana, ben] = [randomUUID(), randomUUID()];
    const t = await drawnSingles('round_robin', [[ana, ben]]);
    const [match] = await matchStore.matchesOfTournament(matchStore.pool, t.id);
    const anaSide = (await store.entryById(store.pool, match?.entryA ?? ''))?.captainUserId;
    const [reporter, other] = anaSide === ana ? [ana, ben] : [ben, ana];
    const reported = await scoring.report(
      playerActor(reporter),
      t.id,
      match?.id ?? '',
      twoNil('a'),
      NOW,
    );
    expect(reported).toMatchObject({ status: 'awaiting_confirmation', reportedBySide: 'a' });
    await expect(
      scoring.confirm(playerActor(reporter), t.id, match?.id ?? '', NOW),
    ).rejects.toMatchObject({ reason: 'own_report' });
    const confirmed = await scoring.confirm(playerActor(other), t.id, match?.id ?? '', NOW);
    expect(confirmed).toMatchObject({
      status: 'final',
      winnerEntry: match?.entryA,
      confirmDueAt: null,
    });
    const log = await matchStore.resultsOf(matchStore.pool, [match?.id ?? '']);
    expect(log.map((row) => [row.kind, row.actorUserId])).toEqual([
      ['reported', reporter],
      ['confirmed', other],
    ]);
    expect((await store.tournamentById(store.pool, t.id))?.status).toBe('live');
    // The log is append-only, and a deadline lives only while a report waits.
    expect(
      await sqlstate(() =>
        dataSource.query(`UPDATE tournament_results SET reason = 'x' WHERE match_id = $1`, [
          match?.id,
        ]),
      ),
    ).toBe('0A000');
    expect(
      await sqlstate(() =>
        dataSource.query(`UPDATE tournament_matches SET confirm_due_at = now() WHERE id = $1`, [
          match?.id,
        ]),
      ),
    ).toBe('23514');
    const standings = await scoring.standings(t.id, t.divisionIds[0] ?? '', {});
    expect(standings.pools[0]?.rows.map((row) => [row.entryId, row.won])).toEqual([
      [match?.entryA, 1],
      [match?.entryB, 0],
    ]);
  });

  it('confirms an unanswered report from the sweep’s SQL (TASK-244d)', async () => {
    const [ana, ben] = [randomUUID(), randomUUID()];
    const t = await drawnSingles('round_robin', [[ana, ben]]);
    const [match] = await matchStore.matchesOfTournament(matchStore.pool, t.id);
    const reporter = (await store.entryById(store.pool, match?.entryB ?? ''))?.captainUserId ?? '';
    await scoring.report(playerActor(reporter), t.id, match?.id ?? '', twoNil('b'), NOW);
    const later = new Date(NOW.getTime() + 25 * 3_600_000);
    const due = await matchStore.overdueConfirmations(matchStore.pool, later, 500);
    expect(due).toContainEqual({ tournamentId: t.id, matchId: match?.id });
    expect(await scoring.sweep(later, 500)).toBeGreaterThanOrEqual(1);
    const after = await matchStore.matchById(matchStore.pool, t.id, match?.id ?? '');
    expect(after).toMatchObject({
      status: 'final',
      winnerEntry: match?.entryB,
      confirmDueAt: null,
    });
  });

  it('refuses double-booking a player entered in two divisions (TASK-244d)', async () => {
    const [ana, ben, cy] = [randomUUID(), randomUUID(), randomUUID()];
    const t = await drawnSingles('round_robin', [
      [ana, ben],
      [ana, cy],
    ]);
    const all = await matchStore.matchesOfTournament(matchStore.pool, t.id);
    expect(new Set(all.map((row) => row.divisionId))).toEqual(new Set(t.divisionIds));
    const [first, second] = all;
    await scoring.schedule(actor, t.id, [
      {
        matchId: first?.id ?? '',
        courtLabel: 'Court 1',
        scheduledAt: new Date('2027-01-16T15:00:00.000Z'),
      },
    ]);
    await expect(
      scoring.schedule(actor, t.id, [
        {
          matchId: second?.id ?? '',
          courtLabel: 'Court 2',
          scheduledAt: new Date('2027-01-16T15:10:00.000Z'),
        },
      ]),
    ).rejects.toMatchObject({
      reason: 'schedule_conflict',
      details: {
        problems: [
          { kind: 'player_overlap', matchId: second?.id, otherMatchId: first?.id, userId: ana },
        ],
      },
    });
    const scheduled = await matchStore.matchById(matchStore.pool, t.id, first?.id ?? '');
    expect(scheduled).toMatchObject({
      status: 'scheduled',
      courtLabel: 'Court 1',
      scheduleVersion: 1,
    });
  });

  it('records a correction that reaches a called final and asks for a ruling (TASK-244d)', async () => {
    const players = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const t = await drawnSingles('single_elimination', [players]);
    const captainOf = async (entryId: string | null) =>
      (await store.entryById(store.pool, entryId ?? ''))?.captainUserId ?? '';
    const all = await matchStore.matchesOfTournament(matchStore.pool, t.id);
    const semis = all.filter((row) => row.round === 1);
    for (const semi of semis) {
      // oxlint-disable-next-line no-await-in-loop -- one semifinal after the other
      const [reporter, confirmer] = await Promise.all([
        captainOf(semi.entryA),
        captainOf(semi.entryB),
      ]);
      // oxlint-disable-next-line no-await-in-loop -- in order
      await scoring.report(playerActor(reporter), t.id, semi.id, twoNil('a'), NOW);
      // oxlint-disable-next-line no-await-in-loop -- in order
      await scoring.confirm(playerActor(confirmer), t.id, semi.id, NOW);
    }
    const final = (await matchStore.matchesOfTournament(matchStore.pool, t.id)).find(
      (row) => row.round === 2,
    );
    expect(final?.entryA).toBe(semis[0]?.entryA);
    await scoring.schedule(actor, t.id, [
      {
        matchId: final?.id ?? '',
        courtLabel: 'Center court',
        scheduledAt: new Date('2027-01-16T20:00:00.000Z'),
      },
    ]);
    await scoring.call(actor, t.id, final?.id ?? '');

    await expect(
      scoring.correct(actor, t.id, semis[0]?.id ?? '', twoNil('b'), 'Sheet was swapped.', NOW),
    ).rejects.toMatchObject({
      reason: 'ruling_required',
      details: { affectedMatchIds: [final?.id] },
    });
    const flagged = await matchStore.matchById(matchStore.pool, t.id, semis[0]?.id ?? '');
    expect(flagged?.rulingRequiredAt).not.toBeNull();
    expect(flagged?.winnerEntry).toBe(semis[0]?.entryA);
    const log = await matchStore.resultsOf(matchStore.pool, [semis[0]?.id ?? '']);
    expect(log.at(-1)).toMatchObject({ kind: 'corrected', reason: 'Sheet was swapped.' });
    const after = await matchStore.matchById(matchStore.pool, t.id, final?.id ?? '');
    expect(after).toMatchObject({ status: 'called', entryA: semis[0]?.entryA });
    const audit = (await dataSource.query(
      `SELECT action, detail FROM tournament_audit WHERE tournament_id = $1 ORDER BY created_at`,
      [t.id],
    )) as { action: string; detail: { held?: boolean } }[];
    expect(audit.map((row) => row.action)).toEqual(
      expect.arrayContaining(['match_scheduled', 'match_called', 'result_corrected']),
    );
    expect(audit.at(-1)?.detail.held).toBe(true);
  });

  /* ------------------------------------------------------- TASK-245a */

  it('seeds the tennis and table tennis rulesets, published at version 1 (TASK-245a, q1377)', async () => {
    const rows = (await dataSource.query(
      `SELECT key, version, status, created_by, settings FROM tournament_rulesets
        WHERE key = ANY($1::text[]) AND version = 1 ORDER BY key`,
      [['table_tennis_ittf_2026', 'tennis_usta_fac_2025']],
    )) as {
      key: string;
      version: number;
      status: string;
      created_by: string | null;
      settings: unknown;
    }[];
    expect(rows.map((row) => [row.key, row.status, row.created_by])).toEqual([
      ['table_tennis_ittf_2026', 'published', null],
      ['tennis_usta_fac_2025', 'published', null],
    ]);
    for (const row of rows) {
      const settings = TournamentRulesetSettingsSchema.parse(row.settings);
      // The release before cannot read `double_elimination`: the seeds name the R1 formats (q1378).
      expect(settings.formats).not.toContain('double_elimination');
    }
  });

  /* ------------------------------------------------------- TASK-246a */

  it('lists the volleyball and basketball rulesets published at version 1 (TASK-246a, q1386)', async () => {
    // `GET /tournament-rulesets?sport=…` answers `reads.publishedRulesets(sport)`.
    const seeded = async (sport: 'volleyball' | 'basketball') =>
      (await reads.publishedRulesets(sport))
        .filter((row) => row.version === 1 && row.key.startsWith(`${sport}_`))
        .map((row) => ({
          key: row.key,
          settings: TournamentRulesetSettingsSchema.parse(row.settings),
        }))
        .toSorted((a, b) => a.key.localeCompare(b.key));
    const volleyball = await seeded('volleyball');
    const basketball = await seeded('basketball');
    expect(volleyball.map((row) => row.key)).toEqual(
      expect.arrayContaining(['volleyball_fivb_2025', 'volleyball_usav_2026']),
    );
    expect(basketball.map((row) => row.key)).toEqual(
      expect.arrayContaining(['basketball_fiba_2026', 'basketball_fiba_3x3_2026']),
    );
    const byKey = new Map([...volleyball, ...basketball].map((row) => [row.key, row]));
    expect(byKey.get('volleyball_fivb_2025')?.settings).toEqual(VOLLEYBALL_FIVB_2025_PRESET);
    expect(byKey.get('volleyball_usav_2026')?.settings).toEqual(VOLLEYBALL_USAV_2026_PRESET);
    expect(byKey.get('basketball_fiba_2026')?.settings).toEqual(BASKETBALL_FIBA_2026_PRESET);
    expect(byKey.get('basketball_fiba_3x3_2026')?.settings).toEqual(
      BASKETBALL_FIBA_3X3_2026_PRESET,
    );

    const rows = (await dataSource.query(
      `SELECT key, status, created_by FROM tournament_rulesets
        WHERE key = ANY($1::text[]) AND version = 1 ORDER BY key`,
      [
        [
          'basketball_fiba_2026',
          'basketball_fiba_3x3_2026',
          'volleyball_fivb_2025',
          'volleyball_usav_2026',
        ],
      ],
    )) as { key: string; status: string; created_by: string | null }[];
    expect(rows.map((row) => [row.key, row.status, row.created_by])).toEqual([
      ['basketball_fiba_2026', 'published', null],
      ['basketball_fiba_3x3_2026', 'published', null],
      ['volleyball_fivb_2025', 'published', null],
      ['volleyball_usav_2026', 'published', null],
    ]);
  });

  /* ------------------------------------------------------- TASK-247a */

  it('lists the golf and bowling rulesets published at version 1 (TASK-247a, q1403)', async () => {
    const SEEDED = [
      'bowling_baker_2026',
      'bowling_usbc_2026',
      'golf_scramble_whs_2024',
      'golf_whs_2024',
    ] as const;
    // `GET /tournament-rulesets?sport=…` answers `reads.publishedRulesets(sport)`.
    const seeded = async (sport: 'golf' | 'bowling') =>
      (await reads.publishedRulesets(sport))
        .filter((row) => row.version === 1 && (SEEDED as readonly string[]).includes(row.key))
        .map((row) => ({
          key: row.key,
          settings: TournamentRulesetSettingsSchema.parse(row.settings),
        }));
    const golf = await seeded('golf');
    const bowling = await seeded('bowling');
    expect(golf.map((row) => row.key).toSorted()).toEqual([
      'golf_scramble_whs_2024',
      'golf_whs_2024',
    ]);
    expect(bowling.map((row) => row.key).toSorted()).toEqual([
      'bowling_baker_2026',
      'bowling_usbc_2026',
    ]);
    const byKey = new Map([...golf, ...bowling].map((row) => [row.key, row]));
    expect(byKey.get('golf_whs_2024')?.settings).toEqual(GOLF_WHS_2024_PRESET);
    expect(byKey.get('golf_scramble_whs_2024')?.settings).toEqual(GOLF_SCRAMBLE_WHS_2024_PRESET);
    expect(byKey.get('bowling_usbc_2026')?.settings).toEqual(BOWLING_USBC_2026_PRESET);
    expect(byKey.get('bowling_baker_2026')?.settings).toEqual(BOWLING_BAKER_2026_PRESET);
    // The release before (TASK-247's) parses `aggregate` and nothing newer.
    for (const row of byKey.values()) expect(row.settings.formats).toEqual(['aggregate']);

    const rows = (await dataSource.query(
      `SELECT key, status, created_by FROM tournament_rulesets
        WHERE key = ANY($1::text[]) AND version = 1 ORDER BY key`,
      [[...SEEDED]],
    )) as { key: string; status: string; created_by: string | null }[];
    expect(rows.map((row) => [row.key, row.status, row.created_by])).toEqual([
      ['bowling_baker_2026', 'published', null],
      ['bowling_usbc_2026', 'published', null],
      ['golf_scramble_whs_2024', 'published', null],
      ['golf_whs_2024', 'published', null],
    ]);
  });

  /* ------------------------------------------------------- TASK-247c */

  it('lists the match-play and summed-team rulesets published at version 1 (TASK-247c, q1414)', async () => {
    // `GET /tournament-rulesets?sport=…` answers `reads.publishedRulesets(sport)`.
    const seeded = async (sport: 'golf' | 'bowling', key: string) =>
      (await reads.publishedRulesets(sport))
        .filter((row) => row.version === 1 && row.key === key)
        .map((row) => TournamentRulesetSettingsSchema.parse(row.settings));
    expect(await seeded('golf', 'golf_match_play_whs_2024')).toEqual([
      GOLF_MATCH_PLAY_WHS_2024_PRESET,
    ]);
    expect(await seeded('bowling', 'bowling_summed_team_2026')).toEqual([
      BOWLING_SUMMED_TEAM_2026_PRESET,
    ]);
    // Rollback to TASK-247b's release: the presets name its fields and nothing newer.
    for (const preset of [GOLF_MATCH_PLAY_WHS_2024_PRESET, BOWLING_SUMMED_TEAM_2026_PRESET]) {
      expect(JSON.stringify(preset)).not.toContain('four_ball_stroke');
      expect(Object.keys(preset)).not.toContain('fourBallStrokeAllowancePercent');
    }
    const rows = (await dataSource.query(
      `SELECT key, status, created_by FROM tournament_rulesets
        WHERE key = ANY($1::text[]) AND version = 1 ORDER BY key`,
      [['bowling_summed_team_2026', 'golf_match_play_whs_2024']],
    )) as { key: string; status: string; created_by: string | null }[];
    expect(rows.map((row) => [row.key, row.status, row.created_by])).toEqual([
      ['bowling_summed_team_2026', 'published', null],
      ['golf_match_play_whs_2024', 'published', null],
    ]);
  });

  /* ------------------------------------------------------- TASK-247d */

  it('lists the four-ball stroke play ruleset published at version 1 (TASK-247d, q1415)', async () => {
    const seeded = (await reads.publishedRulesets('golf'))
      .filter((row) => row.version === 1 && row.key === 'golf_four_ball_stroke_whs_2024')
      .map((row) => TournamentRulesetSettingsSchema.parse(row.settings));
    expect(seeded).toEqual([GOLF_FOUR_BALL_STROKE_WHS_2024_PRESET]);
    const rows = (await dataSource.query(
      `SELECT status, created_by FROM tournament_rulesets
        WHERE key = 'golf_four_ball_stroke_whs_2024' AND version = 1`,
    )) as { status: string; created_by: string | null }[];
    expect(rows).toEqual([{ status: 'published', created_by: null }]);
  });

  /** A tennis ruleset offering double elimination, published as an administrator would. */
  async function tennisDoubleEliminationRuleset(): Promise<string> {
    const [row] = (await dataSource.query(
      `INSERT INTO tournament_rulesets (sport, key, version, name, settings, status, published_at)
       VALUES ('tennis', $1, 1, 'Tennis double elimination', $2::jsonb, 'published', now())
       RETURNING id`,
      [
        `tennis_de_${randomUUID().slice(0, 8)}`,
        JSON.stringify({
          ...TENNIS_USTA_FAC_2025_PRESET,
          formats: [...TENNIS_USTA_FAC_2025_PRESET.formats, 'double_elimination'],
        }),
      ],
    )) as { id: string }[];
    return row?.id ?? '';
  }

  it('draws a tennis double elimination, plays it to the reset and finishes it (TASK-245a, q1375)', async () => {
    const rulesetId = await tennisDoubleEliminationRuleset();
    const created = await organizer.create(actor, {
      sport: 'tennis',
      title: `Double ${randomUUID().slice(0, 8)}`,
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-01-16T14:00:00.000Z'),
      endsAt: new Date('2027-01-16T22:00:00.000Z'),
      rulesetId,
    });
    const withDivision = await organizer.addDivision(actor, created.id, {
      name: 'Open singles',
      entryKind: 'singles',
      format: 'double_elimination',
      formatSettings: {
        pools: null,
        qualifiersPerPool: null,
        thirdPlace: false,
        grandFinalReset: 'double',
      },
      capacity: 8,
      entryFeeMinor: 0,
    });
    const divisionId = withDivision.divisions[0]?.id ?? '';
    expect(withDivision.divisions[0]?.formatSettings.grandFinalReset).toBe('double');
    await organizer.publish(actor, created.id, NOW);
    await organizer.openRegistration(actor, created.id);
    const players: string[] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const player of players) {
      // oxlint-disable-next-line no-await-in-loop -- registration order is the seed order
      await registration.register(entrant(player), created.id, divisionId, {}, NOW);
    }
    await organizer.closeRegistration(actor, created.id);
    const locked = await organizer.lockDraw(actor, created.id, NOW);
    expect(locked.rulesetSnapshot).toMatchObject({ sport: 'tennis' });

    const stages = await store.stagesOf(store.pool, divisionId);
    expect(stages.map((stage) => [stage.kind, stage.status])).toEqual([
      ['double_elimination', 'generated'],
    ]);
    const stored = (await dataSource.query(
      `SELECT bracket, round, slot FROM tournament_matches WHERE stage_id = $1
        ORDER BY bracket, round, slot`,
      [stages[0]?.id],
    )) as { bracket: string; round: number; slot: number }[];
    // 2n − 3 matches before the grand final, the grand final and its reset; the
    // winners' and the losers' round 1 slot 0 are two positions.
    expect(stored).toHaveLength(2 * 4 - 3 + 2);
    expect(
      stored.filter((row) => row.round === 1 && row.slot === 0).map((row) => row.bracket),
    ).toEqual(['grand_final', 'losers', 'winners']);
    // The CHECK refuses a bracket outside the catalogue.
    expect(
      await sqlstate(() =>
        dataSource.query(
          `UPDATE tournament_matches SET bracket = 'consolation'
            WHERE stage_id = $1 AND bracket = 'winners' AND round = 1 AND slot = 0`,
          [stages[0]?.id],
        ),
      ),
    ).toBe('23514');

    const captainOf = async (entryId: string | null) =>
      (await store.entryById(store.pool, entryId ?? ''))?.captainUserId ?? '';
    const rank = async (entryId: string | null) => players.indexOf(await captainOf(entryId));
    for (let guard = 0; guard < 12; guard += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one match after another
      const next = (await matchStore.matchesOfDivision(matchStore.pool, divisionId)).find(
        (row) => row.status === 'unassigned' && row.entryA !== null && row.entryB !== null,
      );
      if (next === undefined) break;
      // The earlier-registered player wins, except the first grand final: the losers' champion.
      const firstFinal = next.bracket === 'grand_final' && next.round === 1;
      // oxlint-disable-next-line no-await-in-loop -- in order
      const [rankA, rankB] = await Promise.all([rank(next.entryA), rank(next.entryB)]);
      const side = firstFinal ? 'b' : rankA < rankB ? 'a' : 'b';
      // oxlint-disable-next-line no-await-in-loop -- in order
      const [reporter, confirmer] = await Promise.all([
        captainOf(next.entryA),
        captainOf(next.entryB),
      ]);
      // oxlint-disable-next-line no-await-in-loop -- in order
      await scoring.report(playerActor(reporter), created.id, next.id, straightSets(side), NOW);
      // oxlint-disable-next-line no-await-in-loop -- in order
      await scoring.confirm(playerActor(confirmer), created.id, next.id, NOW);
    }

    const after = await matchStore.matchesOfDivision(matchStore.pool, divisionId);
    const first = after.find((row) => row.bracket === 'grand_final' && row.round === 1);
    const reset = after.find((row) => row.bracket === 'grand_final' && row.round === 2);
    expect(first).toMatchObject({ status: 'final', winnerSide: 'b' });
    expect(reset).toMatchObject({
      status: 'final',
      entryA: first?.entryB,
      entryB: first?.entryA,
      games: [
        { a: 3, b: 6 },
        { a: 4, b: 6 },
      ],
    });
    expect(after.every((row) => row.status === 'final')).toBe(true);
    expect((await store.stagesOf(store.pool, divisionId))[0]?.status).toBe('complete');
    // The public draw names each match's bracket.
    const draw = await reads.publicDraw(created.id, divisionId, {});
    expect(draw[0]?.matches.every((match) => match.bracket !== undefined)).toBe(true);
  });

  it('stores a USTA-seeded draw with its lot seed, from which the sheet draws again (TASK-245a, q1374)', async () => {
    const created = await organizer.create(actor, {
      sport: 'pickleball',
      title: `USTA ${randomUUID().slice(0, 8)}`,
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-01-16T14:00:00.000Z'),
      endsAt: new Date('2027-01-16T22:00:00.000Z'),
    });
    const withDivision = await organizer.addDivision(actor, created.id, {
      name: 'Open singles',
      entryKind: 'singles',
      format: 'single_elimination',
      formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false, seeding: 'usta' },
      capacity: 8,
      entryFeeMinor: 0,
    });
    const divisionId = withDivision.divisions[0]?.id ?? '';
    await organizer.publish(actor, created.id, NOW);
    await organizer.openRegistration(actor, created.id);
    const players = Array.from({ length: 7 }, () => randomUUID());
    const entries: string[] = [];
    for (const player of players) {
      // oxlint-disable-next-line no-await-in-loop -- registration order
      const entry = await registration.register(entrant(player), created.id, divisionId, {}, NOW);
      entries.push(entry.id);
    }
    // Seven entrants allow two seeds: the last two to register.
    await organizer.setSeed(actor, created.id, entries[6] ?? '', 1);
    await organizer.setSeed(actor, created.id, entries[5] ?? '', 2);
    await organizer.closeRegistration(actor, created.id);
    await organizer.lockDraw(actor, created.id, NOW);

    const [stage] = (await dataSource.query(
      `SELECT id, kind, settings FROM tournament_stages WHERE division_id = $1`,
      [divisionId],
    )) as {
      id: string;
      kind: string;
      settings: { seeding: string; seeds: number; lotSeed: string; lines: (number | null)[] };
    }[];
    expect(stage?.kind).toBe('single_elimination');
    expect(stage?.settings).toMatchObject({ seeding: 'usta', seeds: 2 });
    expect(stage?.settings.lotSeed).toMatch(/^[0-9a-f-]{36}$/u);
    const sheet = ustaDrawSheet(7, { seeds: 2, lotSeed: stage?.settings.lotSeed ?? '' });
    expect(stage?.settings.lines).toEqual(sheet.lines);
    const rows = (await dataSource.query(
      `SELECT round, slot, source_a, source_b FROM tournament_matches WHERE stage_id = $1
        ORDER BY round, slot`,
      [stage?.id],
    )) as { round: number; slot: number; source_a: unknown; source_b: unknown }[];
    expect(rows.map((row) => [row.round, row.slot, row.source_a, row.source_b])).toEqual(
      sheet.matches
        .toSorted((x, y) => x.round - y.round || x.slot - y.slot)
        .map((match) => [match.round, match.slot, match.a, match.b]),
    );
    // Seed 1 (the seventh to register) is on the top line with the bye; seed 2 on the last.
    const seeded = await store.entriesOfDivision(store.pool, divisionId);
    expect(seeded.find((entry) => entry.id === entries[6])?.seed).toBe(1);
    expect(seeded.find((entry) => entry.id === entries[5])?.seed).toBe(2);
    expect(sheet.lines[0]).toBe(1);
    expect(sheet.lines.at(-1)).toBe(2);
  });

  /** TASK-246: a volleyball ruleset small enough to fill — 2–3 players, one coach. */
  async function volleyballRuleset(): Promise<string> {
    const [row] = (await dataSource.query(
      `INSERT INTO tournament_rulesets (sport, key, version, name, settings, status, published_at)
       VALUES ('volleyball', $1, 1, 'Volleyball (test)', $2::jsonb, 'published', now())
       RETURNING id`,
      [
        `volleyball_${randomUUID().slice(0, 8)}`,
        JSON.stringify({
          ...VOLLEYBALL_USAV_2026_PRESET,
          rosterMin: 2,
          rosterMax: 3,
          coachesMax: 1,
          minRestMinutes: 0,
          matchMinutes: 60,
        }),
      ],
    )) as { id: string }[];
    return row?.id ?? '';
  }

  /** TASK-246: a published volleyball tournament, one team division, teams registered. */
  async function teamTournament(captains: readonly string[], lock: boolean) {
    const created = await organizer.create(actor, {
      sport: 'volleyball',
      title: `Sixes ${randomUUID().slice(0, 8)}`,
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-01-16T14:00:00.000Z'),
      endsAt: new Date('2027-01-16T23:00:00.000Z'),
      rulesetId: await volleyballRuleset(),
    });
    const view = await organizer.addDivision(actor, created.id, {
      name: 'Open',
      entryKind: 'team',
      format: 'round_robin',
      formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
      capacity: 8,
      entryFeeMinor: 0,
    });
    const divisionId = view.divisions[0]?.id ?? '';
    await organizer.publish(actor, created.id, NOW);
    await organizer.openRegistration(actor, created.id);
    const entries = new Map<string, string>();
    for (const captain of captains) {
      // oxlint-disable-next-line no-await-in-loop -- registration order is the seed order
      const entry = await registration.register(
        entrant(captain),
        created.id,
        divisionId,
        { teamName: `Team ${captain.slice(0, 4)}` },
        NOW,
      );
      entries.set(captain, entry.id);
    }
    if (lock) {
      await organizer.closeRegistration(actor, created.id);
      await organizer.lockDraw(actor, created.id, NOW);
    }
    return { id: created.id, divisionId, entries };
  }

  it('keeps a team roster in member rows: coaches, bounds, one team per player (TASK-246, q1383)', async () => {
    const [capA, capB, player, other, coach] = Array.from({ length: 5 }, () => randomUUID()) as [
      string,
      string,
      string,
      string,
      string,
    ];
    const t = await teamTournament([capA, capB], false);
    const teamA = t.entries.get(capA) ?? '';
    const teamB = t.entries.get(capB) ?? '';
    await roster.add(playerActor(capA), t.id, teamA, { userId: player, role: 'player' }, NOW);
    await roster.add(playerActor(capA), t.id, teamA, { userId: coach, role: 'coach' }, NOW);
    await roster.add(playerActor(capB), t.id, teamB, { userId: coach, role: 'coach' }, NOW);
    const rows = (await dataSource.query(
      `SELECT user_id, role, status FROM tournament_entry_members WHERE entry_id = $1
        ORDER BY created_at, id`,
      [teamA],
    )) as { user_id: string; role: string; status: string }[];
    expect(rows.map((row) => [row.user_id, row.role, row.status])).toEqual([
      [capA, 'captain', 'accepted'],
      [player, 'player', 'invited'],
      [coach, 'coach', 'invited'],
    ]);
    // The widened CHECK still refuses a role no catalogue names.
    expect(
      await sqlstate(() =>
        dataSource.query(
          `UPDATE tournament_entry_members SET role = 'mascot' WHERE entry_id = $1`,
          [teamA],
        ),
      ),
    ).toBe('23514');

    await expect(
      roster.add(playerActor(capB), t.id, teamB, { userId: player, role: 'player' }, NOW),
    ).rejects.toMatchObject({ reason: 'already_entered' });
    await roster.answer(entrant(player), t.id, teamA, true, NOW);
    await roster.answer(entrant(coach), t.id, teamA, true, NOW);
    await roster.answer(entrant(coach), t.id, teamB, true, NOW);
    await roster.add(playerActor(capA), t.id, teamA, { userId: other, role: 'player' }, NOW);
    await expect(
      roster.add(playerActor(capA), t.id, teamA, { userId: randomUUID(), role: 'player' }, NOW),
    ).rejects.toMatchObject({ reason: 'roster_full' });

    const view = await roster.remove(playerActor(other), t.id, teamA, other);
    expect(view.members.map((member) => member.userId)).toEqual([capA, player, coach]);
    // Roster invitations never moved the team: it holds its place, confirmed.
    const [entry] = (await dataSource.query(
      `SELECT display_name, admission FROM tournament_entries WHERE id = $1`,
      [teamA],
    )) as { display_name: string; admission: string }[];
    expect(entry).toEqual({ display_name: `Team ${capA.slice(0, 4)}`, admission: 'confirmed' });
  });

  it('never schedules a work team to play while it works (TASK-246 acceptance, q1385)', async () => {
    const captains = Array.from({ length: 4 }, () => randomUUID());
    const [capA, capB, capC, capD] = captains as [string, string, string, string];
    const t = await teamTournament(captains, true);
    const all = await matchStore.matchesOfTournament(matchStore.pool, t.id);
    const between = (x: string, y: string) => {
      const ids = new Set([t.entries.get(x), t.entries.get(y)]);
      const match = all.find((row) => ids.has(row.entryA ?? '') && ids.has(row.entryB ?? ''));
      if (match === undefined) throw new Error('the round robin has every pairing');
      return match;
    };
    const ab = between(capA, capB);
    const cd = between(capC, capD);
    const work = t.entries.get(capC) ?? '';

    const [assigned] = await scoring.schedule(actor, t.id, [
      { matchId: ab.id, courtLabel: 'Court 1', scheduledAt: minutesPast15(0), workEntryId: work },
    ]);
    expect(assigned?.workEntry?.id).toBe(work);
    const [stored] = (await dataSource.query(
      `SELECT work_entry_id FROM tournament_matches WHERE id = $1`,
      [ab.id],
    )) as { work_entry_id: string | null }[];
    expect(stored?.work_entry_id).toBe(work);

    await expect(
      scoring.schedule(actor, t.id, [
        { matchId: cd.id, courtLabel: 'Court 2', scheduledAt: minutesPast15(30) },
      ]),
    ).rejects.toMatchObject({
      reason: 'schedule_conflict',
      details: {
        problems: [{ kind: 'work_conflict', matchId: cd.id, otherMatchId: ab.id, entryId: work }],
      },
    });
    const [refusedRow] = (await dataSource.query(
      `SELECT status, scheduled_at FROM tournament_matches WHERE id = $1`,
      [cd.id],
    )) as { status: string; scheduled_at: Date | null }[];
    expect(refusedRow).toEqual({ status: 'unassigned', scheduled_at: null });
    const [placed] = await scoring.schedule(actor, t.id, [
      { matchId: cd.id, courtLabel: 'Court 2', scheduledAt: minutesPast15(60) },
    ]);
    expect(placed?.status).toBe('scheduled');

    // A shared floor, stored in its column and read by the next schedule call.
    await scoring.setCourtGroups(actor, t.id, [['Court 1', 'Court 3']]);
    const [floor] = (await dataSource.query(`SELECT court_groups FROM tournaments WHERE id = $1`, [
      t.id,
    ])) as { court_groups: unknown }[];
    expect(floor?.court_groups).toEqual([['Court 1', 'Court 3']]);
    await expect(
      scoring.schedule(actor, t.id, [
        { matchId: between(capB, capD).id, courtLabel: 'Court 3', scheduledAt: minutesPast15(150) },
        { matchId: between(capA, capC).id, courtLabel: 'Court 1', scheduledAt: minutesPast15(170) },
      ]),
    ).rejects.toMatchObject({ reason: 'schedule_conflict' });
  });

  /** TASK-247: a published golf or bowling ruleset row, as an administrator would write it. */
  async function aggregateRuleset(sport: 'golf' | 'bowling'): Promise<string> {
    const settings =
      sport === 'golf'
        ? GOLF_WHS_2024_PRESET
        : { ...BOWLING_USBC_2026_PRESET, stepladderFinalists: 2 };
    const [row] = (await dataSource.query(
      `INSERT INTO tournament_rulesets (sport, key, version, name, settings, status, published_at)
       VALUES ($1, $2, 1, 'Aggregate (test)', $3::jsonb, 'published', now())
       RETURNING id`,
      [sport, `${sport}_${randomUUID().slice(0, 8)}`, JSON.stringify(settings)],
    )) as { id: string }[];
    return row?.id ?? '';
  }

  /** TASK-247: a locked aggregate tournament, one singles division, `players` entered. */
  async function aggregateTournament(sport: 'golf' | 'bowling', players: readonly string[]) {
    const created = await organizer.create(actor, {
      sport,
      title: `${sport} ${randomUUID().slice(0, 8)}`,
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-03-06T13:00:00.000Z'),
      endsAt: new Date('2027-03-06T23:00:00.000Z'),
      rulesetId: await aggregateRuleset(sport),
    });
    const view = await organizer.addDivision(actor, created.id, {
      name: 'Open',
      entryKind: 'singles',
      format: 'aggregate',
      formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
      capacity: 8,
      entryFeeMinor: 0,
    });
    const divisionId = view.divisions[0]?.id ?? '';
    await organizer.publish(actor, created.id, NOW);
    await organizer.openRegistration(actor, created.id);
    const entries: string[] = [];
    for (const player of players) {
      // oxlint-disable-next-line no-await-in-loop -- registration order is the seed order
      const entry = await registration.register(entrant(player), created.id, divisionId, {}, NOW);
      entries.push(entry.id);
    }
    await organizer.closeRegistration(actor, created.id);
    await organizer.lockDraw(actor, created.id, NOW);
    return { id: created.id, divisionId, entries };
  }

  it('TASK-247: stores golf cards against the widened CHECKs and ranks the net fixture', async () => {
    const [ana, ben] = [randomUUID(), randomUUID()];
    const t = await aggregateTournament('golf', [ana, ben]);
    const [e1, e2] = t.entries as [string, string];
    // The lock drew no stage for an aggregate division.
    const [stages] = (await dataSource.query(
      `SELECT count(*)::int AS n FROM tournament_stages WHERE division_id = $1`,
      [t.divisionId],
    )) as { n: number }[];
    expect(stages?.n).toBe(0);
    const course = {
      name: 'Fixture Links',
      tee: 'Blue',
      courseRating: 71.4,
      slopeRating: 128,
      holes: Array.from({ length: 18 }, (_, index) => ({ par: 4, strokeIndex: index + 1 })),
    };
    await scorecards.setCourse(actor, t.id, t.divisionId, course);
    // The start list creates both cards (version 0), off two tees.
    const list = await scorecards.setStartList(actor, t.id, t.divisionId, 1, {
      start: 'tee_times',
      firstTeeAt: '2027-03-06T13:00:00.000Z',
      tees: [1, 10],
    });
    expect(list.cards.every((card) => card.id !== null && card.version === 0)).toBe(true);
    const aHoles = [5, 5, 5, 5, 5, 5, 5, 4, 4, 5, 5, 4, 5, 5, 5, 5, 4, 4];
    const bHoles = [6, 5, 5, 5, 5, 5, 5, 5, 6, 5, 5, 5, 6, 5, 5, 5, 5, 5];
    // Version 0 takes the row the start list made; a second write from 0 is stale.
    const first = await scorecards.record(
      playerActor(ana),
      t.id,
      t.divisionId,
      e1,
      1,
      integrationGolfCard(aHoles, 12.4, 0),
    );
    expect(first).toMatchObject({ version: 1, startHole: 1 });
    await expect(
      scorecards.record(
        playerActor(ana),
        t.id,
        t.divisionId,
        e1,
        1,
        integrationGolfCard(aHoles, 12.4, 0),
      ),
    ).rejects.toMatchObject({ reason: 'scorecard_stale' });
    await scorecards.record(actor, t.id, t.divisionId, e2, 1, integrationGolfCard(bHoles, 20, 0));
    const board = await scorecards.leaderboard(t.id, t.divisionId, {});
    const net = board.golf?.competitions.find((c) => c.competition === 'stroke_net');
    // Net 72 each (85 − 13, 93 − 21); A ahead on the last six holes (23.667 against 24).
    expect(net?.rows.map((row) => [row.entryId, row.position, row.total, row.countback])).toEqual([
      [e1, 1, 72, 6],
      [e2, 2, 72, 6],
    ]);
    expect((await store.tournamentById(store.pool, t.id))?.status).toBe('live');
    // The scores CHECK refuses a 301 whatever the service says.
    expect(
      await sqlstate(async () =>
        dataSource.query(`UPDATE tournament_scorecards SET scores = '{301}' WHERE entry_id = $1`, [
          e1,
        ]),
      ),
    ).toBe('23514');
    // Every act is an audit row the widened CHECK takes.
    const actions = (await dataSource.query(
      `SELECT action FROM tournament_audit WHERE tournament_id = $1`,
      [t.id],
    )) as { action: string }[];
    expect(actions.map((row) => row.action)).toEqual(
      expect.arrayContaining(['course_set', 'start_list_set', 'scorecard_recorded']),
    );
    // Erasure detaches the recorder and leaves the card standing.
    await contributor.erase(ana, NOW);
    const [card] = (await dataSource.query(
      `SELECT recorded_by, version FROM tournament_scorecards WHERE entry_id = $1`,
      [e1],
    )) as { recorded_by: string | null; version: number }[];
    expect(card).toEqual({ recorded_by: null, version: 1 });
  });

  it('TASK-247: seeds a bowling stepladder and appends its game in jsonb', async () => {
    const [ana, ben, cy] = [randomUUID(), randomUUID(), randomUUID()];
    const t = await aggregateTournament('bowling', [ana, ben, cy]);
    const [e1, e2, e3] = t.entries as [string, string, string];
    // 90 % of 220: avg 180 → 36, 167 → 47, 200 → 18 a game.
    await scorecards.record(
      actor,
      t.id,
      t.divisionId,
      e1,
      1,
      integrationBowlingCard([200, 190, 210], 180),
    );
    await scorecards.record(
      actor,
      t.id,
      t.divisionId,
      e2,
      1,
      integrationBowlingCard([180, 170, 190], 167),
    );
    await scorecards.record(
      actor,
      t.id,
      t.divisionId,
      e3,
      1,
      integrationBowlingCard([230, 220, 240], 200),
    );
    const seeded = await scorecards.seedStepladder(actor, t.id, t.divisionId);
    // 690 + 54 = 744, 600 + 108 = 708, 540 + 141 = 681.
    expect(seeded.bowling?.rows.map((row) => [row.entryId, row.total])).toEqual([
      [e3, 744],
      [e1, 708],
      [e2, 681],
    ]);
    await expect(scorecards.seedStepladder(actor, t.id, t.divisionId)).rejects.toMatchObject({
      reason: 'stepladder_exists',
    });
    const done = await scorecards.recordStepladderGame(actor, t.id, t.divisionId, {
      a: 210,
      b: 220,
      winner: null,
      version: 0,
    });
    // 210 + 36 = 246 against 220 + 18 = 238: seed 2 is champion.
    expect(done.bowling?.stepladder).toMatchObject({ champion: 2, next: null, version: 1 });
    await expect(
      scorecards.recordStepladderGame(actor, t.id, t.divisionId, {
        a: 1,
        b: 2,
        winner: null,
        version: 1,
      }),
    ).rejects.toMatchObject({ reason: 'transition' });
  });

  /** TASK-248: a pickleball ruleset that offers Swiss, published as an administrator would. */
  async function swissRuleset(): Promise<string> {
    const [row] = (await dataSource.query(
      `INSERT INTO tournament_rulesets (sport, key, version, name, settings, status, published_at)
       VALUES ('pickleball', $1, 1, 'Pickleball Swiss', $2::jsonb, 'published', now())
       RETURNING id`,
      [
        `pickleball_swiss_${randomUUID().slice(0, 8)}`,
        JSON.stringify({
          ...PICKLEBALL_USAP_2026_PRESET,
          formats: [...PICKLEBALL_USAP_2026_PRESET.formats, 'swiss'],
        }),
      ],
    )) as { id: string }[];
    return row?.id ?? '';
  }

  /** TASK-248: side A's player reports a 2–0 for `side`, side B's confirms it. */
  async function playOut(tournamentId: string, matchId: string, side: 'a' | 'b'): Promise<void> {
    const match = await matchStore.matchById(matchStore.pool, tournamentId, matchId);
    const captainOf = async (entryId: string | null | undefined) =>
      (await store.entryById(store.pool, entryId ?? ''))?.captainUserId ?? '';
    await scoring.report(
      playerActor(await captainOf(match?.entryA)),
      tournamentId,
      matchId,
      twoNil(side),
      NOW,
    );
    await scoring.confirm(playerActor(await captainOf(match?.entryB)), tournamentId, matchId, NOW);
  }

  it('TASK-248: pairs a Swiss division over three rounds with no rematch (acceptance)', async () => {
    const rulesetId = await swissRuleset();
    const created = await organizer.create(actor, {
      sport: 'pickleball',
      title: `Swiss ${randomUUID().slice(0, 8)}`,
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-01-16T14:00:00.000Z'),
      endsAt: new Date('2027-01-16T22:00:00.000Z'),
      rulesetId,
    });
    const withDivision = await organizer.addDivision(actor, created.id, {
      name: 'Swiss singles',
      entryKind: 'singles',
      format: 'swiss',
      formatSettings: {
        pools: null,
        qualifiersPerPool: null,
        thirdPlace: false,
        swiss: { rounds: 3, byeScore: 1, tiebreaks: ['median_buchholz', 'buchholz'] },
      },
      capacity: 8,
      entryFeeMinor: 0,
    });
    const divisionId = withDivision.divisions[0]?.id ?? '';
    expect(withDivision.divisions[0]?.formatSettings.swiss?.rounds).toBe(3);
    await organizer.publish(actor, created.id, NOW);
    await organizer.openRegistration(actor, created.id);
    for (let count = 0; count < 5; count += 1) {
      // oxlint-disable-next-line no-await-in-loop -- registration order is the seed order
      await registration.register(entrant(randomUUID()), created.id, divisionId, {}, NOW);
    }
    await organizer.closeRegistration(actor, created.id);
    await organizer.lockDraw(actor, created.id, NOW);
    const [stage] = await store.stagesOf(store.pool, divisionId);
    expect(stage).toMatchObject({ kind: 'swiss', status: 'generated' });

    const pairs = new Set<string>();
    for (let round = 1; round <= 3; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- rounds in order
      await swiss.pairRound(actor, created.id, divisionId);
      // oxlint-disable-next-line no-await-in-loop -- rounds in order
      const rows = (await matchStore.matchesOfDivision(matchStore.pool, divisionId)).filter(
        (row) => row.round === round,
      );
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        const key = pairKey(row.entryA ?? '', row.entryB ?? '');
        expect(pairs.has(key)).toBe(false);
        pairs.add(key);
        // oxlint-disable-next-line no-await-in-loop -- one match at a time
        await playOut(created.id, row.id, 'a');
      }
    }
    const [settings] = (await dataSource.query(
      `SELECT settings, status FROM tournament_stages WHERE id = $1`,
      [stage?.id],
    )) as { settings: { roundsPaired: number; byes: { entryId: string }[] }; status: string }[];
    expect(settings?.settings.roundsPaired).toBe(3);
    expect(new Set(settings?.settings.byes.map((bye) => bye.entryId)).size).toBe(3);
    expect(settings?.status).toBe('complete');
    const audited = (await dataSource.query(
      `SELECT count(*)::int AS n FROM tournament_audit
        WHERE tournament_id = $1 AND action = 'swiss_round_paired'`,
      [created.id],
    )) as { n: number }[];
    expect(audited[0]?.n).toBe(3);
    const view = await swiss.view(created.id, divisionId, {});
    expect(view).toMatchObject({ complete: true, nextRoundReady: false, roundsPaired: 3 });
    expect(view.rows.map((row) => row.rank)).toEqual([1, 2, 3, 4, 5]);
    await expect(swiss.pairRound(actor, created.id, divisionId)).rejects.toMatchObject({
      reason: 'swiss_round_not_ready',
    });
  });

  it('TASK-248a: stores rounds of four-person games with no avoidable repeat partnership (acceptance)', async () => {
    const [rulesetRow] = (await dataSource.query(
      `INSERT INTO tournament_rulesets (sport, key, version, name, settings, status, published_at)
       VALUES ('pickleball', $1, 1, 'Pickleball rotating', $2::jsonb, 'published', now())
       RETURNING id`,
      [
        `pickleball_rotating_${randomUUID().slice(0, 8)}`,
        JSON.stringify({
          ...PICKLEBALL_USAP_2026_PRESET,
          formats: [...PICKLEBALL_USAP_2026_PRESET.formats, 'rotating_partners'],
        }),
      ],
    )) as { id: string }[];
    const created = await organizer.create(actor, {
      sport: 'pickleball',
      title: `Mixer ${randomUUID().slice(0, 8)}`,
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-01-16T14:00:00.000Z'),
      endsAt: new Date('2027-01-16T22:00:00.000Z'),
      rulesetId: rulesetRow?.id ?? '',
    });
    const base = { pools: null, qualifiersPerPool: null, thirdPlace: false };
    // Doubles is refused: rotating partners registers individuals.
    await expect(
      organizer.addDivision(actor, created.id, {
        name: 'Mixer pairs',
        entryKind: 'doubles',
        format: 'rotating_partners',
        formatSettings: { ...base, rotating: { rounds: 3, courts: null } },
        capacity: 12,
        entryFeeMinor: 0,
      }),
    ).rejects.toMatchObject({ reason: 'ruleset_mismatch' });
    const withDivision = await organizer.addDivision(actor, created.id, {
      name: 'Mixer',
      entryKind: 'singles',
      format: 'rotating_partners',
      formatSettings: { ...base, rotating: { rounds: 3, courts: null } },
      capacity: 12,
      entryFeeMinor: 0,
    });
    const divisionId = withDivision.divisions[0]?.id ?? '';
    // The stored settings are read back (q1422): the lock draws from them.
    expect((await store.divisionById(store.pool, created.id, divisionId))?.formatSettings).toEqual({
      ...base,
      rotating: { rounds: 3, courts: null },
    });
    await organizer.publish(actor, created.id, NOW);
    await organizer.openRegistration(actor, created.id);
    for (let count = 0; count < 9; count += 1) {
      // oxlint-disable-next-line no-await-in-loop -- registration order is the seed order
      await registration.register(entrant(randomUUID()), created.id, divisionId, {}, NOW);
    }
    await organizer.closeRegistration(actor, created.id);
    await organizer.lockDraw(actor, created.id, NOW);
    const [stage] = await store.stagesOf(store.pool, divisionId);
    expect(stage).toMatchObject({ kind: 'rotating_partners', status: 'generated' });
    const captainOf = async (entryId: string | null | undefined) =>
      (await store.entryById(store.pool, entryId ?? ''))?.captainUserId ?? '';

    const partnerships = new Set<string>();
    for (let round = 1; round <= 3; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- rounds in order
      await rotating.generateRound(actor, created.id, divisionId);
      // oxlint-disable-next-line no-await-in-loop -- rounds in order
      const rows = (await matchStore.matchesOfDivision(matchStore.pool, divisionId)).filter(
        (row) => row.round === round,
      );
      // Nine players: two games of four, one sitting out.
      expect(rows).toHaveLength(2);
      // oxlint-disable-next-line no-await-in-loop -- rounds in order
      const partners = await matchStore.partnersOf(
        matchStore.pool,
        rows.map((row) => row.id),
      );
      expect(partners).toHaveLength(4);
      const seated = new Set<string>();
      for (const row of rows) {
        const a = partners.find((p) => p.matchId === row.id && p.side === 'a')?.entryId ?? '';
        const b = partners.find((p) => p.matchId === row.id && p.side === 'b')?.entryId ?? '';
        for (const id of [row.entryA ?? '', a, row.entryB ?? '', b]) seated.add(id);
        for (const key of [pairKey(row.entryA ?? '', a), pairKey(row.entryB ?? '', b)]) {
          // Eight seated of nine, three rounds: a fresh partnership always exists.
          expect(partnerships.has(key)).toBe(false);
          partnerships.add(key);
        }
        // Side A's second player reports; side B's first player confirms.
        // oxlint-disable-next-line no-await-in-loop -- one game at a time
        await scoring.report(playerActor(await captainOf(a)), created.id, row.id, twoNil('a'), NOW);
        // oxlint-disable-next-line no-await-in-loop -- one game at a time
        await scoring.confirm(playerActor(await captainOf(row.entryB)), created.id, row.id, NOW);
      }
      expect(seated.size).toBe(8);
    }
    const [stored] = (await dataSource.query(
      `SELECT settings, status FROM tournament_stages WHERE id = $1`,
      [stage?.id],
    )) as {
      settings: { roundsPaired: number; sitOuts: { entryIds: string[] }[] };
      status: string;
    }[];
    expect(stored?.settings.roundsPaired).toBe(3);
    // Sit-outs never differ by more than one: three different players sat out.
    expect(new Set(stored?.settings.sitOuts.flatMap((row) => row.entryIds)).size).toBe(3);
    expect(stored?.status).toBe('complete');
    const audited = (await dataSource.query(
      `SELECT count(*)::int AS n FROM tournament_audit
        WHERE tournament_id = $1 AND action = 'rotating_round_paired'`,
      [created.id],
    )) as { n: number }[];
    expect(audited[0]?.n).toBe(3);
    const view = await rotating.view(created.id, divisionId, {});
    expect(view).toMatchObject({ complete: true, nextRoundReady: false, roundsPaired: 3 });
    expect(view.schedule.map((round) => round.games.length)).toEqual([2, 2, 2]);
    expect(view.rows.map((row) => row.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(view.rows.reduce((total, row) => total + row.played, 0)).toBe(24);
    expect(view.rows.reduce((total, row) => total + row.sitOuts, 0)).toBe(3);
    // A partner sees the game as theirs, with both partners named.
    const [game] = view.schedule[0]?.games ?? [];
    const mine = await scoring.myMatches(
      playerActor(await captainOf(game?.teamA[1].entryId)),
      created.id,
      NOW,
    );
    const shown = mine.find((match) => match.id === game?.matchId);
    expect(shown?.partners?.a.id).toBe(game?.teamA[1].entryId);
    expect(shown?.partners?.b.id).toBe(game?.teamB[1].entryId);
    await expect(rotating.generateRound(actor, created.id, divisionId)).rejects.toMatchObject({
      reason: 'rotating_round_not_ready',
    });
  });

  it('TASK-248: replays an offline score once, keeps a stale one, and stores nothing refused', async () => {
    const [ana, ben, cy] = [randomUUID(), randomUUID(), randomUUID()];
    const t = await drawnSingles('round_robin', [[ana, ben, cy]]);
    const [first, second, third] = await matchStore.matchesOfTournament(matchStore.pool, t.id);
    const captainOf = async (entryId: string | null | undefined) =>
      (await store.entryById(store.pool, entryId ?? ''))?.captainUserId ?? '';

    // Applied once, by its client id.
    const queued = queuedItem(first, twoNil('a'));
    const sender = playerActor(await captainOf(first?.entryA));
    const applied = await offline.replay(sender, t.id, { items: [queued] }, NOW);
    expect(applied.results[0]).toMatchObject({ status: 'applied', conflict: null });
    const again = await offline.replay(sender, t.id, { items: [queued] }, NOW);
    expect(again.results[0]).toMatchObject({ status: 'applied' });
    expect(await matchStore.resultsOf(matchStore.pool, [first?.id ?? ''])).toHaveLength(1);

    // A different result reported since: kept as a conflict, the match untouched.
    await scoring.report(
      playerActor(await captainOf(second?.entryB)),
      t.id,
      second?.id ?? '',
      twoNil('b'),
      NOW,
    );
    const stale = await offline.replay(
      playerActor(await captainOf(second?.entryA)),
      t.id,
      { items: [queuedItem(second, twoNil('a'))] },
      NOW,
    );
    expect(stale.results[0]).toMatchObject({ status: 'conflict', conflict: 'stale_version' });
    expect(await matchStore.resultsOf(matchStore.pool, [second?.id ?? ''])).toHaveLength(1);
    const conflicts = await offline.list(actor, t.id, 'conflict');
    expect(conflicts.map((row) => [row.matchId, row.conflict])).toEqual([
      [second?.id, 'stale_version'],
    ]);

    // Refused: the transaction rolls back, so the client id is free for a fixed copy.
    const illegal = queuedItem(third, {
      outcome: 'played',
      games: [{ a: 11, b: 10 }],
      winner: null,
    });
    const refused = await offline.replay(
      playerActor(await captainOf(third?.entryA)),
      t.id,
      { items: [illegal] },
      NOW,
    );
    expect(refused.results[0]).toMatchObject({ status: 'refused', error: 'invalid_score' });
    const kept = (await dataSource.query(
      `SELECT count(*)::int AS n FROM tournament_offline_scores WHERE client_id = $1`,
      [illegal.clientId],
    )) as { n: number }[];
    expect(kept[0]?.n).toBe(0);

    // The CHECKs: an applied row names no conflict, a conflict row names one.
    expect(
      await sqlstate(() =>
        dataSource.query(
          `UPDATE tournament_offline_scores SET conflict = 'already_final' WHERE client_id = $1`,
          [queued.clientId],
        ),
      ),
    ).toBe('23514');
    const dismissed = await offline.resolve(
      actor,
      t.id,
      conflicts[0]?.id ?? '',
      { action: 'dismiss', reason: null },
      NOW,
    );
    expect(dismissed).toMatchObject({ status: 'dismissed' });
    expect(dismissed.resolvedAt).not.toBeNull();
  });

  it('TASK-248: scores a finished circuit stop and keeps an erased organizer’s circuit', async () => {
    const circuit = await circuits.create(actor, {
      name: `Ladder ${randomUUID().slice(0, 8)}`,
      description: null,
      points: TOURNAMENT_CIRCUIT_POINTS_DEFAULT,
      venueLeagueId: null,
    });
    const [ana, ben] = [randomUUID(), randomUUID()];
    const t = await drawnSingles('single_elimination', [[ana, ben]]);
    const [final] = await matchStore.matchesOfTournament(matchStore.pool, t.id);
    await playOut(t.id, final?.id ?? '', 'a');
    const view = await circuits.addStop(actor, circuit.id, {
      tournamentId: t.id,
      divisionId: t.divisionIds[0] ?? '',
    });
    expect(view.stops.map((stop) => stop.scored)).toEqual([true]);
    expect(view.table.map((row) => [row.rank, row.points])).toEqual([
      [1, 100],
      [2, 70],
    ]);
    const outsider = randomUUID();
    await contributor.erase(outsider, NOW);
    const [kept] = (await dataSource.query(
      `SELECT organizer_user_id FROM tournament_circuits WHERE id = $1`,
      [circuit.id],
    )) as { organizer_user_id: string | null }[];
    expect(kept?.organizer_user_id).toBe(organizerId);
  });

  /*
   * ------------------------------------------------------------- TASK-248b
   */

  it('TASK-248b: a rotating game’s partners are its players for the schedule and its notices (q1420)', async () => {
    const [rulesetRow] = (await dataSource.query(
      `INSERT INTO tournament_rulesets (sport, key, version, name, settings, status, published_at)
       VALUES ('pickleball', $1, 1, 'Pickleball rotating (248b)', $2::jsonb, 'published', now())
       RETURNING id`,
      [
        `pickleball_rotating_248b_${randomUUID().slice(0, 8)}`,
        JSON.stringify({
          ...PICKLEBALL_USAP_2026_PRESET,
          formats: [...PICKLEBALL_USAP_2026_PRESET.formats, 'rotating_partners'],
        }),
      ],
    )) as { id: string }[];
    const created = await organizer.create(actor, {
      sport: 'pickleball',
      title: `Mixer and pool ${randomUUID().slice(0, 8)}`,
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-01-16T14:00:00.000Z'),
      endsAt: new Date('2027-01-16T22:00:00.000Z'),
      rulesetId: rulesetRow?.id ?? '',
    });
    const base = { pools: null, qualifiersPerPool: null, thirdPlace: false };
    await organizer.addDivision(actor, created.id, {
      name: 'Mixer',
      entryKind: 'singles',
      format: 'rotating_partners',
      formatSettings: { ...base, rotating: { rounds: 1, courts: null } },
      capacity: 8,
      entryFeeMinor: 0,
    });
    const view = await organizer.addDivision(actor, created.id, {
      name: 'Pool',
      entryKind: 'singles',
      format: 'round_robin',
      formatSettings: base,
      capacity: 8,
      entryFeeMinor: 0,
    });
    const mixerId = view.divisions.find((d) => d.name === 'Mixer')?.id ?? '';
    const poolId = view.divisions.find((d) => d.name === 'Pool')?.id ?? '';
    await organizer.publish(actor, created.id, NOW);
    await organizer.openRegistration(actor, created.id);
    const players = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const divisionId of [mixerId, poolId]) {
      for (const player of players) {
        // oxlint-disable-next-line no-await-in-loop -- registration order is the seed order
        await registration.register(entrant(player), created.id, divisionId, {}, NOW);
      }
    }
    await organizer.closeRegistration(actor, created.id);
    await organizer.lockDraw(actor, created.id, NOW);
    const captainOf = async (entryId: string | null | undefined) =>
      (await store.entryById(store.pool, entryId ?? ''))?.captainUserId ?? '';

    const round = await rotating.generateRound(actor, created.id, mixerId);
    const [game] = round.schedule[0]?.games ?? [];
    if (game === undefined) throw new Error('four players make one game');
    const sideA = [await captainOf(game.teamA[0].entryId), await captainOf(game.teamA[1].entryId)];
    const sideB = [await captainOf(game.teamB[0].entryId), await captainOf(game.teamB[1].entryId)];
    const [partnerA, partnerB] = [sideA[1] ?? '', sideB[1] ?? ''];

    // Scheduled: all four players are told, keyed on the match and its schedule version.
    await scoring.schedule(actor, created.id, [
      { matchId: game.matchId, courtLabel: 'Court 1', scheduledAt: minutesPast15(0) },
    ]);
    const scheduled = triggers.find(
      (trigger) =>
        trigger.templateKey === 'events.tournament_match_scheduled' &&
        trigger.idempotencyKey === `tournament-match-scheduled:${game.matchId}:1`,
    );
    expect(
      ((scheduled?.recipients ?? []) as { userId: string }[]).map((row) => row.userId).toSorted(),
    ).toEqual([...sideA, ...sideB].toSorted());

    // The pool match of the two partners alone clashes with the game they play in.
    const pool = await matchStore.matchesOfDivision(matchStore.pool, poolId);
    let partnersOnly: (typeof pool)[number] | undefined;
    for (const row of pool) {
      // oxlint-disable-next-line no-await-in-loop -- six matches
      const users = new Set([await captainOf(row.entryA), await captainOf(row.entryB)]);
      if (users.has(partnerA) && users.has(partnerB)) partnersOnly = row;
    }
    if (partnersOnly === undefined) throw new Error('a round robin of four plays every pair');
    await expect(
      scoring.schedule(actor, created.id, [
        { matchId: partnersOnly.id, courtLabel: 'Court 2', scheduledAt: minutesPast15(10) },
      ]),
    ).rejects.toMatchObject({ reason: 'schedule_conflict' });
    const [stored] = (await dataSource.query(
      `SELECT status, scheduled_at FROM tournament_matches WHERE id = $1`,
      [partnersOnly.id],
    )) as { status: string; scheduled_at: Date | null }[];
    expect(stored).toEqual({ status: 'unassigned', scheduled_at: null });

    // Side B's second player reports; both of side A are asked to confirm.
    await scoring.report(playerActor(partnerB), created.id, game.matchId, twoNil('b'), NOW);
    const toConfirm = triggers.find(
      (trigger) =>
        trigger.templateKey === 'events.tournament_result_to_confirm' &&
        (trigger.variables?.['matchLabel'] as string | undefined)?.includes(' & ') === true &&
        (trigger.recipients as { userId: string }[]).some((row) => sideA.includes(row.userId)),
    );
    expect(
      ((toConfirm?.recipients ?? []) as { userId: string }[]).map((row) => row.userId).toSorted(),
    ).toEqual(sideA.toSorted());
  });

  it('TASK-248b: holds a circuit stop’s matches to the courts and window its league week booked (q1424, q1426)', async () => {
    const business = randomUUID();
    const country = randomUUID();
    const courtType = randomUUID();
    // A user-assigned ISO code (QM–QZ), never a real country's.
    await dataSource.query(
      `INSERT INTO locations (id, kind, name, slug, code)
       VALUES ($1, 'country', 'League Week Land', $2, 'QW')`,
      [country, `league-week-${country.slice(0, 8)}`],
    );
    await dataSource.query(
      `INSERT INTO businesses (id, slug, name, status, location_id)
       VALUES ($1, $2, 'Courts 248b', 'published', $3)`,
      [business, `courts-248b-${business.slice(0, 8)}`, country],
    );
    const [space] = (await dataSource.query(
      `INSERT INTO venue_spaces (business_id, name, cells, position)
       VALUES ($1, 'Hall', 3, 0) RETURNING id`,
      [business],
    )) as { id: string }[];
    const units: string[] = [];
    for (let court = 1; court <= 3; court += 1) {
      // oxlint-disable-next-line no-await-in-loop -- three courts, in order
      const [unit] = (await dataSource.query(
        `INSERT INTO venue_units (business_id, venue_type_id, space_id, label, cells, position)
         VALUES ($1, $2, $3, $4, ARRAY[$5]::smallint[], $5) RETURNING id`,
        [business, courtType, space?.id, `Court ${String(court)}`, court],
      )) as { id: string }[];
      units.push(unit?.id ?? '');
    }
    // The league and its week 2, booked and accepted on courts 2 and 1 (written in that
    // order; the port answers them in the venue's layout order), 15:00–18:00.
    const [league] = (await dataSource.query(
      `INSERT INTO venue_leagues (series_id, business_id, organizer_user_id, venue_type_id, weeks,
                                  charge_lead_hours)
       VALUES ($1, $2, $3, $4, 4, 48) RETURNING id`,
      [randomUUID(), business, organizerId, courtType],
    )) as { id: string }[];
    const leagueId = league?.id ?? '';
    const eventId = randomUUID();
    const [booking] = (await dataSource.query(
      `INSERT INTO venue_bookings (event_id, business_id, slot_start, slot_end, party_size, status,
                                   capacity_blocked, decided_at)
       VALUES ($1, $2, $3, $4, 8, 'accepted', true, now()) RETURNING id`,
      [eventId, business, minutesPast15(0), minutesPast15(180)],
    )) as { id: string }[];
    await dataSource.query(
      `INSERT INTO venue_booking_units (booking_id, unit_id) VALUES ($1, $2), ($1, $3)`,
      [booking?.id, units[1], units[0]],
    );
    await dataSource.query(
      `INSERT INTO venue_league_weeks (league_id, week_no, event_id, starts_at, booking_id, charge_at)
       VALUES ($1, 2, $2, $3, $4, $3)`,
      [leagueId, eventId, minutesPast15(0), booking?.id],
    );
    const counts = async () =>
      (await dataSource.query(
        `SELECT (SELECT count(*)::int FROM venue_bookings WHERE business_id = $1) AS bookings,
                (SELECT count(*)::int FROM venue_booking_units WHERE booking_id = $2) AS units`,
        [business, booking?.id],
      )) as { bookings: number; units: number }[];
    const before = await counts();

    // The restaurant module's port, over its own store.
    const port = new VenueLeagueFactsProvider(new VenueLeagueStore(dataSource));
    expect(await port.weekOf(leagueId, 2)).toEqual({
      leagueId,
      week: 2,
      units: ['Court 1', 'Court 2'],
      startsAt: minutesPast15(0),
      endsAt: minutesPast15(180),
    });
    expect(await port.weekOf(leagueId, 1)).toBeNull();

    const gate = new TournamentGate(
      { can: async () => ({ allowed: true }) } as never,
      {
        isOn: async (key: FlagKey) => ['tournaments', 'tournaments_circuits'].includes(key),
      } as never,
    );
    const circuitStore = new TournamentCircuitStore(dataSource);
    const weekCircuits = new TournamentCircuitService(
      circuitStore,
      store,
      matchStore,
      gate,
      rotating,
      scorecards,
      port,
    );
    const weekScoring = new TournamentMatchService(
      store,
      matchStore,
      gate,
      { get: async (key: string) => configKey(key as ConfigKey)?.default } as never,
      { send: async () => undefined } as never,
      null,
      circuitStore,
      port,
    );
    const circuit = await weekCircuits.create(actor, {
      name: `League ladder ${randomUUID().slice(0, 8)}`,
      description: null,
      points: TOURNAMENT_CIRCUIT_POINTS_DEFAULT,
      venueLeagueId: leagueId,
    });
    const t = await drawnSingles('round_robin', [[randomUUID(), randomUUID(), randomUUID()]]);
    const linked = await weekCircuits.addStop(actor, circuit.id, {
      tournamentId: t.id,
      divisionId: t.divisionIds[0] ?? '',
    });
    const stopId = linked.stops[0]?.id ?? '';
    await expect(weekCircuits.setStopWeek(actor, circuit.id, stopId, 1)).rejects.toMatchObject({
      reason: 'league_week_invalid',
      details: { problem: 'not_booked' },
    });
    const named = await weekCircuits.setStopWeek(actor, circuit.id, stopId, 2);
    expect(named.stops[0]?.leagueWeek).toBe(2);
    const [column] = (await dataSource.query(
      `SELECT league_week FROM tournament_circuit_stops WHERE id = $1`,
      [stopId],
    )) as { league_week: number }[];
    expect(column?.league_week).toBe(2);
    expect(await weekCircuits.stopWeek(actor, circuit.id, stopId)).toMatchObject({
      week: 2,
      booking: { courts: ['Court 1', 'Court 2'] },
    });

    const [first, second] = await matchStore.matchesOfDivision(
      matchStore.pool,
      t.divisionIds[0] ?? '',
    );
    await expect(
      weekScoring.schedule(actor, t.id, [
        { matchId: first?.id ?? '', courtLabel: 'Court 3', scheduledAt: minutesPast15(0) },
      ]),
    ).rejects.toMatchObject({
      reason: 'league_week_conflict',
      details: { problems: [{ kind: 'league_week_court', matchId: first?.id, week: 2 }] },
    });
    await expect(
      weekScoring.schedule(actor, t.id, [
        { matchId: first?.id ?? '', courtLabel: 'Court 1', scheduledAt: minutesPast15(170) },
      ]),
    ).rejects.toMatchObject({ reason: 'league_week_conflict' });
    const [placed] = await weekScoring.schedule(actor, t.id, [
      { matchId: first?.id ?? '', courtLabel: 'Court 1', scheduledAt: minutesPast15(0) },
    ]);
    expect(placed).toMatchObject({ status: 'scheduled', courtLabel: 'Court 1' });

    // The venue cancels the week's booking: its courts are unknown, so nothing is guessed.
    await dataSource.query(
      `UPDATE venue_bookings SET status = 'cancelled', capacity_blocked = false WHERE id = $1`,
      [booking?.id],
    );
    await expect(
      weekScoring.schedule(actor, t.id, [
        { matchId: second?.id ?? '', courtLabel: 'Court 2', scheduledAt: minutesPast15(90) },
      ]),
    ).rejects.toMatchObject({ reason: 'league_week_unavailable' });
    // Nothing the tournament module did booked or changed a venue row.
    expect(await counts()).toEqual(before);
    // The column's CHECK: a week is 1 or more.
    expect(
      await sqlstate(() =>
        dataSource.query(`UPDATE tournament_circuit_stops SET league_week = 0 WHERE id = $1`, [
          stopId,
        ]),
      ),
    ).toBe('23514');
    // Clearing the week releases the stop from it.
    const cleared = await weekCircuits.setStopWeek(actor, circuit.id, stopId, null);
    expect(cleared.stops[0]).not.toHaveProperty('leagueWeek');
  });

  /*
   * ------------------------------------------------------------- TASK-247b
   */

  /** TASK-247b: a published ruleset row from `settings`, as an administrator would write it. */
  async function publishedRuleset(sport: 'golf' | 'bowling', settings: unknown): Promise<string> {
    const [row] = (await dataSource.query(
      `INSERT INTO tournament_rulesets (sport, key, version, name, settings, status, published_at)
       VALUES ($1, $2, 1, 'TASK-247b (test)', $3::jsonb, 'published', now())
       RETURNING id`,
      [sport, `${sport}_247b_${randomUUID().slice(0, 8)}`, JSON.stringify(settings)],
    )) as { id: string }[];
    return row?.id ?? '';
  }

  it('TASK-247b: stores a golf match-play card and reports its 3&2 into the bracket (q1408–q1410)', async () => {
    const rulesetId = await publishedRuleset('golf', {
      ...GOLF_WHS_2024_PRESET,
      competitions: [],
      formats: ['single_elimination'],
      entryKinds: ['singles'],
      matchPlay: {
        competitions: ['singles'],
        singlesAllowancePercent: 100,
        fourBallAllowancePercent: 90,
        halvedMatch: 'extra_holes',
      },
    });
    const created = await organizer.create(actor, {
      sport: 'golf',
      title: `Match play ${randomUUID().slice(0, 8)}`,
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-03-06T13:00:00.000Z'),
      endsAt: new Date('2027-03-06T23:00:00.000Z'),
      rulesetId,
    });
    // The ruleset pairs the knockout with singles; the stroke-play format is not offered.
    await expect(
      organizer.addDivision(actor, created.id, {
        name: 'Stroke',
        entryKind: 'singles',
        format: 'aggregate',
        formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
        capacity: 4,
        entryFeeMinor: 0,
      }),
    ).rejects.toMatchObject({ reason: 'ruleset_mismatch' });
    const view = await organizer.addDivision(actor, created.id, {
      name: 'Match play',
      entryKind: 'singles',
      format: 'single_elimination',
      formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
      capacity: 4,
      entryFeeMinor: 0,
    });
    const divisionId = view.divisions[0]?.id ?? '';
    await organizer.publish(actor, created.id, NOW);
    await organizer.openRegistration(actor, created.id);
    for (const player of [randomUUID(), randomUUID()]) {
      // oxlint-disable-next-line no-await-in-loop -- registration order is the seed order
      await registration.register(entrant(player), created.id, divisionId, {}, NOW);
    }
    await organizer.closeRegistration(actor, created.id);
    await organizer.lockDraw(actor, created.id, NOW);
    // A match-play division sets its course too (the strokes are the course's).
    await scorecards.setCourse(actor, created.id, divisionId, {
      name: 'Fixture Links',
      tee: 'Blue',
      courseRating: 72,
      slopeRating: 113,
      holes: Array.from({ length: 18 }, (_, index) => ({ par: 4, strokeIndex: index + 1 })),
    });
    const [match] = await matchStore.matchesOfDivision(matchStore.pool, divisionId);
    expect(match).toBeDefined();
    const captainOf = async (entryId: string | null | undefined) =>
      (await store.entryById(store.pool, entryId ?? ''))?.captainUserId ?? '';
    const [sideA, sideB] = [await captainOf(match?.entryA), await captainOf(match?.entryB)];
    const golf = new TournamentGolfMatchService(
      store,
      scoring,
      new TournamentScorecardStore(dataSource),
      new TournamentGolfMatchStore(),
    );
    // Seven holes in: a leads 3 up, nothing reported yet.
    const partial = await golf.record(playerActor(sideA), created.id, match?.id ?? '', {
      a: [matchCardPlayer(fours(7))],
      b: [matchCardPlayer([5, 5, 5, 4, 4, 4, 4])],
      version: 0,
    });
    expect(partial).toMatchObject({ up: 3, thru: 7, result: null, winner: null, version: 1 });
    // Equal indexes: nobody receives a stroke. Holes 1–3 to a, the rest halved: 3&2 after 16.
    const decided = await golf.record(playerActor(sideA), created.id, match?.id ?? '', {
      a: [matchCardPlayer(fours(16))],
      b: [matchCardPlayer([5, 5, 5, ...fours(13)])],
      version: 1,
    });
    expect(decided).toMatchObject({
      result: '3&2',
      winner: 'a',
      holesWon: { a: 3, b: 0 },
      decidedBy: 'holes',
      canRecord: false,
      version: 2,
    });
    const [card] = (await dataSource.query(
      `SELECT version, sides FROM tournament_golf_match_cards WHERE match_id = $1`,
      [match?.id],
    )) as { version: number; sides: { a: unknown[]; b: unknown[] } }[];
    expect(card?.version).toBe(2);
    expect(card?.sides.a).toHaveLength(1);
    // The card's result is the bracket's: reported, then confirmed by the other side.
    const reported = await matchStore.matchById(matchStore.pool, created.id, match?.id ?? '');
    expect(reported).toMatchObject({
      status: 'awaiting_confirmation',
      winnerSide: 'a',
      games: [{ a: 3, b: 0 }],
    });
    // A card is not rewritten once its result is reported.
    await expect(
      golf.record(playerActor(sideA), created.id, match?.id ?? '', {
        a: [matchCardPlayer(fours(16))],
        b: [matchCardPlayer(fours(16))],
        version: 2,
      }),
    ).rejects.toMatchObject({ reason: 'transition' });
    await scoring.confirm(playerActor(sideB), created.id, match?.id ?? '', NOW);
    const final = await matchStore.matchById(matchStore.pool, created.id, match?.id ?? '');
    expect(final).toMatchObject({ status: 'final', winnerEntry: match?.entryA });
    const actions = (await dataSource.query(
      `SELECT action FROM tournament_audit WHERE tournament_id = $1`,
      [created.id],
    )) as { action: string }[];
    expect(actions.map((row) => row.action)).toContain('golf_match_card_recorded');
  });

  it('TASK-247b: stores a summed bowling team’s card of games per member (q1411)', async () => {
    const rulesetId = await publishedRuleset('bowling', {
      ...BOWLING_USBC_2026_PRESET,
      bakerPlayers: 2,
      entryKinds: ['team'],
      stepladderFinalists: null,
      teamFormat: 'summed',
    });
    const created = await organizer.create(actor, {
      sport: 'bowling',
      title: `Summed ${randomUUID().slice(0, 8)}`,
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-03-06T13:00:00.000Z'),
      endsAt: new Date('2027-03-06T23:00:00.000Z'),
      rulesetId,
    });
    const view = await organizer.addDivision(actor, created.id, {
      name: 'Teams',
      entryKind: 'team',
      format: 'aggregate',
      formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
      capacity: 4,
      entryFeeMinor: 0,
    });
    const divisionId = view.divisions[0]?.id ?? '';
    await organizer.publish(actor, created.id, NOW);
    await organizer.openRegistration(actor, created.id);
    const entry = await registration.register(
      entrant(randomUUID()),
      created.id,
      divisionId,
      { teamName: 'Pin Pals' },
      NOW,
    );
    await registration.register(
      entrant(randomUUID()),
      created.id,
      divisionId,
      { teamName: 'Gutter Guards' },
      NOW,
    );
    await organizer.closeRegistration(actor, created.id);
    await organizer.lockDraw(actor, created.id, NOW);
    const before = await scorecards.scorecards(actor, created.id, divisionId);
    expect(before).toMatchObject({ slots: 3, players: 2, teamFormat: 'summed' });
    // Six scores, member by member — more than a Baker card holds, under the widened CHECK.
    const card = await scorecards.record(actor, created.id, divisionId, entry.id, 1, {
      sport: 'bowling',
      scores: [200, 210, 190, 150, 160, 170],
      players: [
        { average: 180, averageGames: 30 },
        { average: 150, averageGames: 30 },
      ],
      version: 0,
    });
    expect(card).toMatchObject({ version: 1, scores: [200, 210, 190, 150, 160, 170] });
    // A Baker-shaped card of one series is refused for a summed team.
    await expect(
      scorecards.record(actor, created.id, divisionId, entry.id, 1, {
        sport: 'bowling',
        scores: [200, 210, 190],
        players: [
          { average: 180, averageGames: 30 },
          { average: 150, averageGames: 30 },
        ],
        version: 1,
      }),
    ).rejects.toMatchObject({ reason: 'invalid_scorecard' });
    // 1080 pins; handicap (36 + 63) × 3 = 297; 1377. The other team has bowled nothing.
    const board = await scorecards.leaderboard(created.id, divisionId, {});
    expect(board.bowling?.teamFormat).toBe('summed');
    expect(board.bowling?.rows[0]).toMatchObject({
      entryId: entry.id,
      position: 1,
      scratch: 1080,
      handicap: 297,
      total: 1377,
      handicapPerGame: 99,
    });
    // Up to 60 scores are stored; 61 are refused by the CHECK whatever the service says.
    expect(
      await sqlstate(() =>
        dataSource.query(
          `UPDATE tournament_scorecards SET scores = array_fill(100, ARRAY[61])::smallint[]
            WHERE entry_id = $1`,
          [entry.id],
        ),
      ),
    ).toBe('23514');
  });

  it('TASK-247b: holds a tournament’s tee time on the course’s sheet once the course accepts (q1412)', async () => {
    const business = randomUUID();
    const country = randomUUID();
    const golfType = randomUUID();
    // A user-assigned ISO code (QM–QZ), never a real country's.
    await dataSource.query(
      `INSERT INTO locations (id, kind, name, slug, code)
       VALUES ($1, 'country', 'Tee Hold Land', $2, 'QY')`,
      [country, `tee-hold-${country.slice(0, 8)}`],
    );
    await dataSource.query(
      `INSERT INTO businesses (id, slug, name, status, location_id)
       VALUES ($1, $2, 'Fairway 247b', 'published', $3)`,
      [business, `fairway-247b-${business.slice(0, 8)}`, country],
    );
    await dataSource.query(
      `INSERT INTO business_venue_types (business_id, venue_type_id, units) VALUES ($1, $2, 1)`,
      [business, golfType],
    );
    // The business module's sheet service, its reads of the listing stubbed as in the tee-sheet suite.
    const sheets = new TeeSheetsService(
      dataSource,
      {
        findById: async () => ({
          id: business,
          status: 'published',
          venuePricing: { currency: 'USD' },
        }),
      } as never,
      { get: async () => ({ name: 'Golf course', bookingModel: 'places' }) } as never,
      { timezoneOf: async () => 'UTC' } as never,
      { isOn: async () => true } as never,
    );
    await sheets.put(
      business,
      golfType,
      {
        firstTee: '07:00',
        lastTee: '16:00',
        intervalMin: 10,
        days: [1, 2, 3, 4, 5],
        playersPerTeeTime: 4,
        minPlayers: 1,
        pairing: 'open',
        products: [{ holes: 18, pricePerPlayerMinor: 6000 }],
      },
      actor.userId,
    );
    const tee = new VenueTeeService(sheets, new VenueTeeStore(dataSource));
    const course = new VenueTournamentHoldService(
      dataSource,
      new VenueTournamentHoldStore(dataSource),
      new VenueBookingStore(dataSource),
      { updated: async () => undefined } as never,
      tee,
    );
    const gate = new TournamentGate(
      { can: async () => ({ allowed: true }) } as never,
      {
        isOn: async (key: FlagKey) =>
          ['tournaments', 'tournaments_golf', 'tournament_venue_holds'].includes(key),
      } as never,
    );
    const holds = new TournamentVenueHoldService(
      store,
      new TournamentScorecardStore(dataSource),
      gate,
      course,
    );
    const t = await aggregateTournament('golf', [randomUUID(), randomUUID(), randomUUID()]);
    // Tuesday 2 March 2027, three players in one group off the 1st at 08:00.
    await scorecards.setStartList(actor, t.id, t.divisionId, 1, {
      start: 'tee_times',
      firstTeeAt: '2027-03-02T08:00:00.000Z',
      tees: [1],
    });
    const asked = await holds.request(actor, t.id, t.divisionId, 1, {
      businessId: business,
      venueTypeId: golfType,
    });
    expect(asked).toMatchObject({
      round: 1,
      start: 'tee_times',
      startsAt: '2027-03-02T08:00:00.000Z',
      endsAt: '2027-03-02T08:10:00.000Z',
      players: 3,
      status: 'requested',
      held: false,
    });
    const [row] = (await dataSource.query(
      `SELECT event_id, tournament_id, status FROM venue_bookings WHERE id = $1`,
      [asked.bookingId],
    )) as { event_id: string | null; tournament_id: string | null; status: string }[];
    expect(row).toEqual({ event_id: null, tournament_id: t.id, status: 'requested' });
    // A booking names exactly one subject.
    expect(
      await sqlstate(() =>
        dataSource.query(`UPDATE venue_bookings SET tournament_id = NULL WHERE id = $1`, [
          asked.bookingId,
        ]),
      ),
    ).toBe('23514');
    // Asked again for the same round: the standing request answers.
    await expect(
      holds.request(actor, t.id, t.divisionId, 1, { businessId: business, venueTypeId: golfType }),
    ).rejects.toMatchObject({ reason: 'venue_hold_exists' });

    const offer = await sheets.sheetFor(business, golfType);
    if (offer === undefined) throw new Error('the sheet was not saved');
    const tuesday = async () =>
      (
        await tee.teeTimesOn(
          business,
          golfType,
          offer,
          '2027-03-02',
          new Date('2027-03-01T12:00:00.000Z'),
        )
      ).map((time) => time.at);
    // Before the course answers, 08:00 is still sold.
    expect(await tuesday()).toContain('2027-03-02T08:00:00.000Z');

    const accepted = await course.decide(business, asked.bookingId, 'accept', null, actor.userId);
    expect(accepted).toMatchObject({ status: 'accepted', held: true });
    const blocks = (await dataSource.query(
      `SELECT reason, starts_at, ends_at FROM venue_tee_blocks WHERE booking_id = $1`,
      [asked.bookingId],
    )) as { reason: string; starts_at: Date; ends_at: Date }[];
    expect(blocks.map((block) => [block.reason, new Date(block.starts_at).toISOString()])).toEqual([
      ['tournament', '2027-03-02T08:00:00.000Z'],
    ]);
    // The tee time is held: the sheet no longer sells 08:00, and 08:10 is still free.
    const after = await tuesday();
    expect(after).not.toContain('2027-03-02T08:00:00.000Z');
    expect(after).toContain('2027-03-02T08:10:00.000Z');
    expect((await holds.list(actor, t.id))[0]).toMatchObject({ status: 'accepted', held: true });

    // Withdrawn, the sheet reopens.
    await holds.withdraw(actor, t.id, asked.bookingId);
    expect(await tuesday()).toContain('2027-03-02T08:00:00.000Z');
    const actions = (await dataSource.query(
      `SELECT action FROM tournament_audit WHERE tournament_id = $1`,
      [t.id],
    )) as { action: string }[];
    expect(actions.map((entry) => entry.action)).toEqual(
      expect.arrayContaining(['venue_hold_requested', 'venue_hold_withdrawn']),
    );
    await dataSource.query(`DELETE FROM venue_bookings WHERE business_id = $1`, [business]);
    await dataSource.query(`DELETE FROM venue_tee_blocks WHERE business_id = $1`, [business]);
    await dataSource.query(`DELETE FROM businesses WHERE id = $1`, [business]);
    await dataSource.query(`DELETE FROM locations WHERE id = $1`, [country]);
  });

  it('TASK-247c: holds a bowling round’s lanes on the centre’s units once it accepts (q1416)', async () => {
    const business = randomUUID();
    const country = randomUUID();
    const laneType = randomUUID();
    // A user-assigned ISO code (QM–QZ), never a real country's.
    await dataSource.query(
      `INSERT INTO locations (id, kind, name, slug, code)
       VALUES ($1, 'country', 'Lane Hold Land', $2, 'QX')`,
      [country, `lane-hold-${country.slice(0, 8)}`],
    );
    await dataSource.query(
      `INSERT INTO businesses (id, slug, name, status, location_id)
       VALUES ($1, $2, 'Strike 247c', 'published', $3)`,
      [business, `strike-247c-${business.slice(0, 8)}`, country],
    );
    await dataSource.query(
      `INSERT INTO business_venue_types (business_id, venue_type_id, units) VALUES ($1, $2, 6)`,
      [business, laneType],
    );
    // Six lanes on one floor, each a cell, laid out in order: lane n is "Lane n".
    const [space] = (await dataSource.query(
      `INSERT INTO venue_spaces (business_id, name, cells, position)
       VALUES ($1, 'Lanes', 6, 0) RETURNING id`,
      [business],
    )) as { id: string }[];
    const unitIds: string[] = [];
    for (let lane = 1; lane <= 6; lane += 1) {
      // oxlint-disable-next-line no-await-in-loop -- six lanes, in order
      const [unit] = (await dataSource.query(
        `INSERT INTO venue_units (business_id, venue_type_id, space_id, label, cells, position)
         VALUES ($1, $2, $3, $4, ARRAY[$5]::smallint[], $5) RETURNING id`,
        [business, laneType, space?.id, `Lane ${String(lane)}`, lane],
      )) as { id: string }[];
      unitIds.push(unit?.id ?? '');
    }
    // The business module's units service; no type row (an exclusive offer) and
    // `venue_units` off, so it reads the layout above and creates nothing.
    const units = new VenueUnitsService(
      dataSource,
      { get: async () => undefined, getMany: async () => new Map() } as never,
      { isOn: async () => false } as never,
      {} as never,
      {} as never,
    );
    const centre = new VenueTournamentHoldService(
      dataSource,
      new VenueTournamentHoldStore(dataSource),
      new VenueBookingStore(dataSource),
      { updated: async () => undefined } as never,
      undefined,
      units,
    );
    const gate = new TournamentGate(
      { can: async () => ({ allowed: true }) } as never,
      {
        isOn: async (key: FlagKey) =>
          ['tournaments', 'tournaments_bowling', 'tournament_venue_holds'].includes(key),
      } as never,
    );
    const holds = new TournamentVenueHoldService(
      store,
      new TournamentScorecardStore(dataSource),
      gate,
      centre,
    );
    const t = await aggregateTournament('bowling', [randomUUID(), randomUUID(), randomUUID()]);
    // One squad at 18:00 on the pair 3–4: four bowlers a pair, so all three bowl there.
    await scorecards.setStartList(actor, t.id, t.divisionId, 1, {
      start: 'lanes',
      firstSquadAt: '2027-03-02T18:00:00.000Z',
      squadMinutes: 120,
      firstLane: 3,
      pairs: 1,
    });
    const asked = await holds.request(actor, t.id, t.divisionId, 1, {
      businessId: business,
      venueTypeId: laneType,
    });
    // One squad: 18:00 plus a series (`matchMinutes`, 90): 19:30.
    expect(asked).toMatchObject({
      round: 1,
      start: 'lanes',
      startsAt: '2027-03-02T18:00:00.000Z',
      endsAt: '2027-03-02T19:30:00.000Z',
      players: 3,
      status: 'requested',
      held: false,
      lanes: [
        { lane: 3, unitId: unitIds[2], label: 'Lane 3' },
        { lane: 4, unitId: unitIds[3], label: 'Lane 4' },
      ],
    });
    const [hold] = (await dataSource.query(
      `SELECT start_kind, first_lane, last_lane, requested_by FROM venue_tournament_holds
        WHERE booking_id = $1`,
      [asked.bookingId],
    )) as {
      start_kind: string;
      first_lane: number;
      last_lane: number;
      requested_by: string;
    }[];
    expect(hold).toEqual({
      start_kind: 'lanes',
      first_lane: 3,
      last_lane: 4,
      requested_by: actor.userId,
    });
    // A lanes hold names its lanes; a tee-sheet hold names none.
    expect(
      await sqlstate(() =>
        dataSource.query(
          `UPDATE venue_tournament_holds SET first_lane = NULL, last_lane = NULL
            WHERE booking_id = $1`,
          [asked.bookingId],
        ),
      ),
    ).toBe('23514');

    const cells = async () =>
      (
        (await dataSource.query(
          `SELECT cell, lower(slot) AS from_at, upper(slot) AS to_at FROM venue_cell_holds
            WHERE booking_id = $1 ORDER BY cell`,
          [asked.bookingId],
        )) as { cell: number; from_at: Date; to_at: Date }[]
      ).map((row) => [
        Number(row.cell),
        new Date(row.from_at).toISOString(),
        new Date(row.to_at).toISOString(),
      ]);
    expect(await cells()).toEqual([]);
    const accepted = await centre.decide(business, asked.bookingId, 'accept', null, actor.userId);
    expect(accepted).toMatchObject({ status: 'accepted', held: true });
    // Lanes 3 and 4 are taken for the window (no turnaround stated by the offer).
    expect(await cells()).toEqual([
      [3, '2027-03-02T18:00:00.000Z', '2027-03-02T19:30:00.000Z'],
      [4, '2027-03-02T18:00:00.000Z', '2027-03-02T19:30:00.000Z'],
    ]);
    expect((await holds.list(actor, t.id))[0]).toMatchObject({
      status: 'accepted',
      held: true,
      lanes: [
        { lane: 3, label: 'Lane 3' },
        { lane: 4, label: 'Lane 4' },
      ],
    });
    // The database itself refuses another booking on lane 4 inside the window.
    const [other] = (await dataSource.query(
      // An accepted booking blocks capacity (`venue_bookings_capacity_check`).
      `INSERT INTO venue_bookings (event_id, tournament_id, business_id, slot_start, slot_end,
                                   party_size, status, capacity_blocked, decided_at)
       VALUES (NULL, $1, $2, '2027-03-02T19:00:00Z', '2027-03-02T20:00:00Z', 2, 'accepted',
               true, now())
       RETURNING id`,
      [randomUUID(), business],
    )) as { id: string }[];
    const [lanes] = (await dataSource.query(`SELECT cell_base FROM venue_spaces WHERE id = $1`, [
      space?.id,
    ])) as { cell_base: string }[];
    expect(
      await sqlstate(() =>
        new VenueBookingStore(dataSource).holdUnits(
          { id: other?.id ?? '', businessId: business },
          [
            {
              id: unitIds[3] ?? '',
              spaceId: space?.id ?? '',
              cellBase: Number(lanes?.cell_base),
              cells: [4],
            },
          ],
          {
            start: new Date('2027-03-02T19:00:00Z'),
            end: new Date('2027-03-02T20:00:00Z'),
          },
          null,
          dataSource.manager,
        ),
      ),
    ).toBe('23P01');

    // Withdrawn, the lanes are free again.
    await holds.withdraw(actor, t.id, asked.bookingId);
    expect(await cells()).toEqual([]);
    await dataSource.query(`DELETE FROM venue_cell_holds WHERE business_id = $1`, [business]);
    await dataSource.query(`DELETE FROM venue_booking_units WHERE unit_id = ANY($1::uuid[])`, [
      unitIds,
    ]);
    await dataSource.query(`DELETE FROM venue_bookings WHERE business_id = $1`, [business]);
    await dataSource.query(`DELETE FROM venue_units WHERE business_id = $1`, [business]);
    await dataSource.query(`DELETE FROM venue_spaces WHERE business_id = $1`, [business]);
    await dataSource.query(`DELETE FROM businesses WHERE id = $1`, [business]);
    await dataSource.query(`DELETE FROM locations WHERE id = $1`, [country]);
  });

  it('TASK-245b: plays a table tennis team tie rubber by rubber to a clinch and advances its winner (acceptance, q1440–q1443)', async () => {
    const [rulesetRow] = (await dataSource.query(
      `INSERT INTO tournament_rulesets (sport, key, version, name, settings, status, published_at)
       VALUES ('table_tennis', $1, 1, 'Table tennis teams (test)', $2::jsonb, 'published', now())
       RETURNING id`,
      [
        `table_tennis_teams_${randomUUID().slice(0, 8)}`,
        JSON.stringify({
          ...TABLE_TENNIS_ITTF_2026_PRESET,
          formats: ['single_elimination'],
          entryKinds: ['team'],
          team: { rosterMin: 3, rosterMax: 5, coachesMax: 1 },
        }),
      ],
    )) as { id: string }[];
    const created = await organizer.create(actor, {
      sport: 'table_tennis',
      title: `Team Cup ${randomUUID().slice(0, 8)}`,
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-03-13T14:00:00.000Z'),
      endsAt: new Date('2027-03-13T23:00:00.000Z'),
      rulesetId: rulesetRow?.id ?? '',
    });
    // A team division under this ruleset must name its tie system.
    await expect(
      organizer.addDivision(actor, created.id, {
        name: 'Teams',
        entryKind: 'team',
        format: 'single_elimination',
        formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
        capacity: 4,
        entryFeeMinor: 0,
      }),
    ).rejects.toMatchObject({ reason: 'invalid_format_settings' });
    const view = await organizer.addDivision(actor, created.id, {
      name: 'Teams',
      entryKind: 'team',
      format: 'single_elimination',
      formatSettings: {
        pools: null,
        qualifiersPerPool: null,
        thirdPlace: false,
        teamTie: { system: 'swaythling', stopOnClinch: true },
      },
      capacity: 4,
      entryFeeMinor: 0,
    });
    const divisionId = view.divisions[0]?.id ?? '';
    // The stored format settings read the tie back (q1422's lesson: assert the read-back).
    const division = await store.divisionById(store.pool, created.id, divisionId);
    expect(division?.formatSettings.teamTie).toEqual({ system: 'swaythling', stopOnClinch: true });
    expect(division?.teamSize).toBe(3);
    await organizer.publish(actor, created.id, NOW);
    await organizer.openRegistration(actor, created.id);
    const captainOf = new Map<string, string>();
    for (const captain of Array.from({ length: 4 }, () => randomUUID())) {
      // oxlint-disable-next-line no-await-in-loop -- registration order is the seed order
      const entry = await registration.register(
        entrant(captain),
        created.id,
        divisionId,
        { teamName: `Team ${captain.slice(0, 4)}` },
        NOW,
      );
      captainOf.set(entry.id, captain);
    }
    await organizer.closeRegistration(actor, created.id);
    await organizer.lockDraw(actor, created.id, NOW);
    const drawn = await matchStore.matchesOfDivision(matchStore.pool, divisionId);
    const semi = drawn.find((match) => match.round === 1 && match.entryA !== null);
    expect(semi).toBeDefined();
    const matchId = semi?.id ?? '';
    const captainA = captainOf.get(semi?.entryA ?? '') ?? '';
    const captainB = captainOf.get(semi?.entryB ?? '') ?? '';
    const ties = new TournamentTieService(
      store,
      scoring,
      new TournamentTieStore(),
      new TournamentGate(
        { can: async () => ({ allowed: true }) } as never,
        { isOn: async () => true } as never,
      ),
    );

    // Rubber by rubber, in the system's order: A–X to a, B–Y to b, C–Z and A–Y to a.
    await ties.record(playerActor(captainA), created.id, matchId, tieRubber(0, 'a'), NOW);
    await ties.record(playerActor(captainB), created.id, matchId, tieRubber(1, 'b'), NOW);
    const third = await ties.record(
      playerActor(captainA),
      created.id,
      matchId,
      tieRubber(2, 'a'),
      NOW,
    );
    expect(third).toMatchObject({ won: { a: 2, b: 1 }, winner: null, canRecord: true });
    expect((await matchStore.matchById(matchStore.pool, created.id, matchId))?.status).not.toBe(
      'awaiting_confirmation',
    );
    const clinched = await ties.record(
      playerActor(captainA),
      created.id,
      matchId,
      tieRubber(3, 'a'),
      NOW,
    );
    expect(clinched).toMatchObject({
      won: { a: 3, b: 1 },
      winner: 'a',
      complete: true,
      canRecord: false,
    });
    // The rest is not played.
    expect(clinched.rubbers.map((each) => each.status)).toEqual([
      'played',
      'played',
      'played',
      'played',
      'not_played',
    ]);
    // A result after the clinch is refused, and nothing is stored for it.
    await expect(
      ties.record(playerActor(captainB), created.id, matchId, tieRubber(4, 'b'), NOW),
    ).rejects.toMatchObject({
      reason: 'tie_rubber_refused',
      details: { problem: 'rubber_after_clinch' },
    });
    const rows = (await dataSource.query(
      `SELECT rubber, winner_side, jsonb_array_length(games) AS games
         FROM tournament_tie_rubbers WHERE match_id = $1 ORDER BY rubber`,
      [matchId],
    )) as { rubber: number; winner_side: string; games: number }[];
    expect(rows.map((row) => [row.rubber, row.winner_side, row.games])).toEqual([
      [0, 'a', 4],
      [1, 'b', 3],
      [2, 'a', 4],
      [3, 'a', 4],
    ]);
    // The clinch reported the tie through the normal path: the rubbers won, one row.
    expect(await matchStore.matchById(matchStore.pool, created.id, matchId)).toMatchObject({
      status: 'awaiting_confirmation',
      winnerSide: 'a',
      games: [{ a: 3, b: 1 }],
    });

    // The rubbers are append-only: erasure may forget who recorded one, nothing else.
    expect(
      await sqlstate(() =>
        dataSource.query(
          `UPDATE tournament_tie_rubbers SET winner_side = 'b' WHERE match_id = $1 AND rubber = 0`,
          [matchId],
        ),
      ),
    ).toBe('0A000');
    expect(
      await sqlstate(() =>
        dataSource.query(`DELETE FROM tournament_tie_rubbers WHERE match_id = $1`, [matchId]),
      ),
    ).toBe('0A000');
    await dataSource.query(
      `UPDATE tournament_tie_rubbers SET actor_user_id = NULL WHERE match_id = $1 AND rubber = 1`,
      [matchId],
    );

    // The other team confirms: the tie is final and its winner is seated in the final.
    await scoring.confirm(playerActor(captainB), created.id, matchId, NOW);
    const after = await matchStore.matchesOfDivision(matchStore.pool, divisionId);
    expect(after.find((match) => match.id === matchId)).toMatchObject({
      status: 'final',
      winnerEntry: semi?.entryA,
    });
    const final = after.find((match) => match.round === 2);
    expect([final?.entryA, final?.entryB]).toContain(semi?.entryA);
    const actions = (await dataSource.query(
      `SELECT action FROM tournament_audit WHERE tournament_id = $1 AND action = 'tie_rubber_recorded'`,
      [created.id],
    )) as { action: string }[];
    expect(actions).toHaveLength(4);
  });

  it('cancels and detaches the tournaments an erased organizer ran', async () => {
    const t = await openDivision({ entryKind: 'singles', capacity: 4 });
    await contributor.erase(organizerId, NOW);
    const row = await store.tournamentById(store.pool, t.id);
    expect(row).toMatchObject({ status: 'cancelled', organizerUserId: null });
    const [division] = await store.divisionsOf(store.pool, t.id);
    expect(division?.status).toBe('cancelled');
    // TASK-248: the organizer's circuits stand without them.
    const circuitRows = (await dataSource.query(
      `SELECT count(*)::int AS n FROM tournament_circuits WHERE organizer_user_id = $1`,
      [organizerId],
    )) as { n: number }[];
    expect(circuitRows[0]?.n).toBe(0);
  });
});
