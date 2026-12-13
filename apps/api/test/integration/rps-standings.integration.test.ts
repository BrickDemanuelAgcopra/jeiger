/* oxlint-disable no-await-in-loop -- migrations apply one at a time on purpose: each
   builds on the tables the one before it created. */
/**
 * `RPS-7`'s read models over the real stores (P64 · TASK-064; ADR-072).
 *
 * The unit suites prove the decisions over in-memory rows; this one proves
 * the SQL and the CQL those decisions stand on, against PostgreSQL and
 * Cassandra started by the integration project:
 *
 * - `outcomesFor` and `statsFromOutcomes` over real `rps_games` rows — a win,
 *   a win by the opponent's forfeit, a loss and a fallback — including the
 *   `decided_at` window a weekly board asks for;
 * - `historyFor`'s keyset cursor across a page boundary, newest first;
 * - `replaceBoard` replacing a board *whole* — the second build's entries and
 *   only those, under the `ON DELETE CASCADE` the migration promises;
 * - `recordCheat`'s `ON CONFLICT DO NOTHING` — the scan over a real
 *   `rps_game_log` with a forged reveal files once, and a rescan files nothing;
 * - `endedGames`'s presets; `eraseFor` leaving the games and taking the rest;
 * - the standings migration's `down()` and `up()` again.
 *
 * The profile and trust ports are fakes: their tables are other modules', and
 * what this suite is about is this module's rows.
 */

import { Client as CassandraClient } from 'cassandra-driver';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CqlMigrationRunner } from '../../src/infra/cassandra/cql-migration.runner.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { cqlMigrationsFor } from '../../src/migrations/cql/index.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { CreateEventDrafts1789001600000 } from '../../src/migrations/1789001600000-CreateEventDrafts.js';
import { CreateEventTables1789002500000 } from '../../src/migrations/1789002500000-CreateEventTables.js';
import { EventVisibility1789016900000 } from '../../src/migrations/1789016900000-EventVisibility.js';
import { EventThemeQuantity1789012860000 } from '../../src/migrations/1789012860000-EventThemeQuantity.js';
import { EventThemeVariant1789018240000 } from '../../src/migrations/1789018240000-EventThemeVariant.js';
import { NetworkEvents1789009500000 } from '../../src/migrations/1789009500000-NetworkEvents.js';
import { SuggestADate1789004600000 } from '../../src/migrations/1789004600000-SuggestADate.js';
import { CreateCostShareTables1789002700000 } from '../../src/migrations/1789002700000-CreateCostShareTables.js';
import { CostShareOtherCosts1789012870000 } from '../../src/migrations/1789012870000-CostShareOtherCosts.js';
import { CostSharePlannedHeadcount1789012300000 } from '../../src/migrations/1789012300000-CostSharePlannedHeadcount.js';
import { CreateInvitationsAndProposalRounds1789002800000 } from '../../src/migrations/1789002800000-CreateInvitationsAndProposalRounds.js';
import { ProposalRoundDecisions1789002900000 } from '../../src/migrations/1789002900000-ProposalRoundDecisions.js';
import { EventRecurrenceOnlineCalendar1789003100000 } from '../../src/migrations/1789003100000-EventRecurrenceOnlineCalendar.js';
import { CreateRpsTables1789003300000 } from '../../src/migrations/1789003300000-CreateRpsTables.js';
import { RpsCycleBanter1789006620000 } from '../../src/migrations/1789006620000-RpsCycleBanter.js';
import { CreateRpsStandings1789003600000 } from '../../src/migrations/1789003600000-CreateRpsStandings.js';
import { RpsCheatScanService } from '../../src/modules/game/cheat/rps-cheat-scan.service.js';
import { GameDataRightsContributor } from '../../src/modules/game/contributors/game-data-rights.js';
import { GameHeartbeatService } from '../../src/modules/game/outage/game-heartbeat.service.js';
import { RpsGameLogService } from '../../src/modules/game/rps-game-log.service.js';
import { RpsGameStore } from '../../src/modules/game/rps-game.store.js';
import { RpsStandingsService } from '../../src/modules/game/standings/rps-standings.service.js';
import { RpsStandingsStore } from '../../src/modules/game/standings/rps-standings.store.js';
import type { DataRightsRegistry } from '../../src/infra/data-rights/data-rights.registry.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ADA = 'ba000000-0000-4000-8000-00000000b001';
const RAVI = 'ba000000-0000-4000-8000-00000000b002';
const KIM = 'ba000000-0000-4000-8000-00000000b003';
const NOW = new Date('2026-09-17T12:00:00.000Z');
const HOUR = 3_600_000;

let dataSource: DataSource;
let cassandra: CassandraClient;

const cassandraService = () =>
  ({
    for: () => ({
      execute: (cql: string, params: readonly unknown[] = [], options = {}) =>
        cassandra.execute(cql, [...params], { ...options, prepare: true }),
    }),
  }) as never;

const CONFIG: Record<string, unknown> = {
  'rps.leaderboard': { size: 100, minGames: 1 },
  'rps.badge_thresholds': { hotStreakWins: 2, veteranGames: 10 },
  'rps.cheat_rules': { minCommitMs: 500, minFastCycles: 2 },
  'rps.cheat_report_reason': 'rps_cheating',
  'rps.stats_lookback_days': 2,
};

interface SeededGame {
  readonly id: string;
  readonly eventId: string;
}

async function seedEvent(): Promise<string> {
  const [event] = await dataSource.query<{ id: string }[]>(
    `INSERT INTO events (type, status, state, organizer_user_id, title, starts_at, duration_min,
                         timezone, currency, published_at)
     VALUES ('date', 'published', 'Confirmed', $1, 'Dinner', $2, 90, 'Europe/Berlin', 'EUR', now())
     RETURNING id`,
    [ADA, new Date(NOW.getTime() + 72 * HOUR)],
  );
  return event!.id;
}

async function seedGame(input: {
  challenger: string;
  challengee: string;
  state: 'Finished' | 'Fallback' | 'Cancelled' | 'InProgress';
  winner?: string | null;
  forfeitedBy?: string | null;
  decidedAt?: Date | null;
  score?: { challenger: number; challengee: number };
}): Promise<SeededGame> {
  const eventId = await seedEvent();
  const [row] = await dataSource.query<{ id: string }[]>(
    `INSERT INTO rps_games (event_id, challenger_id, challengee_id, best_of, cycle_minutes, state,
                            current_cycle, score_json, winner_id, forfeited_by, fallback_reason,
                            fallback_at, started_at, decided_at)
     VALUES ($1, $2, $3, 3, 30, $4, 2, $5::jsonb, $6, $7, $8, $9, $10, $11)
     RETURNING id`,
    [
      eventId,
      input.challenger,
      input.challengee,
      input.state,
      JSON.stringify(input.score ?? { challenger: 2, challengee: 0 }),
      input.winner ?? null,
      input.forfeitedBy ?? null,
      input.state === 'Fallback' ? 'server_outage' : null,
      input.state === 'Fallback' ? (input.decidedAt ?? NOW) : null,
      input.decidedAt ?? null,
      input.decidedAt ?? null,
    ],
  );
  return { id: row!.id, eventId };
}

function build(profiles?: { hidden?: string[]; regions?: Record<string, string> } | null) {
  const store = new RpsStandingsStore(dataSource);
  const games = new RpsGameStore(dataSource);
  const config = { get: async (key: string) => CONFIG[key] } as never;
  const heartbeat = { lastSeenAt: async () => null } as unknown as GameHeartbeatService;
  const port =
    profiles === null
      ? undefined
      : {
          hiddenAmong: async (ids: readonly string[]) =>
            new Set(ids.filter((id) => (profiles?.hidden ?? []).includes(id))),
          regionsOf: async (ids: readonly string[]) =>
            new Map(
              ids.flatMap((id) => {
                const region = profiles?.regions?.[id];
                return region === undefined ? [] : [[id, region] as const];
              }),
            ),
        };
  const badges = {
    setEarned: vi.fn(async () => 'granted' as const),
    // P85c added the port's one read; this engine has no hysteresis and never asks.
    heldAmong: vi.fn(async () => []),
  };
  const standings = new RpsStandingsService(
    store,
    games,
    config,
    heartbeat,
    port,
    undefined,
    undefined,
    badges,
  );
  const log = new RpsGameLogService(cassandraService());
  const trust = {
    open: vi.fn(async () => ({ caseId: 'ca000000-0000-4000-8000-0000000000c1', opened: true })),
  };
  const cheats = new RpsCheatScanService(store, log, config, trust);
  return { store, games, standings, cheats, log, trust, badges };
}

describe('RPS standings over the real stores', () => {
  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      for (const Migration of [
        CreateNotificationTables1789000200000,
        CreateEventDrafts1789001600000,
        CreateEventTables1789002500000,
        EventVisibility1789016900000,
        EventThemeQuantity1789012860000,
        EventThemeVariant1789018240000,
        NetworkEvents1789009500000,
        SuggestADate1789004600000,
        CreateCostShareTables1789002700000,
        CostShareOtherCosts1789012870000,
        // TASK-143's `planned_headcount`, which the entity now maps.
        CostSharePlannedHeadcount1789012300000,
        CreateInvitationsAndProposalRounds1789002800000,
        ProposalRoundDecisions1789002900000,
        EventRecurrenceOnlineCalendar1789003100000,
        CreateRpsTables1789003300000,
        // P84c's `rps_cycles.banter`. A suite that hand-lists its migrations
        // drifts the first time another module adds a column to a table it
        // borrows — which is what the P57 gate exists to catch.
        RpsCycleBanter1789006620000,
        CreateRpsStandings1789003600000,
      ]) {
        await new Migration().up(runner);
      }
    } finally {
      await runner.release();
    }

    cassandra = new CassandraClient({
      contactPoints: [process.env['CASSANDRA_CONTACT_POINTS'] ?? ''],
      localDataCenter: process.env['CASSANDRA_LOCAL_DATACENTER'] ?? '',
      keyspace: process.env['CASSANDRA_KEYSPACE_GAME'] ?? '',
      protocolOptions: { port: Number(process.env['CASSANDRA_PORT'] ?? '9042') },
      credentials: {
        username: process.env['CASSANDRA_USERNAME'] ?? '',
        password: process.env['CASSANDRA_PASSWORD'] ?? '',
      },
    });
    await cassandra.connect();
    await new CqlMigrationRunner(cassandra).run(
      process.env['CASSANDRA_KEYSPACE_GAME'] ?? '',
      cqlMigrationsFor('game'),
    );
  }, 120_000);

  afterAll(async () => {
    await cassandra?.shutdown();
    await dataSource?.destroy();
  });

  beforeEach(async () => {
    await dataSource.query(
      `TRUNCATE rps_cheat_reports, rps_leaderboard_entries, rps_leaderboards, rps_player_stats,
               rps_cycles, rps_games, events CASCADE`,
    );
    await cassandra.execute('TRUNCATE rps_game_log');
  });

  it('recomputes a player from rows, windowed for a period, and pages history by cursor', async () => {
    await seedGame({
      challenger: ADA,
      challengee: RAVI,
      state: 'Finished',
      winner: ADA,
      decidedAt: new Date(NOW.getTime() - 4 * HOUR),
    });
    await seedGame({
      challenger: ADA,
      challengee: RAVI,
      state: 'Finished',
      winner: ADA,
      forfeitedBy: RAVI,
      decidedAt: new Date(NOW.getTime() - 3 * HOUR),
    });
    await seedGame({
      challenger: KIM,
      challengee: ADA,
      state: 'Finished',
      winner: KIM,
      score: { challenger: 2, challengee: 1 },
      decidedAt: new Date(NOW.getTime() - 2 * HOUR),
    });
    await seedGame({
      challenger: ADA,
      challengee: KIM,
      state: 'Fallback',
      decidedAt: new Date(NOW.getTime() - HOUR),
    });
    await seedGame({ challenger: ADA, challengee: KIM, state: 'Cancelled', decidedAt: null });
    await seedGame({ challenger: ADA, challengee: RAVI, state: 'InProgress', decidedAt: null });
    // Last week: outside a weekly window, inside all time.
    await seedGame({
      challenger: RAVI,
      challengee: ADA,
      state: 'Finished',
      winner: RAVI,
      decidedAt: new Date('2026-09-01T10:00:00.000Z'),
    });

    const { standings, store } = build();
    const [ada] = await standings.recomputeFor([ADA], NOW);
    expect(ada).toMatchObject({
      played: 4,
      wins: 2,
      losses: 2,
      forfeitsTaken: 1,
      forfeitsGiven: 0,
      fallbacks: 1,
      currentStreak: 0,
      bestStreak: 2,
    });
    const stored = await store.statsFor(ADA);
    expect(stored?.played).toBe(4);

    const weekly = await store.outcomesFor(ADA, {
      since: new Date('2026-09-14T00:00:00.000Z'),
      until: new Date('2026-09-21T00:00:00.000Z'),
    });
    expect(weekly).toHaveLength(4);
    expect(weekly.map((outcome) => outcome.outcome).toSorted()).toEqual([
      'fallback',
      'loss',
      'win',
      'win',
    ]);

    const first = await standings.historyFor(ADA, { limit: 2 });
    expect(first.items.map((item) => item.state)).toEqual(['Fallback', 'Finished']);
    expect(first.hasMore).toBe(true);
    const second = await standings.historyFor(ADA, {
      limit: 2,
      cursor: first.nextCursor ?? undefined,
    });
    expect(second.items.map((item) => item.seat)).toEqual(['challenger', 'challenger']);
    const third = await standings.historyFor(ADA, {
      limit: 2,
      cursor: second.nextCursor ?? undefined,
    });
    // Five ended games carry a `decided_at`; the cancelled one never started.
    expect(third.items).toHaveLength(1);
    expect(third.items[0]?.decidedAt).toBe('2026-09-01T10:00:00.000Z');
    expect(third.hasMore).toBe(false);
    const all = [...first.items, ...second.items, ...third.items].map((item) => item.gameId);
    expect(new Set(all).size).toBe(5);
  });

  it('replaces a board whole and lists nobody who is hidden', async () => {
    await seedGame({
      challenger: ADA,
      challengee: RAVI,
      state: 'Finished',
      winner: ADA,
      decidedAt: new Date(NOW.getTime() - HOUR),
    });
    await seedGame({
      challenger: KIM,
      challengee: RAVI,
      state: 'Finished',
      winner: KIM,
      decidedAt: new Date(NOW.getTime() - 2 * HOUR),
    });

    const open = build({ regions: { [ADA]: 'US', [KIM]: 'US' } });
    await open.standings.rebuildLeaderboards(NOW);
    const before = await open.standings.leaderboard(
      { period: 'all_time', region: null },
      RAVI,
      NOW,
    );
    // Ada and Kim tie on one win from one game; Kim's was decided first and ranks first.
    expect(before.entries.map((row) => row.userId)).toEqual([KIM, ADA, RAVI]);
    const us = await open.standings.leaderboard({ period: 'all_time', region: 'US' }, RAVI, NOW);
    expect(us.entries.map((row) => row.userId)).toEqual([KIM, ADA]);

    const hidden = build({ hidden: [ADA] });
    await hidden.standings.rebuildLeaderboards(NOW);
    const after = await hidden.standings.leaderboard(
      { period: 'all_time', region: null },
      ADA,
      NOW,
    );
    expect(after.entries.map((row) => row.userId)).toEqual([KIM, RAVI]);
    expect(after.viewer).toStrictEqual({ rank: null, hidden: true, region: null });

    // Whole replacement: the old rows are gone, not renumbered beside the new ones.
    const rows = await dataSource.query<{ region_key: string; count: string }[]>(
      `SELECT region_key, count(*)::text AS count FROM rps_leaderboard_entries
        WHERE period = 'all_time' GROUP BY region_key ORDER BY region_key`,
    );
    expect(rows).toEqual([{ region_key: '', count: '2' }]);
    const boards = await dataSource.query<{ region_key: string; hidden_count: number }[]>(
      `SELECT region_key, hidden_count FROM rps_leaderboards WHERE period = 'all_time' ORDER BY region_key`,
    );
    expect(boards).toEqual([{ region_key: '', hidden_count: 1 }]);
  });

  it('files a forged reveal once and a rescan files nothing', async () => {
    const game = await seedGame({
      challenger: ADA,
      challengee: RAVI,
      state: 'Finished',
      winner: ADA,
      decidedAt: new Date(NOW.getTime() - HOUR),
    });
    const { cheats, log, trust, store } = build();
    await log.appendAll([
      {
        gameId: game.id,
        seq: 1,
        kind: 'cycle_opened',
        cycleNo: 1,
        loggedAt: new Date(NOW.getTime() - 2 * HOUR),
      },
      {
        gameId: game.id,
        seq: 2,
        kind: 'commit',
        cycleNo: 1,
        seat: 'challenger',
        actorId: ADA,
        loggedAt: new Date(NOW.getTime() - 2 * HOUR + 60_000),
      },
      {
        gameId: game.id,
        seq: 3,
        kind: 'commit',
        cycleNo: 1,
        seat: 'challengee',
        actorId: RAVI,
        loggedAt: new Date(NOW.getTime() - 2 * HOUR + 90_000),
      },
      {
        gameId: game.id,
        seq: 4,
        kind: 'reveal_rejected',
        cycleNo: 1,
        seat: 'challengee',
        actorId: RAVI,
        loggedAt: new Date(NOW.getTime() - 2 * HOUR + 120_000),
      },
      {
        gameId: game.id,
        seq: 5,
        kind: 'reveal',
        cycleNo: 1,
        seat: 'challenger',
        actorId: ADA,
        loggedAt: new Date(NOW.getTime() - 2 * HOUR + 130_000),
      },
    ]);

    expect(await cheats.scan(NOW)).toStrictEqual({ games: 1, findings: 1, filed: 1 });
    expect(await cheats.scan(NOW)).toStrictEqual({ games: 1, findings: 0, filed: 0 });
    expect(trust.open).toHaveBeenCalledTimes(1);
    expect(trust.open).toHaveBeenCalledWith(
      expect.objectContaining({ entityType: 'user', entityId: RAVI, reason: 'rps_cheating' }),
    );
    const { items, total } = await store.cheatReports({}, 10, 0);
    expect(total).toBe(1);
    expect(items[0]).toMatchObject({
      gameId: game.id,
      userId: RAVI,
      kind: 'mismatched_reveal',
      caseId: 'ca000000-0000-4000-8000-0000000000c1',
    });
  });

  it('answers the results presets and erases the derived rows but not the games', async () => {
    const played = await seedGame({
      challenger: ADA,
      challengee: RAVI,
      state: 'Finished',
      winner: ADA,
      decidedAt: new Date(NOW.getTime() - HOUR),
    });
    const forfeit = await seedGame({
      challenger: ADA,
      challengee: RAVI,
      state: 'Finished',
      winner: ADA,
      forfeitedBy: RAVI,
      decidedAt: new Date(NOW.getTime() - 2 * HOUR),
    });
    const fallback = await seedGame({
      challenger: ADA,
      challengee: KIM,
      state: 'Fallback',
      decidedAt: new Date(NOW.getTime() - 3 * HOUR),
    });
    const cancelled = await seedGame({
      challenger: KIM,
      challengee: RAVI,
      state: 'Cancelled',
      decidedAt: null,
    });
    await seedGame({ challenger: ADA, challengee: RAVI, state: 'InProgress', decidedAt: null });

    const { store, standings, games } = build();
    const ids = async (filter: Parameters<typeof store.endedGames>[0]) =>
      (await store.endedGames(filter, undefined, 10, 0)).items.map((game) => game.id);
    expect(await ids('all')).toEqual([played.id, forfeit.id, fallback.id, cancelled.id]);
    expect(await ids('decided')).toEqual([played.id]);
    expect(await ids('forfeits')).toEqual([forfeit.id]);
    expect(await ids('fallbacks')).toEqual([fallback.id]);
    expect(await ids('cancelled')).toEqual([cancelled.id]);
    expect((await store.endedGames('all', KIM, 10, 0)).items.map((game) => game.id)).toEqual([
      fallback.id,
      cancelled.id,
    ]);

    await standings.recomputeAll(NOW);
    await standings.rebuildLeaderboards(NOW);
    const contributor = new GameDataRightsContributor(
      { register: () => undefined } as unknown as DataRightsRegistry,
      games,
      store,
    );
    const receipt = await contributor.erase(RAVI);
    expect(receipt.removed).toStrictEqual({
      rps_player_stats: 1,
      rps_leaderboard_entries: 2,
      rps_cheat_reports: 0,
    });
    expect(receipt.retained).toStrictEqual({ rps_games: 4 });
    const [count] = await dataSource.query<{ n: string }[]>(
      `SELECT count(*)::text AS n FROM rps_games WHERE challenger_id = $1 OR challengee_id = $1`,
      [RAVI],
    );
    expect(count?.n).toBe('4');
    // Idempotent: a redelivered erasure has nothing left to do and says so.
    expect((await contributor.erase(RAVI)).removed).toStrictEqual({
      rps_player_stats: 0,
      rps_leaderboard_entries: 0,
      rps_cheat_reports: 0,
    });
    const exported = await contributor.exportFor(ADA);
    expect(exported.games).toHaveLength(4);
    expect(exported.stats?.played).toBe(2);
  });

  it('reverts and re-applies the standings migration', async () => {
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateRpsStandings1789003600000().down(runner);
      const gone = await dataSource.query<{ n: string }[]>(
        `SELECT count(*)::text AS n FROM information_schema.tables
          WHERE table_name IN ('rps_player_stats', 'rps_leaderboards', 'rps_leaderboard_entries', 'rps_cheat_reports')`,
      );
      expect(gone[0]?.n).toBe('0');
      await new CreateRpsStandings1789003600000().up(runner);
      const back = await dataSource.query<{ n: string }[]>(
        `SELECT count(*)::text AS n FROM information_schema.tables
          WHERE table_name IN ('rps_player_stats', 'rps_leaderboards', 'rps_leaderboard_entries', 'rps_cheat_reports')`,
      );
      expect(back[0]?.n).toBe('4');
    } finally {
      await runner.release();
    }
  });
});
