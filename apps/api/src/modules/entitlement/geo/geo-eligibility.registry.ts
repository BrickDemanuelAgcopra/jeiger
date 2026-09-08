/**
 * The `geo` step of the PDD §6 pipeline, as a registry (`AUTH-7`, `GEO-1`).
 *
 * P14 · TASK-014 builds `can()` and will call `eligible()` as its second step.
 * P13 creates the registry now because `AUTH-7`'s country and age rules need
 * somewhere to register, and because the alternative — `can()` importing
 * `config` and, from P15, `geo` — is the dependency direction CLAUDE.md forbids.
 *
 * The design mirrors `ModeEligibilityRegistry` deliberately, down to the
 * failure posture, so that reading one explains the other. The one difference is
 * that a hook may claim *every* key rather than a listed set: a rules engine
 * whose rows name their own capabilities cannot enumerate them at boot, and
 * making it try would mean a rule written at noon did not take effect until the
 * next deploy.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { FeatureKey } from '@jeiger/contracts';

import type {
  GeoEligibilityContext,
  GeoEligibilityDecision,
  GeoEligibilityHook,
} from './geo-eligibility.types.js';

const ELIGIBLE: GeoEligibilityDecision = Object.freeze({ eligible: true });

@Injectable()
export class GeoEligibilityRegistry {
  private readonly logger = new Logger(GeoEligibilityRegistry.name);

  /** Keyed by hook name, so a module re-registering replaces rather than doubles. */
  private readonly hooks = new Map<string, GeoEligibilityHook>();

  register(hook: GeoEligibilityHook): void {
    this.hooks.set(hook.name, hook);
    this.logger.log(
      hook.gates === undefined
        ? `registered the "${hook.name}" geo hook for every feature key`
        : `registered the "${hook.name}" geo hook for ${hook.gates.length} feature key(s)`,
    );
  }

  /** Which contributors have an opinion on a key. Exposed so a console can explain a denial. */
  hooksGating(featureKey: FeatureKey): readonly string[] {
    return [...this.hooks.values()]
      .filter((hook) => hook.gates === undefined || hook.gates.includes(featureKey))
      .map((hook) => hook.name);
  }

  /**
   * Is this capability available to this caller, here?
   *
   * True when no hook claims the key — which is the answer for most of the
   * catalogue, because most capabilities are available everywhere and gated by
   * a plan instead.
   */
  async eligible(
    featureKey: FeatureKey,
    context: GeoEligibilityContext,
  ): Promise<GeoEligibilityDecision> {
    const claiming = [...this.hooks.values()].filter(
      (hook) => hook.gates === undefined || hook.gates.includes(featureKey),
    );
    if (claiming.length === 0) return ELIGIBLE;

    // Sequential on purpose: the first refusal is the answer, so `Promise.all`
    // would pay for every hook on a request the first one already denied.
    for (const hook of claiming) {
      let allowed: boolean;
      try {
        // oxlint-disable-next-line no-await-in-loop
        allowed = await hook.eligible(featureKey, context);
      } catch (error) {
        this.logger.error(
          `the "${hook.name}" geo hook could not answer for ${featureKey}, so the capability is ` +
            'denied: ' +
            (error instanceof Error ? error.message : 'unknown error'),
        );
        allowed = false;
      }
      if (!allowed) return { eligible: false, hook: hook.name };
    }

    return ELIGIBLE;
  }
}
