/**
 * The permit sweep's job and its schedule — TASK-295 (`BIZ-12` D, PDD §8.15 D).
 *
 * **On the `product-stats` queue, not a queue of its own.** It is one job a day
 * over the products table, drained by the worker that already drains product
 * work in `api-worker` (`ProductStatsProcessor` dispatches on the job name), so
 * no new queue name, Helm queue list or KEDA trigger is needed for it. A
 * roll-up backlog delays it by minutes at worst, which a daily pass tolerates.
 *
 * The schedule is `product.permit_sweep_cron` (UTC), upserted at boot by the
 * worker alone; a failure to register is logged and retried on the next boot.
 */

import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';

export const PERMIT_SWEEP_QUEUE = 'product-stats' as const;
export const PERMIT_SWEEP_JOB = 'product-permit-sweep';
export const PERMIT_SWEEP_SCHEDULER_ID = 'product-permit-sweep:v1';

@Injectable()
export class ProductPermitSweepScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(ProductPermitSweepScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('product.permit_sweep_cron');
      await this.queues
        .queueFor(PERMIT_SWEEP_QUEUE)
        .upsertJobScheduler(
          PERMIT_SWEEP_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: PERMIT_SWEEP_JOB },
        );
      this.logger.log(`permit sweep scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        'could not register the permit sweep; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
