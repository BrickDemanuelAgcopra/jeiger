/**
 * Who is asking, for `PROF-6` (P87d).
 *
 * The `DatingActor` shape rather than this module's own `ProfileActor`, which
 * carries only an account and a country. A flag whose targeting names an
 * audience or a city must be asked with the audience and the city the request
 * carried, or "a dimension the context cannot answer does not match" turns a
 * perfectly ordinary rollout rule into a capability nobody has and nothing
 * explains (ADR-015).
 */

import type { ConfigContext, FlagContext } from '@jeiger/contracts';

import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';

export interface RecommendationActor {
  readonly userId: string;
  readonly entitlement: EntitlementContext;
}

/**
 * The config context a request resolves rules at.
 *
 * `profile.recommendation_rules` is `global`, so this resolves nothing today —
 * it is here so that narrowing the key to `region` later is a catalogue edit
 * rather than a hunt through call sites.
 */
export function recommendationConfigContextOf(actor: RecommendationActor): ConfigContext {
  const region = actor.entitlement.country;
  return region === undefined ? {} : { region };
}

export function recommendationFlagContextOf(actor: RecommendationActor): FlagContext {
  const { audience, country, city } = actor.entitlement;
  return {
    userId: actor.userId,
    ...(audience === undefined ? {} : { userType: audience }),
    ...(country === undefined ? {} : { country }),
    ...(city === undefined ? {} : { city }),
  };
}
