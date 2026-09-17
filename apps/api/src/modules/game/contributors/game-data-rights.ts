/**
 * The game module's registration into `DataRightsRegistry` (`AUTH-6`;
 * `RPS-7`, P64 · TASK-064) — the contributor `api-worker.module.ts` promised
 * at P58.
 *
 * **Erasure deletes what is derived about the person and keeps the games.**
 * `rps_player_stats`, the person's `rps_leaderboard_entries` and their
 * `rps_cheat_reports` rows go; the `rps_games` and `rps_cycles` rows stay.
 * A game is the *other* player's history too — their win, their forfeit, the
 * cost share it bound — and it names the erased account by an id that,
 * once the `users` row is gone, resolves to nobody (PRD §12 q364). The
 * receipt reports those rows under `retained`, not `removed`, so a
 * subject-access answer can say what was kept and why.
 *
 * **Export is the person's games and figures.** Each game from their seat,
 * with picks and results (their opponent's picks are part of the same
 * record: a revealed hand is shown to both players at the time), plus the
 * statistics row. Never the opponent's id.
 *
 * `GameModule` is in `api-worker.module.ts`, which is what makes this
 * registration reach the erasure sweep (the registry is built from whatever
 * the process instantiated — CLAUDE.md).
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { toRoomView } from '../room-view.js';
import { RpsGameStore } from '../rps-game.store.js';
import { RpsStandingsStore } from '../standings/rps-standings.store.js';

export interface GameExportSection {
  readonly games: readonly {
    readonly gameId: string;
    readonly eventId: string;
    readonly seat: 'challenger' | 'challengee';
    readonly state: string;
    readonly bestOf: number;
    readonly score: { readonly me: number; readonly opponent: number };
    readonly outcome: 'win' | 'loss' | null;
    readonly byForfeit: boolean;
    readonly fallbackReason: string | null;
    readonly cycles: readonly {
      readonly cycleNo: number;
      readonly myPick: string | null;
      readonly opponentPick: string | null;
      readonly kind: string;
      readonly reason: string;
    }[];
    readonly createdAt: string;
    readonly decidedAt: string | null;
  }[];
  readonly stats: Record<string, unknown> | null;
}

@Injectable()
export class GameDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly games: RpsGameStore,
    private readonly standings: RpsStandingsStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'game',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  async erase(userId: string): Promise<ErasureOutcome> {
    const removed = await this.standings.eraseFor(userId);
    const retained = (await this.standings.gamesOf(userId)).length;
    return { removed, retained: { rps_games: retained } };
  }

  async exportFor(userId: string): Promise<GameExportSection> {
    const [games, stats] = await Promise.all([
      this.standings.gamesOf(userId),
      this.standings.statsFor(userId),
    ]);

    return {
      games: await Promise.all(
        games.map(async (game) => {
          const seat = RpsGameStore.seatOf(game, userId) ?? 'challenger';
          const view = toRoomView(game, await this.games.cyclesOf(game.id));
          const mine = (challenger: number, challengee: number) =>
            seat === 'challenger'
              ? { me: challenger, opponent: challengee }
              : { me: challengee, opponent: challenger };
          return {
            gameId: game.id,
            eventId: game.eventId,
            seat,
            state: game.state,
            bestOf: game.bestOf,
            score: mine(view.score.challenger, view.score.challengee),
            outcome: view.winner === null ? null : view.winner === seat ? 'win' : 'loss',
            byForfeit: game.forfeitedBy !== null,
            fallbackReason: game.fallbackReason,
            cycles: view.cycles.map((cycle) => ({
              cycleNo: cycle.cycleNo,
              myPick: seat === 'challenger' ? cycle.challengerPick : cycle.challengeePick,
              opponentPick: seat === 'challenger' ? cycle.challengeePick : cycle.challengerPick,
              kind: cycle.kind,
              reason: cycle.reason,
            })),
            createdAt: game.createdAt.toISOString(),
            decidedAt: game.decidedAt?.toISOString() ?? null,
          };
        }),
      ),
      stats:
        stats === null
          ? null
          : {
              played: stats.played,
              wins: stats.wins,
              losses: stats.losses,
              forfeitsGiven: stats.forfeitsGiven,
              forfeitsTaken: stats.forfeitsTaken,
              fallbacks: stats.fallbacks,
              currentStreak: stats.currentStreak,
              bestStreak: stats.bestStreak,
              lastPlayedAt: stats.lastPlayedAt?.toISOString() ?? null,
              computedAt: stats.computedAt.toISOString(),
            },
    };
  }
}
