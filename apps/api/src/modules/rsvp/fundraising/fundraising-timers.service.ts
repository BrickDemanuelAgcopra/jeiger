/**
 * What `RSVP-5` fundraising puts on the `rsvp` queue (P103b; ADR-151 §4).
 *
 * | job | what it does |
 * |---|---|
 * | `fundraising-close` | a campaign's deadline has come: close it and schedule its payout |
 * | `donation-settle` | ask the ledger what happened to a donation still open |
 * | `fundraising-payout` | pay the organizer a closed campaign's gifts |
 * | `fundraising-sweep` | everything above that a lost job dropped, plus pledge reminders, abandoned payments and a cancelled campaign's refunds |
 *
 * `DuesTimers`' rules: a job carries the instant it was scheduled for (a
 * duplicate BullMQ id is silently ignored, so the instant is in the key), a job
 * finding a row that says something else does nothing, and none of them is the
 * guarantee — the sweep (`fundraising.sweep_cron`) is.
 */

import { Injectable, Logger } from '@nestjs/common';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { RSVP_QUEUE } from '../waitlist/waitlist-timers.service.js';

export const FUNDRAISING_CLOSE_JOB = 'fundraising-close';
export const DONATION_SETTLE_JOB = 'donation-settle';
export const FUNDRAISING_PAYOUT_JOB = 'fundraising-payout';
export const FUNDRAISING_SWEEP_JOB = 'fundraising-sweep';

/** Every fundraising job's payload: which row, and the instant the row said. */
export interface FundraisingTimerJob {
  /** A campaign id for close and payout; a donation id for settle. */
  readonly id: string;
  /** Epoch milliseconds. */
  readonly dueAt: number;
}

/** How long after a checkout the ledger is asked about it, if nothing else has. */
export const DONATION_SETTLE_AFTER_MS = 10 * 60_000;

@Injectable()
export class FundraisingTimers {
  private readonly logger = new Logger(FundraisingTimers.name);

  constructor(private readonly queues: QueueService) {}

  scheduleClose(campaignId: string, deadline: Date, now: Date = new Date()): Promise<boolean> {
    return this.schedule(FUNDRAISING_CLOSE_JOB, campaignId, deadline, now);
  }

  scheduleSettle(donationId: string, openedAt: Date, now: Date = new Date()): Promise<boolean> {
    return this.schedule(
      DONATION_SETTLE_JOB,
      donationId,
      new Date(openedAt.getTime() + DONATION_SETTLE_AFTER_MS),
      now,
    );
  }

  schedulePayout(campaignId: string, dueAt: Date, now: Date = new Date()): Promise<boolean> {
    return this.schedule(FUNDRAISING_PAYOUT_JOB, campaignId, dueAt, now);
  }

  private async schedule(name: string, id: string, dueAt: Date, now: Date): Promise<boolean> {
    const job: FundraisingTimerJob = { id, dueAt: dueAt.getTime() };
    try {
      await this.queues.add(RSVP_QUEUE, name, job, {
        idempotencyKey: `${name}:${id}:${job.dueAt}`,
        delay: Math.max(0, dueAt.getTime() - now.getTime()),
      });
      return true;
    } catch (error) {
      // The row has committed; the sweep picks it up instead.
      this.logger.error(
        `could not schedule ${name} for ${id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }
}
