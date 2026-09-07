/**
 * The retry, retention and idempotency policy every JEIGER job gets.
 *
 * Centralised because the defaults BullMQ ships with are wrong for this system
 * in two specific ways:
 *
 *  - `attempts` defaults to 1, so a transient Stripe timeout would lose a
 *    settlement outright;
 *  - completed and failed jobs are kept forever by default, so Redis grows
 *    without bound — which PDD §20 lists as an operational risk.
 *
 * Jitter is on the backoff because a downstream outage fails every in-flight
 * job at once, and un-jittered exponential retry means they all come back at
 * the same instant and knock it over again.
 */

import type { JobsOptions } from 'bullmq';

export interface StandardJobOptionsInput {
  /**
   * Makes the job idempotent. BullMQ refuses to add a second job with an id
   * that already exists, so a retried HTTP request or a redelivered domain
   * event enqueues once — which is the property at-least-once delivery
   * (ADR-003) forces every consumer to have.
   */
  readonly idempotencyKey?: string;
  /** Override for jobs whose failure is cheaper to abandon than to retry. */
  readonly attempts?: number;
  /** Milliseconds to wait before the job becomes runnable. */
  readonly delay?: number;
  /** 0 (highest, the default) … 2_097_151. */
  readonly priority?: number;
}

/** Five attempts over roughly a minute, which covers a rolling restart downstream. */
export const DEFAULT_JOB_ATTEMPTS = 5;
export const DEFAULT_BACKOFF_DELAY_MS = 1_000;
/** Fraction of the computed delay that is randomised (BullMQ takes 0…1). */
export const DEFAULT_BACKOFF_JITTER = 0.5;

/** Retention: enough to debug this morning's incident, not enough to fill Redis. */
export const KEEP_COMPLETED = { age: 24 * 60 * 60, count: 1_000 } as const;
export const KEEP_FAILED = { age: 7 * 24 * 60 * 60, count: 10_000 } as const;

export function standardJobOptions(input: StandardJobOptionsInput = {}): JobsOptions {
  return {
    attempts: input.attempts ?? DEFAULT_JOB_ATTEMPTS,
    backoff: {
      type: 'exponential',
      delay: DEFAULT_BACKOFF_DELAY_MS,
      jitter: DEFAULT_BACKOFF_JITTER,
    },
    removeOnComplete: { ...KEEP_COMPLETED },
    removeOnFail: { ...KEEP_FAILED },
    ...(input.idempotencyKey === undefined ? {} : { jobId: input.idempotencyKey }),
    ...(input.delay === undefined ? {} : { delay: input.delay }),
    ...(input.priority === undefined ? {} : { priority: input.priority }),
  };
}

/**
 * Options for a dead-letter job.
 *
 * One attempt and no backoff: a DLQ entry is a record, not work. Retrying it
 * automatically is how a poison message becomes an infinite loop.
 */
export function deadLetterJobOptions(idempotencyKey?: string): JobsOptions {
  return {
    attempts: 1,
    removeOnComplete: false,
    removeOnFail: false,
    ...(idempotencyKey === undefined ? {} : { jobId: idempotencyKey }),
  };
}
