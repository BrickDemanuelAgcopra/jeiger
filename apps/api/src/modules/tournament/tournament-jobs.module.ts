/**
 * The `tournament` worker (TASK-244c, `TRN-5`): one job, `tournament-sweep`, on
 * a BullMQ job scheduler (`tournament.sweep_cron`). It re-reads card shares
 * whose webhook may be lost, releases lapsed payment holds, decides shares an
 * erasure left, retries failed refunds and pays organizers out once a
 * tournament has ended (`TournamentPaymentService.sweep`), then writes and
 * charges organizers' offline-fee bills (`TournamentFeeBillService.sweep`,
 * TASK-244h) — after the payment sweep, so shares it decides are billed as decided.
 *
 * Imported by `api-worker.module.ts` alone — `RestaurantJobsModule`'s
 * arrangement: `TournamentModule` is in every process that serves or erases,
 * and the processor must not be. `BullModule.registerQueue` here is what makes
 * `@Processor()` an actual BullMQ worker. A job name this worker does not know
 * is a failure (the P48 rule). The scheduler is upserted at boot; a failure to
 * register it is logged and never fatal — a hold lapses by being touched
 * whether or not the sweep runs.
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../infra/queue/base.processor.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { TournamentModule } from './tournament.module.js';
import { TournamentFeeBillService } from './tournament-fee-bill.service.js';
import { TournamentPaymentService } from './tournament-payment.service.js';

export const TOURNAMENT_QUEUE = 'tournament' as const;
export const TOURNAMENT_SWEEP_JOB = 'tournament-sweep';
export const TOURNAMENT_SWEEP_SCHEDULER_ID = 'tournament-sweep:v1';

/** Rows of each kind one sweep moves before it stops; the next run takes the rest. */
const SWEEP_BATCH = 200;

@Injectable()
@Processor(TOURNAMENT_QUEUE)
export class TournamentProcessor extends JeigerWorkerHost<undefined> {
  protected readonly queue = TOURNAMENT_QUEUE;
  private readonly log = new Logger(TournamentProcessor.name);

  constructor(
    queues: QueueService,
    private readonly payments: TournamentPaymentService,
    private readonly feeBills: TournamentFeeBillService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<undefined>): Promise<void> {
    if (job.name === TOURNAMENT_SWEEP_JOB) {
      const now = new Date();
      const moved = await this.payments.sweep(now, SWEEP_BATCH);
      const billed = await this.feeBills.sweep(now, SWEEP_BATCH);
      this.log.log(
        `tournament sweep: ${String(moved)} share(s) or hold(s) moved, ` +
          `${String(billed)} fee bill(s) written or tried`,
      );
      return;
    }
    throw new Error(`${TOURNAMENT_QUEUE} received an unknown job name: ${job.name}`);
  }
}

/** Upserts the sweep's schedule at boot (the `GiftSweepScheduler` rule). */
@Injectable()
export class TournamentSweepScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(TournamentSweepScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('tournament.sweep_cron');
      await this.queues
        .queueFor(TOURNAMENT_QUEUE)
        .upsertJobScheduler(
          TOURNAMENT_SWEEP_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: TOURNAMENT_SWEEP_JOB },
        );
      this.logger.log(`tournament sweep scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        'could not register the tournament sweep; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  imports: [TournamentModule, BullModule.registerQueue({ name: TOURNAMENT_QUEUE })],
  providers: [TournamentProcessor, TournamentSweepScheduler],
})
export class TournamentJobsModule {}
