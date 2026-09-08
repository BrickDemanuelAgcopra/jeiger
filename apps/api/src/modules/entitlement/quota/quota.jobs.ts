/**
 * The job names and payloads on the `quota` queue (`PLAN-2`).
 *
 * In a file of their own for the reason `erasure.jobs.ts` gives: a producer and
 * a processor in different deployables have to agree on them, and a string
 * typed twice is a queue nothing reads — which looks exactly like a worker that
 * is down.
 *
 * PDD §6 names both jobs in one sentence: "Quotas live in Redis with a
 * weekly/daily reset scheduler; the durable copy in `quotas` is reconciled
 * nightly."
 */

/**
 * Roll `quotas` rows whose period has ended.
 *
 * The *bookkeeping* half of feature map §29's "weekly reset scheduler". The
 * counters themselves need no sweep — their Redis key embeds the period start,
 * so a new period is a key that does not exist yet — which is what makes this
 * job safe to be late. What it maintains is the durable row the admin console
 * and a support agent read, and the fact that unused credit does not carry
 * over: `used` returns to zero and `resets_at` moves to the next boundary.
 */
export const QUOTA_RESET_JOB = 'quota-reset';

/** Copy the Redis counters into `quotas` — PDD §6's nightly reconciliation. */
export const QUOTA_RECONCILE_JOB = 'quota-reconcile';

/**
 * Both jobs carry nothing.
 *
 * Their batch sizes and schedules are config rows read at run time rather than
 * payload fields, for the reason `ErasureSweepJob` states: a repeatable job's
 * template payload is written once, so putting the values in it would pin
 * whatever they were when the pod that registered the scheduler last booted.
 */
export type QuotaSweepJob = Record<string, never>;

/** What one run reports, for the log line and for the tests. */
export interface QuotaSweepResult {
  readonly processed: number;
  /** True when the batch was full, so the job re-enqueued itself. */
  readonly more: boolean;
}
