/**
 * Building an `EntitlementContext` from a request.
 *
 * The rule this file exists to enforce is the one `flags/flag-context.ts`
 * states: **pipeline input comes from the server, not from the caller.** Every
 * dimension below decides whether a gated capability is available, so accepting
 * any of them as a query parameter would let anyone unlock a regionally-gated,
 * plan-gated or age-gated capability by asking for it. They are read from the
 * authenticated request instead.
 *
 * `platform` and `device` are not here at all, unlike the flag context. They
 * are client hints, and step 1 already takes them: a flag targeted at iOS is
 * resolved by `FlagsService` with a `FlagContext` this module builds beside
 * this one. Nothing in steps 2–6 has any business knowing what device asked.
 */

import type { FeatureAudience } from '@jeiger/contracts';

/**
 * What the six steps are told about the caller.
 *
 * Every field is optional and their absence is meaningful, which is the whole
 * shape of the pipeline's failure posture: a geo hook that cannot answer denies,
 * a mode hook with no `userId` denies, and an anonymous caller resolves against
 * no plans. There is no "unknown means allowed" anywhere in it.
 */
export interface EntitlementContext {
  /** The account, when there is one. `can()` also answers for a logged-out visitor. */
  readonly userId?: string | undefined;
  /** Which plan audience this account belongs to — decides its default plan. */
  readonly audience?: FeatureAudience | undefined;
  /** Role keys, from `Principal.roles`. Step 5 reads them. */
  readonly roles?: readonly string[] | undefined;
  /** ISO-3166-1 alpha-2, when the request established one. */
  readonly country?: string | undefined;
  /** PDD §6 names it; P15 resolves it. */
  readonly city?: string | undefined;
  /** Whole years, when the platform knows the caller's date of birth (P18). */
  readonly ageYears?: number | undefined;
}

/**
 * The slice of the request this reads.
 *
 * Structural and every field optional, so nothing here breaks while P15's geo
 * resolver and P18's birthdate are still to come — the same arrangement
 * `FlagRequestContext` uses.
 */
export interface EntitlementRequest {
  user?: {
    id?: string;
    /**
     * `Principal.userType`. `UserType` and `FeatureAudience` are the same three
     * values by construction (`FEATURE_AUDIENCES` is what `FLAG_USER_TYPES`
     * is), which is why one can be read as the other without a mapping table
     * that would eventually disagree with itself.
     */
    userType?: FeatureAudience;
    roles?: readonly string[];
  };
  geo?: { country?: string; city?: string };
  /** Attached by P18 once a birthdate is stored. */
  ageYears?: number;
}

/** Merge a request into the context the pipeline reads. */
export function buildEntitlementContext(request: EntitlementRequest): EntitlementContext {
  const context: { -readonly [Key in keyof EntitlementContext]: EntitlementContext[Key] } = {};

  const { user, geo } = request;
  if (user?.id !== undefined) context.userId = user.id;
  if (user?.userType !== undefined) context.audience = user.userType;
  if (user?.roles !== undefined) context.roles = user.roles;
  if (geo?.country !== undefined) context.country = geo.country;
  if (geo?.city !== undefined) context.city = geo.city;
  if (request.ageYears !== undefined) context.ageYears = request.ageYears;

  return context;
}
