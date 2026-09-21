/**
 * The `business-digest` queue's job names and payloads (P84b · `AI-1`,
 * `BIZ-6`; ADR-097).
 *
 * **Its own queue, and the reason is different from every other queue's.** The
 * others earn one because they move state or carry weeks of delayed jobs; this
 * one earns it because every job **waits on a vendor** for up to thirty
 * seconds. Put on `business-post`, one slow model call would sit in front of a
 * scheduled post going live, which is precisely the failure the "own queue"
 * rule exists to prevent — read from the other side.
 *
 * **No delayed jobs and therefore no instant in the key.** P82a's rule ("a
 * delayed job's idempotency key must carry the instant it was scheduled for")
 * is about a job whose row can be rescheduled out from under it. Nothing here
 * is delayed: a review arrives and the listing is looked at now. The key is
 * the listing plus the UTC day, which makes a burst of reviews on one business
 * one job — BullMQ silently ignoring an `add` whose id exists is exactly the
 * behaviour wanted here, rather than the trap it was there.
 *
 * `api-core` enqueues (the `review.created` listener); `api-worker` drains
 * (`BusinessDigestJobsModule`).
 */

/** `QUEUE_NAMES`' entry, named once so the module and the processor agree. */
export const BUSINESS_DIGEST_QUEUE = 'business-digest' as const;

/** Look at one listing: rebuild, withdraw, or leave it alone. */
export const DIGEST_REBUILD_JOB = 'business-digest-rebuild';

export interface DigestRebuildJob {
  readonly businessId: string;
}

/**
 * The nightly pass (`business.ai_digest_sweep_cron`).
 *
 * Bookkeeping that is **not** optional, unlike most sweeps: `review.created`
 * fires only on a person's *first* review of an entity, so an edit, a
 * deletion and a moderator's removal enqueue nothing at all. Without this a
 * digest would be rebuilt by new reviewers and never by the disappearance of
 * old ones — a paragraph summarising twelve reviews sitting above two.
 */
export const DIGEST_SWEEP_JOB = 'business-digest-sweep';
export const DIGEST_SWEEP_SCHEDULER_ID = 'business-digest-sweep:v1';

/**
 * One listing, one UTC day.
 *
 * Deliberately coarse. A popular listing can collect a dozen first-reviews in
 * an afternoon and every one of them would otherwise enqueue a job that reads
 * the same rows to reach the same answer; `business.ai_digest_refresh` would
 * refuse all but the first, but only after the work of finding out.
 */
export function digestRebuildKey(businessId: string, now: Date): string {
  return `business-digest:${businessId}:${now.toISOString().slice(0, 10)}`;
}
