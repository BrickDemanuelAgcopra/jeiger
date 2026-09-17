/**
 * The only code that reads or writes `rps_player_stats`, `rps_leaderboards`,
 * `rps_leaderboard_entries` and `rps_cheat_reports`, and the module's own
 * reads of `rps_games` for history and aggregation (`RPS-7`; P64, ADR-072).
 *
 * Two rules:
 *
 * **A board is replaced as a whole.** `replaceBoard` deletes the board row —
 * which cascades its entries — and inserts the next set inside one
 * transaction, so a reader either sees yesterday's board or today's and never
 * a rank 1 from one and a rank 2 from the other.
 *
 * **Stats are upserted from a recomputation, never bumped.** `saveStats` takes
 * the whole row `statsFromOutcomes` produced; there is no `increment` here on
 * purpose (the contracts file's rule 1).
 */

import { Injectable } from '@nestjs/common';
import {
  DataSource,
  In,
  IsNull,
  LessThan,
  MoreThanOrEqual,
  Not,
  type EntityManager,
} from 'typeorm';
import {
  RPS_GAME_STATES,
  type AdminRpsResultFilter,
  type LeaderboardPeriod,
  type RpsCheatKind,
  type RpsGameOutcomeRecord,
  type RpsPlayerStats,
  type RpsGameState,
} from '@jeiger/contracts';

import { RpsCycleRow, RpsGameRow } from '../entities/rps-game.entity.js';
import {
  GLOBAL_REGION_KEY,
  RpsCheatReportRow,
  RpsLeaderboardEntryRow,
  RpsLeaderboardRow,
  RpsPlayerStatsRow,
} from '../entities/rps-standings.entity.js';

/** A player's finished games, newest decided first, keyed for a cursor. */
export interface HistoryPage {
  readonly games: RpsGameRow[];
  readonly cyclesByGame: ReadonlyMap<string, RpsCycleRow[]>;
  readonly hasMore: boolean;
}

export interface HistoryCursor {
  readonly decidedAt: string;
  readonly gameId: string;
}

export interface BoardEntry {
  readonly rank: number;
  readonly userId: string;
  readonly wins: number;
  readonly played: number;
  readonly winRatePct: number;
}

export interface BoardKey {
  readonly period: LeaderboardPeriod;
  readonly periodKey: string;
  /** ISO country, or `null` for the global board. */
  readonly region: string | null;
}

export interface NewCheatReport {
  readonly gameId: string;
  readonly userId: string;
  readonly kind: RpsCheatKind;
  readonly detail: string;
  readonly caseId: string | null;
  readonly detectedAt: Date;
}

/** The states a game has *ended* in — what history lists and stats count. */
const ENDED_STATES: readonly RpsGameState[] = RPS_GAME_STATES.filter(
  (state) => state === 'Finished' || state === 'Fallback' || state === 'Cancelled',
);

export function regionKeyOf(region: string | null): string {
  return region === null ? GLOBAL_REGION_KEY : region.toUpperCase();
}

export function regionOfKey(regionKey: string): string | null {
  return regionKey === GLOBAL_REGION_KEY ? null : regionKey;
}

@Injectable()
export class RpsStandingsStore {
  constructor(private readonly dataSource: DataSource) {}

  /* ------------------------------------------------------------ history */

  async historyFor(
    userId: string,
    cursor: HistoryCursor | null,
    limit: number,
  ): Promise<HistoryPage> {
    const query = this.dataSource
      .getRepository(RpsGameRow)
      .createQueryBuilder('game')
      .where('(game.challenger_id = :userId OR game.challengee_id = :userId)', { userId })
      .andWhere('game.state IN (:...states)', { states: ENDED_STATES })
      .andWhere('game.decided_at IS NOT NULL')
      .orderBy('game.decided_at', 'DESC')
      .addOrderBy('game.id', 'DESC')
      .take(limit + 1);

    if (cursor !== null) {
      query.andWhere(
        '(game.decided_at < :decidedAt OR (game.decided_at = :decidedAt AND game.id < :gameId))',
        { decidedAt: new Date(cursor.decidedAt), gameId: cursor.gameId },
      );
    }

    const rows = await query.getMany();
    const games = rows.slice(0, limit);
    const cycles =
      games.length === 0
        ? []
        : await this.dataSource.getRepository(RpsCycleRow).find({
            where: { gameId: In(games.map((game) => game.id)), resolvedAt: Not(IsNull()) },
            order: { gameId: 'ASC', cycleNo: 'ASC' },
          });

    const cyclesByGame = new Map<string, RpsCycleRow[]>();
    for (const cycle of cycles) {
      const list = cyclesByGame.get(cycle.gameId) ?? [];
      list.push(cycle);
      cyclesByGame.set(cycle.gameId, list);
    }

    return { games, cyclesByGame, hasMore: rows.length > limit };
  }

  /* -------------------------------------------------------- aggregation */

  /** Every account that has ever sat in a game — the population the job recomputes. */
  async playerIds(): Promise<string[]> {
    const rows: { user_id: string }[] = await this.dataSource.query(
      `SELECT DISTINCT user_id FROM (
         SELECT challenger_id AS user_id FROM rps_games
         UNION ALL
         SELECT challengee_id AS user_id FROM rps_games
       ) players`,
    );
    return rows.map((row) => row.user_id);
  }

  /**
   * One player's finished games as `statsFromOutcomes` reads them, optionally
   * bounded to `[since, until)` by `decided_at` for a period board.
   */
  async outcomesFor(
    userId: string,
    window: { readonly since: Date | null; readonly until: Date | null } = {
      since: null,
      until: null,
    },
  ): Promise<RpsGameOutcomeRecord[]> {
    const query = this.dataSource
      .getRepository(RpsGameRow)
      .createQueryBuilder('game')
      .where('(game.challenger_id = :userId OR game.challengee_id = :userId)', { userId })
      .andWhere('game.state IN (:...states)', {
        states: ENDED_STATES.filter((state) => state !== 'Cancelled'),
      })
      .andWhere('game.decided_at IS NOT NULL');
    if (window.since !== null) {
      query.andWhere('game.decided_at >= :since', { since: window.since });
    }
    if (window.until !== null) {
      query.andWhere('game.decided_at < :until', { until: window.until });
    }
    const games = await query.getMany();

    return games.map((game) => ({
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

  async saveStats(stats: RpsPlayerStats, manager?: EntityManager): Promise<void> {
    const repo = (manager ?? this.dataSource.manager).getRepository(RpsPlayerStatsRow);
    await repo.upsert(
      {
        userId: stats.userId,
        played: stats.played,
        wins: stats.wins,
        losses: stats.losses,
        forfeitsGiven: stats.forfeitsGiven,
        forfeitsTaken: stats.forfeitsTaken,
        fallbacks: stats.fallbacks,
        currentStreak: stats.currentStreak,
        bestStreak: stats.bestStreak,
        lastPlayedAt: stats.lastPlayedAt === null ? null : new Date(stats.lastPlayedAt),
        computedAt: new Date(stats.computedAt),
      },
      ['userId'],
    );
  }

  statsFor(userId: string): Promise<RpsPlayerStatsRow | null> {
    return this.dataSource.getRepository(RpsPlayerStatsRow).findOneBy({ userId });
  }

  /** Every stored stats row — the badge pass reads them rather than recomputing. */
  allStats(): Promise<RpsPlayerStatsRow[]> {
    return this.dataSource.getRepository(RpsPlayerStatsRow).find();
  }

  /* --------------------------------------------------------------- boards */

  async replaceBoard(
    key: BoardKey,
    entries: readonly BoardEntry[],
    counts: { readonly hiddenCount: number; readonly eligibleCount: number },
    computedAt: Date,
  ): Promise<void> {
    const regionKey = regionKeyOf(key.region);
    await this.dataSource.transaction(async (manager) => {
      await manager.getRepository(RpsLeaderboardRow).delete({
        period: key.period,
        periodKey: key.periodKey,
        regionKey,
      });
      await manager.getRepository(RpsLeaderboardRow).insert({
        period: key.period,
        periodKey: key.periodKey,
        regionKey,
        computedAt,
        hiddenCount: counts.hiddenCount,
        eligibleCount: counts.eligibleCount,
      });
      if (entries.length > 0) {
        await manager.getRepository(RpsLeaderboardEntryRow).insert(
          entries.map((entry) => ({
            period: key.period,
            periodKey: key.periodKey,
            regionKey,
            rank: entry.rank,
            userId: entry.userId,
            wins: entry.wins,
            played: entry.played,
            winRatePct: entry.winRatePct,
          })),
        );
      }
    });
  }

  async board(
    key: BoardKey,
  ): Promise<{ board: RpsLeaderboardRow; entries: RpsLeaderboardEntryRow[] } | null> {
    const regionKey = regionKeyOf(key.region);
    const board = await this.dataSource.getRepository(RpsLeaderboardRow).findOneBy({
      period: key.period,
      periodKey: key.periodKey,
      regionKey,
    });
    if (board === null) return null;
    const entries = await this.dataSource.getRepository(RpsLeaderboardEntryRow).find({
      where: { period: key.period, periodKey: key.periodKey, regionKey },
      order: { rank: 'ASC' },
    });
    return { board, entries };
  }

  /** The boards that exist for one period key — the admin console's list. */
  boardsFor(period: LeaderboardPeriod, periodKey: string): Promise<RpsLeaderboardRow[]> {
    return this.dataSource
      .getRepository(RpsLeaderboardRow)
      .find({ where: { period, periodKey }, order: { regionKey: 'ASC' } });
  }

  /**
   * Every board of this period key the build did not just write — a region
   * whose last listed player opted out would otherwise keep serving the board
   * from the previous build, stale and naming them.
   */
  async deleteBoardsNotIn(
    period: LeaderboardPeriod,
    periodKey: string,
    regionKeys: readonly string[],
  ): Promise<number> {
    const query = this.dataSource
      .getRepository(RpsLeaderboardRow)
      .createQueryBuilder()
      .delete()
      .where('period = :period AND period_key = :periodKey', { period, periodKey });
    if (regionKeys.length > 0) {
      query.andWhere('region_key NOT IN (:...regionKeys)', { regionKeys });
    }
    const result = await query.execute();
    return result.affected ?? 0;
  }

  /** Boards older than `before` on a period that is no longer current — housekeeping. */
  async deleteBoardsBefore(period: LeaderboardPeriod, before: Date): Promise<number> {
    const result = await this.dataSource
      .getRepository(RpsLeaderboardRow)
      .delete({ period, computedAt: LessThan(before) });
    return result.affected ?? 0;
  }

  /** §40's Results & Forfeits: ended games, newest first, under one preset filter. */
  async endedGames(
    filter: AdminRpsResultFilter,
    userId: string | undefined,
    limit: number,
    offset: number,
  ): Promise<{ items: RpsGameRow[]; total: number }> {
    const query = this.dataSource
      .getRepository(RpsGameRow)
      .createQueryBuilder('game')
      .where('game.state IN (:...states)', { states: ENDED_STATES })
      .orderBy('game.decided_at', 'DESC', 'NULLS LAST')
      .addOrderBy('game.created_at', 'DESC')
      .take(limit)
      .skip(offset);

    switch (filter) {
      case 'decided':
        query.andWhere(`game.state = 'Finished'`).andWhere('game.forfeited_by IS NULL');
        break;
      case 'forfeits':
        query.andWhere('game.forfeited_by IS NOT NULL');
        break;
      case 'fallbacks':
        query.andWhere(`game.state = 'Fallback'`);
        break;
      case 'cancelled':
        query.andWhere(`game.state = 'Cancelled'`);
        break;
      default:
        break;
    }
    if (userId !== undefined) {
      query.andWhere('(game.challenger_id = :userId OR game.challengee_id = :userId)', { userId });
    }

    const [items, total] = await query.getManyAndCount();
    return { items, total };
  }

  /* -------------------------------------------------------- cheat feed */

  /** Games that ended inside the scan window, oldest first. */
  gamesDecidedSince(since: Date): Promise<RpsGameRow[]> {
    return this.dataSource.getRepository(RpsGameRow).find({
      where: { decidedAt: MoreThanOrEqual(since), state: In(ENDED_STATES) },
      order: { decidedAt: 'ASC' },
    });
  }

  /** Insert unless `(game, user, kind)` exists; answers whether it did. */
  async recordCheat(report: NewCheatReport): Promise<RpsCheatReportRow | null> {
    const rows: { id: string }[] = await this.dataSource.query(
      `INSERT INTO rps_cheat_reports (game_id, user_id, kind, detail, case_id, detected_at)
         VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (game_id, user_id, kind) DO NOTHING
       RETURNING id`,
      [report.gameId, report.userId, report.kind, report.detail, report.caseId, report.detectedAt],
    );
    const id = rows[0]?.id;
    if (id === undefined) return null;
    return this.dataSource.getRepository(RpsCheatReportRow).findOneBy({ id });
  }

  /** The case a filing attached, written after the row exists — filing is outside the insert. */
  async attachCase(id: string, caseId: string): Promise<void> {
    await this.dataSource
      .getRepository(RpsCheatReportRow)
      .update({ id, caseId: IsNull() }, { caseId });
  }

  async cheatReports(
    filter: { readonly kind?: RpsCheatKind | undefined; readonly userId?: string | undefined },
    limit: number,
    offset: number,
  ): Promise<{ items: RpsCheatReportRow[]; total: number }> {
    const [items, total] = await this.dataSource.getRepository(RpsCheatReportRow).findAndCount({
      where: {
        ...(filter.kind === undefined ? {} : { kind: filter.kind }),
        ...(filter.userId === undefined ? {} : { userId: filter.userId }),
      },
      order: { detectedAt: 'DESC' },
      take: limit,
      skip: offset,
    });
    return { items, total };
  }

  /* ------------------------------------------------------------ erasure */

  /** Everything derived about one account. `rps_games` rows stay (PRD §12 q364). */
  async eraseFor(userId: string, manager?: EntityManager): Promise<Record<string, number>> {
    const em = manager ?? this.dataSource.manager;
    const stats = await em.getRepository(RpsPlayerStatsRow).delete({ userId });
    const entries = await em.getRepository(RpsLeaderboardEntryRow).delete({ userId });
    const cheats = await em.getRepository(RpsCheatReportRow).delete({ userId });
    return {
      rps_player_stats: stats.affected ?? 0,
      rps_leaderboard_entries: entries.affected ?? 0,
      rps_cheat_reports: cheats.affected ?? 0,
    };
  }

  /** The account's own games, for an export. */
  gamesOf(userId: string): Promise<RpsGameRow[]> {
    return this.dataSource
      .getRepository(RpsGameRow)
      .createQueryBuilder('game')
      .where('(game.challenger_id = :userId OR game.challengee_id = :userId)', { userId })
      .orderBy('game.created_at', 'ASC')
      .getMany();
  }
}
