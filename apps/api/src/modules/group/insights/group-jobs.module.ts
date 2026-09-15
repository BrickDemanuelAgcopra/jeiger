/**
 * The group module's background work (`GRP-4`; P50 · TASK-050) — imported only
 * by `api-worker.module.ts`, the `EventJobsModule` arrangement: `GroupModule`
 * is in `api-core`, `api-worker` and `indexer`, and a `@Processor()` in it would
 * make all three drain the queue.
 *
 * | queue | job | schedule |
 * |---|---|---|
 * | `group-insights` | `statistics-all` | `group.statistics_cron` |
 * | `group-insights` | `reputation-all` | `group.reputation_cron` |
 *
 * A shared queue's worker **fails** a job name it does not know rather than
 * completing it (the P48 rule). A failure to register the schedules is logged
 * and does not stop boot.
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { GroupStatisticsService } from './group-statistics.service.js';
import { OrganizerReputationService } from './organizer-reputation.service.js';

export const GROUP_INSIGHTS_QUEUE = 'group-insights' as const;
export const GROUP_STATISTICS_JOB = 'statistics-all';
export const ORGANIZER_REPUTATION_JOB = 'reputation-all';
const STATISTICS_SCHEDULER_ID = 'group-statistics:v1';
const REPUTATION_SCHEDULER_ID = 'organizer-reputation:v1';

@Injectable()
@Processor(GROUP_INSIGHTS_QUEUE)
export class GroupInsightsProcessor extends JeigerWorkerHost<unknown, unknown> {
  protected readonly queue = GROUP_INSIGHTS_QUEUE;

  constructor(
    queues: QueueService,
    private readonly statistics: GroupStatisticsService,
    private readonly reputation: OrganizerReputationService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<unknown>): Promise<unknown> {
    switch (job.name) {
      case GROUP_STATISTICS_JOB: {
        return this.statistics.refreshAll();
      }
      case ORGANIZER_REPUTATION_JOB: {
        return this.reputation.recomputeAll();
      }
      default: {
        throw new UnrecoverableError(
          `the group-insights queue has no handler for job "${job.name}"`,
        );
      }
    }
  }
}

@Injectable()
export class GroupJobsScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(GroupJobsScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const [statisticsCron, reputationCron] = await Promise.all([
        this.config.get('group.statistics_cron'),
        this.config.get('group.reputation_cron'),
      ]);
      const queue = this.queues.queueFor(GROUP_INSIGHTS_QUEUE);
      await queue.upsertJobScheduler(
        STATISTICS_SCHEDULER_ID,
        { pattern: statisticsCron, tz: 'UTC' },
        { name: GROUP_STATISTICS_JOB },
      );
      await queue.upsertJobScheduler(
        REPUTATION_SCHEDULER_ID,
        { pattern: reputationCron, tz: 'UTC' },
        { name: ORGANIZER_REPUTATION_JOB },
      );
      this.logger.log(
        `group statistics scheduled "${statisticsCron}", organizer reputation "${reputationCron}" (UTC)`,
      );
    } catch (error) {
      this.logger.error(
        'could not register the group schedules; they will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: GROUP_INSIGHTS_QUEUE })],
  providers: [GroupInsightsProcessor, GroupJobsScheduler],
})
export class GroupJobsModule {}
