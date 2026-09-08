/**
 * Country and age eligibility (`AUTH-7`).
 *
 * `AUTH-7` gives the Super Admin the power to "set country/age eligibility",
 * and feature map §1 calls it an "age & eligibility rules engine". This file is
 * the engine: a pure function over rows, so the rules can be reasoned about and
 * tested with no database, and so the same evaluation runs in the API's
 * PDD §6 step 2 and (later) in an admin console preview.
 *
 * **A rule is a row, not a branch.** CLAUDE.md forbids region conditionals in
 * code, and an age gate hard-coded at eighteen is the same mistake wearing a
 * different hat — the number differs by jurisdiction and by capability. So a
 * rule names the capabilities it governs, the countries it applies to and the
 * age band it requires, and an administrator writes it.
 *
 * **Three semantics, and each is chosen in one direction on purpose.**
 *
 * 1. **No rule means eligible.** The table ships empty. A default of "deny"
 *    would switch the whole product off on the migration that created the
 *    table, which is the opposite of what an eligibility *restriction* means.
 *
 * 2. **`deny` wins, and an unanswerable `deny` still denies.** A rule that
 *    states an age band cannot be evaluated for a caller whose age is unknown —
 *    and the answer there is refusal, not admission. CLAUDE.md requires age
 *    gating "enforced server-side", and a gate anyone can pass by declining to
 *    say how old they are is not a gate. This is the same posture
 *    `ModeEligibilityRegistry` takes and the opposite of the notification
 *    throttle's: fail in the direction where the protected thing stays
 *    protected.
 *
 * 3. **An `allow` rule turns the key into an allow-list.** Where at least one
 *    enabled `allow` rule names a capability, a caller must match one of them.
 *    That is how "this feature exists in these launch markets only" is written
 *    without enumerating the ninety countries where it does not. An `allow`
 *    rule whose dimension the caller cannot answer does **not** match, the same
 *    reading flag targeting takes (ADR-015).
 *
 * The result of a denial reaches the client as PDD §6's `geo` reason, because
 * `DENY_REASONS` is closed by that section and step 2 is where this runs. See
 * PRD §12 question 31.
 */

import { z } from 'zod';
import { FeatureKeySchema, type FeatureKey } from './feature-keys.js';
import { CountryCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

/** What a rule does when it matches. */
export const ELIGIBILITY_EFFECTS = ['allow', 'deny'] as const;
export const EligibilityEffectSchema = z.enum(ELIGIBILITY_EFFECTS);
export type EligibilityEffect = z.infer<typeof EligibilityEffectSchema>;

/**
 * The dimensions a rule may state. Returned with a denial so an operator can
 * see *which* half of a rule refused, and so a client can word the message.
 */
export const ELIGIBILITY_DIMENSIONS = ['country', 'age'] as const;
export const EligibilityDimensionSchema = z.enum(ELIGIBILITY_DIMENSIONS);
export type EligibilityDimension = z.infer<typeof EligibilityDimensionSchema>;

/**
 * One `eligibility_rules` row.
 *
 * `featureKeys` is a list rather than one key so "none of the dating features
 * below eighteen" is a single row an administrator can read, rather than
 * eleven rows that can fall out of step with one another.
 *
 * An empty `countries` means *every* country; a null `minAgeYears` and
 * `maxAgeYears` mean the rule says nothing about age. A rule that states
 * neither dimension applies to everyone, which is how a capability is switched
 * off outright.
 */
export const EligibilityRuleSchema = z
  .object({
    id: IdSchema,
    featureKeys: z.array(FeatureKeySchema).min(1),
    countries: z.array(CountryCodeSchema),
    minAgeYears: z.int().min(0).max(120).nullable(),
    maxAgeYears: z.int().min(0).max(120).nullable(),
    effect: EligibilityEffectSchema,
    enabled: z.boolean(),
    /** Why this rule exists. Rendered in the console and copied into the audit row. */
    note: z.string().nullable(),
    updatedBy: IdSchema.nullable(),
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type EligibilityRule = z.infer<typeof EligibilityRuleSchema>;

/** The write body. The server supplies `id`, `updatedBy` and `updatedAt`. */
export const EligibilityRuleInputSchema = z
  .object({
    featureKeys: z.array(FeatureKeySchema).min(1).max(80),
    countries: z.array(CountryCodeSchema).max(250).default([]),
    minAgeYears: z.int().min(0).max(120).nullish(),
    maxAgeYears: z.int().min(0).max(120).nullish(),
    effect: EligibilityEffectSchema,
    enabled: z.boolean().default(true),
    note: z.string().trim().min(1).max(500).nullish(),
  })
  .strict()
  .refine(
    (value) =>
      value.minAgeYears === null ||
      value.minAgeYears === undefined ||
      value.maxAgeYears === null ||
      value.maxAgeYears === undefined ||
      value.minAgeYears <= value.maxAgeYears,
    { message: 'minAgeYears must not exceed maxAgeYears', path: ['minAgeYears'] },
  );
export type EligibilityRuleInput = z.infer<typeof EligibilityRuleInputSchema>;

/**
 * What the engine knows about the caller.
 *
 * Both fields are optional and their absence is meaningful — see semantics 2
 * and 3 in the header. `ageYears` arrives from the profile module once P18
 * stores a birthdate; until then it is always absent, which is why an age rule
 * written today denies rather than quietly passing.
 */
export interface EligibilityContext {
  /** ISO-3166-1 alpha-2, when the request established one. */
  readonly country?: string | undefined;
  /** Whole years, when the platform knows the caller's date of birth. */
  readonly ageYears?: number | undefined;
}

/** The engine's answer. `ruleId` names the row that decided, when one did. */
export interface EligibilityDecision {
  readonly eligible: boolean;
  readonly ruleId?: string;
  /** Which half of the rule refused, or `undefined` when no allow rule matched. */
  readonly dimension?: EligibilityDimension;
}

const ELIGIBLE: EligibilityDecision = Object.freeze({ eligible: true });

/**
 * Whether a rule's country list covers this caller.
 *
 * `unknown` is a third answer and not a synonym for `false`: the two callers of
 * this function treat it differently — a `deny` rule refuses on it, an `allow`
 * rule does not match on it.
 */
type Match = 'yes' | 'no' | 'unknown';

function matchesCountry(rule: EligibilityRule, context: EligibilityContext): Match {
  if (rule.countries.length === 0) return 'yes';
  if (context.country === undefined) return 'unknown';
  return rule.countries.includes(context.country.toUpperCase()) ? 'yes' : 'no';
}

function matchesAge(rule: EligibilityRule, context: EligibilityContext): Match {
  if (rule.minAgeYears === null && rule.maxAgeYears === null) return 'yes';
  if (context.ageYears === undefined) return 'unknown';

  const aboveFloor = rule.minAgeYears === null || context.ageYears >= rule.minAgeYears;
  const belowCeiling = rule.maxAgeYears === null || context.ageYears <= rule.maxAgeYears;
  return aboveFloor && belowCeiling ? 'yes' : 'no';
}

/**
 * Decide whether this caller may reach this capability.
 *
 * `rules` is every row in the table; filtering to the key happens here so a
 * caller cannot forget to, and so a rule naming several keys is stored once.
 */
export function evaluateEligibility(
  rules: readonly EligibilityRule[],
  featureKey: FeatureKey,
  context: EligibilityContext,
): EligibilityDecision {
  const relevant = rules.filter((rule) => rule.enabled && rule.featureKeys.includes(featureKey));
  if (relevant.length === 0) return ELIGIBLE;

  // Denials first, and an unanswerable denial still denies — semantics 2.
  for (const rule of relevant) {
    if (rule.effect !== 'deny') continue;

    const country = matchesCountry(rule, context);
    const age = matchesAge(rule, context);

    if (country === 'no' || age === 'no') continue;
    if (country === 'unknown') return { eligible: false, ruleId: rule.id, dimension: 'country' };
    if (age === 'unknown') return { eligible: false, ruleId: rule.id, dimension: 'age' };

    return {
      eligible: false,
      ruleId: rule.id,
      // Which dimension to name when both matched: the narrower one, because
      // "you are too young" is the more useful thing to have refused on than
      // "your country is in the list" when the rule states both.
      dimension: rule.minAgeYears === null && rule.maxAgeYears === null ? 'country' : 'age',
    };
  }

  // Semantics 3: any allow rule for this key turns it into an allow-list.
  const allowRules = relevant.filter((rule) => rule.effect === 'allow');
  if (allowRules.length === 0) return ELIGIBLE;

  for (const rule of allowRules) {
    if (matchesCountry(rule, context) === 'yes' && matchesAge(rule, context) === 'yes') {
      return { eligible: true, ruleId: rule.id };
    }
  }

  return { eligible: false };
}

/**
 * Whole years between a date of birth and now.
 *
 * Here rather than in the module that stores birthdates, because the engine
 * defines what "age" means for a rule and two definitions of it would put an
 * off-by-one day between the gate and the screen that explains it. Month and
 * day are compared before the year is decremented, so a birthday today counts.
 */
export function ageInYears(birthDate: Date, now: Date = new Date()): number {
  let age = now.getUTCFullYear() - birthDate.getUTCFullYear();

  const monthDelta = now.getUTCMonth() - birthDate.getUTCMonth();
  if (monthDelta < 0 || (monthDelta === 0 && now.getUTCDate() < birthDate.getUTCDate())) age -= 1;

  return Math.max(age, 0);
}
