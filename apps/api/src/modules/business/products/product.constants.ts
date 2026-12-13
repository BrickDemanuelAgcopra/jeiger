/**
 * The names and numbers `products/` writes into `admin_audit`, into SQL and
 * into Redis.
 *
 * In one file for the reason `business.constants.ts` gives: an audit action
 * typed as a literal at the call site is a string that gets misspelt once and
 * silently splits an audit trail in two.
 */

import type { ProductStatField } from '@jeiger/contracts';

/**
 * The seven counters, as `field → column`.
 *
 * Typed as a total record over `ProductStatField`, which `@jeiger/contracts`
 * derives from the closed action vocabulary — so a card action added without a
 * counter, or a counter renamed on one side only, is a compile error rather
 * than an aggregate job that quietly drops a column.
 *
 * This is also the **only** place a product column name is interpolated into
 * SQL. It is a list this codebase wrote, never caller input; every *value* in
 * those statements is still a bind parameter (CLAUDE.md, "parameterized
 * queries only").
 */
export const PRODUCT_COUNTERS = {
  likes: 'likes',
  wishlists: 'wishlists',
  rates: 'rates',
  gifts: 'gifts',
  createEvents: 'create_events',
  shares: 'shares',
  visits: 'visits',
} as const satisfies Record<ProductStatField, string>;

/** The seven fields, in a fixed order, so a column list and its parameters agree. */
export const PRODUCT_COUNTER_FIELDS = Object.keys(PRODUCT_COUNTERS) as ProductStatField[];

/**
 * How long a card action waits before its product's counters are rolled up.
 *
 * PDD §7 step 4 calls the job "debounced" and names no interval. Sixty seconds
 * is an *operational* number rather than a product rule — the same argument
 * `DUPLICATE_CANDIDATE_LIMIT` and the throttle buckets make — chosen so that a
 * product taking a thousand likes a minute costs one roll-up a minute rather
 * than a thousand, while a dashboard opened a moment after a like is at worst a
 * minute stale.
 *
 * It is not a `config` row because the debounce is a property of *this*
 * implementation: P21 may fold the roll-up into the indexer, and a key an
 * operator had tuned would then govern nothing.
 */
export const PRODUCT_STATS_DEBOUNCE_MS = 60_000;

/**
 * How long the per-account daily like counter lives in Redis.
 *
 * A day plus an hour. The key embeds the UTC date, so the extra hour only
 * covers the case of a key written a moment before midnight — it is expiry
 * slack, not a longer window.
 */
export const LIKE_COUNTER_TTL_SECONDS = 25 * 60 * 60;

/** Redis key for one account's like count on one UTC day. */
export function likeCounterKey(userId: string, day: string): string {
  return `product:likes:${userId}:${day}`;
}

/**
 * The dotted verbs a product change writes to `admin_audit`.
 *
 * The four below `moderationDecide` are written by the *business* rather than
 * by an administrator — see `BUSINESS_AUDIT_ACTIONS` for why a team member's
 * action belongs in the same append-only table as an operator's.
 *
 * `moderationDecide` stays the admin path's own verb, and `setStatus` skips its
 * `status` row when the caller is that path: one decision, one entry.
 */
export const PRODUCT_AUDIT_ACTIONS = {
  moderationDecide: 'product.moderation.decide',
  create: 'product.create',
  update: 'product.update',
  status: 'product.status',
  feature: 'product.feature',
  /** TASK-295: a business filed, replaced or withdrew a permit. */
  permitFile: 'product.permit.file',
  permitCancel: 'product.permit.cancel',
  /** TASK-295: an administrator approved or rejected one. */
  permitDecide: 'product.permit.decide',
} as const;

export const PRODUCT_ENTITY_TYPES = {
  product: 'product',
  /** TASK-295: a row of `business_permits` or `product_permits`. */
  permit: 'permit',
} as const;
