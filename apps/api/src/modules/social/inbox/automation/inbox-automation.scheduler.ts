/**
 * Registers the inbox automation sweep (TASK-332 · `INB-2`).
 *
 * It rides the social module's existing `messaging-retention` queue — the one
 * `api-worker` already drains — under its own job name and scheduler id, so no
 * new queue has to be claimed by a deployable. A follow-up's deadline is a
 * column (`inbox_follow_ups.due_at`); this job only reads the rows that are
 * due, so there is no per-follow-up job to find and remove when a customer
 * replies.
 */

import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';

import { QueueService } from '../../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../../config/config-store.service.js';

export const INBOX_AUTOMATION_SWEEP_JOB = 'inbox-automation-sweep';
export const INBOX_AUTOMATION_SCHEDULER_ID = 'inbox-automation-sweep:v1';

@Injectable()
export class InboxAutomationScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(InboxAutomationScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('inbox.automation_sweep_cron');
      await this.queues
        .queueFor('messaging-retention')
        .upsertJobScheduler(
          INBOX_AUTOMATION_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: INBOX_AUTOMATION_SWEEP_JOB },
        );
      this.logger.log(`inbox automation sweep scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        'could not register the inbox automation sweep; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
