/**
 * `RpsStandingsService` — `RPS-7` (P64 · TASK-064). TASK-064's second
 * acceptance criterion, **"leaderboard exclusion test"**, is the second
 * `describe`.
 *
 * What is under test is what the service decides about *people*: who is
 * listed, on which board, and what happens when the module that owns those
 * answers is absent or failing. The arithmetic is the contracts' and is
 * property-tested there.
 */

import {
  RpsHistoryPageSchema,
  RpsLeaderboardSchema,
  RpsPlayerStatsSchema,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { RpsStandingsService } from '../../../src/modules/game/standings/rps-standings.service.js';
import type { RpsStandingsStore } from '../../../src/modules/game/standings/rps-standings.store.js';
import type { RpsGameStore } from '../../../src/modules/game/rps-game.store.js';
import type { GameHeartbeatService } from '../../../src/modules/game/outage/game-heartbeat.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import {
  CHALLENGEE,
  CHALLENGER,
  EVENT_ID,
  FakeHeartbeat,
  FakeRpsGameStore,
  fakeGameConfig,
  gameRow,
} from './support/game-fakes.js';
import {
  FakeEarnedBadges,
  FakeLeaderboardProfiles,
  FakeStandingsStore,
} from './support/standings-fakes.js';

const NOW = new Date('2026-09-17T12:00:00.000Z');
const THIRD = '9a555555-0000-4000-8000-000000000003';
const decided = (hour: number) => new Date(Date.UTC(2026, 8, 17, hour));

type Overrides = Parameters<typeof gameRow>[0];

function finished(id: string, overrides: Overrides): Overrides {
  return { id, state: 'Finished', currentCycle: 2, ...overrides };
}

function build(
  options: { profiles?: FakeLeaderboardProfiles | null; config?: Record<string, unknown> } = {},
) {
  const games = new FakeRpsGameStore();
  const store = new FakeStandingsStore(games);
  const profiles =
    options.profiles === undefined ? new FakeLeaderboardProfiles() : options.profiles;
  const badges = new FakeEarnedBadges();
  const config = fakeGameConfig({
    'rps.leaderboard': { size: 100, minGames: 1 },
    'rps.badge_thresholds': { hotStreakWins: 2, veteranGames: 3 },
    ...options.config,
  });
  const names = {
    displayNamesOf: async (ids: readonly string[]) =>
      new Map(
        ids.map((id) => [id, id === CHALLENGER ? 'Ada' : id === CHALLENGEE ? 'Ravi' : 'Kim']),
      ),
  };
  const events = {
    titlesFor: async (ids: readonly string[]) => new Map(ids.map((id) => [id, 'Ramen night'])),
  };
  const service = new RpsStandingsService(
    store as unknown as RpsStandingsStore,
    games as unknown as RpsGameStore,
    config as unknown as ConfigStore,
    new FakeHeartbeat() as unknown as GameHeartbeatService,
    profiles ?? undefined,
    names,
    events as never,
    badges,
  );
  return { service, games, store, profiles: profiles as FakeLeaderboardProfiles, badges };
}

/** Three finished games: A beats B twice (once by B's forfeit), C beats A once. */
function seedThree(games: FakeRpsGameStore) {
  games.seed(
    gameRow(
      finished('9a111111-0000-4000-8000-00000000000a', {
        winnerId: CHALLENGER,
        score: { challenger: 2, challengee: 0 },
        decidedAt: decided(8),
      }),
    ),
  );
  games.seed(
    gameRow(
      finished('9a111111-0000-4000-8000-00000000000b', {
        eventId: '9a222222-0000-4000-8000-00000000000b',
        winnerId: CHALLENGER,
        forfeitedBy: CHALLENGEE,
        score: { challenger: 2, challengee: 0 },
        decidedAt: decided(9),
      }),
    ),
  );
  games.seed(
    gameRow(
      finished('9a111111-0000-4000-8000-00000000000c', {
        eventId: '9a222222-0000-4000-8000-00000000000c',
        challengerId: THIRD,
        challengeeId: CHALLENGER,
        winnerId: THIRD,
        score: { challenger: 2, challengee: 1 },
        decidedAt: decided(10),
      }),
    ),
  );
}

describe('statistics and history', () => {
  it('recomputes a player from rows, and answers the same row on a second run', async () => {
    const { service, store, games } = build();
    seedThree(games);

    const [first] = await service.recomputeFor([CHALLENGER], NOW);
    const [second] = await service.recomputeFor([CHALLENGER], NOW);
    expect(first).toStrictEqual(second);
    expect(RpsPlayerStatsSchema.parse(first)).toMatchObject({
      played: 3,
      wins: 2,
      losses: 1,
      forfeitsTaken: 1,
      forfeitsGiven: 0,
      currentStreak: 0,
      bestStreak: 2,
    });
    expect(store.saveStats).toHaveBeenCalledTimes(2);
  });

  it('computes a fresh row for a player the job has not reached, and reads the stored one after', async () => {
    const { service, store, games } = build();
    seedThree(games);
    const fresh = await service.statsFor(CHALLENGEE, NOW);
    expect(fresh).toMatchObject({ played: 2, losses: 2, forfeitsGiven: 1 });
    expect(store.stats.has(CHALLENGEE)).toBe(true);
    expect(await service.statsFor(CHALLENGEE, NOW)).toStrictEqual(fresh);
  });

  it('lists finished games newest first from the caller’s seat, parsed by the wire schema', async () => {
    const { service, games } = build();
    seedThree(games);
    games.seedCycle({
      gameId: '9a111111-0000-4000-8000-00000000000c',
      cycleNo: 1,
      p1Reveal: 'rock',
      p2Reveal: 'scissors',
      result: { kind: 'played', winner: 'challenger', reason: 'played' },
      resolvedAt: decided(10),
    });

    const page = RpsHistoryPageSchema.parse(await service.historyFor(CHALLENGER, { limit: 2 }));
    expect(page.items.map((item) => item.gameId)).toEqual([
      '9a111111-0000-4000-8000-00000000000c',
      '9a111111-0000-4000-8000-00000000000b',
    ]);
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).not.toBeNull();

    const lost = page.items[0]!;
    expect(lost).toMatchObject({
      seat: 'challengee',
      scores: { me: 1, opponent: 2 },
      opponent: { name: 'Kim' },
      eventTitle: 'Ramen night',
      finalResult: { outcome: 'loss', myPercent: 100, opponentPercent: 0 },
    });
    expect(lost.cycles[0]).toStrictEqual({
      cycleNo: 1,
      myPick: 'scissors',
      opponentPick: 'rock',
      outcome: 'loss',
      reason: 'played',
    });

    const rest = await service.historyFor(CHALLENGER, {
      limit: 2,
      cursor: page.nextCursor ?? undefined,
    });
    expect(rest.items.map((item) => item.gameId)).toEqual(['9a111111-0000-4000-8000-00000000000a']);
    expect(rest.hasMore).toBe(false);
    expect(rest.nextCursor).toBeNull();
  });

  it('treats a tampered cursor as the first page rather than a query', async () => {
    const { service, games } = build();
    seedThree(games);
    const page = await service.historyFor(CHALLENGER, { limit: 10, cursor: 'not-a-cursor' });
    expect(page.items).toHaveLength(3);
  });
});

describe('leaderboard exclusion (TASK-064 acceptance)', () => {
  it('lists nobody who opted out, and tells them so when they look', async () => {
    const { service, profiles, games } = build();
    seedThree(games);
    profiles.hidden.add(CHALLENGER);

    await service.rebuildLeaderboards(NOW);
    const board = RpsLeaderboardSchema.parse(
      await service.leaderboard({ period: 'all_time', region: null }, CHALLENGER, NOW),
    );
    expect(board.entries.map((row) => row.userId)).not.toContain(CHALLENGER);
    // A player with no win still ranks (played ≥ minGames), last.
    expect(board.entries.map((row) => row.userId)).toEqual([THIRD, CHALLENGEE]);
    expect(board.viewer).toStrictEqual({ rank: null, hidden: true, region: null });

    const other = await service.leaderboard({ period: 'all_time', region: null }, THIRD, NOW);
    expect(other.viewer).toStrictEqual({ rank: 1, hidden: false, region: null });
  });

  it('hides everyone when the profile port is absent — a worker without it publishes no name', async () => {
    const { service, games, store } = build({ profiles: null });
    seedThree(games);
    const summary = await service.rebuildLeaderboards(NOW);
    expect(summary).toStrictEqual({ boards: 2, players: 0, hidden: 3 });
    for (const { entries } of store.boards.values()) expect(entries).toEqual([]);
  });

  it('hides everyone the port could not answer for', async () => {
    const { service, games, profiles, store } = build();
    seedThree(games);
    profiles.broken = true;
    await service.rebuildLeaderboards(NOW);
    for (const { entries, board } of store.boards.values()) {
      expect(entries).toEqual([]);
      expect(board.hiddenCount).toBe(3);
    }
  });

  it('builds a country board for each listed player’s home, and the global one for everybody', async () => {
    const { service, games, profiles } = build();
    seedThree(games);
    profiles.regions.set(CHALLENGER, 'US');
    profiles.regions.set(THIRD, 'CA');
    // The challengee has no home location: global board only.

    const summary = await service.rebuildLeaderboards(NOW);
    // all_time: global + US + CA; weekly: the same three (every game is this week).
    expect(summary.boards).toBe(6);

    const global = await service.leaderboard({ period: 'all_time', region: null }, CHALLENGER, NOW);
    expect(global.entries.map((row) => [row.rank, row.userId])).toEqual([
      [1, CHALLENGER],
      [2, THIRD],
      [3, CHALLENGEE],
    ]);
    expect(global.viewer).toStrictEqual({ rank: 1, hidden: false, region: 'US' });

    const us = await service.leaderboard({ period: 'all_time', region: 'US' }, CHALLENGER, NOW);
    expect(us.entries.map((row) => row.userId)).toEqual([CHALLENGER]);
    const ca = await service.leaderboard({ period: 'all_time', region: 'CA' }, CHALLENGER, NOW);
    expect(ca.entries.map((row) => row.userId)).toEqual([THIRD]);
    expect(ca.viewer.rank).toBeNull();
  });

  it('drops a regional board whose last listed player is now hidden', async () => {
    const { service, games, profiles, store } = build();
    seedThree(games);
    profiles.regions.set(THIRD, 'CA');
    await service.rebuildLeaderboards(NOW);
    expect(
      await store.board({ period: 'all_time', periodKey: 'all', region: 'CA' }),
    ).not.toBeNull();

    profiles.hidden.add(THIRD);
    await service.rebuildLeaderboards(NOW);
    expect(await store.board({ period: 'all_time', periodKey: 'all', region: 'CA' })).toBeNull();
    const ca = await service.leaderboard({ period: 'all_time', region: 'CA' }, THIRD, NOW);
    expect(ca.computedAt).toBeNull();
    expect(ca.entries).toEqual([]);
  });

  it('respects minGames and leaves a never-listed board as null computedAt', async () => {
    const { service, games } = build({ config: { 'rps.leaderboard': { size: 100, minGames: 3 } } });
    seedThree(games);
    await service.rebuildLeaderboards(NOW);
    const board = await service.leaderboard({ period: 'all_time', region: null }, CHALLENGER, NOW);
    expect(board.entries.map((row) => row.userId)).toEqual([CHALLENGER]);
    const never = await service.leaderboard({ period: 'all_time', region: 'FR' }, CHALLENGER, NOW);
    expect(never.computedAt).toBeNull();
    expect(never.entries).toEqual([]);
  });

  it('counts only the week’s games on the weekly board', async () => {
    const { service, games } = build();
    seedThree(games);
    games.seed(
      gameRow(
        finished('9a111111-0000-4000-8000-00000000000d', {
          eventId: '9a222222-0000-4000-8000-00000000000d',
          challengerId: CHALLENGEE,
          challengeeId: THIRD,
          winnerId: CHALLENGEE,
          score: { challenger: 2, challengee: 0 },
          decidedAt: new Date('2026-08-01T10:00:00.000Z'),
        }),
      ),
    );
    await service.rebuildLeaderboards(NOW);
    const weekly = await service.leaderboard({ period: 'weekly', region: null }, CHALLENGEE, NOW);
    expect(weekly.periodKey).toBe('2026-W38');
    expect(weekly.entries.map((row) => row.userId)).toEqual([CHALLENGER, THIRD, CHALLENGEE]);
    const allTime = await service.leaderboard(
      { period: 'all_time', region: null },
      CHALLENGEE,
      NOW,
    );
    // All time the challengee has August's win: one win over three games, behind THIRD's one over one.
    expect(allTime.entries.map((row) => row.userId)).toEqual([CHALLENGER, THIRD, CHALLENGEE]);
  });
});

describe('badges', () => {
  it('sets every RPS key both ways through the port and never overrides an administrator', async () => {
    const { service, games, badges } = build();
    seedThree(games);
    await service.recomputeAll(NOW);
    badges.adminDecided.add(`${CHALLENGER}:rps_veteran`);

    const first = await service.awardBadges();
    // Challenger: first win yes, streak 2 ≥ 2 yes, played 3 ≥ 3 admin-decided → unchanged.
    // Third: first win yes. Challengee: nothing.
    expect(first).toStrictEqual({ granted: 3, revoked: 0, unchanged: 6 });
    expect(badges.held).toEqual(
      new Set([
        `${CHALLENGER}:rps_first_win`,
        `${CHALLENGER}:rps_hot_streak`,
        `${THIRD}:rps_first_win`,
      ]),
    );
    expect(badges.calls.every((call) => call.reason.startsWith('rps.badge_thresholds'))).toBe(true);

    const again = await service.awardBadges();
    expect(again).toStrictEqual({ granted: 0, revoked: 0, unchanged: 9 });
  });

  it('revokes a badge a raised threshold no longer earns', async () => {
    const { service, games, badges } = build();
    seedThree(games);
    await service.recomputeAll(NOW);
    await service.awardBadges();
    expect(badges.held.has(`${CHALLENGER}:rps_hot_streak`)).toBe(true);

    const stricter = build({
      config: { 'rps.badge_thresholds': { hotStreakWins: 5, veteranGames: 3 } },
    });
    seedThree(stricter.games);
    await stricter.service.recomputeAll(NOW);
    stricter.badges.held.add(`${CHALLENGER}:rps_hot_streak`);
    const summary = await stricter.service.awardBadges();
    expect(summary.revoked).toBe(1);
    expect(stricter.badges.held.has(`${CHALLENGER}:rps_hot_streak`)).toBe(false);
  });
});

describe('admin reads', () => {
  it('lists live games with the open cycle’s deadline and the heartbeat', async () => {
    const { service, games } = build();
    games.seed(gameRow({ state: 'InProgress', currentCycle: 1, startedAt: decided(9) }));
    games.seedCycle({ gameId: gameRow().id, cycleNo: 1, closesAt: decided(10) });
    const rooms = await service.adminRooms();
    expect(rooms.total).toBe(1);
    expect(rooms.items[0]).toMatchObject({
      gameId: gameRow().id,
      eventId: EVENT_ID,
      state: 'InProgress',
      currentCycle: 1,
      cycleClosesAt: decided(10).toISOString(),
    });
  });
});
