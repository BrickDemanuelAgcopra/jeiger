/**
 * The entitlement read cache: how an entry is named and what it holds.
 *
 * Pure functions, no Redis, for the same reason as `config-cache.ts` and
 * `flag-cache.ts` — the encoding is testable on its own and the service is left
 * with the resolution logic.
 *
 * **The resolved *matrix* is cached, never a `Decision`.** PDD §5.1 names the
 * key: `entitlement_cache:{userId}`. A decision also depends on the caller's
 * country, mode, roles and quota state, so caching one would be an entry per
 * (user, country, mode, …) shape — unbounded, and impossible to invalidate
 * precisely. What a subscription change actually invalidates is the *union of
 * plans*, which is exactly what this holds, so one `DEL` per user is a complete
 * invalidation.
 *
 * **Absence is cached too.** An account with no subscriptions and no audience
 * default — every organizer, until somebody buys Starter — would otherwise be a
 * PostgreSQL query on every gated action, which is the common case rather than
 * the rare one.
 *
 * The entry is re-validated on read. A cache entry written by an older
 * deployment is a wire contract between two versions of this codebase, and a
 * `value_json` shape that version no longer understands must not reach the
 * resolver. A corrupt or stale-format entry is treated as a miss: PostgreSQL is
 * the truth and re-reading it is always correct.
 */

import { ResolvedMatrixSchema, type ResolvedMatrix } from '@jeiger/contracts';

import { ENTITLEMENT_CACHE_PREFIX } from '../entitlement.constants.js';

/** PDD §5.1's `entitlement_cache:{userId}`. */
export function entitlementCacheKey(userId: string): string {
  return `${ENTITLEMENT_CACHE_PREFIX}:${userId}`;
}

export function encodeMatrixEntry(matrix: ResolvedMatrix): string {
  return JSON.stringify(matrix);
}

/** Decode an entry, or `undefined` for a cache miss *or* an unreadable one. */
export function decodeMatrixEntry(raw: string | null): ResolvedMatrix | undefined {
  if (raw === null) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }

  const matrix = ResolvedMatrixSchema.safeParse(parsed);
  return matrix.success ? matrix.data : undefined;
}
