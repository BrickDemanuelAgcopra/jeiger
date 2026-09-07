/**
 * The job names and payloads on the `erasure` and `data-export` queues
 * (`AUTH-6`).
 *
 * In a file of their own because a producer and a processor in different
 * deployables have to agree on them: `api-core` enqueues from a request,
 * `api-worker` drains, and a string typed twice is a queue nothing reads —
 * which looks exactly like a worker that is down. The same argument
 * `queue.constants.ts` makes for the queue names themselves.
 */

/** Erase one account across every store. Idempotent. */
export const ERASE_USER_JOB = 'erase-user';

/** The nightly pass over accounts whose restore window has closed. */
export const ERASURE_SWEEP_JOB = 'erasure-sweep';

/** Build one subject-access export. */
export const BUILD_EXPORT_JOB = 'build-export';

export interface EraseUserJob {
  readonly userId: string;
  /** The `data_requests` row that asked, when one did. */
  readonly requestId?: string;
}

/**
 * The sweep carries nothing.
 *
 * Its batch size and its schedule are config rows read at run time, not payload
 * fields, so an operator changing either takes effect on the next run rather
 * than on the next *scheduler* run — a repeatable job's template payload is
 * written once and would otherwise pin the values from whenever the pod that
 * registered it last booted.
 */
export type ErasureSweepJob = Record<string, never>;

export interface BuildExportJob {
  readonly requestId: string;
  readonly userId: string;
}
