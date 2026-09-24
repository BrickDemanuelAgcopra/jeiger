/**
 * The three things `RSVP-4` puts on the `rsvp` queue (P86b; ADR-104).
 *
 * | job | what it does |
 * |---|---|
 * | `ticket-order-settle` | ask the ledger what happened to one order's charge |
 * | `ticket-payout` | pay one event's organizer, once the event is over |
 * | `ticket-sweep` | lapsed holds and payouts nothing has picked up |
 *
 * ## A job carries the instant it was scheduled for
 *
 * `QueueService.add` turns the idempotency key into BullMQ's `jobId`, and
 * BullMQ **silently ignores** an `add` whose id exists — so a job keyed on the
 * row alone makes a reschedule a no-op with nothing anywhere saying so (the
 * P82a finding). Both delayed jobs carry the instant in the key, so a
 * superseded job finds a row that disagrees and does nothing.
 *
 * ## Neither job is the guarantee
 *
 * A hold **expires by being read** — `hold_expires_at` against the caller's own
 * `now` in `RsvpStore.headcount` and in `TicketStore.tierSold` — so a place is
 * back the instant the deadline passes, whether or not anything has settled the
 * row. `ticket-order-settle` exists because `ticket.payment.updated` is
 * best-effort, and `ticket-sweep` exists because nobody watches a screen for a
 * payout that never went out.
 */

import { Injectable, Logger } from '@nestjs/common';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { RSVP_QUEUE } from '../waitlist/waitlist-timers.service.js';

export const TICKET_SETTLE_JOB = 'ticket-order-settle';
export const TICKET_PAYOUT_JOB = 'ticket-payout';
export const TICKET_SWEEP_JOB = 'ticket-sweep';

export interface TicketSettleJob {
  readonly orderId: string;
  /** The hold this job was scheduled for, in epoch milliseconds. */
  readonly dueAt: number;
}

export interface TicketPayoutJob {
  readonly eventId: string;
  /** The `payout_due_at` this job was scheduled for, re-checked under the lock. */
  readonly dueAt: number;
}

@Injectable()
export class TicketTimers {
  private readonly logger = new Logger(TicketTimers.name);

  constructor(private readonly queues: QueueService) {}

  /**
   * Ask the ledger about this order when its hold runs out.
   *
   * Scheduled at checkout and never cancelled: an order that settles first
   * makes the job a no-op, because `settle` finds a row that is no longer
   * `pending`. Removal would be hygiene, and there is no act to hang it on.
   */
  async scheduleSettle(orderId: string, dueAt: Date, now: Date = new Date()): Promise<boolean> {
    const job: TicketSettleJob = { orderId, dueAt: dueAt.getTime() };
    try {
      await this.queues.add(RSVP_QUEUE, TICKET_SETTLE_JOB, job, {
        idempotencyKey: `ticket-settle:${orderId}:${job.dueAt}`,
        delay: Math.max(0, dueAt.getTime() - now.getTime()),
      });
      return true;
    } catch (error) {
      // The order has committed and the buyer has a client secret; an
      // unscheduled settle is picked up by `ticket-sweep` instead. Loud,
      // because nothing else notices.
      this.logger.error(
        `could not schedule the settle for order ${orderId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }

  /**
   * Pay the organizer when the event is over.
   *
   * Enqueued after the **first** settled order and after a reschedule, both of
   * which read `event_ticket_payouts.payout_due_at` — so the key always carries
   * the instant the row says, and a stale job finds it moved.
   */
  async schedulePayout(eventId: string, dueAt: Date, now: Date = new Date()): Promise<boolean> {
    const job: TicketPayoutJob = { eventId, dueAt: dueAt.getTime() };
    try {
      await this.queues.add(RSVP_QUEUE, TICKET_PAYOUT_JOB, job, {
        idempotencyKey: `ticket-payout:${eventId}:${job.dueAt}`,
        delay: Math.max(0, dueAt.getTime() - now.getTime()),
      });
      return true;
    } catch (error) {
      this.logger.error(
        `could not schedule the ticket payout for event ${eventId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }
}
