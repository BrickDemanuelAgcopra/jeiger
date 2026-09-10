/**
 * Registers the nightly message-retention sweep (feature map §19, §24).
 *
 * A BullMQ **job scheduler**, for the three reasons `ErasureScheduler` records:
 * one run per schedule whatever the replica count, survival across a restart,
 * and an upsert so a changed cron takes effect on the next deploy without
 * leaving a second schedule behind.
 *
 * **Only the worker registers it.** `SocialModule` is imported with
 * `processors: true` in `api-worker` and `false` in `api-core`, so an API
 * replica never creates a schedule for work it does not drain — a schedule with
 * no worker is a queue that fills up silently.
 *
 * **A failure to register does not stop boot**, the rule every store follows: a
 * Redis blip at start-up must not turn one pod's restart into a pod that will
 * not start.
 *
 * The schedule exists even when `messaging.retention_days` does not, and that is
 * deliberate: the job runs, finds no configured period, logs once and returns —
 * so turning retention on is one config write rather than a deploy.
 */

import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';

import { QueueService } from '../../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../../config/config-store.service.js';
import { MESSAGE_RETENTION_SWEEP_JOB } from './retention.jobs.js';

/** The scheduler's id in Redis. Versioned, so a replacement is deliberate. */
export const MESSAGE_RETENTION_SCHEDULER_ID = 'message-retention-sweep:v1';

@Injectable()
export class MessageRetentionScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(MessageRetentionScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const [pattern, tz] = await Promise.all([
        this.config.get('messaging.retention_cron'),
        // The same timezone the erasure sweep runs in: two nightly compliance
        // jobs drifting an hour apart because they read different keys would be
        // a thing to debug at 4am rather than a feature.
        this.config.get('privacy.erasure_sweep_timezone'),
      ]);

      await this.queues
        .queueFor('messaging-retention')
        .upsertJobScheduler(
          MESSAGE_RETENTION_SCHEDULER_ID,
          { pattern, tz },
          { name: MESSAGE_RETENTION_SWEEP_JOB },
        );

      this.logger.log(`message retention sweep scheduled: "${pattern}" (${tz})`);
    } catch (error) {
      this.logger.error(
        'could not register the message-retention schedule; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
