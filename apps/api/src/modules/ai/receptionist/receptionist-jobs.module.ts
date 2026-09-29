/**
 * The `receptionist` worker (P99a · `AIP-1`): a finished call's transcription
 * and summary, and the nightly retention sweep (`receptionist.retention_cron`).
 *
 * Imported by `api-worker.module.ts` alone — the `RestaurantJobsModule`
 * arrangement: `ReceptionistModule` is in every process that serves or erases,
 * and the processor must not be. `BullModule.registerQueue` is what makes
 * `@Processor()` a BullMQ worker. A job name this worker does not know is a
 * **failure** (the P48 rule). The sweep is a job scheduler registered at boot;
 * a failure to register it is logged and never fatal.
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { ReceptionistModule } from './receptionist.module.js';
import { ReceptionistRecordsService } from './receptionist-records.service.js';
import {
  RECEPTIONIST_QUEUE,
  RECEPTIONIST_RETENTION_JOB,
  RECEPTIONIST_RETENTION_SCHEDULER_ID,
  RECEPTIONIST_SUMMARY_JOB,
  type ReceptionistSummaryJob,
} from './receptionist.jobs.js';

/** Calls one sweep settles before it stops; the next run takes the rest. */
const RETENTION_BATCH = 500;

@Injectable()
@Processor(RECEPTIONIST_QUEUE)
export class ReceptionistProcessor extends JeigerWorkerHost<ReceptionistSummaryJob | undefined> {
  protected readonly queue = RECEPTIONIST_QUEUE;
  private readonly log = new Logger(ReceptionistProcessor.name);

  constructor(
    queues: QueueService,
    private readonly records: ReceptionistRecordsService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<ReceptionistSummaryJob | undefined>): Promise<void> {
    if (job.name === RECEPTIONIST_SUMMARY_JOB && job.data !== undefined) {
      const outcome = await this.records.summarise(job.data);
      this.log.debug(`receptionist summary ${job.id ?? '?'}: ${outcome}`);
      return;
    }
    if (job.name === RECEPTIONIST_RETENTION_JOB) {
      const outcome = await this.records.sweepRetention(new Date(), RETENTION_BATCH);
      this.log.log(
        `receptionist retention: ${outcome.recordingsDeleted} recording(s) deleted, ` +
          `${outcome.recordingsLeft} left for the next run, ${outcome.callsRedacted} call(s) erased`,
      );
      return;
    }
    throw new Error(`${RECEPTIONIST_QUEUE} received an unknown job name: ${job.name}`);
  }
}

/** Upserts the retention sweep's schedule at boot (the `RestaurantSweepScheduler` rule). */
@Injectable()
export class ReceptionistRetentionScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(ReceptionistRetentionScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('receptionist.retention_cron');
      await this.queues
        .queueFor(RECEPTIONIST_QUEUE)
        .upsertJobScheduler(
          RECEPTIONIST_RETENTION_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: RECEPTIONIST_RETENTION_JOB },
        );
      this.logger.log(`receptionist retention sweep scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        'could not register the receptionist retention sweep; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  imports: [ReceptionistModule, BullModule.registerQueue({ name: RECEPTIONIST_QUEUE })],
  providers: [ReceptionistProcessor, ReceptionistRetentionScheduler],
})
export class ReceptionistJobsModule {}
