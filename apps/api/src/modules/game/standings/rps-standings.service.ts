/* oxlint-disable no-await-in-loop -- players and boards are recomputed one at a time on
   purpose: the nightly job shares its connection pool with the API's own traffic, and a
   `Promise.all` over every player is exactly the burst P60 measured waiting 64 s each. */
/**
 * History, statistics, leaderboards and badges (`RPS-7`; P64 · TASK-064;
 * ADR-072).
 *
 * The arithmetic is not here. `statsFromOutcomes`, `rankStandings`,
 * `rpsBadgesEarned` and `historyEntryToViewState` live in `@jeiger/contracts`
 * and are property-tested there; this service reads rows, asks those
 * functions, and writes rows. What it *does* decide is what it may know about
 * a person, and every such question goes to the module that owns the answer:
 *
 * - who may be listed and which country's board they belong to —
 *   `LEADERBOARD_PROFILES` (profile), injected `@Optional()` and **absent
 *   means hide everyone**;
 * - what to call an opponent — `PROFILE_NAMES`, absent means a neutral word;
 * - what an event is called — `EVENT_BOOKINGS`, absent means a neutral word;
 * - a badge — `EARNED_BADGES`, called after the statistics are written and
 *   never failing them (the `OrganizerReputationService` posture).
 *
 * Stats are recomputed per player from `rps_games` (rule 1 of the contracts
 * file), so `recomputeFor` on a redelivered `rps.result` and `recomputeAll`
 * from the nightly job write the same row. A board is replaced whole
 * (`RpsStandingsStore.replaceBoard`), and the regional boards are built from
 * the same figures grouped by the profile port's answer, so a player with no
 * home country appears on the global board only (PRD §12 q362).
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  cycleResultFor,
  decodeCursor,
  encodeCursor,
  finalResultFor,
  leaderboardPeriodKey,
  leaderboardWindow,
  rankStandings,
  rpsBadgesEarned,
  statsFromOutcomes,
  toResolution,
  RPS_BADGE_KEYS,
  LEADERBOARD_PERIODS,
  type AdminRpsLeaderboard,
  type AdminRpsResult,
  type AdminRpsResultFilter,
  type AdminRpsRooms,
  type LeaderboardPeriod,
  type RpsCheatReport,
  type RpsHistoryEntry,
  type RpsHistoryPage,
  type RpsLeaderboard,
  type RpsLeaderboardEntry,
  type RpsPlayerStats,
  type StandingInput,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  EVENT_BOOKINGS,
  type EventBookingsPort,
} from '../../event/bookings/event-bookings.port.js';
import { EARNED_BADGES, type EarnedBadgesPort } from '../../profile/badges/earned-badges.port.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import {
  LEADERBOARD_PROFILES,
  type LeaderboardProfilesPort,
} from '../../profile/privacy/leaderboard-profiles.port.js';
import type { RpsGameRow } from '../entities/rps-game.entity.js';
import type { RpsCheatReportRow, RpsPlayerStatsRow } from '../entities/rps-standings.entity.js';
import { GameHeartbeatService } from '../outage/game-heartbeat.service.js';
import { toRoomView } from '../room-view.js';
import { RpsGameStore } from '../rps-game.store.js';
import {
  regionKeyOf,
  regionOfKey,
  RpsStandingsStore,
  type BoardKey,
} from './rps-standings.store.js';

/** When a name or a title cannot be read — the row still renders, and still makes sense. */
const UNNAMED_OPPONENT = 'Your opponent';
const UNTITLED_EVENT = 'Your event';

const HistoryCursorSchema = z
  .object({ decidedAt: z.iso.datetime({ offset: true }), gameId: z.uuid() })
  .strict();

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'unknown error';

export interface RebuildSummary {
  readonly boards: number;
  readonly players: number;
  readonly hidden: number;
}

export interface BadgeSummary {
  readonly granted: number;
  readonly revoked: number;
  readonly unchanged: number;
}

@Injectable()
export class RpsStandingsService {
  private readonly logger = new Logger(RpsStandingsService.name);

  constructor(
    private readonly store: RpsStandingsStore,
    private readonly games: RpsGameStore,
    private readonly config: ConfigStore,
    private readonly heartbeat: GameHeartbeatService,
    @Optional() @Inject(LEADERBOARD_PROFILES) private readonly profiles?: LeaderboardProfilesPort,
    @Optional() @Inject(PROFILE_NAMES) private readonly names?: ProfileNameLookup,
    @Optional() @Inject(EVENT_BOOKINGS) private readonly events?: EventBookingsPort,
    @Optional() @Inject(EARNED_BADGES) private readonly badges?: EarnedBadgesPort,
  ) {}

  /* ------------------------------------------------------------- history */

  async historyFor(
    userId: string,
    query: { readonly cursor?: string | undefined; readonly limit: number },
  ): Promise<RpsHistoryPage> {
    const cursor = decodeCursor(HistoryCursorSchema, query.cursor);
    const page = await this.store.historyFor(userId, cursor, query.limit);

    const opponentIds = page.games.map((game) =>
      game.challengerId === userId ? game.challengeeId : game.challengerId,
    );
    const [names, titles] = await Promise.all([
      this.displayNames(opponentIds),
      this.titles(page.games.map((game) => game.eventId)),
    ]);

    const items = page.games.map((game) =>
      this.historyEntry(game, userId, page.cyclesByGame.get(game.id) ?? [], names, titles),
    );
    const last = page.games.at(-1);
    return {
      items,
      nextCursor:
        page.hasMore && last !== undefined
          ? encodeCursor({ decidedAt: (last.decidedAt as Date).toISOString(), gameId: last.id })
          : null,
      hasMore: page.hasMore,
    };
  }

  private historyEntry(
    game: RpsGameRow,
    userId: string,
    cycles: Parameters<typeof toRoomView>[1],
    names: ReadonlyMap<string, string>,
    titles: ReadonlyMap<string, string | null>,
  ): RpsHistoryEntry {
    const seat = RpsGameStore.seatOf(game, userId) ?? 'challenger';
    const opponentId = RpsGameStore.userOf(
      game,
      seat === 'challenger' ? 'challengee' : 'challenger',
    );
    const view = toRoomView(game, cycles);
    const finalResult = finalResultFor(seat, view.winner);
    return {
      gameId: game.id,
      eventId: game.eventId,
      eventTitle: titles.get(game.eventId) ?? UNTITLED_EVENT,
      state: game.state,
      seat,
      bestOf: game.bestOf,
      scores:
        seat === 'challenger'
          ? { me: view.score.challenger, opponent: view.score.challengee }
          : { me: view.score.challengee, opponent: view.score.challenger },
      opponent: { name: names.get(opponentId) ?? UNNAMED_OPPONENT },
      cycles: view.cycles.map((cycle) =>
        cycleResultFor(seat, {
          cycleNo: cycle.cycleNo,
          challengerPick: cycle.challengerPick,
          challengeePick: cycle.challengeePick,
          resolution: toResolution(cycle),
        }),
      ),
      ...(finalResult === undefined ? {} : { finalResult }),
      ...(view.fallbackReason === null ? {} : { fallbackReason: view.fallbackReason }),
      decidedAt: view.decidedAt,
    };
  }

  /* --------------------------------------------------------------- stats */

  /** The stored row, or a fresh one when the job has not reached this player yet. */
  async statsFor(userId: string, now = new Date()): Promise<RpsPlayerStats> {
    const stored = await this.store.statsFor(userId);
    if (stored !== null) return toStats(stored);
    const [computed] = await this.recomputeFor([userId], now);
    return computed ?? statsFromOutcomes(userId, [], now);
  }

  async recomputeFor(userIds: readonly string[], now = new Date()): Promise<RpsPlayerStats[]> {
    const written: RpsPlayerStats[] = [];
    for (const userId of new Set(userIds)) {
      const stats = statsFromOutcomes(userId, await this.store.outcomesFor(userId), now);
      await this.store.saveStats(stats);
      written.push(stats);
    }
    return written;
  }

  async recomputeAll(now = new Date()): Promise<number> {
    const players = await this.store.playerIds();
    await this.recomputeFor(players, now);
    return players.length;
  }

  /* -------------------------------------------------------------- boards */

  async rebuildLeaderboards(now = new Date()): Promise<RebuildSummary> {
    const players = await this.store.playerIds();
    const hidden = await this.hiddenAmong(players);
    const visible = players.filter((id) => !hidden.has(id));
    const regions =
      visible.length === 0 ? new Map<string, string>() : await this.regionsOf(visible);

    let boards = 0;
    for (const period of LEADERBOARD_PERIODS) {
      const rule = await this.config.get('rps.leaderboard');
      const window = leaderboardWindow(period, now);
      const periodKey = leaderboardPeriodKey(period, now);

      const inputs: StandingInput[] = [];
      for (const userId of visible) {
        const stats = statsFromOutcomes(
          userId,
          await this.store.outcomesFor(userId, { since: window.start, until: window.end }),
          now,
        );
        inputs.push({
          userId,
          wins: stats.wins,
          losses: stats.losses,
          forfeitsGiven: stats.forfeitsGiven,
          lastPlayedAt: stats.lastPlayedAt === null ? null : new Date(stats.lastPlayedAt),
        });
      }

      const groups = new Map<string | null, StandingInput[]>([[null, inputs]]);
      for (const input of inputs) {
        const region = regions.get(input.userId);
        if (region === undefined) continue;
        const list = groups.get(region) ?? [];
        list.push(input);
        groups.set(region, list);
      }

      for (const [region, rows] of groups) {
        const ranked = rankStandings(rows, rule);
        await this.store.replaceBoard(
          { period, periodKey, region },
          ranked.map((row) => ({
            rank: row.rank,
            userId: row.userId,
            wins: row.wins,
            played: row.played,
            winRatePct: Math.round(row.winRate * 100),
          })),
          { hiddenCount: hidden.size, eligibleCount: ranked.length },
          now,
        );
        boards += 1;
      }
      // A region that lost its last listed player must lose its board too.
      await this.store.deleteBoardsNotIn(
        period,
        periodKey,
        [...groups.keys()].map((region) => regionKeyOf(region)),
      );
    }

    this.logger.log(
      `rebuilt ${boards} leaderboard(s) from ${visible.length} listed player(s); ${hidden.size} hidden`,
    );
    return { boards, players: visible.length, hidden: hidden.size };
  }

  async leaderboard(
    query: { readonly period: LeaderboardPeriod; readonly region: string | null },
    viewerId: string,
    now = new Date(),
  ): Promise<RpsLeaderboard> {
    const key: BoardKey = { ...query, periodKey: leaderboardPeriodKey(query.period, now) };
    const [found, hidden, regions] = await Promise.all([
      this.store.board(key),
      this.hiddenAmong([viewerId]),
      this.regionsOf([viewerId]),
    ]);
    const entries = found?.entries ?? [];
    const displayNames = await this.displayNames(entries.map((row) => row.userId));
    const mine = entries.find((row) => row.userId === viewerId);

    return {
      period: query.period,
      periodKey: key.periodKey,
      region: query.region,
      computedAt: found?.board.computedAt.toISOString() ?? null,
      entries: entries.map((row) => toEntry(row, displayNames)),
      viewer: {
        rank: hidden.has(viewerId) ? null : (mine?.rank ?? null),
        hidden: hidden.has(viewerId),
        region: regions.get(viewerId) ?? null,
      },
    };
  }

  /* -------------------------------------------------------------- badges */

  async awardBadges(): Promise<BadgeSummary> {
    const summary = { granted: 0, revoked: 0, unchanged: 0 };
    if (this.badges === undefined) {
      this.logger.warn('EARNED_BADGES is not available; no RPS badge was set');
      return summary;
    }
    const thresholds = await this.config.get('rps.badge_thresholds');
    for (const row of await this.store.allStats()) {
      const earned = rpsBadgesEarned(row, thresholds);
      for (const key of RPS_BADGE_KEYS) {
        try {
          const outcome = await this.badges.setEarned(
            row.userId,
            key,
            earned[key],
            `rps.badge_thresholds: wins ${row.wins}, best streak ${row.bestStreak}, played ${row.played}`,
          );
          summary[outcome] += 1;
        } catch (error) {
          this.logger.warn(`could not set ${key} for ${row.userId}: ${messageOf(error)}`);
        }
      }
    }
    return summary;
  }

  /* --------------------------------------------------------------- admin */

  async adminRooms(): Promise<AdminRpsRooms> {
    const [live, heartbeatAt] = await Promise.all([
      this.games.liveGames(),
      this.heartbeat.lastSeenAt(),
    ]);
    const items = [];
    for (const game of live) {
      const open =
        game.currentCycle === 0 ? null : await this.games.cycle(game.id, game.currentCycle);
      items.push({
        gameId: game.id,
        eventId: game.eventId,
        state: game.state,
        bestOf: game.bestOf,
        currentCycle: game.currentCycle,
        score: { challenger: game.score.challenger, challengee: game.score.challengee },
        cycleClosesAt:
          open === null || open.resolvedAt !== null ? null : open.closesAt.toISOString(),
        roomId: game.roomId,
        startedAt: game.startedAt?.toISOString() ?? null,
        createdAt: game.createdAt.toISOString(),
      });
    }
    return { heartbeatAt: heartbeatAt?.toISOString() ?? null, items, total: items.length };
  }

  async adminResults(
    filter: AdminRpsResultFilter,
    userId: string | undefined,
    page: { readonly limit: number; readonly offset: number },
  ): Promise<{ items: AdminRpsResult[]; total: number }> {
    const { items, total } = await this.store.endedGames(filter, userId, page.limit, page.offset);
    return {
      items: items.map((game) => ({
        gameId: game.id,
        eventId: game.eventId,
        state: game.state,
        challengerId: game.challengerId,
        challengeeId: game.challengeeId,
        winnerId: game.winnerId,
        forfeitedBy: game.forfeitedBy,
        fallbackReason: game.fallbackReason,
        score: { challenger: game.score.challenger, challengee: game.score.challengee },
        cyclesPlayed: game.currentCycle,
        decidedAt: game.decidedAt?.toISOString() ?? null,
      })),
      total,
    };
  }

  async adminLeaderboards(
    period: LeaderboardPeriod,
    now = new Date(),
  ): Promise<AdminRpsLeaderboard[]> {
    const periodKey = leaderboardPeriodKey(period, now);
    const boards = await this.store.boardsFor(period, periodKey);
    const result: AdminRpsLeaderboard[] = [];
    for (const board of boards) {
      const region = regionOfKey(board.regionKey);
      const found = await this.store.board({ period, periodKey, region });
      const entries = found?.entries ?? [];
      const names = await this.displayNames(entries.map((row) => row.userId));
      result.push({
        period,
        periodKey,
        region,
        computedAt: board.computedAt.toISOString(),
        entries: entries.map((row) => toEntry(row, names)),
        hiddenCount: board.hiddenCount,
      });
    }
    return result;
  }

  async adminCheatReports(
    filter: {
      readonly kind?: RpsCheatReport['kind'] | undefined;
      readonly userId?: string | undefined;
    },
    page: { readonly limit: number; readonly offset: number },
  ): Promise<{ items: RpsCheatReport[]; total: number }> {
    const { items, total } = await this.store.cheatReports(filter, page.limit, page.offset);
    return { items: items.map(toCheatReport), total };
  }

  /* ------------------------------------------------------------- helpers */

  private async hiddenAmong(userIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (userIds.length === 0) return new Set();
    if (this.profiles === undefined) {
      this.logger.warn('LEADERBOARD_PROFILES is not available; every player is hidden');
      return new Set(userIds);
    }
    try {
      return await this.profiles.hiddenAmong(userIds);
    } catch (error) {
      this.logger.warn(
        `could not read leaderboard visibility; hiding everyone: ${messageOf(error)}`,
      );
      return new Set(userIds);
    }
  }

  private async regionsOf(userIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (this.profiles === undefined || userIds.length === 0) return new Map();
    try {
      return await this.profiles.regionsOf(userIds);
    } catch (error) {
      this.logger.warn(`could not read home regions; global boards only: ${messageOf(error)}`);
      return new Map();
    }
  }

  private async displayNames(userIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (this.names === undefined || userIds.length === 0) return new Map();
    try {
      return await this.names.displayNamesOf(userIds);
    } catch (error) {
      this.logger.warn(`could not read display names: ${messageOf(error)}`);
      return new Map();
    }
  }

  private async titles(eventIds: readonly string[]): Promise<ReadonlyMap<string, string | null>> {
    if (this.events === undefined || eventIds.length === 0) return new Map();
    try {
      return await this.events.titlesFor([...new Set(eventIds)]);
    } catch (error) {
      this.logger.warn(`could not read event titles: ${messageOf(error)}`);
      return new Map();
    }
  }
}

function toStats(row: RpsPlayerStatsRow): RpsPlayerStats {
  return {
    userId: row.userId,
    played: row.played,
    wins: row.wins,
    losses: row.losses,
    forfeitsGiven: row.forfeitsGiven,
    forfeitsTaken: row.forfeitsTaken,
    fallbacks: row.fallbacks,
    currentStreak: row.currentStreak,
    bestStreak: row.bestStreak,
    lastPlayedAt: row.lastPlayedAt?.toISOString() ?? null,
    computedAt: row.computedAt.toISOString(),
  };
}

function toEntry(
  row: { rank: number; userId: string; wins: number; played: number; winRatePct: number },
  names: ReadonlyMap<string, string>,
): RpsLeaderboardEntry {
  return {
    rank: row.rank,
    userId: row.userId,
    displayName: names.get(row.userId) ?? 'A player',
    wins: row.wins,
    played: row.played,
    winRatePct: row.winRatePct,
  };
}

export function toCheatReport(row: RpsCheatReportRow): RpsCheatReport {
  return {
    id: row.id,
    gameId: row.gameId,
    userId: row.userId,
    kind: row.kind,
    detail: row.detail,
    caseId: row.caseId,
    detectedAt: row.detectedAt.toISOString(),
  };
}
