/**
 * The `calendar-sync` queue's worker (`EVT-9`). Registered only in `api-worker`
 * (`EventJobsModule`).
 *
 * `sync-user` runs `GoogleCalendarSync.syncUser`; a provider failure other than a
 * refused token is thrown so the shared retry policy applies. `reconcile-all`
 * walks every active Google Calendar connection and enqueues one `sync-user` per
 * person keyed by the UTC date, so a re-run of the nightly job enqueues nothing
 * twice. A job name this worker does not know is **failed, not swallowed**.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../../infra/queue/base.processor.js';
import { QueueService } from '../../../../infra/queue/queue.service.js';
import { IntegrationConnectionStore } from '../../integrations/integration-connection.store.js';
import {
  CALENDAR_RECONCILE_ALL_JOB,
  CALENDAR_SYNC_QUEUE,
  CALENDAR_SYNC_USER_JOB,
  CalendarSyncJobs,
  type CalendarSyncUserJob,
} from './calendar-sync.jobs.js';
import { GoogleCalendarSync } from './google-calendar-sync.service.js';

const RECONCILE_PAGE = 500;

@Injectable()
@Processor(CALENDAR_SYNC_QUEUE)
export class CalendarSyncProcessor extends JeigerWorkerHost<
  CalendarSyncUserJob | Record<string, never>
> {
  protected readonly queue = CALENDAR_SYNC_QUEUE;

  constructor(
    queues: QueueService,
    private readonly sync: GoogleCalendarSync,
    private readonly connections: IntegrationConnectionStore,
    private readonly jobs: CalendarSyncJobs,
  ) {
    super(queues);
  }

  protected async handle(job: Job<CalendarSyncUserJob | Record<string, never>>): Promise<void> {
    switch (job.name) {
      case CALENDAR_SYNC_USER_JOB: {
        const { userId } = job.data as CalendarSyncUserJob;
        await this.sync.syncUser(userId);
        return;
      }
      case CALENDAR_RECONCILE_ALL_JOB: {
        const day = new Date().toISOString().slice(0, 10);
        let after: string | null = null;
        for (;;) {
          // oxlint-disable-next-line no-await-in-loop -- keyset pages
          const page = await this.connections.activeUserIds(
            'google_calendar',
            after,
            RECONCILE_PAGE,
          );
          if (page.length === 0) return;
          // oxlint-disable-next-line no-await-in-loop
          await this.jobs.enqueue(page, `nightly:${day}`);
          after = page.at(-1) ?? null;
          if (page.length < RECONCILE_PAGE) return;
        }
      }
      default: {
        throw new UnrecoverableError(
          `the calendar-sync queue has no handler for job "${job.name}"`,
        );
      }
    }
  }
}
