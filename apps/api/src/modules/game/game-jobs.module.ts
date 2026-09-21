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
 * | `game-banter` | `cycle-banter` | on every resolved cycle — P84c's trash-talk line |
 *
 * `game-banter` is a second queue rather than a second job name, and
 * `QUEUE_NAMES` carries the argument: every one of its jobs waits on a vendor,
 * and a nightly aggregation is not something to queue a model call behind.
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
import { RpsBanterService } from './banter/rps-banter.service.js';
import { RpsCheatScanService, type CheatScanSummary } from './cheat/rps-cheat-scan.service.js';
import { GameModule } from './game.module.js';
import {
  CYCLE_BANTER_JOB,
  GAME_BANTER_QUEUE,
  GAME_STANDINGS_QUEUE,
  STANDINGS_LEADERBOARDS_JOB,
  STANDINGS_NIGHTLY_JOB,
  type CycleBanterJob,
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

/**
 * P84c's trash-talk line (`RPS-8`, `AI-1`).
 *
 * One job per resolved cycle, enqueued by `GameService` with `afterCommit` so
 * no model call happens while the game row's lock is held. Every outcome but a
 * thrown store or engine error is a **completion**: "AI is off", "the game has
 * gone" and "the model wrote nothing usable" are all states in which there is
 * simply no line, and retrying any of them would spend a vendor's money on a
 * question already answered.
 */
@Injectable()
@Processor(GAME_BANTER_QUEUE)
export class GameBanterProcessor extends JeigerWorkerHost<CycleBanterJob, unknown> {
  protected readonly queue = GAME_BANTER_QUEUE;

  constructor(
    queues: QueueService,
    private readonly banter: RpsBanterService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<CycleBanterJob>): Promise<unknown> {
    if (job.name !== CYCLE_BANTER_JOB || job.data === undefined) {
      // The P48 rule: a shared queue's worker fails a job name it does not know
      // rather than completing it.
      throw new UnrecoverableError(`the game-banter queue has no handler for job "${job.name}"`);
    }
    const outcome = await this.banter.write(job.data.gameId, job.data.cycleNo);
    this.logger.debug(`banter ${job.data.gameId} cycle ${String(job.data.cycleNo)}: ${outcome}`);
    return outcome;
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
    // Without this registration a `@Processor()` is not a BullMQ worker and
    // every job waits for ever with nothing saying so (the P09 rule).
    BullModule.registerQueue({ name: GAME_BANTER_QUEUE }),
  ],
  providers: [GameStandingsProcessor, GameBanterProcessor, GameJobsScheduler],
})
export class GameJobsModule {}
