/**
 * TASK-092f · the daily per-group recount (`billing.organizer_seat_sweep_cron`).
 *
 * A job name on the `billing` queue rather than a queue of its own: it is
 * subscription maintenance on the same rows the dunning retries touch, it runs
 * once a day, and a new queue is a new `api-worker` claim for one job. The
 * processor dispatches on the name and fails one it does not know (P48).
 */

import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';

export const ORGANIZER_SEAT_SWEEP_JOB = 'organizer-seat-sweep';
export const ORGANIZER_SEAT_SWEEP_SCHEDULER_ID = 'organizer-seat-sweep:v1';

@Injectable()
export class OrganizerSeatSweepScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(OrganizerSeatSweepScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('billing.organizer_seat_sweep_cron');
      await this.queues
        .queueFor('billing')
        .upsertJobScheduler(
          ORGANIZER_SEAT_SWEEP_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: ORGANIZER_SEAT_SWEEP_JOB },
        );
      this.logger.log(`per-group recount sweep scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        'could not register the per-group recount sweep; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
