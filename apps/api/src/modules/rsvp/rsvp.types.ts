/**
 * What every RSVP service is told about who is asking.
 *
 * `entitlement` is built from the request by `buildEntitlementContext` — the
 * pipeline's input comes from the server, never the body — and its `country`
 * is also the region the `rsvp.*` config rules are resolved at.
 */

import type { ConfigContext, FlagContext } from '@jeiger/contracts';

import type { EntitlementContext } from '../entitlement/can/entitlement-context.js';

export interface RsvpActor {
  readonly userId: string;
  readonly entitlement: EntitlementContext;
  /**
   * What step 1 is told (P86a). `event_waitlist` and `qr_checkin` gate no
   * feature key, so the `@Requires` guard never asks them and the services do —
   * which means they need the request's own flag dimensions (P82b).
   */
  readonly flags: FlagContext;
}

export function configContextOf(actor: RsvpActor | undefined): ConfigContext {
  const region = actor?.entitlement.country;
  return region === undefined ? {} : { region };
}

/** `/events/:id`, the path every event notification links to (`EventService`'s shape). */
export function eventPath(eventId: string): string {
  return `/events/${eventId}`;
}
