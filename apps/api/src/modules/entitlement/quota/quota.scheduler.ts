/**
 * Registers the quota reset and the nightly reconciliation (`PLAN-2`, PDD §6,
 * CLAUDE.md "Background work: nightly quota reconciliation").
 *
 * BullMQ **job schedulers** rather than a cron container or a `setInterval`,
 * for the three reasons `ErasureScheduler` states and which apply identically
 * here:
 *
 *  - **Exactly one run per schedule, whatever the replica count.** The schedule
 *    lives in Redis under a stable id, so twenty worker pods upserting it at
 *    boot produce one schedule and one job — where twenty `setInterval` timers
 *    would produce twenty concurrent passes over the same table.
 *  - **It survives a restart.** The next run is a delayed job in Redis, not a
 *    timer in a process Kubernetes may replace at any moment.
 *  - **Upsert, not create.** An operator changing `quota.reset_cron` takes
 *    effect on the next deploy or restart, and a schedule registered twice is
 *    still one schedule.
 *
 * **Only the worker registers them.** `EntitlementModule` is imported with
 * `processors: true` in `api-worker` and `false` in `api-core`, so an API
 * replica never creates a schedule for work it does not drain — a schedule with
 * no worker is a queue that fills up silently.
 *
 * **A failure to register does not stop boot.** The rule every store follows: a
 * Redis blip at start-up must not turn one pod's restart into a pod that will
 * not start. It is logged at `error`, and the next restart upserts it again.
 * The cost of a missed registration is bounded and unusually low here — neither
 * job is on the correctness path, because the Redis counters expire on their
 * own.
 */

import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { QUOTA_RECONCILE_JOB, QUOTA_RESET_JOB } from './quota.jobs.js';

/**
 * The schedulers' ids in Redis.
 *
 * Stable and versioned: changing a pattern updates the schedule in place, while
 * a change that must *replace* it — a different job name, a different queue —
 * bumps the suffix so the old one can be removed deliberately rather than left
 * running beside the new one.
 */
export const QUOTA_RESET_SCHEDULER_ID = 'quota-reset:v1';
export const QUOTA_RECONCILE_SCHEDULER_ID = 'quota-reconcile:v1';

@Injectable()
export class QuotaScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(QuotaScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const [resetPattern, reconcilePattern, tz] = await Promise.all([
        this.config.get('quota.reset_cron'),
        this.config.get('quota.reconcile_cron'),
        this.config.get('quota.reset_timezone'),
      ]);

      const queue = this.queues.queueFor('quota');
      await queue.upsertJobScheduler(
        QUOTA_RESET_SCHEDULER_ID,
        { pattern: resetPattern, tz },
        { name: QUOTA_RESET_JOB },
      );
      await queue.upsertJobScheduler(
        QUOTA_RECONCILE_SCHEDULER_ID,
        { pattern: reconcilePattern, tz },
        { name: QUOTA_RECONCILE_JOB },
      );

      this.logger.log(
        `quota reset scheduled "${resetPattern}" and reconciliation "${reconcilePattern}" (${tz})`,
      );
    } catch (error) {
      this.logger.error(
        'could not register the quota schedules; they will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
