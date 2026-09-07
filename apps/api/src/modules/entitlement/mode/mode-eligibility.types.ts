/**
 * Step 3 of the PDD §6 pipeline — `mode.eligible(key, ctx)`.
 *
 * ```ts
 * if (!flags.isOn(key, ctx))                     return deny('flag');
 * if (!geo.eligible(key, ctx.country, ctx.city)) return deny('geo');
 * if (!mode.eligible(key, ctx))                  return deny('mode');   // ← here
 * ```
 *
 * PDD §6 gives two examples of what "mode" means — "Date Mode on? category
 * venue-capable?" — and they belong to two different modules (`profile` and
 * `business`). So this step cannot be one service: it is a **registry** that
 * modules contribute hooks to, and P14 builds `can()` on top of it.
 *
 * **A hook answers about one capability set, not about everything.** `gates`
 * lists the feature keys a hook has an opinion on; a key no hook claims is
 * eligible, because "no mode restricts this" is the normal case for most of the
 * fifty-odd feature keys.
 *
 * **Every claiming hook must pass.** AND, not OR — the same shape flag
 * targeting uses across dimensions. Two modes gating one key both being
 * satisfied is the only reading under which adding a second restriction
 * restricts something.
 */

import type { FeatureKey, UserMode } from '@jeiger/contracts';

/** What a hook is told about the caller. */
export interface ModeEligibilityContext {
  /**
   * The account being asked about.
   *
   * Optional, because `can()` also answers for an anonymous caller — a
   * logged-out visitor asking whether the "Create a Date Event" button should
   * exist. A hook with no user to look up answers *not eligible*, for the same
   * reason a flag dimension the context cannot answer does not match: a check
   * anyone can pass by declining to identify themselves is not a check.
   */
  readonly userId?: string | undefined;
}

/**
 * One module's contribution to the `mode` step.
 *
 * `name` appears in the log line when a hook fails; `gates` is what makes the
 * registry cheap — a key nothing claims short-circuits without a single call.
 */
export interface ModeEligibilityHook {
  readonly mode: UserMode;
  readonly gates: readonly FeatureKey[];
  eligible(context: ModeEligibilityContext): Promise<boolean>;
}

/** Why the step said no — carried so `can()` can log which mode blocked. */
export interface ModeEligibilityDecision {
  readonly eligible: boolean;
  /** The mode that refused, when one did. */
  readonly mode?: UserMode;
}
