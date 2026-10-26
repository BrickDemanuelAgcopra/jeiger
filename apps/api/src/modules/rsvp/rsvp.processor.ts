/**
 * The `rsvp` queue — `RSVP-2`'s claim windows and `RSVP-3`'s attendance
 * retention (P86a; ADR-103).
 *
 * | job | what it does |
 * |---|---|
 * | `waitlist-claim-expiry` | one offer's window has fallen due: settle it and offer the place on |
 * | `attendance-retention` | delete check-in history older than `rsvp.attendance_retention_days` |
 * | `answer-retention` | clear registration answers `rsvp.answer_retention_days` after the event ends (P100d) |
 * | `ticket-order-settle` | ask the ledger what happened to one order's charge (P86b) |
 * | `ticket-payout` | pay one event's organizer, once the event is over (P86b) |
 * | `ticket-sweep` | lapsed checkout holds, and payouts nothing picked up (P86b) |
 * | `dues-renew`, `dues-retry`, `dues-remind`, `dues-settle` | one member's dues cycle (P103a) |
 * | `dues-payout` | pay the organizer one collected dues period (P103a) |
 * | `dues-sweep` | every dues renewal, retry, reminder, settle, expiry and payout that is due (P103a) |
 * | `fundraising-close`, `donation-settle`, `fundraising-payout` | one campaign's close, one donation's outcome, one campaign's payout (P103b) |
 * | `fundraising-sweep` | every close, settle, abandonment, pledge reminder, cancelled-campaign refund and payout that is due (P103b) |
 *
 * **An unknown job name is an `UnrecoverableError`**, not a quiet success: a
 * queue that completes work it cannot do looks exactly like a queue that did it
 * (`RsvpReminderProcessor`'s rule, which is why the claim expiry is here and
 * not a third name on the `reminder` queue).
 *
 * The retention half **does nothing until somebody decides**:
 * `rsvp.attendance_retention_days` has no catalogued default, for the reason
 * `event.comment_retention_days` has none — no document states a period, and a
 * guessed number would start deleting the evidence that somebody did or did not
 * turn up on a date this repository invented.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';

import { JeigerWorkerHost } from '../../infra/queue/base.processor.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { ANSWER_RETENTION_JOB, AnswerRetention } from './forms/answer-retention.service.js';
import {
  ATTENDANCE_RETENTION_JOB,
  RSVP_QUEUE,
  WAITLIST_CLAIM_JOB,
  type WaitlistClaimJob,
} from './waitlist/waitlist-timers.service.js';
import { EventWaitlistService } from './waitlist/waitlist.service.js';
import { RsvpStore } from './rsvp.store.js';
import {
  TICKET_PAYOUT_JOB,
  TICKET_SETTLE_JOB,
  TICKET_SWEEP_JOB,
  type TicketPayoutJob,
  type TicketSettleJob,
} from './tickets/ticket-timers.service.js';
import { TicketOrderService } from './tickets/ticket-order.service.js';
import { TicketPayoutService } from './tickets/ticket-payout.service.js';
import { DuesCycleService } from './dues/dues-cycle.service.js';
import { DuesPayoutService } from './dues/dues-payout.service.js';
import { DonationSettlementService } from './fundraising/donation-settlement.service.js';
import { FundraisingCampaignService } from './fundraising/fundraising-campaign.service.js';
import { FundraisingPayoutService } from './fundraising/fundraising-payout.service.js';
import {
  DONATION_SETTLE_JOB,
  FUNDRAISING_CLOSE_JOB,
  FUNDRAISING_PAYOUT_JOB,
  FUNDRAISING_SWEEP_JOB,
  type FundraisingTimerJob,
} from './fundraising/fundraising-timers.service.js';
import {
  DUES_PAYOUT_JOB,
  DUES_REMIND_JOB,
  DUES_RENEW_JOB,
  DUES_RETRY_JOB,
  DUES_SETTLE_JOB,
  DUES_SWEEP_JOB,
  type DuesTimerJob,
} from './dues/dues-timers.service.js';
import { MeetupGuestRetention } from './meetup/meetup-guest-retention.service.js';

/** How many history rows one retention pass removes before asking for another. */
export const ATTENDANCE_RETENTION_BATCH = 1_000;

/** How many lapsed holds or due payouts one ticket pass settles before asking for another. */
export const TICKET_SWEEP_BATCH = 100;

export interface RsvpJobResult {
  readonly job: string;
  /** Whether the job changed anything — false for a superseded claim expiry. */
  readonly acted: boolean;
  readonly rows?: number;
  readonly more?: boolean;
}

@Injectable()
@Processor(RSVP_QUEUE)
export class RsvpQueueProcessor extends JeigerWorkerHost<unknown, RsvpJobResult> {
  protected readonly queue = RSVP_QUEUE;

  constructor(
    queues: QueueService,
    private readonly waitlist: EventWaitlistService,
    private readonly store: RsvpStore,
    private readonly config: ConfigStore,
    private readonly orders: TicketOrderService,
    private readonly payouts: TicketPayoutService,
    private readonly answers: AnswerRetention,
    private readonly dues: DuesCycleService,
    private readonly duesPayouts: DuesPayoutService,
    private readonly campaigns: FundraisingCampaignService,
    private readonly donations: DonationSettlementService,
    private readonly fundraisingPayouts: FundraisingPayoutService,
    // TASK-173 · `RSVP-7`: a Meetup's guests without an account, after it ends.
    private readonly meetupGuests: MeetupGuestRetention,
  ) {
    super(queues);
  }

  protected async handle(job: Job<unknown>): Promise<RsvpJobResult> {
    if (job.name === WAITLIST_CLAIM_JOB) {
      const acted = await this.waitlist.settleClaim(job.data as WaitlistClaimJob);
      return { job: job.name, acted };
    }
    if (job.name === ATTENDANCE_RETENTION_JOB) {
      return this.sweepAttendance(new Date());
    }
    if (job.name === TICKET_SETTLE_JOB) {
      const data = job.data as TicketSettleJob;
      const acted = await this.orders.settle(data.orderId);
      return { job: job.name, acted };
    }
    if (job.name === TICKET_PAYOUT_JOB) {
      const acted = await this.payouts.payoutDue(job.data as TicketPayoutJob, new Date());
      return { job: job.name, acted };
    }
    if (job.name === TICKET_SWEEP_JOB) {
      return this.sweepTickets(new Date());
    }
    if (job.name === DUES_RENEW_JOB) {
      // Each re-checks its row's own instant against now, so a job for an
      // instant the row no longer says does nothing.
      return { job: job.name, acted: await this.dues.renew((job.data as DuesTimerJob).id) };
    }
    if (job.name === DUES_RETRY_JOB) {
      return { job: job.name, acted: await this.dues.attempt((job.data as DuesTimerJob).id) };
    }
    if (job.name === DUES_REMIND_JOB) {
      return { job: job.name, acted: await this.dues.remind((job.data as DuesTimerJob).id) };
    }
    if (job.name === DUES_SETTLE_JOB) {
      return { job: job.name, acted: await this.dues.settle((job.data as DuesTimerJob).id, null) };
    }
    if (job.name === DUES_PAYOUT_JOB) {
      const acted = await this.duesPayouts.payoutDue(job.data as DuesTimerJob, new Date());
      return { job: job.name, acted };
    }
    if (job.name === DUES_SWEEP_JOB) {
      return this.sweepDues(new Date());
    }
    if (job.name === FUNDRAISING_CLOSE_JOB) {
      const acted = await this.campaigns.closeDue(job.data as FundraisingTimerJob, new Date());
      return { job: job.name, acted };
    }
    if (job.name === DONATION_SETTLE_JOB) {
      const acted = await this.donations.settle((job.data as FundraisingTimerJob).id);
      return { job: job.name, acted };
    }
    if (job.name === FUNDRAISING_PAYOUT_JOB) {
      const acted = await this.fundraisingPayouts.payoutDue(
        job.data as FundraisingTimerJob,
        new Date(),
      );
      return { job: job.name, acted };
    }
    if (job.name === FUNDRAISING_SWEEP_JOB) {
      return this.sweepFundraising(new Date());
    }
    if (job.name === ANSWER_RETENTION_JOB) {
      const now = new Date();
      const result = await this.answers.sweep(now);
      // TASK-173: the same "after the event ends" clock erases Meetup visitors.
      const guests = await this.meetupGuests.sweep(now);
      return {
        job: job.name,
        acted: result.acted || guests.guests > 0,
        rows: result.rows + guests.guests,
        more: result.more,
      };
    }
    throw new UnrecoverableError(`the rsvp queue has no handler for job "${job.name}"`);
  }

  /** One retention pass. Public for the fake-clock tests. */
  async sweepAttendance(now: Date): Promise<RsvpJobResult> {
    const days = await this.retentionDays();
    if (days === null) {
      return { job: ATTENDANCE_RETENTION_JOB, acted: false, rows: 0, more: false };
    }
    const before = new Date(now.getTime() - days * 86_400_000);
    const rows = await this.store.deleteCheckInsBefore(before, ATTENDANCE_RETENTION_BATCH);
    const more = rows === ATTENDANCE_RETENTION_BATCH;
    if (more) {
      await this.queues.add(RSVP_QUEUE, ATTENDANCE_RETENTION_JOB, { sweep: true });
    }
    this.logger.log(
      `check-in retention: ${rows} row(s) older than ${days} day(s)` +
        (more ? '; another pass enqueued' : ''),
    );
    return { job: ATTENDANCE_RETENTION_JOB, acted: rows > 0, rows, more };
  }

  /**
   * One ticket pass: lapsed checkout holds, then payouts nothing picked up.
   *
   * Both are bookkeeping — a hold stops counting the instant its deadline passes
   * whatever this row says, and a payout that missed its job is one nobody
   * watches a screen for. Public for the fake-clock tests.
   */
  async sweepTickets(now: Date): Promise<RsvpJobResult> {
    const closed = await this.orders.sweepHolds(now, TICKET_SWEEP_BATCH);
    const paid = await this.payouts.sweep(now, TICKET_SWEEP_BATCH);
    const more = closed === TICKET_SWEEP_BATCH || paid === TICKET_SWEEP_BATCH;
    if (more) await this.queues.add(RSVP_QUEUE, TICKET_SWEEP_JOB, { sweep: true });
    return { job: TICKET_SWEEP_JOB, acted: closed + paid > 0, rows: closed + paid, more };
  }

  /**
   * One dues pass (P103a): renewals, retries, reminders, attempts still in
   * flight, abandoned first payments and payouts. Re-enqueues itself while any
   * half filled its batch. Public for the fake-clock tests.
   */
  async sweepDues(now: Date): Promise<RsvpJobResult> {
    const batch = await this.config.get('dues.sweep_batch_size');
    const result = await this.dues.sweep(now, batch);
    if (result.more) await this.queues.add(RSVP_QUEUE, DUES_SWEEP_JOB, { sweep: true });
    return { job: DUES_SWEEP_JOB, acted: result.acted > 0, rows: result.acted, more: result.more };
  }

  /**
   * One fundraising pass (P103b): closes, open payments, pledge reminders,
   * crashed refund holds, cancelled campaigns' refunds and payouts. Re-enqueues
   * itself while any half filled its batch. Public for the fake-clock tests.
   */
  async sweepFundraising(now: Date): Promise<RsvpJobResult> {
    const batch = await this.config.get('fundraising.sweep_batch_size');
    const result = await this.campaigns.sweep(now, batch);
    if (result.more) await this.queues.add(RSVP_QUEUE, FUNDRAISING_SWEEP_JOB, { sweep: true });
    return {
      job: FUNDRAISING_SWEEP_JOB,
      acted: result.acted > 0,
      rows: result.acted,
      more: result.more,
    };
  }

  /** The configured period, or `null` — the store refuses an undefaulted key with no row. */
  private async retentionDays(): Promise<number | null> {
    try {
      return await this.config.get('rsvp.attendance_retention_days');
    } catch {
      return null;
    }
  }
}
