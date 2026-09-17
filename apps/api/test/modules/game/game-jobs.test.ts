/**
 * `GameStandingsProcessor` — `RPS-7`'s aggregation job (P64 · TASK-064).
 * TASK-064's first acceptance criterion, **"aggregation job test"**.
 *
 * The job is four steps in one order, and the order is the point: the boards
 * rank the statistics, the badges read the statistics, and the scan is last.
 * The test runs the real processor over in-memory rows and checks each step's
 * output and the order they were reached in; a job name the queue does not
 * know fails rather than completing (the P48 rule).
 */

import { UnrecoverableError, type Job } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';

import { RpsCheatScanService } from '../../../src/modules/game/cheat/rps-cheat-scan.service.js';
import { GameStandingsProcessor } from '../../../src/modules/game/game-jobs.module.js';
import type { RpsGameLogService } from '../../../src/modules/game/rps-game-log.service.js';
import type { RpsGameStore } from '../../../src/modules/game/rps-game.store.js';
import type { GameHeartbeatService } from '../../../src/modules/game/outage/game-heartbeat.service.js';
import { RpsStandingsService } from '../../../src/modules/game/standings/rps-standings.service.js';
import type { RpsStandingsStore } from '../../../src/modules/game/standings/rps-standings.store.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { QueueService } from '../../../src/infra/queue/queue.service.js';
import {
  CHALLENGEE,
  CHALLENGER,
  FakeHeartbeat,
  FakeQueues,
  FakeRpsGameLog,
  FakeRpsGameStore,
  fakeGameConfig,
  gameRow,
} from './support/game-fakes.js';
import {
  FakeEarnedBadges,
  FakeLeaderboardProfiles,
  FakeStandingsStore,
  FakeTrustDetections,
} from './support/standings-fakes.js';

const NOW = new Date('2026-09-17T12:00:00.000Z');
const GAME_A = '9a111111-0000-4000-8000-00000000000a';
const GAME_B = '9a111111-0000-4000-8000-00000000000b';

function build() {
  const games = new FakeRpsGameStore();
  const store = new FakeStandingsStore(games);
  const profiles = new FakeLeaderboardProfiles();
  const badges = new FakeEarnedBadges();
  const trust = new FakeTrustDetections();
  const log = new FakeRpsGameLog();
  // The shared fake answers every entry; the real log is partitioned by game.
  log.entriesFor = vi.fn(async (gameId: string) =>
    log.entries.filter((entry) => entry['game_id'] === gameId),
  ) as unknown as typeof log.entriesFor;
  const config = fakeGameConfig({
    'rps.leaderboard': { size: 100, minGames: 1 },
    'rps.badge_thresholds': { hotStreakWins: 2, veteranGames: 10 },
    'rps.cheat_rules': { minCommitMs: 500, minFastCycles: 2 },
    'rps.cheat_report_reason': 'rps_cheating',
    'rps.stats_lookback_days': 2,
  });
  const order: string[] = [];
  const standings = new RpsStandingsService(
    store as unknown as RpsStandingsStore,
    games as unknown as RpsGameStore,
    config as unknown as ConfigStore,
    new FakeHeartbeat() as unknown as GameHeartbeatService,
    profiles,
    undefined,
    undefined,
    badges,
  );
  const cheats = new RpsCheatScanService(
    store as unknown as RpsStandingsStore,
    log as unknown as RpsGameLogService,
    config as unknown as ConfigStore,
    trust,
  );
  // Record the order the steps are reached in, through the seams each one writes.
  const saveStats = store.saveStats.getMockImplementation()!;
  store.saveStats.mockImplementation(async (stats) => {
    order.push('stats');
    return saveStats(stats);
  });
  const replaceBoard = store.replaceBoard.getMockImplementation()!;
  store.replaceBoard.mockImplementation(async (...args) => {
    order.push('boards');
    return replaceBoard(...args);
  });
  const setEarned = badges.setEarned.getMockImplementation()!;
  badges.setEarned.mockImplementation(async (...args) => {
    order.push('badges');
    return setEarned(...args);
  });
  const open = trust.open.getMockImplementation()!;
  trust.open.mockImplementation(async (input) => {
    order.push('scan');
    return open(input);
  });

  const processor = new GameStandingsProcessor(
    new FakeQueues() as unknown as QueueService,
    standings,
    cheats,
  );
  return { processor, games, store, profiles, badges, trust, log, order };
}

function seed(games: FakeRpsGameStore, log: FakeRpsGameLog) {
  games.seed(
    gameRow({
      id: GAME_A,
      state: 'Finished',
      currentCycle: 2,
      winnerId: CHALLENGER,
      score: { challenger: 2, challengee: 0 },
      decidedAt: new Date('2026-09-17T09:00:00.000Z'),
    }),
  );
  games.seed(
    gameRow({
      id: GAME_B,
      eventId: '9a222222-0000-4000-8000-00000000000b',
      state: 'Finished',
      currentCycle: 3,
      winnerId: CHALLENGER,
      forfeitedBy: CHALLENGEE,
      score: { challenger: 2, challengee: 1 },
      decidedAt: new Date('2026-09-17T10:00:00.000Z'),
    }),
  );
  // Game B's log: the challengee forged a reveal in cycle 2.
  log.entries.push(
    {
      kind: 'cycle_opened',
      seq: 1,
      game_id: GAME_B,
      cycle_no: 1,
      logged_at: new Date('2026-09-17T09:30:00.000Z'),
    },
    {
      kind: 'commit',
      seq: 2,
      game_id: GAME_B,
      cycle_no: 1,
      seat: 'challenger',
      actor_id: CHALLENGER,
      logged_at: new Date('2026-09-17T09:31:00.000Z'),
    },
    {
      kind: 'cycle_opened',
      seq: 3,
      game_id: GAME_B,
      cycle_no: 2,
      logged_at: new Date('2026-09-17T09:40:00.000Z'),
    },
    {
      kind: 'reveal_rejected',
      seq: 4,
      game_id: GAME_B,
      cycle_no: 2,
      seat: 'challengee',
      actor_id: CHALLENGEE,
      logged_at: new Date('2026-09-17T09:45:00.000Z'),
    },
  );
}

const job = (name: string): Job<unknown> =>
  ({ name, id: 'job-1', data: {} }) as unknown as Job<unknown>;

describe('the nightly aggregation job', () => {
  it('recomputes every player, builds the boards, sets the badges and scans — in that order', async () => {
    const { processor, games, store, badges, trust, log, order } = build();
    seed(games, log);

    const summary = await processor.nightly(NOW);

    expect(summary.players).toBe(2);
    expect(store.stats.get(CHALLENGER)).toMatchObject({
      played: 2,
      wins: 2,
      bestStreak: 2,
      forfeitsTaken: 1,
    });
    expect(store.stats.get(CHALLENGEE)).toMatchObject({
      played: 2,
      losses: 2,
      forfeitsGiven: 1,
      bestStreak: 0,
    });

    expect(summary.boards).toStrictEqual({ boards: 2, players: 2, hidden: 0 });
    const allTime = await store.board({ period: 'all_time', periodKey: 'all', region: null });
    expect(allTime?.entries.map((row) => [row.rank, row.userId, row.wins])).toEqual([
      [1, CHALLENGER, 2],
      [2, CHALLENGEE, 0],
    ]);

    expect(summary.badges).toStrictEqual({ granted: 2, revoked: 0, unchanged: 4 });
    expect(badges.held).toEqual(
      new Set([`${CHALLENGER}:rps_first_win`, `${CHALLENGER}:rps_hot_streak`]),
    );

    expect(summary.scan).toStrictEqual({ games: 2, findings: 1, filed: 1 });
    expect(store.cheats).toHaveLength(1);
    expect(store.cheats[0]).toMatchObject({
      gameId: GAME_B,
      userId: CHALLENGEE,
      kind: 'mismatched_reveal',
      caseId: 'case-1',
    });
    expect(trust.opened[0]).toMatchObject({
      entityType: 'user',
      entityId: CHALLENGEE,
      reason: 'rps_cheating',
      detector: 'rps.cheat_scan',
    });

    // Each step is reached only after the one before it has finished.
    const firstIndex = (step: string) => order.indexOf(step);
    const lastIndex = (step: string) => order.lastIndexOf(step);
    expect(lastIndex('stats')).toBeLessThan(firstIndex('boards'));
    expect(lastIndex('boards')).toBeLessThan(firstIndex('badges'));
    expect(lastIndex('badges')).toBeLessThan(firstIndex('scan'));
  });

  it('is idempotent: a second run writes the same rows and files nothing twice', async () => {
    const { processor, games, store, trust, log } = build();
    seed(games, log);
    const first = await processor.nightly(NOW);
    const statsAfterFirst = structuredClone([...store.stats.entries()]);
    const second = await processor.nightly(NOW);

    expect(second.players).toBe(first.players);
    expect([...store.stats.entries()]).toEqual(statsAfterFirst);
    expect(second.scan).toStrictEqual({ games: 2, findings: 0, filed: 0 });
    expect(trust.open).toHaveBeenCalledTimes(1);
    expect(store.cheats).toHaveLength(1);
  });

  it('runs the nightly and the rebuild by name, and fails a name it does not know', async () => {
    const { processor, games, store, log } = build();
    seed(games, log);

    const handle = (
      processor as unknown as { handle(job: Job<unknown>): Promise<unknown> }
    ).handle.bind(processor);
    await handle(job('nightly'));
    expect(store.boards.size).toBe(2);

    store.boards.clear();
    await handle(job('leaderboards'));
    expect(store.boards.size).toBe(2);

    await expect(handle(job('something-else'))).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('keeps a filing failure as a row with no case rather than losing the finding', async () => {
    const { processor, games, store, trust, log } = build();
    seed(games, log);
    trust.broken = true;
    const summary = await processor.nightly(NOW);
    expect(summary.scan).toStrictEqual({ games: 2, findings: 1, filed: 0 });
    expect(store.cheats[0]?.caseId).toBeNull();
  });
});
