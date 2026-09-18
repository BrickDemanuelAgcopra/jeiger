/**
 * Building the flag, config and entitlement contexts one social request runs
 * against — in one place, from the request and never from the payload.
 *
 * The rule this file exists to keep is `entitlement-context.ts`'s: *"the first
 * rule of this file is that pipeline input comes from the server, and a caller
 * who could name their own category could unlock a category-gated capability by
 * claiming to be a restaurant."* The same applies to a region, and it applies
 * with money attached — `messaging.free_dm_daily_limit` is **plan**-scoped, so
 * a caller who could name their own plan could name themselves a better one.
 *
 * Every value here therefore comes from `request.user` (the `JwtAuthGuard`'s
 * `Principal`) or `request.geo` (`GeoContextMiddleware`), and a value neither
 * of them established is left absent — which resolves to the global config row
 * and to a flag dimension that does not match, both of which are the
 * conservative answer.
 *
 * ## `planId` is deliberately not resolved here
 *
 * `ConfigContext.planId` would let a plan carry a different DM allowance
 * without a second feature key, which is what the key's `plan` scope is for.
 * Resolving it means asking `EntitlementMatrixService` which plan an account
 * holds, and the answer is already inside `EntitlementResolver` — so the honest
 * arrangement is that `dm.unlimited` is resolved through the pipeline (which
 * knows the plan) and the *ceiling* below it resolves at region and global
 * scope until a prompt that owns plan resolution wires it through. Recorded in
 * the module README rather than papered over with a lookup that would be a
 * second, divergent copy of the pipeline's plan resolution.
 *
 * P66 wired it through: `EntitlementResolver.planIdsOf(context)` answers the
 * account's active plan ids from the cached matrix, and `LikeQuotaService`
 * resolves `dating.daily_like_quota` as the highest value across them. The
 * DM ceiling could take the same path when a prompt needs it to.
 */

import type { ConfigContext, FlagContext } from '@jeiger/contracts';

import { buildFlagContext } from '../flags/flag-context.js';
import { buildEntitlementContext } from '../entitlement/can/entitlement-context.js';
import type { EntitlementContext } from '../entitlement/can/entitlement-context.js';

/** The slice of the request these builders read. Structural, so a test needs no Express. */
export interface SocialRequestContext {
  user?: {
    id?: string;
    userType?: 'consumer' | 'business' | 'organizer';
    roles?: readonly string[];
  };
  geo?: { country?: string; city?: string };
  ageYears?: number;
}

export interface ResolvedSocialContext {
  readonly flags: FlagContext;
  readonly config: ConfigContext;
  readonly entitlement: EntitlementContext;
}

export function resolveSocialContext(request: SocialRequestContext): ResolvedSocialContext {
  const config: { -readonly [Key in keyof ConfigContext]: ConfigContext[Key] } = {};
  if (request.geo?.country !== undefined) config.region = request.geo.country;

  return {
    flags: buildFlagContext(request),
    config,
    entitlement: buildEntitlementContext(request),
  };
}
