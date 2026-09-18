/**
 * The `dating-match` queue's job names and payloads (P67 · `DATE-4`; PDD
 * §10 "`matches(expires_at)` + delayed jobs"; ADR-075 §2).
 *
 * Its own queue rather than a job name on `reminder`, for the reason
 * `costshare` has one: an expiry **moves state** — it is the job that turns
 * an unanswered match into `expired` — while a reminder only tells somebody
 * something. Its normal state is full of delayed jobs that are not due yet
 * (twenty-four hours by default). `api-core` schedules; `api-worker` drains
 * (`DatingMatchJobsModule`).
 *
 * Every job carries the instant it was scheduled for and the handler
 * re-reads the row under its lock, acting only if the row still says that
 * instant — the rule every delayed job in this codebase follows since P47.
 * An extend, a resume or a rematch therefore never has to find the old job:
 * a new key carries the new deadline and the old job, when it runs, is stale.
 */

/** `QUEUE_NAMES`' entry, named once so the module and the processor agree. */
export const DATING_MATCH_QUEUE = 'dating-match' as const;

/** The first-move window closed. */
export const MATCH_EXPIRE_JOB = 'match-expire';

export interface MatchExpireJob {
  readonly matchId: string;
  /** ISO 8601. Compared against the row before anything is decided. */
  readonly expiresAt: string;
}

/**
 * The "expiring match" notice is due for one person (`dating.match_expiring`,
 * `match.expiring_notice_hours`). One job per **recipient**, so the sentence
 * can differ by seat and one failure cannot silence the other (P60).
 */
export const MATCH_EXPIRING_JOB = 'match-expiring';

export interface MatchExpiringJob {
  readonly matchId: string;
  readonly expiresAt: string;
  readonly userId: string;
}

/**
 * The idempotency key of one job, and therefore its BullMQ job id — one
 * function, so the scheduler and the canceller compute exactly the same
 * string (the `reminderKey` rule).
 */
export function matchJobKey(
  job: { readonly name: typeof MATCH_EXPIRE_JOB } & MatchExpireJob,
): string;
export function matchJobKey(
  job: { readonly name: typeof MATCH_EXPIRING_JOB } & MatchExpiringJob,
): string;
export function matchJobKey(
  job:
    | ({ readonly name: typeof MATCH_EXPIRE_JOB } & MatchExpireJob)
    | ({ readonly name: typeof MATCH_EXPIRING_JOB } & MatchExpiringJob),
): string {
  return job.name === MATCH_EXPIRE_JOB
    ? `match-expire:${job.matchId}:${job.expiresAt}`
    : `match-expiring:${job.matchId}:${job.expiresAt}:${job.userId}`;
}

/*
 * P71 · `DATE-7`. Two more jobs on this queue — it is the dating module's
 * timer queue, and both are timers about the same people.
 */

/**
 * A timed snooze reaches its end. Carries the instant it was scheduled for;
 * the service re-checks it against the locked row, so a job for a snooze that
 * was since extended, ended early or replaced does nothing.
 */
export const SNOOZE_END_JOB = 'snooze-end';

export interface SnoozeEndJob {
  readonly userId: string;
  /** ISO 8601 — the `snooze_until` this job was scheduled for. */
  readonly until: string;
}

/**
 * Re-ask `can('dating.incognito')` after a plan change, once the entitlement
 * cache (`entitlement.cache_ttl_seconds`) can no longer answer from before it.
 */
export const INCOGNITO_RECHECK_JOB = 'incognito-recheck';

export interface IncognitoRecheckJob {
  readonly userId: string;
}

export const snoozeEndJobKey = (job: SnoozeEndJob): string =>
  `snooze-end:${job.userId}:${job.until}`;
