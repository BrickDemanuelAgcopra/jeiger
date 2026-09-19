/**
 * Trust & Safety ▸ Verification's screens as one preset table (P74 ·
 * `VER-1`; feature map §30 "review queue, retry/enforcement", "under-age
 * detection").
 *
 * Each tab is a query on `GET /admin/verification/attempts` — the P55 "one
 * route, one query builder, one preset table" rule — read by the page and by
 * `test/unit/verification-queues.test.ts`, so "what does the under-age tab
 * list" has one answer.
 *
 * **Under-age escalations** are every attempt whose age signal fired, in every
 * status: an attempt a reviewer already rejected is still an open Trust &
 * Safety case, and a tab that dropped it at the decision would hide the case's
 * evidence (the API's `queueStatuses`).
 *
 * Pure: no `server-only`, so the test imports it directly.
 */

import {
  PERSON_VERIFICATION_KINDS,
  PERSON_VERIFICATION_STATUSES,
  type PersonVerificationKind,
  type PersonVerificationStatus,
} from '@jeiger/contracts';

export const VERIFICATION_PAGE_SIZE = 25;

export interface QueueQuery {
  readonly status?: PersonVerificationStatus;
  readonly underage?: true;
}

export interface QueueScreen {
  readonly label: string;
  readonly query: QueueQuery;
}

/** Tab id → what it lists. `review` first: it is the queue a reviewer works. */
export const VERIFICATION_QUEUES = {
  review: { label: 'Waiting for a person', query: { status: 'review' } },
  underage: { label: 'Under-age escalations', query: { underage: true } },
  processing: { label: 'Waiting for the compare', query: { status: 'processing' } },
  provider_pending: { label: 'At the ID provider', query: { status: 'provider_pending' } },
  approved: { label: 'Approved', query: { status: 'approved' } },
  rejected: { label: 'Rejected', query: { status: 'rejected' } },
  resubmit: { label: 'Asked to resubmit', query: { status: 'resubmit' } },
  expired: { label: 'Expired', query: { status: 'expired' } },
  revoked: { label: 'Revoked (re-verification)', query: { status: 'revoked' } },
} as const satisfies Record<string, QueueScreen>;

export type VerificationQueue = keyof typeof VERIFICATION_QUEUES;

export const VERIFICATION_QUEUE_IDS = Object.keys(VERIFICATION_QUEUES) as VerificationQueue[];

/** A query-string value to a tab; anything unknown is the review queue. */
export function verificationQueueOf(value: string | undefined): VerificationQueue {
  return VERIFICATION_QUEUE_IDS.find((id) => id === value) ?? 'review';
}

/** A query-string value to a kind filter; anything unknown is "both". */
export function verificationKindOf(value: string | undefined): PersonVerificationKind | undefined {
  return PERSON_VERIFICATION_KINDS.find((kind) => kind === value);
}

/** A non-negative page offset from the query string; anything else is 0. */
export function offsetOf(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}

/** Every status has a tab, so no attempt is unreachable from the console. */
export const STATUSES_WITH_A_TAB: readonly PersonVerificationStatus[] =
  PERSON_VERIFICATION_STATUSES.filter((status) =>
    Object.values(VERIFICATION_QUEUES).some(
      (screen: QueueScreen) => screen.query.status === status,
    ),
  );
