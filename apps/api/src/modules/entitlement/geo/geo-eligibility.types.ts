/**
 * Step 2 of the PDD §6 pipeline — `geo.eligible(key, ctx.country, ctx.city)`.
 *
 * ```
 * if (!flags.isOn(key, ctx))                     return deny('flag');
 * if (!geo.eligible(key, ctx.country, ctx.city)) return deny('geo');   // ← here
 * if (!mode.eligible(key, ctx))                  return deny('mode');
 * ```
 *
 * A **registry**, for the same reason step 3 is one (P11): two modules have an
 * opinion and neither should have to know about the other. P13 contributes the
 * `eligibility_rules` engine — `AUTH-7`'s country and age rules — and P15's
 * `geo` module will contribute regional availability, radius and Travel Mode.
 * A resolver that imported both would import half the application.
 *
 * **Age travels on this step even though the step is called `geo`.** PDD §6
 * fixes `DENY_REASONS` at `flag | geo | mode | plan | role | quota`, and an age
 * restriction is a *pre-plan availability* rule exactly like a country one:
 * nothing the user can buy or turn on changes the answer, which is precisely
 * what the client renders `geo` as — hide the control rather than offer an
 * upgrade. Inventing a seventh reason would change a contract the design
 * document fixes and that P14's client SDK is built against. Recorded as PRD
 * §12 question 31.
 *
 * **Every claiming hook must pass** (AND), and **a hook that cannot answer
 * denies**. The same two rules `ModeEligibilityRegistry` states, and for the
 * same reason: adding a restriction has to restrict, and an availability rule
 * that fails open during a database blip is an availability rule that does not
 * exist.
 */

import type { FeatureKey } from '@jeiger/contracts';

/** What a hook is told about the caller. */
export interface GeoEligibilityContext {
  /** The account, when there is one. `can()` also answers for a logged-out visitor. */
  readonly userId?: string | undefined;
  /** ISO-3166-1 alpha-2, when the request established one. */
  readonly country?: string | undefined;
  /** PDD §6 names it; P15 resolves it. Carried so a hook can use it when it exists. */
  readonly city?: string | undefined;
  /** Whole years, when the platform knows the caller's date of birth (P18). */
  readonly ageYears?: number | undefined;
}

/**
 * One module's contribution to the `geo` step.
 *
 * `name` appears in the log line when a hook fails; `gates` is what makes the
 * registry cheap — a key nothing claims short-circuits with no call at all.
 * `undefined` gates means "every key", which is what a *rules* contributor needs:
 * the eligibility table's rows name their own keys and change without a deploy,
 * so the hook cannot enumerate them at boot.
 */
export interface GeoEligibilityHook {
  readonly name: string;
  readonly gates?: readonly FeatureKey[];
  eligible(featureKey: FeatureKey, context: GeoEligibilityContext): Promise<boolean>;
}

/** Why the step said no — carried so `can()` can log which contributor refused. */
export interface GeoEligibilityDecision {
  readonly eligible: boolean;
  /** The hook that refused, when one did. */
  readonly hook?: string;
}
