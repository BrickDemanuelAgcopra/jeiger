/**
 * Who is asking. The `RsvpActor` shape: the account and the entitlement
 * context the request carried, so every `can()` this module asks is asked as
 * the request was made — country from the edge, audience from the principal.
 */

import type { ConfigContext } from '@jeiger/contracts';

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
