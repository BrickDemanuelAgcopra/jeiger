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

import { createHash } from 'node:crypto';

import type { JobsOptions } from 'bullmq';

export interface StandardJobOptionsInput {
  /**
   * Makes the job idempotent. BullMQ refuses to add a second job with an id
   * that already exists, so a retried HTTP request or a redelivered domain
   * event enqueues once — which is the property at-least-once delivery
   * (ADR-003) forces every consumer to have.
   *
   * Free-form: it goes through {@link jobIdFor}, which is what makes a key
   * containing `:` safe. Read that function before changing anything here.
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

/**
 * Longest human-readable part of a job id. The hash below keeps it unambiguous.
 */
const JOB_ID_READABLE_MAX = 100;

/**
 * Turn an idempotency key into a job id BullMQ will accept.
 *
 * BullMQ reserves `:` in a custom job id, and the way it reserves it is worse
 * than a rejection: `Job.addJob` throws "Custom Id cannot contain :" *unless*
 * the id splits into exactly three colon-separated parts, in which case it is
 * taken for a legacy repeatable-job key. A key like `notif:verify:<uuid>` is
 * therefore accepted, stored, and **never processed** — the job sits in the
 * queue and nothing says why. (Found by
 * `notification-pipeline.integration.test.ts`, which is why that test sends a
 * real email rather than asserting on a mock.)
 *
 * An idempotency key is a caller's own vocabulary — a domain event name, an
 * entity id, a template key — and colons are the natural separator in all
 * three, so sanitising here rather than asking every module to remember is the
 * only arrangement that stays true.
 *
 * The result is the readable key with every character BullMQ or Redis reserves
 * replaced, plus a short hash of the *original*: without the hash,
 * `event:sent` and `event-sent` would become the same job and one of the two
 * would silently not happen. The `h` prefix on the hash also guarantees the id
 * is never all digits, which BullMQ rejects separately.
 */
export function jobIdFor(idempotencyKey: string): string {
  const readable = idempotencyKey.replace(/[^A-Za-z0-9._-]/gu, '-').slice(0, JOB_ID_READABLE_MAX);
  const digest = createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 12);
  return `${readable}.h${digest}`;
}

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
    ...(input.idempotencyKey === undefined ? {} : { jobId: jobIdFor(input.idempotencyKey) }),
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
    ...(idempotencyKey === undefined ? {} : { jobId: jobIdFor(idempotencyKey) }),
  };
}
