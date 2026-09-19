/**
 * The `restaurant` worker (P81 · `RST-1`): reservation reminders, a notified
 * waitlist party's claim window, and the hold sweep.
 *
 * Imported by `api-worker.module.ts` alone — the `EventJobsModule`
 * arrangement: `RestaurantModule` is in every process that serves or erases,
 * and the processor must not be. `BullModule.registerQueue` here is what makes
 * `@Processor()` an actual BullMQ worker; without it every reminder waits
 * forever and nothing says so (CLAUDE.md, Notifications).
 *
 * A job name this worker does not know is a **failure**, not a silent success
 * (the P48 rule). The sweep is registered as a job scheduler at boot; a
 * failure to register it is logged and never fatal — a lapsed hold holds
 * nothing whether or not the sweep runs.
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../infra/queue/base.processor.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import {
  RESERVATION_REMINDER_JOB,
  RESTAURANT_QUEUE,
  RESTAURANT_SWEEP_JOB,
  RESTAURANT_SWEEP_SCHEDULER_ID,
  WAITLIST_CLAIM_JOB,
  type ReservationReminderJob,
  type WaitlistClaimJob,
} from './restaurant.jobs.js';
import { ReservationService } from './reservations/reservation.service.js';
import { WaitlistService } from './waitlist/waitlist.service.js';

/** Holds one sweep settles before it stops; the next run takes the rest. */
const SWEEP_BATCH = 500;

type RestaurantJob = ReservationReminderJob | WaitlistClaimJob | undefined;

@Injectable()
@Processor(RESTAURANT_QUEUE)
export class RestaurantProcessor extends JeigerWorkerHost<RestaurantJob> {
  protected readonly queue = RESTAURANT_QUEUE;
  private readonly log = new Logger(RestaurantProcessor.name);

  constructor(
    queues: QueueService,
    private readonly reservations: ReservationService,
    private readonly waitlist: WaitlistService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<RestaurantJob>): Promise<void> {
    if (job.name === RESERVATION_REMINDER_JOB && job.data !== undefined) {
      const outcome = await this.reservations.deliverReminder(job.data as ReservationReminderJob);
      this.log.debug(`reminder ${job.id ?? '?'}: ${outcome}`);
      return;
    }
    if (job.name === WAITLIST_CLAIM_JOB && job.data !== undefined) {
      const outcome = await this.waitlist.expireClaim(job.data as WaitlistClaimJob);
      this.log.debug(`claim window ${job.id ?? '?'}: ${outcome}`);
      return;
    }
    if (job.name === RESTAURANT_SWEEP_JOB) {
      const expired = await this.reservations.expireLapsedHolds(new Date(), SWEEP_BATCH);
      this.log.log(`restaurant sweep: ${expired} lapsed hold(s) marked expired`);
      return;
    }
    throw new Error(`${RESTAURANT_QUEUE} received an unknown job name: ${job.name}`);
  }
}

/** Upserts the sweep's schedule at boot (the `GiftSweepScheduler` rule). */
@Injectable()
export class RestaurantSweepScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(RestaurantSweepScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('reservation.sweep_cron');
      await this.queues
        .queueFor(RESTAURANT_QUEUE)
        .upsertJobScheduler(
          RESTAURANT_SWEEP_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: RESTAURANT_SWEEP_JOB },
        );
      this.logger.log(`reservation hold sweep scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        'could not register the reservation hold sweep; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: RESTAURANT_QUEUE })],
  providers: [RestaurantProcessor, RestaurantSweepScheduler],
})
export class RestaurantJobsModule {}
