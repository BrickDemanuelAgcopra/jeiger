/**
 * Who is asking. The `RsvpActor` shape: the account and the entitlement
 * context the request carried, so every `can()` this module asks is asked as
 * the request was made — country from the edge, audience from the principal.
 */

import type { ConfigContext, FlagContext } from '@jeiger/contracts';

import type { EntitlementContext } from '../entitlement/can/entitlement-context.js';

export interface DatingActor {
  readonly userId: string;
  readonly entitlement: EntitlementContext;
}

/** The config context a request resolves region-scoped rules at. */
export function configContextOf(actor: DatingActor): ConfigContext {
  const region = actor.entitlement.country;
  return region === undefined ? {} : { region };
}

/**
 * The flag context a request resolves a dating surface flag at (P68:
 * `liked_you`, `discover`) — the same server-side facts `buildFlagContext`
 * reads, taken from the entitlement context the actor already carries.
 */
/**
 * Where the request is, for `DATING_PROFILES.viewerFactsOf` (P75): the edge's
 * country and city, so a region's mandatory verification applies to the deck
 * and a like the way the mode hook applies it to every feature key.
 */
export function placeOf(actor: DatingActor): { country?: string; city?: string } {
  const { country, city } = actor.entitlement;
  return {
    ...(country === undefined ? {} : { country }),
    ...(city === undefined ? {} : { city }),
  };
}

export function flagContextOf(actor: DatingActor): FlagContext {
  const { audience, country, city } = actor.entitlement;
  return {
    userId: actor.userId,
    ...(audience === undefined ? {} : { userType: audience }),
    ...(country === undefined ? {} : { country }),
    ...(city === undefined ? {} : { city }),
  };
}
