/**
 * The game module's aggregation work (`RPS-7`; P64 · TASK-064; ADR-072) —
 * imported only by `api-worker.module.ts`, the `GroupJobsModule` arrangement:
 * `GameModule` is in `api-core` and `api-worker`, and a `@Processor()` in it
 * would make both drain the queue.
 *
 * | queue | job | schedule |
 * |---|---|---|
 * | `game-standings` | `nightly` | `rps.stats_cron` — stats, boards, badges, scan, in that order |
 * | `game-standings` | `leaderboards` | on demand — the admin's rebuild |
 *
 * The four steps run in order because each reads what the one before wrote:
 * a board ranks the statistics, the badges read the statistics, and the scan
 * is last because it is the slowest (one Cassandra read per game) and nothing
 * depends on it. A step that throws fails the job — BullMQ retries it, and a
 * retry recomputes rather than double-counts. A shared queue's worker
 * **fails** a job name it does not know rather than completing it (the P48
 * rule). A failure to register the schedule is logged and does not stop boot.
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';

import { JeigerWorkerHost } from '../../infra/queue/base.processor.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { RpsCheatScanService, type CheatScanSummary } from './cheat/rps-cheat-scan.service.js';
import { GameModule } from './game.module.js';
import {
  GAME_STANDINGS_QUEUE,
  STANDINGS_LEADERBOARDS_JOB,
  STANDINGS_NIGHTLY_JOB,
} from './game.jobs.js';
import {
  RpsStandingsService,
  type BadgeSummary,
  type RebuildSummary,
} from './standings/rps-standings.service.js';

const NIGHTLY_SCHEDULER_ID = 'rps-standings-nightly:v1';

export interface NightlySummary {
  readonly players: number;
  readonly boards: RebuildSummary;
  readonly badges: BadgeSummary;
  readonly scan: CheatScanSummary;
}

@Injectable()
@Processor(GAME_STANDINGS_QUEUE)
export class GameStandingsProcessor extends JeigerWorkerHost<unknown, unknown> {
  protected readonly queue = GAME_STANDINGS_QUEUE;

  constructor(
    queues: QueueService,
    private readonly standings: RpsStandingsService,
    private readonly cheats: RpsCheatScanService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<unknown>): Promise<unknown> {
    switch (job.name) {
      case STANDINGS_NIGHTLY_JOB: {
        return this.nightly();
      }
      case STANDINGS_LEADERBOARDS_JOB: {
        return this.standings.rebuildLeaderboards();
      }
      default: {
        throw new UnrecoverableError(
          `the game-standings queue has no handler for job "${job.name}"`,
        );
      }
    }
  }

  /** The four steps, in the order the table above gives and for the reason it gives. */
  async nightly(now = new Date()): Promise<NightlySummary> {
    const players = await this.standings.recomputeAll(now);
    const boards = await this.standings.rebuildLeaderboards(now);
    const badges = await this.standings.awardBadges();
    const scan = await this.cheats.scan(now);
    this.logger.log(
      `nightly standings: ${players} player(s), ${boards.boards} board(s), ` +
        `${badges.granted} badge(s) granted / ${badges.revoked} revoked, ` +
        `${scan.findings} cheat finding(s) over ${scan.games} game(s)`,
    );
    return { players, boards, badges, scan };
  }
}

@Injectable()
export class GameJobsScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(GameJobsScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const cron = await this.config.get('rps.stats_cron');
      await this.queues
        .queueFor(GAME_STANDINGS_QUEUE)
        .upsertJobScheduler(
          NIGHTLY_SCHEDULER_ID,
          { pattern: cron, tz: 'UTC' },
          { name: STANDINGS_NIGHTLY_JOB },
        );
      this.logger.log(`RPS standings scheduled "${cron}" (UTC)`);
    } catch (error) {
      this.logger.error(
        'could not register the RPS standings schedule; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  /*
   * `GameModule` is not `@Global()` (it exports three services to one caller
   * each), so it is imported here with the same options `api-worker` uses —
   * Nest keys a dynamic module on its metadata, so this is the one instance
   * the worker already holds, not a second copy of the store and the log.
   * `test/composition-roots.test.ts` is what proves both resolve.
   */
  imports: [
    GameModule.forRoot({ processors: true }),
    BullModule.registerQueue({ name: GAME_STANDINGS_QUEUE }),
  ],
  providers: [GameStandingsProcessor, GameJobsScheduler],
})
export class GameJobsModule {}
