/**
 * Key naming and delivery limits for the domain event bus (ADR-003).
 *
 * One stream per event name rather than one stream for everything: a consumer
 * group on a shared stream would have to read and discard every event it does
 * not care about, and at swipe volume that is most of them. Per-name streams
 * also make `XLEN` a per-event backlog metric for free (PDD §17).
 */

import type { DomainEventName } from '@jeiger/contracts';

/** `jeiger:events:rps.result`. */
export function streamKey(name: DomainEventName): string {
  return `jeiger:events:${name}`;
}

/**
 * Where messages go that could not be handled.
 *
 * One stream for all of them, because the thing that inspects a dead letter is
 * a human or an ops console, not a hot path — and one place to look beats
 * fifteen.
 */
export const DEAD_LETTER_STREAM = 'jeiger:events:dead-letter';

/** A consumer group is identified by the module consuming, not by the event. */
export function consumerGroupName(module: string): string {
  return `cg:${module}`;
}

/**
 * A consumer's name within its group.
 *
 * Includes the process id so two replicas of the same deployment are distinct
 * consumers — which is what lets `XAUTOCLAIM` tell "another pod is working on
 * it" from "the pod that had it is gone".
 */
export function consumerName(module: string, instanceId: string): string {
  return `${module}:${instanceId}`;
}

/**
 * Approximate cap on a stream's length.
 *
 * `XADD … MAXLEN ~` trims at radix-tree node boundaries, which is why it is
 * cheap enough to do on every write. Unbounded streams are the Redis-memory
 * risk PDD §20 names; a hundred thousand entries is far more than the replay
 * window any consumer needs and a bounded amount of memory per event name.
 */
export const STREAM_MAX_LENGTH = 100_000;

/** How long a blocking `XREADGROUP` parks before looping. */
export const READ_BLOCK_MS = 5_000;

/** Entries claimed per read. Bounded so one slow batch cannot stall a shutdown. */
export const READ_BATCH_SIZE = 32;

/**
 * How long a message may sit unacknowledged before another consumer may claim it.
 *
 * Long enough that a slow handler is not stolen from mid-run; short enough that
 * a pod killed by the OOM reaper does not strand its messages for minutes.
 */
export const PENDING_RECLAIM_IDLE_MS = 60_000;

/**
 * How often the reclaim sweep runs.
 *
 * Separate from the idle threshold: the sweep is cheap (`XAUTOCLAIM` on an
 * empty pending list is a no-op) and running it more often than the threshold
 * only means a stranded message is picked up promptly after it becomes eligible.
 */
export const PENDING_RECLAIM_INTERVAL_MS = 30_000;

/**
 * Deliveries after which a message is dead-lettered instead of retried.
 *
 * A message that has been delivered four times and acknowledged none of them is
 * poison: something about *it*, not about the consumer, is failing. Retrying it
 * forever blocks the pending list and hides every later failure behind it.
 */
export const MAX_DELIVERY_ATTEMPTS = 4;
