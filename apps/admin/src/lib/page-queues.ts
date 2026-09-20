/**
 * The Business Posts and Sponsors queues, as preset tables (P82b · `PAGE-1`;
 * feature map §40 Content ▸ Business Posts and Enterprise & Networks ▸
 * Sponsors).
 *
 * Pure — no `server-only` — so `test/unit/page-queues.test.ts` imports it and
 * holds the presets to the shipped contracts catalogues. The P55 rule: several
 * screens that differ only by a filter are one route, one query builder and one
 * preset table read by both the page and its test.
 *
 * ## The posts queue is empty on a fresh platform, and that is the feature
 *
 * `business.post_review_mode` ships **`auto`**, so a post is stamped `approved`
 * on arrival and nothing waits here. The screen says so rather than looking
 * broken, and names the one config write that changes it — the posture, and
 * every number behind it, is PRD §12 q547.
 *
 * ## A sponsor queue is never empty by design
 *
 * A sponsor ships `pending` and shows nobody until it is approved, so this one
 * is a real inbox from the first group that adds a logo.
 *
 * ## Every status has a preset
 *
 * One per value of the shipped enum, so no row is unreachable from the console.
 * A `removed` sponsor and a `rejected` post are still rows somebody may need to
 * find, and a queue that only offered `pending` would hide every decision ever
 * made.
 */

import {
  BUSINESS_POST_REVIEW_STATUSES,
  SPONSOR_STATUSES,
  type BusinessPostReviewStatus,
  type SponsorStatus,
} from '@jeiger/contracts';

export const PAGE_QUEUE_PAGE_SIZE = 25;

/* ------------------------------------------------------------------- posts */

export interface PostQueueScreen {
  readonly label: string;
  readonly reviewStatus: BusinessPostReviewStatus;
}

export const POST_QUEUES = {
  pending: { label: 'Waiting for a decision', reviewStatus: 'pending' },
  approved: { label: 'Approved', reviewStatus: 'approved' },
  rejected: { label: 'Rejected', reviewStatus: 'rejected' },
} as const satisfies Record<string, PostQueueScreen>;

export type PostQueue = keyof typeof POST_QUEUES;
export const POST_QUEUE_IDS = Object.keys(POST_QUEUES) as PostQueue[];

/** A query-string value to a tab; anything unknown is the queue that matters. */
export function postQueueOf(value: string | undefined): PostQueue {
  return POST_QUEUE_IDS.find((id) => id === value) ?? 'pending';
}

/* ---------------------------------------------------------------- sponsors */

export interface SponsorQueueScreen {
  readonly label: string;
  readonly status: SponsorStatus;
}

export const SPONSOR_QUEUES = {
  pending: { label: 'Waiting for a decision', status: 'pending' },
  approved: { label: 'Approved', status: 'approved' },
  rejected: { label: 'Rejected', status: 'rejected' },
  removed: { label: 'Removed', status: 'removed' },
} as const satisfies Record<string, SponsorQueueScreen>;

export type SponsorQueue = keyof typeof SPONSOR_QUEUES;
export const SPONSOR_QUEUE_IDS = Object.keys(SPONSOR_QUEUES) as SponsorQueue[];

export function sponsorQueueOf(value: string | undefined): SponsorQueue {
  return SPONSOR_QUEUE_IDS.find((id) => id === value) ?? 'pending';
}

/* ------------------------------------------------------------------ paging */

/** A non-negative page offset from the query string; anything else is 0. */
export function offsetOf(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

/** Every catalogued value has a preset, so no row is unreachable. */
export const POST_REVIEW_STATUSES = BUSINESS_POST_REVIEW_STATUSES;
export const SPONSOR_ALL_STATUSES = SPONSOR_STATUSES;
