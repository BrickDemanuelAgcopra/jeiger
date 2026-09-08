/**
 * Per-category eligibility as a `can()` hook — PDD §6 step 3 (`TAX-4`).
 *
 * PDD §6 writes the step's two examples in one comment: *"Date Mode on?
 * category venue-capable?"*. P11 contributed the first; this is the second, and
 * it is the reason `ModeEligibilityRegistry` is a registry rather than a
 * service — the two questions belong to two modules.
 *
 * **It claims the five keys `TAX-4` names and no more.** Unlike
 * `GeoFeatureRuleHook`, which claims everything because a market restriction
 * can be written against any capability at noon, a *category* has an opinion
 * about exactly one thing: what kind of business this is. `CATEGORY_ELIGIBILITY_KEYS`
 * is what the input schema accepts, so a rule can never name a key this hook
 * does not claim — and a narrow `gates` list means every other capability
 * short-circuits in the registry without a call.
 *
 * **A throw is a denial**, by the registry's rule, and the service throws
 * rather than answering eligible when it cannot read the table.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { CATEGORY_ELIGIBILITY_KEYS, type FeatureKey, type UserMode } from '@jeiger/contracts';

import { ModeEligibilityRegistry } from '../../entitlement/mode/mode-eligibility.registry.js';
import type {
  ModeEligibilityContext,
  ModeEligibilityHook,
} from '../../entitlement/mode/mode-eligibility.types.js';
import { CategoryEligibilityService } from './category-eligibility.service.js';

@Injectable()
export class CategoryEligibilityHook implements ModeEligibilityHook, OnModuleInit {
  readonly mode: UserMode = 'category';
  readonly gates: readonly FeatureKey[] = CATEGORY_ELIGIBILITY_KEYS;

  constructor(
    private readonly registry: ModeEligibilityRegistry,
    private readonly rules: CategoryEligibilityService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  /**
   * `context.categoryIds` is what the *server* established about the subject of
   * the request — the categories of the business being edited, not a list the
   * caller sent. See `EntitlementRequest` for where it comes from and why.
   *
   * Absent is not the same as empty in principle, but it is here: both mean
   * "this request has no category", and `evaluateCategoryEligibility` refuses
   * an empty path whenever the key has any rule at all.
   */
  async eligible(featureKey: FeatureKey, context: ModeEligibilityContext): Promise<boolean> {
    const decision = await this.rules.decide(featureKey, context.categoryIds ?? []);
    return decision.eligible;
  }
}
