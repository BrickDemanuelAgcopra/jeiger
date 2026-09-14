/**
 * The `calendar-sync` queue's job names and how they are enqueued (`EVT-9`).
 *
 * `sync-user` reconciles one person's Google Calendar; `reconcile-all` is the
 * nightly job that enqueues a `sync-user` for every active connection. Keyed so a
 * redelivered trigger enqueues once: by the domain event's envelope id for a
 * change, by the UTC date for the nightly pass.
 */

import { Injectable, Logger } from '@nestjs/common';

import { QueueService } from '../../../../infra/queue/queue.service.js';

export const CALENDAR_SYNC_QUEUE = 'calendar-sync' as const;
export const CALENDAR_SYNC_USER_JOB = 'sync-user';
export const CALENDAR_RECONCILE_ALL_JOB = 'reconcile-all';
export const CALENDAR_SYNC_SCHEDULER_ID = 'calendar-sync-reconcile:v1';

/** A short delay, so a burst of changes to one person's events lands in one pass. */
export const CALENDAR_SYNC_DELAY_MS = 5_000;

export interface CalendarSyncUserJob {
  readonly userId: string;
}

@Injectable()
export class CalendarSyncJobs {
  private readonly logger = new Logger(CalendarSyncJobs.name);

  constructor(private readonly queues: QueueService) {}

  /** Enqueue one sync per person. Never throws: the nightly pass repairs a lost enqueue. */
  async enqueue(userIds: readonly string[], reasonKey: string): Promise<void> {
    for (const userId of new Set(userIds)) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- a handful of people per change
        await this.queues.add<CalendarSyncUserJob>(
          CALENDAR_SYNC_QUEUE,
          CALENDAR_SYNC_USER_JOB,
          { userId },
          { idempotencyKey: `calendar-sync:${userId}:${reasonKey}`, delay: CALENDAR_SYNC_DELAY_MS },
        );
      } catch (error) {
        this.logger.error(
          `could not enqueue a calendar sync for ${userId}: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      }
    }
  }
}
