/**
 * Registers the nightly erasure sweep (`AUTH-6`, CLAUDE.md "Background work").
 *
 * A BullMQ **job scheduler** rather than a cron container or a `setInterval`.
 * Three properties follow from that, and all three are why:
 *
 *  - **Exactly one run per schedule, whatever the replica count.** The schedule
 *    lives in Redis under a stable id, so twenty worker pods upserting it at
 *    boot produce one schedule and one job — where twenty `setInterval` timers
 *    would produce twenty concurrent sweeps of the same table.
 *  - **It survives a restart.** The next run is a delayed job in Redis, not a
 *    timer in a process that Kubernetes may replace at any moment.
 *  - **Upsert, not create.** An operator changing `privacy.erasure_sweep_cron`
 *    takes effect on the next deploy or restart, and a schedule registered
 *    twice is still one schedule.
 *
 * **Only the worker registers it.** `ErasureModule` is imported with
 * `processors: true` in `api-worker` and `false` in `api-core`, so an API
 * replica never creates a schedule for work it does not drain. That matters
 * more than it sounds: a schedule with no worker is a queue that fills up
 * silently, which is the exact failure `NotificationModule.forRoot` exists to
 * prevent one layer down.
 *
 * **A failure to register does not stop boot.** The same rule every store
 * follows: a Redis blip at start-up must not turn one pod's restart into a pod
 * that will not start. It is logged at `error`, and the next restart or deploy
 * upserts it again.
 *
 * The sweep's *payload* is empty on purpose — see `ErasureSweepJob`. Its batch
 * size is read from config at run time, so changing it does not require the
 * schedule to be rewritten.
 */

import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { ERASURE_SWEEP_JOB } from './erasure.jobs.js';

/**
 * The scheduler's id in Redis.
 *
 * Stable and versioned: changing the pattern updates this schedule in place,
 * while a change that must *replace* it (a different job name, a different
 * queue) bumps the suffix so the old one can be removed deliberately rather
 * than left running beside the new one.
 */
export const ERASURE_SCHEDULER_ID = 'erasure-sweep:v1';

@Injectable()
export class ErasureScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(ErasureScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const [pattern, tz] = await Promise.all([
        this.config.get('privacy.erasure_sweep_cron'),
        this.config.get('privacy.erasure_sweep_timezone'),
      ]);

      await this.queues
        .queueFor('erasure')
        .upsertJobScheduler(ERASURE_SCHEDULER_ID, { pattern, tz }, { name: ERASURE_SWEEP_JOB });

      this.logger.log(`erasure sweep scheduled: "${pattern}" (${tz})`);
    } catch (error) {
      this.logger.error(
        'could not register the erasure sweep schedule; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
