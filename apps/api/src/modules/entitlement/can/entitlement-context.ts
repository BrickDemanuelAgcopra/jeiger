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
  /**
   * The taxonomy categories the *subject* of the request is filed under
   * (`TAX-4`). Step 3 reads them; P19 establishes them.
   */
  readonly categoryIds?: readonly string[] | undefined;
  /**
   * TASK-326 · the listing a **server-side** question is about, when the
   * context already *is* its owner's (a page asking what its listing may
   * show). The add-ons bought for that listing are read beside the owner's
   * plans, whatever the plan-holder switch says: nobody is acting for anybody
   * here. Never read from a request — a caller's own request names its listing
   * through the subject guard's `planHolder`.
   */
  readonly listingId?: string | undefined;
  /**
   * Whose plans steps 4 and 6 read for a key of the holder's audience (ADR-176,
   * TASK-198b; ADR-177, TASK-217). Written by the business, organization, group
   * and network subject guards from the subject's owner; absent when the
   * request is about none of them.
   */
  readonly planHolder?: PlanHolder | undefined;
}

/**
 * The account a subject's capabilities are bought by (ADR-176, ADR-177).
 *
 * `userId: null` is an unclaimed or ownerless subject: nobody's plans apply,
 * so a key of the holder's audience is refused at `plan`.
 */
export interface PlanHolder {
  readonly userId: string | null;
  /**
   * The plan audience the holder buys with: `business` for a business or an
   * organization (its owner), `organizer` for a group (its Primary Organizer)
   * or a network (its founder). Only a key whose catalogue audience includes
   * it is read from the holder.
   */
  readonly audience: FeatureAudience;
  /**
   * TASK-324 · the listing the request is about, when it is about one. The
   * add-ons bought for it are read beside the holder's own plans. An
   * organization, a group and a network name none.
   */
  readonly businessId?: string | undefined;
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
  /**
   * The categories of whatever this request is *about* — a business being
   * edited, a venue being booked (`TAX-4`, PDD §6 step 3's second example).
   *
   * Attached by the module that owns the subject once it has looked it up
   * (P19), exactly as `request.geo` is written by `GeoContextMiddleware`. It is
   * emphatically **not** a query parameter: the first rule of this file is that
   * pipeline input comes from the server, and a caller who could name their own
   * category could unlock a category-gated capability by claiming to be a
   * restaurant.
   */
  categoryIds?: readonly string[];
  /**
   * The subject's owner, written by the guard that looked the subject up
   * (`BusinessCategoryContextGuard`, `OrganizationContextGuard`,
   * `GroupContextGuard`, `NetworkContextGuard`). Never a query
   * parameter, for the reason `categoryIds` is not one: a caller who could name
   * the holder could borrow anybody's plans.
   */
  planHolder?: PlanHolder;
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
  if (request.categoryIds !== undefined) context.categoryIds = request.categoryIds;
  if (request.planHolder !== undefined) context.planHolder = request.planHolder;

  return context;
}
