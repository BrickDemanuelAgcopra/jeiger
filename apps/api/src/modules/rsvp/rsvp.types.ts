/**
 * What every RSVP service is told about who is asking.
 *
 * `entitlement` is built from the request by `buildEntitlementContext` — the
 * pipeline's input comes from the server, never the body — and its `country`
 * is also the region the `rsvp.*` config rules are resolved at.
 */

import type { ConfigContext } from '@jeiger/contracts';

import type { EntitlementContext } from '../entitlement/can/entitlement-context.js';

export interface RsvpActor {
  readonly userId: string;
  readonly entitlement: EntitlementContext;
}

export function configContextOf(actor: RsvpActor | undefined): ConfigContext {
  const region = actor?.entitlement.country;
  return region === undefined ? {} : { region };
}

/** `/events/:id`, the path every event notification links to (`EventService`'s shape). */
export function eventPath(eventId: string): string {
  return `/events/${eventId}`;
}
