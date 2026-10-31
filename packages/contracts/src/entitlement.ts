/**
 * The `Decision` returned by the PDD §6 entitlement pipeline.
 *
 * The pipeline runs in exactly one place on the server (`EntitlementResolver`,
 * behind `@Requires(key)`) and the client SDK calls that same server and gets
 * this same shape back, so the UI's "hide vs. show upgrade prompt" choice and
 * the API's allow/deny can never disagree.
 */

import { z } from 'zod';
import { FeatureKeySchema } from './feature-keys.js';
import { QuotaPeriodSchema } from './plans.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/**
 * Why a capability was denied — the six pipeline stages of PDD §6, in the
 * order they run:
 *
 * ```
 * flag → geo → mode → plan (entitlement) → role (RBAC) → quota
 * ```
 *
 * The reason is what the client renders: `plan` gets an upgrade prompt with
 * `upgradePath`, `quota` gets a "resets at" message, and `flag`/`geo`/`mode`
 * hide the control entirely because no user action can unlock it.
 */
export const DENY_REASONS = ['flag', 'geo', 'mode', 'plan', 'role', 'quota'] as const;

export const DenyReasonSchema = z.enum(DENY_REASONS);
export type DenyReason = z.infer<typeof DenyReasonSchema>;

/**
 * What the plan granted, when it granted anything.
 *
 * `limit` is `null` for an unmetered grant; a number for a `limit`/`quota` key
 * (see `FeatureKind`). `remaining` is only meaningful for `quota` keys.
 */
export const EntitlementSchema = z
  .object({
    limit: z.int().nonnegative().nullable(),
    remaining: z.int().nonnegative().nullable(),
    resetsAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type Entitlement = z.infer<typeof EntitlementSchema>;

const AllowSchema = z
  .object({
    allowed: z.literal(true),
    entitlement: EntitlementSchema.optional(),
  })
  .strict();

const DenySchema = z
  .object({
    allowed: z.literal(false),
    reason: DenyReasonSchema,
    /** Plan id or slug the user would need; set only when `reason === 'plan'`. */
    upgradePath: z.string().optional(),
    /** When the exhausted quota refills; set only when `reason === 'quota'`. */
    resetsAt: IsoDateTimeSchema.optional(),
  })
  .strict();

/**
 * Discriminated on `allowed`, so `if (decision.allowed)` narrows away `reason`
 * and a denial can never be built without stating why.
 */
export const DecisionSchema = z.discriminatedUnion('allowed', [AllowSchema, DenySchema]);
export type Decision = z.infer<typeof DecisionSchema>;
export type AllowDecision = z.infer<typeof AllowSchema>;
export type DenyDecision = z.infer<typeof DenySchema>;

export function allow(entitlement?: Entitlement): AllowDecision {
  return entitlement === undefined ? { allowed: true } : { allowed: true, entitlement };
}

export function deny(
  reason: DenyReason,
  detail: { upgradePath?: string; resetsAt?: string } = {},
): DenyDecision {
  return { allowed: false, reason, ...detail };
}

/**
 * `GET /me/can?keys=…` — the batch endpoint the client SDK uses so a screen
 * resolves every gate it needs in one round trip (PDD §6, §14).
 */
export const CanQuerySchema = z
  .object({
    keys: z.array(FeatureKeySchema).min(1).max(50),
    /**
     * The business a dashboard acts on (ADR-176). The API honours it per key
     * only for a caller holding the key's route permission there.
     */
    businessId: z.uuid().optional(),
    /**
     * The group or network an organizer console acts on (ADR-177), honoured
     * the same way. At most one subject per request.
     */
    groupId: z.uuid().optional(),
    networkId: z.uuid().optional(),
  })
  .strict()
  .refine(
    (query) =>
      [query.businessId, query.groupId, query.networkId].filter((id) => id !== undefined).length <=
      1,
    { message: 'Name at most one of businessId, groupId and networkId.' },
  );
export type CanQuery = z.infer<typeof CanQuerySchema>;

export const CanResponseSchema = z
  .object({
    /*
     * `partialRecord`, not `record`: the endpoint answers only the keys that
     * were asked for. A total record would demand a decision for all 53 keys
     * on every call.
     */
    decisions: z.partialRecord(FeatureKeySchema, DecisionSchema),
  })
  .strict();
export type CanResponse = z.infer<typeof CanResponseSchema>;

/*
 * ---------------------------------------------------------------------------
 * Step 4's own answer — what `entitlements.resolve(userId, key)` returns
 * ---------------------------------------------------------------------------
 */

/**
 * One capability, resolved against every plan the account holds.
 *
 * This is the *input* to steps 5 and 6, not the wire contract: PDD §6 writes
 * `const ent = await entitlements.resolve(…)` and then reads `ent.granted`,
 * `ent.upgradePath`, `ent.limit` and `ent.resetsAt` from it. `Decision` above
 * is what the caller finally sees.
 *
 * It is a schema rather than a bare interface because the resolved *matrix* is
 * what the Redis cache holds, and a cache entry written by an older deployment
 * is a wire contract between two versions of this codebase — re-validated on
 * read, exactly as `FlagRecord` is.
 *
 * `limit` is `null` for an unmetered grant and for a `boolean` key; `period` is
 * non-null only for a `quota` key, which is what tells step 6 whether there is
 * anything to consume.
 */
export const ResolvedEntitlementSchema = z
  .object({
    granted: z.boolean(),
    limit: z.int().nonnegative().nullable(),
    period: QuotaPeriodSchema.nullable(),
    /** The plans that contributed the grant. Carried for the admin console and the logs. */
    planIds: z.array(IdSchema),
  })
  .strict();
export type ResolvedEntitlement = z.infer<typeof ResolvedEntitlementSchema>;

/**
 * Every capability an account holds, as one cached object.
 *
 * The *matrix* is cached, never a `Decision`: a decision also depends on the
 * caller's country, mode and quota state, so caching it would be one entry per
 * (user, country, mode, …) shape and impossible to invalidate precisely. The
 * same reasoning `flag-cache.ts` gives for caching a flag's record rather than
 * its evaluation.
 *
 * Keys the account has no grant for are absent rather than present-and-false,
 * so an entry stays small for the overwhelming majority of accounts.
 */
export const ResolvedMatrixSchema = z
  .object({
    planIds: z.array(IdSchema),
    grants: z.partialRecord(FeatureKeySchema, ResolvedEntitlementSchema),
  })
  .strict();
export type ResolvedMatrix = z.infer<typeof ResolvedMatrixSchema>;
