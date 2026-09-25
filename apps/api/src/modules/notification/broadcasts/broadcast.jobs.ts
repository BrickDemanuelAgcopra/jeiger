/**
 * The `broadcast` queue's one job (P88a): one page of a broadcast's fan-out.
 *
 * Keyed on the page **number**, not the cursor, the `promoteKey` rule (P82a):
 * page `n` of broadcast `b` is one job however many times it is enqueued, and
 * `QueueService.add` turns the key into BullMQ's `jobId`, which is what makes
 * the self-enqueue of the next page idempotent.
 */

export const BROADCAST_QUEUE = 'broadcast' as const;

export const BROADCAST_FANOUT_JOB = 'broadcast-fanout';

export interface BroadcastFanoutJob {
  readonly broadcastId: string;
  /** The last account id of the previous page, or `null` for the first. */
  readonly cursor: string | null;
  readonly page: number;
}

export function fanoutKey(broadcastId: string, page: number): string {
  return `broadcast:${broadcastId}:page:${String(page)}`;
}
