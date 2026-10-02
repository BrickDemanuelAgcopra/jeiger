/**
 * `modules/game` — the RPS domain (`RPS-3`, `RPS-5`, `RPS-6`; PDD §4, §9;
 * P58 · TASK-058, ADR-066).
 *
 * ## `forRoot({ processors })`
 *
 * One queue, `game-forfeit`, carrying two jobs: a cycle's deadline and the
 * periodic outage sweep. `api-core` schedules them (`processors: false`);
 * `api-worker` drains them (`processors: true`), and `BullModule.registerQueue`
 * is what turns the `@Processor()` into a running worker there — without it
 * every forfeit would wait forever and nothing would say so. The
 * `CostShareModule` arrangement, for the reason its header gives.
 *
 * `OutageSweepScheduler` is registered only alongside the processors, the
 * `QuotaScheduler` rule: an API replica must not create a schedule for work it
 * does not drain.
 *
 * ## What it exports, and what it does not
 *
 * `GameService` — so P64 can read history. P61 turns an accepted challenge into
 * a game from inside this module (`RpsChallengeListener`), because cost share,
 * which owns the answer, is a dependency of this module and cannot call it.
 * Nothing else leaves: the store, the log and the room-token plumbing are this
 * module's, and another module reaching them would be reading this module's
 * tables (CLAUDE.md).
 *
 * ## What it depends on
 *
 * `RPS_BINDING` (cost share) to bind a result, and `ROOM_TOKENS` (identity) to
 * mint the room JWT. Both are ports declared by the module that owns the thing
 * — the shares and the signing key respectively — so this module decides who
 * won and nothing about what that costs or how a token is signed.
 */

import { BullModule } from '@nestjs/bullmq';
import { Global, Module, type DynamicModule } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { RpsChallengeListener } from './challenge/rps-challenge.listener.js';
import { RpsCycleRow, RpsGameRow } from './entities/rps-game.entity.js';
import { GameEvents } from './game.events.js';
import { GameMetrics } from './game-metrics.js';
import { GameForfeitProcessor } from './game-forfeit.processor.js';
import { GAME_BANTER_QUEUE, GAME_FORFEIT_QUEUE } from './game.jobs.js';
import { GameService } from './game.service.js';
import { GamesController } from './games.controller.js';
import { GameInternalController } from './internal/game-internal.controller.js';
import { GameHeartbeatService } from './outage/game-heartbeat.service.js';
import { OutageSweepScheduler } from './outage/outage-sweep.scheduler.js';
import { RpsReminders } from './reminders/rps-reminders.service.js';
import { RpsGameLogService } from './rps-game-log.service.js';
import { RpsGameStore } from './rps-game.store.js';
import { AdminGamesController } from './admin/admin-games.controller.js';
import { RpsCheatScanService } from './cheat/rps-cheat-scan.service.js';
import { GameDataRightsContributor } from './contributors/game-data-rights.js';
import {
  RpsCheatReportRow,
  RpsLeaderboardEntryRow,
  RpsLeaderboardRow,
  RpsPlayerStatsRow,
} from './entities/rps-standings.entity.js';
import { RpsBanterService } from './banter/rps-banter.service.js';
import { RpsResultListener } from './standings/rps-result.listener.js';
import { RpsStandingsService } from './standings/rps-standings.service.js';
import { RpsStandingsStore } from './standings/rps-standings.store.js';
import { GameAnalyticsSource } from './analytics/game-analytics.source.js';
import { AdminVirtualGoodsController } from './economy/admin-virtual-goods.controller.js';
import { COIN_WALLET } from './economy/coin-wallet.port.js';
import { RpsEarnListener } from './economy/earn.listener.js';
import { EconomyDataRightsContributor } from './economy/economy-data-rights.js';
import {
  CoinLedgerController,
  VirtualGoodsController,
} from './economy/virtual-goods.controller.js';
import { VirtualGoodsService } from './economy/virtual-goods.service.js';
import { VirtualGoodsStore } from './economy/virtual-goods.store.js';

export interface GameModuleOptions {
  /** Whether this process drains `game-forfeit`. `true` only in `api-worker`. */
  readonly processors: boolean;
}

/*
 * `@Global()` since P102b, for one export — the `CostShareModule` arrangement
 * and its reason: `modules/commerce` credits and takes back the coins money
 * bought through `COIN_WALLET`, and importing `GameModule.forRoot(...)` there
 * would instantiate this module a second time (a second forfeit processor in
 * the worker). Both composition roots that hold `CommerceModule` hold this one.
 */
@Global()
@Module({})
export class GameModule {
  static forRoot(options: GameModuleOptions): DynamicModule {
    return {
      module: GameModule,
      imports: [
        TypeOrmModule.forFeature([
          RpsGameRow,
          RpsCycleRow,
          RpsPlayerStatsRow,
          RpsLeaderboardRow,
          RpsLeaderboardEntryRow,
          RpsCheatReportRow,
        ]),
        ...(options.processors ? [BullModule.registerQueue({ name: GAME_FORFEIT_QUEUE })] : []),
        /*
         * P84c. Registered in **every** process, unlike `game-forfeit`: the
         * enqueue happens in `api-core` when a cycle resolves, and
         * `QueueService.add` needs the queue registered where it is called.
         * The `@Processor()` that drains it lives in `GameJobsModule`, so only
         * `api-worker` consumes.
         */
        BullModule.registerQueue({ name: GAME_BANTER_QUEUE }),
      ],
      controllers: [
        GamesController,
        GameInternalController,
        AdminGamesController,
        // P102a · `RPS-8`: the virtual-goods economy.
        VirtualGoodsController,
        CoinLedgerController,
        AdminVirtualGoodsController,
      ],
      providers: [
        // P89 · `ANA-1`: this module's daily figures, registered with `AnalyticsSourceRegistry`.
        GameAnalyticsSource,
        RpsGameStore,
        RpsGameLogService,
        GameEvents,
        GameMetrics,
        RpsReminders,
        GameHeartbeatService,
        GameService,
        // P61: an accepted challenge becomes a game (`event.participant.responded`).
        RpsChallengeListener,
        /*
         * P64 · `RPS-7`. The read models and the scan's service; the worker
         * that runs them nightly is `GameJobsModule`, imported by `api-worker`
         * alone. `RpsResultListener` is in every process (the bus shares one
         * consumer group), and `GameDataRightsContributor` reaches the erasure
         * sweep because `api-worker` imports this module.
         */
        RpsStandingsStore,
        RpsStandingsService,
        RpsCheatScanService,
        RpsResultListener,
        GameDataRightsContributor,
        /*
         * P84c · `RPS-8`, `AI-1`. In **every** process, not only the worker:
         * `api-core` reads `renderable()` on the room-state route and
         * `api-worker` calls `write()` from `GameBanterProcessor`, which is in
         * `GameJobsModule` and resolves this same instance.
         */
        RpsBanterService,
        /*
         * P102a · `RPS-8`. In every process: `api-core` serves the routes and
         * the room's cosmetics read, the bus's one consumer group may hand
         * `rps.result` to either, and `api-worker` is where the erasure sweep
         * finds `EconomyDataRightsContributor`.
         */
        VirtualGoodsStore,
        VirtualGoodsService,
        { provide: COIN_WALLET, useExisting: VirtualGoodsService },
        RpsEarnListener,
        EconomyDataRightsContributor,
        ...(options.processors ? [GameForfeitProcessor, OutageSweepScheduler] : []),
      ],
      /*
       * `RpsBanterService` is exported for `GameJobsModule`'s processor alone —
       * the `RpsStandingsService` arrangement. No other module injects it: the
       * read side is `GameService.roomView`, which asks it here.
       */
      // `COIN_WALLET` (P102a) is for P102b's commerce crediting: coins, never a transfer.
      exports: [
        GameService,
        RpsStandingsService,
        RpsCheatScanService,
        RpsBanterService,
        COIN_WALLET,
      ],
    };
  }
}
