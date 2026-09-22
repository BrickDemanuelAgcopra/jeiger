/**
 * In-memory stand-ins for `RPS-7`'s store and ports (P64). The store fake
 * derives `outcomesFor` from seeded `rps_games` rows exactly as the SQL does,
 * so the tests exercise the same "recompute from rows" contract the real
 * store answers; the boards and the cheat feed are plain maps.
 */

import { vi } from 'vitest';
import type {
  AdminRpsResultFilter,
  BadgeKey,
  LeaderboardPeriod,
  RpsGameOutcomeRecord,
  RpsPlayerStats,
} from '@jeiger/contracts';

import type { RpsGameRow } from '../../../../src/modules/game/entities/rps-game.entity.js';
import type {
  RpsCheatReportRow,
  RpsLeaderboardEntryRow,
  RpsLeaderboardRow,
  RpsPlayerStatsRow,
} from '../../../../src/modules/game/entities/rps-standings.entity.js';
import type {
  BoardEntry,
  BoardKey,
  HistoryCursor,
  HistoryPage,
  NewCheatReport,
} from '../../../../src/modules/game/standings/rps-standings.store.js';
import { regionKeyOf } from '../../../../src/modules/game/standings/rps-standings.store.js';
import type { LeaderboardProfilesPort } from '../../../../src/modules/profile/privacy/leaderboard-profiles.port.js';
import type { TrustDetectionInput } from '../../../../src/modules/trust/detections/trust-detections.port.js';
import type { FakeRpsGameStore } from './game-fakes.js';

const boardKey = (key: BoardKey): string =>
  `${key.period}|${key.periodKey}|${regionKeyOf(key.region)}`;

export class FakeStandingsStore {
  readonly stats = new Map<string, RpsPlayerStatsRow>();
  readonly boards = new Map<
    string,
    { board: RpsLeaderboardRow; entries: RpsLeaderboardEntryRow[] }
  >();
  readonly cheats: RpsCheatReportRow[] = [];
  private nextCheatId = 1;

  constructor(private readonly games: FakeRpsGameStore) {}

  private get rows(): RpsGameRow[] {
    return [...this.games.games.values()];
  }

  async historyFor(
    userId: string,
    cursor: HistoryCursor | null,
    limit: number,
  ): Promise<HistoryPage> {
    let rows = this.rows
      .filter((game) => game.challengerId === userId || game.challengeeId === userId)
      .filter(
        (game) =>
          game.decidedAt !== null && game.state !== 'Created' && game.state !== 'InProgress',
      )
      .toSorted(
        (a, b) =>
          (b.decidedAt as Date).getTime() - (a.decidedAt as Date).getTime() ||
          b.id.localeCompare(a.id),
      );
    if (cursor !== null) {
      const at = new Date(cursor.decidedAt).getTime();
      rows = rows.filter(
        (game) =>
          (game.decidedAt as Date).getTime() < at ||
          ((game.decidedAt as Date).getTime() === at && game.id < cursor.gameId),
      );
    }
    const page = rows.slice(0, limit);
    const cyclesByGame = new Map<string, typeof this.games.cycles>();
    for (const game of page) {
      cyclesByGame.set(
        game.id,
        this.games.cycles.filter((cycle) => cycle.gameId === game.id && cycle.resolvedAt !== null),
      );
    }
    return { games: page, cyclesByGame, hasMore: rows.length > limit };
  }

  async playerIds(): Promise<string[]> {
    return [...new Set(this.rows.flatMap((game) => [game.challengerId, game.challengeeId]))];
  }

  async outcomesFor(
    userId: string,
    window: { since: Date | null; until: Date | null } = { since: null, until: null },
  ): Promise<RpsGameOutcomeRecord[]> {
    return this.rows
      .filter((game) => game.challengerId === userId || game.challengeeId === userId)
      .filter(
        (game) =>
          (game.state === 'Finished' || game.state === 'Fallback') && game.decidedAt !== null,
      )
      .filter((game) => window.since === null || (game.decidedAt as Date) >= window.since)
      .filter((game) => window.until === null || (game.decidedAt as Date) < window.until)
      .map((game) => ({
        gameId: game.id,
        decidedAt: game.decidedAt as Date,
        outcome:
          game.state === 'Fallback' || game.winnerId === null
            ? 'fallback'
            : game.winnerId === userId
              ? 'win'
              : 'loss',
        byForfeit: game.forfeitedBy !== null,
      }));
  }

  saveStats = vi.fn(async (stats: RpsPlayerStats) => {
    this.stats.set(stats.userId, {
      ...stats,
      lastPlayedAt: stats.lastPlayedAt === null ? null : new Date(stats.lastPlayedAt),
      computedAt: new Date(stats.computedAt),
    });
  });

  async statsFor(userId: string): Promise<RpsPlayerStatsRow | null> {
    return this.stats.get(userId) ?? null;
  }

  async allStats(): Promise<RpsPlayerStatsRow[]> {
    return [...this.stats.values()];
  }

  replaceBoard = vi.fn(
    async (
      key: BoardKey,
      entries: readonly BoardEntry[],
      counts: { hiddenCount: number; eligibleCount: number },
      computedAt: Date,
    ) => {
      const regionKey = regionKeyOf(key.region);
      this.boards.set(boardKey(key), {
        board: { period: key.period, periodKey: key.periodKey, regionKey, computedAt, ...counts },
        entries: entries.map((entry) => ({
          period: key.period,
          periodKey: key.periodKey,
          regionKey,
          ...entry,
        })),
      });
    },
  );

  async deleteBoardsNotIn(
    period: LeaderboardPeriod,
    periodKey: string,
    regionKeys: readonly string[],
  ): Promise<number> {
    let removed = 0;
    for (const [id, entry] of this.boards) {
      const { board } = entry;
      if (
        board.period === period &&
        board.periodKey === periodKey &&
        !regionKeys.includes(board.regionKey)
      ) {
        this.boards.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  async board(key: BoardKey) {
    return this.boards.get(boardKey(key)) ?? null;
  }

  async boardsFor(period: LeaderboardPeriod, periodKey: string): Promise<RpsLeaderboardRow[]> {
    return [...this.boards.values()]
      .map((entry) => entry.board)
      .filter((board) => board.period === period && board.periodKey === periodKey)
      .toSorted((a, b) => a.regionKey.localeCompare(b.regionKey));
  }

  async endedGames(
    _filter: AdminRpsResultFilter,
    _userId: string | undefined,
    limit: number,
    offset: number,
  ) {
    const items = this.rows.filter(
      (game) => game.state !== 'Created' && game.state !== 'InProgress',
    );
    return { items: items.slice(offset, offset + limit), total: items.length };
  }

  async gamesDecidedSince(since: Date): Promise<RpsGameRow[]> {
    return this.rows
      .filter((game) => game.decidedAt !== null && (game.decidedAt as Date) >= since)
      .filter((game) => game.state !== 'Created' && game.state !== 'InProgress');
  }

  recordCheat = vi.fn(async (report: NewCheatReport): Promise<RpsCheatReportRow | null> => {
    const duplicate = this.cheats.some(
      (row) =>
        row.gameId === report.gameId && row.userId === report.userId && row.kind === report.kind,
    );
    if (duplicate) return null;
    const row: RpsCheatReportRow = { id: `cheat-${this.nextCheatId++}`, ...report };
    this.cheats.push(row);
    return row;
  });

  attachCase = vi.fn(async (id: string, caseId: string) => {
    const row = this.cheats.find((entry) => entry.id === id);
    if (row !== undefined && row.caseId === null) row.caseId = caseId;
  });

  async cheatReports(
    filter: { kind?: string | undefined; userId?: string | undefined },
    limit: number,
    offset: number,
  ) {
    const items = this.cheats.filter(
      (row) =>
        (filter.kind === undefined || row.kind === filter.kind) &&
        (filter.userId === undefined || row.userId === filter.userId),
    );
    return { items: items.slice(offset, offset + limit), total: items.length };
  }

  async eraseFor(userId: string): Promise<Record<string, number>> {
    const stats = this.stats.delete(userId) ? 1 : 0;
    let entries = 0;
    for (const board of this.boards.values()) {
      const before = board.entries.length;
      board.entries = board.entries.filter((entry) => entry.userId !== userId);
      entries += before - board.entries.length;
    }
    const before = this.cheats.length;
    const kept = this.cheats.filter((row) => row.userId !== userId);
    this.cheats.splice(0, this.cheats.length, ...kept);
    return {
      rps_player_stats: stats,
      rps_leaderboard_entries: entries,
      rps_cheat_reports: before - kept.length,
    };
  }

  async gamesOf(userId: string): Promise<RpsGameRow[]> {
    return this.rows.filter((game) => game.challengerId === userId || game.challengeeId === userId);
  }
}

/** `LEADERBOARD_PROFILES` as a map of who is hidden and where they live. */
export class FakeLeaderboardProfiles implements LeaderboardProfilesPort {
  readonly hidden = new Set<string>();
  readonly regions = new Map<string, string>();
  /** When set, `hiddenAmong` throws — the outage case. */
  broken = false;

  hiddenAmong = vi.fn(async (userIds: readonly string[]): Promise<ReadonlySet<string>> => {
    if (this.broken) throw new Error('profile is unreachable');
    return new Set(userIds.filter((id) => this.hidden.has(id)));
  });

  regionsOf = vi.fn(async (userIds: readonly string[]): Promise<ReadonlyMap<string, string>> => {
    return new Map(
      userIds.flatMap((id) =>
        this.regions.has(id) ? [[id, this.regions.get(id) as string] as const] : [],
      ),
    );
  });
}

/** `EARNED_BADGES` as a record of what the engine set. */
export class FakeEarnedBadges {
  readonly calls: { userId: string; badgeKey: string; earned: boolean; reason: string }[] = [];
  /** Keys an administrator decided by hand — the port answers `unchanged` for them. */
  readonly adminDecided = new Set<string>();
  readonly held = new Set<string>();

  setEarned = vi.fn(async (userId: string, badgeKey: string, earned: boolean, reason: string) => {
    this.calls.push({ userId, badgeKey, earned, reason });
    const key = `${userId}:${badgeKey}`;
    if (this.adminDecided.has(key)) return 'unchanged' as const;
    const had = this.held.has(key);
    if (earned && !had) {
      this.held.add(key);
      return 'granted' as const;
    }
    if (!earned && had) {
      this.held.delete(key);
      return 'revoked' as const;
    }
    return 'unchanged' as const;
  });

  /** P85c's read. The RPS engine has no hysteresis and never asks. */
  heldAmong = vi.fn(async (userId: string, badgeKeys: readonly BadgeKey[]) =>
    badgeKeys.filter((key) => this.held.has(`${userId}:${key}`)),
  );
}

/** `TRUST_DETECTIONS` as a record of what was filed. */
export class FakeTrustDetections {
  readonly opened: TrustDetectionInput[] = [];
  broken = false;

  open = vi.fn(async (input: TrustDetectionInput) => {
    if (this.broken) throw new Error('trust is unreachable');
    this.opened.push(input);
    return { caseId: `case-${this.opened.length}`, opened: true };
  });
}
