/**
 * Scheduling and cancelling the Restaurant Suite's delayed jobs (P81 ·
 * `RST-1`): a reservation's reminders, a notified party's claim window and —
 * since P85d (`REV-3`) — a completed visit's guest experience survey.
 *
 * Called **after commit** and never allowed to fail the act that called it: a
 * booking whose reminder could not be queued is still a booking. Removal is
 * hygiene — delivery re-checks the row (see `restaurant.jobs.ts`).
 */

import { Injectable, Logger } from '@nestjs/common';

import { jobIdFor } from '../../infra/queue/job-options.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import {
  RESERVATION_REMINDER_JOB,
  RESTAURANT_QUEUE,
  SURVEY_ANALYSE_JOB,
  SURVEY_SEND_JOB,
  WAITLIST_CLAIM_JOB,
  claimKey,
  reminderKey,
  surveyAnalyseKey,
  surveySendKey,
  type ReservationReminderJob,
  type SurveyAnalyseJob,
  type SurveySendJob,
  type WaitlistClaimJob,
} from './restaurant.jobs.js';

const MS_PER_MINUTE = 60_000;

@Injectable()
export class RestaurantTimers {
  private readonly logger = new Logger(RestaurantTimers.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  /** One job per configured offset still ahead of now. */
  async scheduleReminders(
    reservation: { readonly id: string; readonly startsAt: Date },
    now = new Date(),
  ): Promise<number> {
    try {
      const offsets = await this.config.get('reservation.reminder_offsets_minutes');
      let scheduled = 0;
      for (const offsetMinutes of new Set(offsets)) {
        const due = reservation.startsAt.getTime() - offsetMinutes * MS_PER_MINUTE;
        if (due <= now.getTime()) continue;
        const job: ReservationReminderJob = {
          reservationId: reservation.id,
          startsAt: reservation.startsAt.toISOString(),
          offsetMinutes,
        };
        // oxlint-disable-next-line no-await-in-loop -- four offsets at most.
        await this.queues.add(RESTAURANT_QUEUE, RESERVATION_REMINDER_JOB, job, {
          delay: due - now.getTime(),
          idempotencyKey: reminderKey(job),
        });
        scheduled += 1;
      }
      return scheduled;
    } catch (error) {
      this.logger.error(
        `could not schedule reminders for reservation ${reservation.id}: ${messageOf(error)}`,
      );
      return 0;
    }
  }

  /** Remove the reminders scheduled for this start. A miss is harmless. */
  async cancelReminders(reservation: {
    readonly id: string;
    readonly startsAt: Date;
  }): Promise<void> {
    try {
      const offsets = await this.config.get('reservation.reminder_offsets_minutes');
      const queue = this.queues.queueFor(RESTAURANT_QUEUE);
      await Promise.allSettled(
        [...new Set(offsets)].map((offsetMinutes) =>
          queue.remove(
            jobIdFor(
              reminderKey({
                reservationId: reservation.id,
                startsAt: reservation.startsAt.toISOString(),
                offsetMinutes,
              }),
            ),
          ),
        ),
      );
    } catch (error) {
      this.logger.warn(
        `could not remove reminders for reservation ${reservation.id}: ${messageOf(error)}`,
      );
    }
  }

  /** The claim window's end, as a delayed job carrying the `notifiedAt` that opened it. */
  async scheduleClaimExpiry(
    party: { readonly id: string; readonly notifiedAt: Date },
    claimWindowMinutes: number,
    now = new Date(),
  ): Promise<void> {
    const job: WaitlistClaimJob = { partyId: party.id, notifiedAt: party.notifiedAt.toISOString() };
    const due = party.notifiedAt.getTime() + claimWindowMinutes * MS_PER_MINUTE;
    try {
      await this.queues.add(RESTAURANT_QUEUE, WAITLIST_CLAIM_JOB, job, {
        delay: Math.max(0, due - now.getTime()),
        idempotencyKey: claimKey(job),
      });
    } catch (error) {
      this.logger.error(
        `could not schedule the claim window for waitlist party ${party.id}: ${messageOf(error)}`,
      );
    }
  }

  /**
   * Ask for this visit's survey, `survey.delay_minutes` after the host closed
   * the table.
   *
   * Scheduled unconditionally — the flag, the contact and whether a survey
   * already exists are all re-checked when the job runs, because an hour or two
   * passes in between and any of the three can change. Nothing here is allowed
   * to fail the host action that called it: a visit whose survey could not be
   * queued is still a completed visit.
   */
  async scheduleSurvey(
    reservation: { readonly id: string; readonly closedAt: Date },
    now = new Date(),
  ): Promise<boolean> {
    try {
      const delayMinutes = await this.config.get('survey.delay_minutes');
      const job: SurveySendJob = {
        reservationId: reservation.id,
        closedAt: reservation.closedAt.toISOString(),
      };
      const due = reservation.closedAt.getTime() + delayMinutes * MS_PER_MINUTE;
      await this.queues.add(RESTAURANT_QUEUE, SURVEY_SEND_JOB, job, {
        delay: Math.max(0, due - now.getTime()),
        idempotencyKey: surveySendKey(job),
      });
      return true;
    } catch (error) {
      this.logger.error(
        `could not schedule the guest survey for reservation ${reservation.id}: ${messageOf(error)}`,
      );
      return false;
    }
  }

  /** Label the comment just written, and refresh the venue's summary if it is due. */
  async scheduleSurveyAnalysis(surveyId: string): Promise<void> {
    const job: SurveyAnalyseJob = { surveyId };
    try {
      await this.queues.add(RESTAURANT_QUEUE, SURVEY_ANALYSE_JOB, job, {
        idempotencyKey: surveyAnalyseKey(job),
      });
    } catch (error) {
      this.logger.error(
        `could not schedule the analysis of survey ${surveyId}: ${messageOf(error)}`,
      );
    }
  }

  async cancelClaimExpiry(party: {
    readonly id: string;
    readonly notifiedAt: Date;
  }): Promise<void> {
    try {
      await this.queues
        .queueFor(RESTAURANT_QUEUE)
        .remove(
          jobIdFor(claimKey({ partyId: party.id, notifiedAt: party.notifiedAt.toISOString() })),
        );
    } catch (error) {
      this.logger.warn(`could not remove the claim window for ${party.id}: ${messageOf(error)}`);
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
