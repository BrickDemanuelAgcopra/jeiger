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

/**
 * Send one visit's guest experience survey (P85d · `REV-3`,
 * `survey.delay_minutes` after the host closed the table).
 */
export const SURVEY_SEND_JOB = 'guest-survey-send';

export interface SurveySendJob {
  readonly reservationId: string;
  /** ISO 8601 — the `closed_at` this send was scheduled for. */
  readonly closedAt: string;
}

/**
 * Label one answer's comment, and refresh the venue's written summary if it is
 * due (P85d).
 *
 * Enqueued by the *answer*, not by a clock: a model call per answer is a cost
 * the platform's own guests decide, while a call per dashboard view is a cost
 * nobody decided (the `WaitEstimator` rule about public reads).
 */
export const SURVEY_ANALYSE_JOB = 'guest-survey-analyse';

export interface SurveyAnalyseJob {
  readonly surveyId: string;
}

/**
 * Marks lapsed holds expired (`reservation.sweep_cron`). Bookkeeping, never the
 * correctness path — and since P85d it settles lapsed **survey links** in the
 * same run, for the same reason and with no second schedule: an expired link is
 * already refused by its `expires_at`, so the sweep only makes the column agree.
 */
export const RESTAURANT_SWEEP_JOB = 'restaurant-sweep';
export const RESTAURANT_SWEEP_SCHEDULER_ID = 'restaurant-sweep:v1';

/** The idempotency key — and so the job id — of one reminder. The scheduler and the canceller share it. */
export function reminderKey(job: ReservationReminderJob): string {
  return `reservation-reminder:${job.reservationId}:${job.startsAt}:${job.offsetMinutes}`;
}

export function claimKey(job: WaitlistClaimJob): string {
  return `waitlist-claim:${job.partyId}:${job.notifiedAt}`;
}

/**
 * The survey send's key, carrying the `closed_at` it was scheduled for.
 *
 * A table completed, reopened and completed again schedules a *different* job
 * and the first one finds a row that disagrees. Keying on the reservation alone
 * would make the reschedule a silent no-op, because `QueueService.add` turns
 * the key into BullMQ's job id and BullMQ ignores an `add` whose id exists
 * (P82a, found the hard way).
 */
export function surveySendKey(job: SurveySendJob): string {
  return `guest-survey-send:${job.reservationId}:${job.closedAt}`;
}

/**
 * The analysis key: one survey, one analysis.
 *
 * There is no instant in it because there is nothing to disagree with — a
 * survey is answered once, and a second `add` for the same survey is exactly
 * the duplicate BullMQ should drop.
 */
export function surveyAnalyseKey(job: SurveyAnalyseJob): string {
  return `guest-survey-analyse:${job.surveyId}`;
}

/**
 * TASK-243n (`RST-6`): pass the venue's waitlist — resolve its offers, and offer
 * lanes that came free to the head of the line. Enqueued when a booking stops
 * holding lanes (cancelled, declined, expired) and, delayed, at a hold's
 * deadline; the pass reads the venue as it is when it runs, so a stale one
 * offers nothing.
 */
export const VENUE_WAITLIST_PASS_JOB = 'venue-waitlist-pass';

export interface VenueWaitlistPassJob {
  readonly businessId: string;
}

/** A booking stopped holding lanes: one pass per booking and status it reached. */
export function venueWaitlistFreedKey(bookingId: string, status: string): string {
  return `venue-waitlist-freed:${bookingId}:${status}`;
}

/** A hold's deadline: one pass per booking and the deadline it was scheduled for. */
export function venueWaitlistLapseKey(bookingId: string, expiresAt: string): string {
  return `venue-waitlist-lapse:${bookingId}:${expiresAt}`;
}

/**
 * TASK-243n: an offer's claim window closed (`venue.waitlist_claim_minutes`).
 * Carries the instant it was scheduled for; the pass it runs acts only on an
 * offer still standing past its own deadline, so a stale job offers nothing new.
 */
export const VENUE_WAITLIST_OFFER_JOB = 'venue-waitlist-offer-expiry';

export interface VenueWaitlistOfferJob {
  readonly businessId: string;
  readonly entryId: string;
  /** ISO 8601 — the `offer_expires_at` this window was opened with. */
  readonly offerExpiresAt: string;
}

export function venueWaitlistOfferKey(job: VenueWaitlistOfferJob): string {
  return `venue-waitlist-offer:${job.entryId}:${job.offerExpiresAt}`;
}
