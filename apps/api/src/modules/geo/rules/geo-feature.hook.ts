/**
 * Regional availability as a `can()` hook — PDD §6 step 2 (`GEO-1`).
 *
 * Registering is this class's whole job, and it is a file of its own so that
 * *what the geo module claims* is reviewable on its own — the shape
 * `EligibilityHook` (P13) established.
 *
 * **It claims every feature key**, for the same reason the eligibility engine
 * does: the list of gated capabilities is `geo_feature_rules.feature_key`, rows
 * an administrator writes at noon, which have to take effect at noon.
 * Enumerating them at boot would mean a market restriction did not apply until
 * the next deploy.
 *
 * The cost of claiming everything is one cached lookup per gated action even
 * when the table is empty — one Redis `GET`, after which `decide()` returns
 * immediately because no rule names the key. It does not touch `locations`
 * unless a rule actually exists.
 *
 * **Two hooks now answer step 2** — this one and `eligibility_rules` — and the
 * registry ANDs them, so either can refuse. That is the right composition:
 * `AUTH-7`'s rules are about *people* (a country's law, an age), and these are
 * about *places* (where the product has launched), and a platform needs both to
 * be able to say no.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { FeatureKey } from '@jeiger/contracts';

import { GeoEligibilityRegistry } from '../../entitlement/geo/geo-eligibility.registry.js';
import type {
  GeoEligibilityContext,
  GeoEligibilityHook,
} from '../../entitlement/geo/geo-eligibility.types.js';
import { GeoFeatureRuleService } from './geo-feature-rule.service.js';

@Injectable()
export class GeoFeatureRuleHook implements GeoEligibilityHook, OnModuleInit {
  readonly name = 'geo_feature_rules';

  constructor(
    private readonly registry: GeoEligibilityRegistry,
    private readonly rules: GeoFeatureRuleService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  /**
   * A throw here is a denial, by the registry's rule — and the service throws
   * rather than answering available when it cannot read the table, so an outage
   * cannot serve a capability in a market it is switched off in.
   */
  async eligible(featureKey: FeatureKey, context: GeoEligibilityContext): Promise<boolean> {
    const decision = await this.rules.decide(featureKey, {
      country: context.country,
      city: context.city,
    });
    return decision.allowed;
  }
}
