/**
 * The Deception Detector's nightly pass (`TS-3`, P85b · TASK-085b).
 *
 * `TrustModule`'s header has said since P25 that there is **no background
 * work** here — "restriction expiry is a predicate in the read query and an
 * appeal window is measured against `resolved_at`" — and that was true until
 * this prompt. A risk score over an account's last thirty days is genuinely
 * periodic: nothing about an account changes at the moment the thirty-first day
 * falls off, so there is no request to hang it on.
 *
 * P70 already opened the escape hatch: `trust-jobs.module.ts` is imported by
 * `api-worker` alone, which is where the processor and the scheduler live. The
 * module itself stays `@Global()` with no `forRoot()`.
 *
 * Its own queue rather than a job name on `verification`, for the reason
 * `game-standings` has one: a nightly aggregation that walks thousands of
 * accounts must not sit in front of a selfie somebody is waiting on, and a
 * vendor outage on the other queue must not fill this one with retries.
 */

export const TRUST_DETECTION_QUEUE = 'trust-detection';

/** Re-score the accounts this module has heard about lately. */
export const DECEPTION_SCAN_JOB = 'deception-scan';

/** One scheduler per queue, upserted at boot from `trust.deception_scan_cron`. */
export const DECEPTION_SCAN_SCHEDULER_ID = 'deception-scan';
