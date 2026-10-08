/**
 * Feature-flag vocabulary: the four states, the targeting dimensions, and the
 * shape of one stored `feature_flags` row (`FLAG-1`).
 *
 * PDD §5.2 gives the columns — `feature_flags(key, state, rollout_pct,
 * targeting_json, updated_by)` — and feature map §37 gives the states
 * (`enabled | disabled | beta | rollout`) and the nine targeting dimensions
 * ("country, city, user type, business category, plan, group, network, device,
 * platform (web/iOS/Android)"). Neither says how they *combine*. The rules are
 * therefore written down here, next to the schema, rather than being an
 * emergent property of whatever `apps/api` happens to do:
 *
 *  - **A dimension that is absent constrains nothing.** `{}` targets everyone.
 *  - **A dimension that is present must match**, and a context that cannot
 *    answer it **fails** it. A flag restricted to `countries: ['US']` is off for
 *    a caller whose country is unknown — deny-by-default (CLAUDE.md, Security),
 *    and the alternative would leak a regionally-gated feature to every
 *    anonymous request.
 *  - **AND across dimensions, OR within one.** `{countries:['US','CA'],
 *    platforms:['ios']}` means "in the US or Canada, *and* on iOS".
 *
 * These schemas live in `@jeiger/contracts` rather than in `apps/api` because
 * the Super Admin flag manager (P31) builds targeting objects and the API
 * stores them: both ends validate the same shape. The *evaluation* does not
 * live here — it needs a hash of a user id and never runs on a client, so it
 * stays in `apps/api/src/modules/flags` and clients receive resolved booleans
 * from `/flags/evaluate`.
 */

import { z } from 'zod';
import { FEATURE_AUDIENCES } from './feature-keys.js';
import { BrandIdSchema } from './config-scope.js';
import { CountryCodeSchema, IdSchema } from './primitives.js';

/**
 * The four states, from feature map §37.
 *
 * `beta` and `rollout` both narrow an "on" flag to a subset of users; they
 * differ in *how* the subset is chosen — an explicit cohort list versus a
 * deterministic hash — which is why they are two states rather than one state
 * plus a nullable column.
 */
export const FLAG_STATES = ['enabled', 'disabled', 'beta', 'rollout'] as const;
export const FlagStateSchema = z.enum(FLAG_STATES);
export type FlagState = z.infer<typeof FlagStateSchema>;

/** Client platform, exactly as feature map §37 writes it: `web/iOS/Android`. */
export const FLAG_PLATFORMS = ['web', 'ios', 'android'] as const;
export const FlagPlatformSchema = z.enum(FLAG_PLATFORMS);
export type FlagPlatform = z.infer<typeof FlagPlatformSchema>;

/**
 * "User type" — the three audiences feature map §29 splits the plan builder by.
 *
 * Reused from `FEATURE_AUDIENCES` rather than restated: a flag targeted at
 * business users and a plan sold to business users must mean the same thing, and
 * two independent lists would eventually disagree.
 */
export const FLAG_USER_TYPES = FEATURE_AUDIENCES;
export const FlagUserTypeSchema = z.enum(FLAG_USER_TYPES);
export type FlagUserType = z.infer<typeof FlagUserTypeSchema>;

/** Upper bound on any one targeting list — a flag manager, not a user segment store. */
const MAX_TARGET_VALUES = 500;

const targetList = <TSchema extends z.ZodType>(schema: TSchema) =>
  z.array(schema).min(1).max(MAX_TARGET_VALUES);

/**
 * Free-text targeting values (city, business category, device).
 *
 * Not enums, and deliberately so. Cities are a geocoder's vocabulary (P15),
 * business categories are a taxonomy an administrator edits (P16), and "device"
 * is whatever the client reports. Pinning any of them to a literal union here
 * would make this file a second copy of a catalogue that changes without a
 * deploy. They are matched case-insensitively after trimming, which is the only
 * normalisation that is safe without knowing the vocabulary.
 */
const FreeTargetValueSchema = z.string().trim().min(1).max(128);

/**
 * `targeting_json` (PDD §5.2).
 *
 * `.strict()` because a typo'd key would otherwise be stored silently and
 * constrain nothing — a flag an administrator believes is restricted to Canada
 * but is in fact open to everyone is the worst failure this object has.
 */
export const FlagTargetingSchema = z
  .strictObject({
    /** ISO-3166-1 alpha-2, matching `ctx.country`. */
    countries: targetList(CountryCodeSchema).optional(),
    cities: targetList(FreeTargetValueSchema).optional(),
    userTypes: targetList(FlagUserTypeSchema).optional(),
    /** Taxonomy category slugs (P16); free text until that catalogue exists. */
    businessCategories: targetList(FreeTargetValueSchema).optional(),
    plans: targetList(IdSchema).optional(),
    /** Group ids; matches when the caller belongs to any of them. */
    groups: targetList(IdSchema).optional(),
    /** Pro Network ids (NET-1); matches when the caller belongs to any of them. */
    networks: targetList(IdSchema).optional(),
    devices: targetList(FreeTargetValueSchema).optional(),
    platforms: targetList(FlagPlatformSchema).optional(),
    /**
     * The beta cohort: user ids that are in while the flag is in state `beta`.
     *
     * Part of `targeting_json` rather than a column of its own because PDD §5.2
     * lists no such column, and because it is targeting — the one dimension
     * that names users directly instead of describing them.
     */
    cohort: targetList(IdSchema).optional(),
    /**
     * TASK-092g · feature map §39 "early-access flags": matches a caller whose
     * plan grants the `early_access` feature key. `true` or absent — "only
     * people *without* early access" is a segment nobody sells.
     */
    earlyAccess: z.literal(true).optional(),
    /**
     * TASK-107a · white-label brands (`MON-4`, ADR-011): matches a request on
     * one of these brands' storefronts. A brand-only feature is a flag
     * targeted here; the core (no brand) never matches.
     */
    brands: targetList(BrandIdSchema).optional(),
  })
  .readonly();
export type FlagTargeting = z.infer<typeof FlagTargetingSchema>;

/** The targeting dimension names, for tests and the admin console's field list. */
export const FLAG_TARGETING_DIMENSIONS = [
  'countries',
  'cities',
  'userTypes',
  'businessCategories',
  'plans',
  'groups',
  'networks',
  'devices',
  'platforms',
  'cohort',
  'earlyAccess',
  'brands',
] as const satisfies readonly (keyof FlagTargeting)[];

/**
 * Percentage of users a `rollout` flag is on for.
 *
 * A whole percent, because that is what the column is called (`rollout_pct`)
 * and what PDD §19 asks for ("masonry behind `masonry_home_v2` at 10% →
 * 100%"). Finer granularity would be a false precision: the bucketing is a
 * hash, so the realised share of a 10 000-user cohort is only accurate to
 * roughly half a percent anyway.
 */
export const RolloutPercentSchema = z.int().min(0).max(100);

/** One `feature_flags` row, minus the audit columns. */
export const FlagRecordSchema = z
  .strictObject({
    state: FlagStateSchema,
    rolloutPct: RolloutPercentSchema,
    targeting: FlagTargetingSchema,
  })
  .readonly();
export type FlagRecord = z.infer<typeof FlagRecordSchema>;

/**
 * What a flag resolves to when it has no row.
 *
 * CLAUDE.md: "new capabilities ship behind flags defaulting off". A missing row
 * therefore means *off*, not *on* — a flag deleted by mistake, or one added to
 * the catalogue by a deploy that has not been seeded yet, hides its feature
 * rather than releasing it.
 */
export const FLAG_DEFAULT_RECORD: FlagRecord = Object.freeze({
  state: 'disabled',
  rolloutPct: 0,
  targeting: Object.freeze({}),
});

/**
 * Who is asking — the `ctx` of PDD §6's `flags.isOn(key, ctx)`.
 *
 * Every field is optional and every one that a flag's targeting *requires* but
 * the context omits makes that flag resolve off (see the header). The fields
 * arrive over several prompts — `userId` and `userType` with P10 identity,
 * `country`/`city` with P15 geo, `planId` with P14 entitlements — so a caller
 * today supplies what it has and gets a correct, conservative answer.
 */
export interface FlagContext {
  readonly userId?: string | undefined;
  /** ISO-3166-1 alpha-2. */
  readonly country?: string | undefined;
  readonly city?: string | undefined;
  readonly userType?: FlagUserType | undefined;
  readonly businessCategory?: string | undefined;
  readonly planId?: string | undefined;
  /** Every group the caller belongs to; a flag matches on any one of them. */
  readonly groupIds?: readonly string[] | undefined;
  /** Every Pro Network the caller belongs to. */
  readonly networkIds?: readonly string[] | undefined;
  readonly device?: string | undefined;
  readonly platform?: FlagPlatform | undefined;
  /**
   * TASK-092g · whether the caller's plan grants `early_access`. Callers leave
   * it out; `FlagsService` answers it — only for a flag whose targeting asks,
   * and only for a signed-in caller — through `EarlyAccessRegistry`.
   */
  readonly earlyAccess?: boolean | undefined;
  /**
   * TASK-107a · the storefront the request is on (a brand slug). Callers leave
   * it out; `FlagsService` answers it from the request's ambient brand scope.
   */
  readonly brandId?: string | undefined;
}

/**
 * What `/flags/evaluate` answers with: resolved booleans and nothing else.
 *
 * The acceptance criterion for P08 is that this endpoint "never returns
 * `targeting_json`", so the response shape is defined here as a closed object
 * of booleans rather than assembled ad hoc in a controller — a contract is
 * harder to widen by accident than a serialiser.
 */
export const FlagEvaluationSchema = z
  .strictObject({
    flags: z.record(z.string(), z.boolean()),
  })
  .readonly();
export type FlagEvaluation = z.infer<typeof FlagEvaluationSchema>;
