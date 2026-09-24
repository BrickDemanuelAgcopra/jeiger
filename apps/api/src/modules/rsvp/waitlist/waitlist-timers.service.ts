/**
 * The claim window's delayed job, and the attendance retention sweep — the two
 * things `modules/rsvp` puts on the `rsvp` queue (P86a; ADR-103).
 *
 * ## A job carries the instant it was scheduled for
 *
 * `waitlist-claim-expiry` is keyed on the entry **and its `offered_at`**, which
 * is the P82a rule with teeth: `QueueService.add` turns the idempotency key into
 * BullMQ's `jobId`, and BullMQ *silently ignores* an `add` whose id already
 * exists — so keying on the entry alone would make a re-offer after a lapse a
 * no-op with nothing anywhere saying so. Keyed on both, a superseded job finds
 * a row whose `offered_at` disagrees and does nothing.
 *
 * ## The job is not the guarantee
 *
 * A held place **expires by being read** (`claim_expires_at` against `now` in
 * `RsvpStore.headcount`), so an offer that lapses is already spent as far as
 * capacity is concerned before any job runs. What the job adds is the *next*
 * offer and the message to the person who lost the place — work that has to
 * happen even if nobody touches the event again. Removing a job is hygiene, not
 * the rule (the P60 posture).
 */

import { Injectable, Logger } from '@nestjs/common';

import { QueueService } from '../../../infra/queue/queue.service.js';
import type { WaitlistEntryRow } from '../entities/rsvp.entity.js';

export const RSVP_QUEUE = 'rsvp' as const;
export const WAITLIST_CLAIM_JOB = 'waitlist-claim-expiry';
export const ATTENDANCE_RETENTION_JOB = 'attendance-retention';

export interface WaitlistClaimJob {
  readonly entryId: string;
  readonly eventId: string;
  /** The offer this job is about, ISO. Re-checked under the lock. */
  readonly offeredAt: string;
}

export interface AttendanceRetentionJob {
  /** Nothing: the sweep reads `rsvp.attendance_retention_days` when it runs. */
  readonly sweep: true;
}

@Injectable()
export class WaitlistTimers {
  private readonly logger = new Logger(WaitlistTimers.name);

  constructor(private readonly queues: QueueService) {}

  /** Enqueue the expiry for one offer. Never fails the act that made it. */
  async scheduleClaimExpiry(entry: WaitlistEntryRow, now: Date = new Date()): Promise<boolean> {
    const offeredAt = entry.offeredAt;
    const closesAt = entry.claimExpiresAt;
    if (offeredAt === null || closesAt === null) return false;

    const job: WaitlistClaimJob = {
      entryId: entry.id,
      eventId: entry.eventId,
      offeredAt: offeredAt.toISOString(),
    };
    try {
      await this.queues.add(RSVP_QUEUE, WAITLIST_CLAIM_JOB, job, {
        idempotencyKey: `waitlist-claim:${entry.id}:${offeredAt.getTime()}`,
        delay: Math.max(0, closesAt.getTime() - now.getTime()),
      });
      return true;
    } catch (error) {
      // The offer has committed and its place is already held; an unscheduled
      // expiry is settled by the next touch of the event instead. Loud, because
      // nothing else notices.
      this.logger.error(
        `could not schedule the claim expiry for ${entry.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }
}
