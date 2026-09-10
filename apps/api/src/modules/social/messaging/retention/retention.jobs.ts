/**
 * The `messaging-retention` queue's one job, and its empty payload.
 *
 * Empty on purpose, the `ErasureSweepJob` argument: the retention period, the
 * batch size and the schedule are all read from `config` **at run time**, so an
 * operator changing `messaging.retention_days` takes effect on the next run
 * rather than requiring the schedule to be rewritten. A payload carrying a
 * cut-off date would be a decision frozen at scheduling time.
 */

/** The job name. One name on one queue. */
export const MESSAGE_RETENTION_SWEEP_JOB = 'message-retention-sweep';

/** Deliberately empty — see the header. */
export type MessageRetentionSweepJob = Readonly<Record<string, never>>;
