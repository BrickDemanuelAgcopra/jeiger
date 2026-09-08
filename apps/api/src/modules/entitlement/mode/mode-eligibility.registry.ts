/**
 * The `mode` step of the PDD §6 pipeline, as a registry (`AUTH-5`, `PLAN-2`).
 *
 * P14 · TASK-014 builds `can()` and will call `eligible()` as its third step.
 * P11 creates the registry now because the Date Mode hook has to have somewhere
 * to register, and because the alternative — `can()` importing `profile` and,
 * later, `business` — is the dependency direction CLAUDE.md forbids: a resolver
 * that imported every module contributing a mode would import half the
 * application.
 *
 * **Registration is a call, not a decorator scan.** A contributing module calls
 * `register()` in its own `onModuleInit`, which means the wiring is visible in
 * that module rather than inferred from metadata, and a module that is not
 * loaded contributes nothing rather than failing to resolve.
 *
 * **It fails closed.** A hook that throws denies. This is the opposite of the
 * notification throttle and the same as `FlagsService`, for the reason stated
 * there: fail in the direction where a store outage does not become a product
 * outage *unless* the thing being protected is a capability that must not leak.
 * A `dating.*` or `event.create.date` capability leaking to an account that
 * never turned Date Mode on is exactly what `AUTH-5` exists to prevent, so an
 * unanswerable hook is a refusal — logged at `error`, so an operator sees it.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { FeatureKey } from '@jeiger/contracts';

import type {
  ModeEligibilityContext,
  ModeEligibilityDecision,
  ModeEligibilityHook,
} from './mode-eligibility.types.js';

const ELIGIBLE: ModeEligibilityDecision = Object.freeze({ eligible: true });

@Injectable()
export class ModeEligibilityRegistry {
  private readonly logger = new Logger(ModeEligibilityRegistry.name);

  /** Feature key → the hooks that claim it. Built once, at boot. */
  private readonly byFeature = new Map<FeatureKey, ModeEligibilityHook[]>();

  /**
   * Add a hook. Idempotent per mode: registering the same mode twice replaces
   * the first, so a module reloaded by a test does not accumulate hooks.
   */
  register(hook: ModeEligibilityHook): void {
    for (const key of hook.gates) {
      const existing = this.byFeature.get(key) ?? [];
      this.byFeature.set(key, [...existing.filter((it) => it.mode !== hook.mode), hook]);
    }
    this.logger.log(
      `registered the "${hook.mode}" mode hook for ${hook.gates.length} feature key(s)`,
    );
  }

  /** Which modes gate a key. Exposed so an admin console can explain a denial. */
  modesGating(featureKey: FeatureKey): readonly string[] {
    return (this.byFeature.get(featureKey) ?? []).map((hook) => hook.mode);
  }

  /**
   * Is this caller in the right mode for this capability?
   *
   * True when no hook claims the key — most capabilities are governed by a plan
   * alone, and requiring every key to be claimed would mean fifty entries whose
   * only job is to say "yes".
   */
  async eligible(
    featureKey: FeatureKey,
    context: ModeEligibilityContext,
  ): Promise<ModeEligibilityDecision> {
    const hooks = this.byFeature.get(featureKey);
    if (hooks === undefined || hooks.length === 0) return ELIGIBLE;

    // Sequential on purpose: the first refusal is the answer, so `Promise.all`
    // would pay for every hook on a request the first one already denied.
    for (const hook of hooks) {
      let allowed: boolean;
      try {
        // oxlint-disable-next-line no-await-in-loop
        allowed = await hook.eligible(featureKey, context);
      } catch (error) {
        this.logger.error(
          `the "${hook.mode}" mode hook could not answer for ${featureKey}, so the capability ` +
            'is denied: ' +
            (error instanceof Error ? error.message : 'unknown error'),
        );
        allowed = false;
      }
      // AND across hooks: the first refusal is the answer, and naming it is
      // what lets `can()` say which mode has to be turned on.
      if (!allowed) return { eligible: false, mode: hook.mode };
    }

    return ELIGIBLE;
  }
}
