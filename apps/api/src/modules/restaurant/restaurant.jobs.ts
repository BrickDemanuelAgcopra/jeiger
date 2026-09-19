/**
 * The `restaurant` queue's job names and payloads (P81 · `RST-1`; ADR-089 §6).
 *
 * Its own queue, for the reason `dating-match` has one: a waitlist party's
 * claim window **moves state** (it is the job that turns an unclaimed table
 * into a no-show), while a reminder only tells somebody something — and both
 * are this module's timers about the same guests. `api-core` schedules;
 * `api-worker` drains (`RestaurantJobsModule`).
 *
 * Every delayed job carries the instant it was scheduled for, and the handler
 * acts only if the row still says that instant — the rule every delayed job
 * here follows since P47. A moved reservation or a re-notified party never has
 * to find its old job: the new key carries the new instant and the old job,
 * when it runs, is stale. Removing it is hygiene, not the guarantee.
 */

/** `QUEUE_NAMES`' entry, named once so the module and the processor agree. */
export const RESTAURANT_QUEUE = 'restaurant' as const;

/** One reminder, one offset, one reservation (`reservation.reminder_offsets_minutes`). */
export const RESERVATION_REMINDER_JOB = 'reservation-reminder';

export interface ReservationReminderJob {
  readonly reservationId: string;
  /** ISO 8601 — the start this reminder was scheduled for. */
  readonly startsAt: string;
  readonly offsetMinutes: number;
}

/** A notified waitlist party's claim window closed (`waitlist.claim_window_minutes`). */
export const WAITLIST_CLAIM_JOB = 'waitlist-claim-expiry';

export interface WaitlistClaimJob {
  readonly partyId: string;
  /** ISO 8601 — the `notified_at` this window was opened by. */
  readonly notifiedAt: string;
}

/** Marks lapsed holds expired (`reservation.sweep_cron`). Bookkeeping, never the correctness path. */
export const RESTAURANT_SWEEP_JOB = 'restaurant-sweep';
export const RESTAURANT_SWEEP_SCHEDULER_ID = 'restaurant-sweep:v1';

/** The idempotency key — and so the job id — of one reminder. The scheduler and the canceller share it. */
export function reminderKey(job: ReservationReminderJob): string {
  return `reservation-reminder:${job.reservationId}:${job.startsAt}:${job.offsetMinutes}`;
}

export function claimKey(job: WaitlistClaimJob): string {
  return `waitlist-claim:${job.partyId}:${job.notifiedAt}`;
}
