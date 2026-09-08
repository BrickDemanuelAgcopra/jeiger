/**
 * The eligibility rules engine as a `can()` hook — PDD §6 step 2 (`AUTH-7`).
 *
 * Registering is this class's whole job. It owns no data — the answer comes
 * from `EligibilityService` — and it is a separate file so that *what the rules
 * engine claims* is reviewable on its own.
 *
 * **It claims every feature key**, which is unusual and is the right shape
 * here. Every other hook in the codebase lists what it gates at boot, because
 * the list is a product decision written in code. This one's list is
 * `eligibility_rules.feature_keys` — rows an administrator writes at noon,
 * which have to take effect at noon. Enumerating them at boot would mean a
 * jurisdictional restriction did not apply until the next deploy, and there is
 * no version of that which is acceptable.
 *
 * The cost is one cached lookup per gated action even when the table is empty.
 * `EligibilityService.activeRules()` answers that from one Redis `GET`, and
 * `evaluateEligibility` returns eligible immediately when nothing matches.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { FeatureKey } from '@jeiger/contracts';

import { GeoEligibilityRegistry } from '../../entitlement/geo/geo-eligibility.registry.js';
import type {
  GeoEligibilityContext,
  GeoEligibilityHook,
} from '../../entitlement/geo/geo-eligibility.types.js';
import { EligibilityService } from './eligibility.service.js';

@Injectable()
export class EligibilityHook implements GeoEligibilityHook, OnModuleInit {
  readonly name = 'eligibility_rules';

  constructor(
    private readonly registry: GeoEligibilityRegistry,
    private readonly eligibility: EligibilityService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  /**
   * A throw here is a denial, by the registry's rule — and that is the posture
   * these rows need. The service throws rather than returning eligible when it
   * cannot read the table, so an outage cannot serve a capability a regulator
   * says must not be reachable.
   */
  async eligible(featureKey: FeatureKey, context: GeoEligibilityContext): Promise<boolean> {
    const decision = await this.eligibility.decide(featureKey, {
      country: context.country,
      ageYears: context.ageYears,
    });
    return decision.eligible;
  }
}
