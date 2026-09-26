/** The `webhooks` queue (P91c · `INT-1`; ADR-120). */

export const WEBHOOKS_QUEUE = 'webhooks' as const;

/** One attempt at one delivery, due at the instant it carries. */
export const WEBHOOK_DELIVER_JOB = 'webhook-deliver';
/** Re-enqueue overdue attempts; prune finished deliveries. */
export const WEBHOOK_SWEEP_JOB = 'webhook-sweep';
export const WEBHOOK_SWEEP_SCHEDULER_ID = 'webhooks:sweep';

export interface WebhookDeliverJob {
  readonly deliveryId: string;
  /** The `next_attempt_at` this job was scheduled for (ISO). A row that says otherwise is not this job's. */
  readonly dueAt: string;
}

/**
 * The job id: the delivery **and** the instant (P82a). Keyed on the delivery
 * alone, BullMQ would silently ignore the retry's `add`, because the first
 * attempt's job id still exists.
 */
export function webhookDeliverKey(deliveryId: string, dueAt: Date): string {
  return `webhook-deliver:${deliveryId}:${String(dueAt.getTime())}`;
}

/** How long a claimed attempt holds the row before the sweep may try again. */
export function webhookLeaseMs(timeoutMs: number): number {
  return timeoutMs * 2 + 60_000;
}

/** Most overdue deliveries one sweep re-enqueues, and most finished ones it prunes. */
export const WEBHOOK_SWEEP_BATCH = 500;
