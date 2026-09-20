/**
 * The `business-post` queue's job names and payloads (P82 · `PAGE-1`).
 *
 * Its own queue, for the reason `costshare` has one: publishing and expiring
 * **move state**, while a reminder only tells somebody something — and its
 * normal condition is a queue full of delayed jobs weeks from due, which must
 * not sit in front of work that is. `api-core` schedules; `api-worker` drains
 * (`BusinessPostJobsModule`).
 *
 * Every delayed job carries the instant it was scheduled for, and the handler
 * acts only if the row still claims that instant — the rule every delayed job
 * here has followed since P47. An author who moves `publishAt` never has to
 * find the old job: the new key carries the new instant, and the old job, when
 * it runs, finds a row that disagrees and does nothing. Removing it is hygiene.
 *
 * **The key includes the instant, and that is not decoration.**
 * `QueueService.add` turns an `idempotencyKey` into BullMQ's `jobId`, and
 * BullMQ *silently ignores* an `add` whose `jobId` already exists. Keyed on the
 * post alone, rescheduling would be a no-op with no error anywhere and the post
 * would go live at the instant the author had just changed. `postJobKey` lives
 * in `@jeiger/contracts` because the scheduler and the canceller both call it
 * and a second spelling would break exactly one of them.
 */

/** `QUEUE_NAMES`' entry, named once so the module and the processor agree. */
export const BUSINESS_POST_QUEUE = 'business-post' as const;

/** A scheduled post's instant arrived. */
export const POST_PUBLISH_JOB = 'business-post-publish';

export interface PostPublishJob {
  readonly postId: string;
  /** ISO 8601 — the `publish_at` this job was scheduled for. */
  readonly publishAt: string;
}

/** A published post's window closed. */
export const POST_EXPIRE_JOB = 'business-post-expire';

export interface PostExpireJob {
  readonly postId: string;
  /** ISO 8601 — the `expires_at` this job was scheduled for. */
  readonly expiresAt: string;
}

/**
 * One page of the promotion fan-out (§25 "feed reach, email promotion").
 *
 * Self-enqueuing: a page addresses `business.post_promotion_page_size`
 * followers and, if the walk continues, schedules the next one — the
 * `AdsProcessor` "flush again if there is more" shape. On the queue rather than
 * on the publish path because a listing's followers are unbounded and nothing
 * about a publish should wait on them.
 *
 * `page` is the index, not the cursor, and the idempotency key is built from
 * it: a cursor shifts between attempts, so keying on one would let a retry
 * re-send to people it had already reached.
 */
export const POST_PROMOTE_JOB = 'business-post-promote';

export interface PostPromoteJob {
  readonly postId: string;
  /** Opaque; `null` starts the walk. */
  readonly cursor: string | null;
  readonly page: number;
  /** How many have been addressed so far, against `post_promotion_max_recipients`. */
  readonly sent: number;
}

/**
 * Bookkeeping (`business.post_sweep_cron`).
 *
 * The delayed jobs do the work. This exists because the failure mode is silent:
 * `QueueService.add` catching its own failure means a lost publish job is a post
 * that never goes live, with **nobody watching a screen for it** — unlike a
 * cost-share expiry, which a human is waiting on. It never decides anything the
 * delayed job would not have decided; it calls the same method.
 */
export const POST_SWEEP_JOB = 'business-post-sweep';
export const POST_SWEEP_SCHEDULER_ID = 'business-post-sweep:v1';

/** The promotion page's idempotency key. Keyed on the page index — see above. */
export function promoteKey(postId: string, page: number): string {
  return `business-post:${postId}:promote:${String(page)}`;
}
