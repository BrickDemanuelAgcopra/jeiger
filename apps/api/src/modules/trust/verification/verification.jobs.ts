/**
 * The `verification` queue (P70 · `VER-1`; ADR-078).
 *
 * Its own queue because every job calls a comparison vendor once one is
 * chosen: a vendor outage fills it with retries, and those must not sit in
 * front of anything JEIGER alone decides (the `calendar-sync` argument).
 * `api-core` enqueues after the attempt commits; `api-worker` drains
 * (`TrustJobsModule`).
 *
 * The job carries the attempt id and the request's country — the country
 * because `verification.photo_rules` is region-scoped and the worker has no
 * request to read it from. The handler re-reads the attempt and acts only while
 * it is still `processing`, so a redelivered job is harmless.
 */

export const VERIFICATION_QUEUE = 'verification' as const;

export const PHOTO_COMPARE_JOB = 'photo-compare';

export interface PhotoCompareJob {
  readonly attemptId: string;
  readonly country: string | null;
}

export function photoCompareJobKey(job: PhotoCompareJob): string {
  return `photo-compare:${job.attemptId}`;
}
