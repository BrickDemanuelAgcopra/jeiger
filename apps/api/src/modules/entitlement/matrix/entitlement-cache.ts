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
 * **The entry names the audience it was resolved for.** The matrix is the
 * account's plans *plus its audience's default plan*, and the audience is a
 * parameter: the guard passes `users.user_type`, while a service-side `can()`
 * about a listing's owner passes `'business'` (`PageUpgradesService`, P82). One
 * key per account keeps one `DEL` a complete invalidation, so an entry resolved
 * for one audience is a **miss** for another and is overwritten — before
 * TASK-108g it was served, and a public page render left a consumer owner judged
 * by the business Free-page plan (`venue.book` refused `plan`) until the TTL ran
 * out. A local database whose two default plans carried the same cells hid it.
 *
 * The entry is re-validated on read. A cache entry written by an older
 * deployment is a wire contract between two versions of this codebase, and a
 * `value_json` shape that version no longer understands must not reach the
 * resolver. A corrupt or stale-format entry is treated as a miss: PostgreSQL is
 * the truth and re-reading it is always correct.
 */

import {
  FEATURE_AUDIENCES,
  ResolvedMatrixSchema,
  type FeatureAudience,
  type ResolvedMatrix,
} from '@jeiger/contracts';
import { createHash } from 'node:crypto';
import { z } from 'zod';

import { ENTITLEMENT_CACHE_PREFIX } from '../entitlement.constants.js';

/** PDD §5.1's `entitlement_cache:{userId}`. */
export function entitlementCacheKey(userId: string): string {
  return `${ENTITLEMENT_CACHE_PREFIX}:${userId}`;
}

/** What one entry holds: the matrix and the audience it was resolved for. */
const MatrixEntrySchema = z.object({
  audience: z.enum(FEATURE_AUDIENCES),
  matrix: ResolvedMatrixSchema,
});

export function encodeMatrixEntry(audience: FeatureAudience, matrix: ResolvedMatrix): string {
  return JSON.stringify({ audience, matrix });
}

/**
 * Decode an entry for `audience`, or `undefined` for a cache miss, an
 * unreadable entry *or* one resolved for another audience.
 */
export function decodeMatrixEntry(
  raw: string | null,
  audience: FeatureAudience,
): ResolvedMatrix | undefined {
  if (raw === null) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }

  const entry = MatrixEntrySchema.safeParse(parsed);
  if (!entry.success || entry.data.audience !== audience) return undefined;
  return entry.data.matrix;
}

/*
 * ---------------------------------------------------------------------------
 * A listing's matrix (TASK-324 · `PLAN-4`)
 *
 * What a listing may do is its owner's account plans **plus** the add-ons
 * bought for that listing. The merged matrix is cached under the listing, and
 * each entry records the account matrix it was built on (`basis`): when the
 * owner's own entry is dropped or rebuilt differently — a plan change, a new
 * owner — the listing's entry no longer matches and is rebuilt, with no second
 * key to remember to delete. A change to the listing's own add-ons deletes the
 * listing's key.
 * ---------------------------------------------------------------------------
 */

export function listingEntitlementCacheKey(businessId: string): string {
  return `${ENTITLEMENT_CACHE_PREFIX}:b:${businessId}`;
}

/** A digest of whose account matrix a listing's entry was merged with, and what it said. */
export function listingBasisOf(userId: string, account: ResolvedMatrix): string {
  const grants = Object.keys(account.grants)
    .toSorted()
    .map((key) => {
      const grant = account.grants[key as keyof typeof account.grants];
      return [key, grant?.granted, grant?.limit, grant?.period, grant?.planIds];
    });
  return createHash('sha256')
    .update(JSON.stringify([userId, account.planIds, grants]))
    .digest('hex');
}

const ListingEntrySchema = z.object({
  audience: z.enum(FEATURE_AUDIENCES),
  basis: z.string(),
  matrix: ResolvedMatrixSchema,
});

export function encodeListingEntry(
  audience: FeatureAudience,
  basis: string,
  matrix: ResolvedMatrix,
): string {
  return JSON.stringify({ audience, basis, matrix });
}

/** The cached matrix, or `undefined` when it is absent, unreadable or built on another basis. */
export function decodeListingEntry(
  raw: string | null,
  audience: FeatureAudience,
  basis: string,
): ResolvedMatrix | undefined {
  if (raw === null) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const entry = ListingEntrySchema.safeParse(parsed);
  if (!entry.success || entry.data.audience !== audience || entry.data.basis !== basis) {
    return undefined;
  }
  return entry.data.matrix;
}
