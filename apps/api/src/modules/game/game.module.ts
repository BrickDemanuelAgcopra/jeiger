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
 * `GameService` — so P61 can turn an accepted challenge into a game, and P64
 * can read history. Nothing else leaves: the store, the log and the room-token
 * plumbing are this module's, and another module reaching them would be reading
 * this module's tables (CLAUDE.md).
 *
 * ## What it depends on
 *
 * `RPS_BINDING` (cost share) to bind a result, and `ROOM_TOKENS` (identity) to
 * mint the room JWT. Both are ports declared by the module that owns the thing
 * — the shares and the signing key respectively — so this module decides who
 * won and nothing about what that costs or how a token is signed.
 */

import { BullModule } from '@nestjs/bullmq';
import { Module, type DynamicModule } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { RpsCycleRow, RpsGameRow } from './entities/rps-game.entity.js';
import { GameEvents } from './game.events.js';
import { GameMetrics } from './game-metrics.js';
import { GameForfeitProcessor } from './game-forfeit.processor.js';
import { GAME_FORFEIT_QUEUE } from './game.jobs.js';
import { GameService } from './game.service.js';
import { GamesController } from './games.controller.js';
import { GameInternalController } from './internal/game-internal.controller.js';
import { GameHeartbeatService } from './outage/game-heartbeat.service.js';
import { OutageSweepScheduler } from './outage/outage-sweep.scheduler.js';
import { RpsReminders } from './reminders/rps-reminders.service.js';
import { RpsGameLogService } from './rps-game-log.service.js';
import { RpsGameStore } from './rps-game.store.js';

export interface GameModuleOptions {
  /** Whether this process drains `game-forfeit`. `true` only in `api-worker`. */
  readonly processors: boolean;
}

@Module({})
export class GameModule {
  static forRoot(options: GameModuleOptions): DynamicModule {
    return {
      module: GameModule,
      imports: [
        TypeOrmModule.forFeature([RpsGameRow, RpsCycleRow]),
        ...(options.processors ? [BullModule.registerQueue({ name: GAME_FORFEIT_QUEUE })] : []),
      ],
      controllers: [GamesController, GameInternalController],
      providers: [
        RpsGameStore,
        RpsGameLogService,
        GameEvents,
        GameMetrics,
        RpsReminders,
        GameHeartbeatService,
        GameService,
        ...(options.processors ? [GameForfeitProcessor, OutageSweepScheduler] : []),
      ],
      exports: [GameService],
    };
  }
}
