/**
 * The `receptionist` queue's job names and payloads (P99a · `AIP-1`).
 * `api-core` enqueues the summary when a call's recording (or, unrecorded, the
 * call itself) is finished; `api-worker` drains (`ReceptionistJobsModule`).
 */

export const RECEPTIONIST_QUEUE = 'receptionist' as const;

/** Transcribe a finished call's recording, then summarise it for the business. */
export const RECEPTIONIST_SUMMARY_JOB = 'receptionist-summary';

export interface ReceptionistSummaryJob {
  readonly callId: string;
}

/** Delete old recordings and erase old calls' words (`receptionist.retention`). */
export const RECEPTIONIST_RETENTION_JOB = 'receptionist-retention';
export const RECEPTIONIST_RETENTION_SCHEDULER_ID = 'receptionist-retention:v1';

/** One summary per call: a second `add` for the same call is the duplicate BullMQ should drop. */
export function summaryKey(job: ReceptionistSummaryJob): string {
  return `receptionist-summary:${job.callId}`;
}
