/**
 * Step 8 of PDD §12: delay — immediate, scheduled or batched.
 *
 * The whole of the policy is a delay in milliseconds and a job id, so it is a
 * pure function of the policy, the clock and who the message is for. Both halves
 * matter:
 *
 *  - the **delay** is what BullMQ waits before the job becomes runnable;
 *  - the **job id** is what makes batching real. BullMQ refuses a second job
 *    with an id that already exists, so keying a batched job on
 *    `(template, channel, recipient, window)` means the second, third and
 *    twelfth "someone liked your photo" inside the window are no-ops rather
 *    than twelve messages. Without that, `batched` would only mean "late".
 *
 * The window is aligned to the epoch rather than started by the first trigger,
 * so every replica computes the same boundary from the clock alone. A window
 * that began "when the first one arrived" would need shared state to agree on,
 * which is the thing this avoids.
 */

import type { DelayPolicy } from '@jeiger/contracts';

const MINUTE_MS = 60_000;

export interface DelayPlan {
  /** Milliseconds BullMQ waits before the job runs. */
  readonly delayMs: number;
  /**
   * The BullMQ job id, or `undefined` to let BullMQ generate one.
   *
   * `undefined` for `immediate` and `scheduled`: their idempotency comes from
   * the trigger's own `idempotencyKey`, which is the caller's statement about
   * *this event*, and overriding it here would coalesce two genuinely different
   * sends that happened to land in the same second.
   */
  readonly jobId: string | undefined;
}

/**
 * The start of the aligned window containing `now`, in epoch milliseconds.
 *
 * Exported because the delivery log records it: "which batch was this?" is the
 * first question asked when a user reports a digest they did not expect.
 */
export function windowStart(now: number, windowMinutes: number): number {
  const size = windowMinutes * MINUTE_MS;
  return Math.floor(now / size) * size;
}

/**
 * Turn a template's delay policy into BullMQ options.
 *
 * @param recipientKey stable identity of the recipient — a user id, or a hash of
 * the address for someone with no account. Part of the batched job id, so two
 * recipients in one window get one message each rather than one between them.
 */
export function planDelay(
  policy: DelayPolicy,
  parts: { readonly templateKey: string; readonly channel: string; readonly recipientKey: string },
  now: number,
): DelayPlan {
  switch (policy.kind) {
    case 'immediate':
      return { delayMs: 0, jobId: undefined };

    case 'scheduled':
      return { delayMs: policy.delayMinutes * MINUTE_MS, jobId: undefined };

    case 'batched': {
      const start = windowStart(now, policy.windowMinutes);
      const end = start + policy.windowMinutes * MINUTE_MS;
      return {
        // Fire at the end of the window, so everything that arrives inside it is
        // already collapsed by the job id below. `max(0, …)` because a clock
        // that moved backwards must not produce a negative delay, which BullMQ
        // would read as "run now" — which is in fact the right behaviour, but by
        // accident rather than by decision.
        delayMs: Math.max(0, end - now),
        jobId: batchedJobId(parts, start),
      };
    }
  }
}

/** `notif:<template>:<channel>:<recipient>:<windowStart>` — the coalescing key. */
export function batchedJobId(
  parts: { readonly templateKey: string; readonly channel: string; readonly recipientKey: string },
  start: number,
): string {
  return `notif:${parts.templateKey}:${parts.channel}:${parts.recipientKey}:${start}`;
}
