/**
 * What `RSVP-5` puts on the `rsvp` queue (P103a; ADR-150 §4).
 *
 * | job | what it does |
 * |---|---|
 * | `dues-renew` | one member's renewal (or trial end) has fallen due: open the period and charge it |
 * | `dues-retry` | a declined period's next retry has fallen due |
 * | `dues-remind` | a renewal is coming: tell the member |
 * | `dues-settle` | ask the ledger what happened to an attempt still in flight |
 * | `dues-payout` | pay the organizer one collected period |
 * | `dues-sweep` | everything above that a lost job or a restart dropped |
 *
 * ## A job carries the instant it was scheduled for
 *
 * The ticket timers' rule (the P82a finding): `QueueService.add` turns the key
 * into BullMQ's `jobId` and a duplicate id is **silently ignored**, so every key
 * carries the instant, and a job finding a row that says something else — a
 * member who cancelled, a renewal already taken by the sweep — does nothing.
 *
 * ## None of them is the guarantee
 *
 * The sweep is (`dues.sweep_cron`), and the state it reads is the rows'
 * `next_charge_at`, `next_retry_at`, `next_reminder_at` and `payout_due_at`. A
 * job is how the common case happens on the minute rather than on the next
 * sweep. A failure to enqueue is logged and left to the sweep.
 */

import { Injectable, Logger } from '@nestjs/common';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { RSVP_QUEUE } from '../waitlist/waitlist-timers.service.js';

export const DUES_RENEW_JOB = 'dues-renew';
export const DUES_RETRY_JOB = 'dues-retry';
export const DUES_REMIND_JOB = 'dues-remind';
export const DUES_SETTLE_JOB = 'dues-settle';
export const DUES_PAYOUT_JOB = 'dues-payout';
export const DUES_SWEEP_JOB = 'dues-sweep';

/** Every dues job's payload: which row, and the instant the row said. */
export interface DuesTimerJob {
  /** A `member_dues` id for renew and remind; a `member_dues_charges` id otherwise. */
  readonly id: string;
  /** Epoch milliseconds. */
  readonly dueAt: number;
}

/** How long after an attempt the ledger is asked about it, if nothing else has. */
export const DUES_SETTLE_AFTER_MS = 10 * 60_000;

@Injectable()
export class DuesTimers {
  private readonly logger = new Logger(DuesTimers.name);

  constructor(private readonly queues: QueueService) {}

  scheduleRenewal(duesId: string, dueAt: Date, now: Date = new Date()): Promise<boolean> {
    return this.schedule(DUES_RENEW_JOB, duesId, dueAt, now);
  }

  scheduleRetry(chargeId: string, dueAt: Date, now: Date = new Date()): Promise<boolean> {
    return this.schedule(DUES_RETRY_JOB, chargeId, dueAt, now);
  }

  scheduleReminder(duesId: string, dueAt: Date, now: Date = new Date()): Promise<boolean> {
    return this.schedule(DUES_REMIND_JOB, duesId, dueAt, now);
  }

  scheduleSettle(chargeId: string, attemptedAt: Date, now: Date = new Date()): Promise<boolean> {
    return this.schedule(
      DUES_SETTLE_JOB,
      chargeId,
      new Date(attemptedAt.getTime() + DUES_SETTLE_AFTER_MS),
      now,
    );
  }

  schedulePayout(chargeId: string, dueAt: Date, now: Date = new Date()): Promise<boolean> {
    return this.schedule(DUES_PAYOUT_JOB, chargeId, dueAt, now);
  }

  private async schedule(name: string, id: string, dueAt: Date, now: Date): Promise<boolean> {
    const job: DuesTimerJob = { id, dueAt: dueAt.getTime() };
    try {
      await this.queues.add(RSVP_QUEUE, name, job, {
        idempotencyKey: `${name}:${id}:${job.dueAt}`,
        delay: Math.max(0, dueAt.getTime() - now.getTime()),
      });
      return true;
    } catch (error) {
      // The row has committed; the sweep picks it up instead. Loud, because
      // nothing else notices.
      this.logger.error(
        `could not schedule ${name} for ${id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }
}
