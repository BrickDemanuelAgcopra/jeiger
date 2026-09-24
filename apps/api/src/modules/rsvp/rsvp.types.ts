/**
 * What every RSVP service is told about who is asking.
 *
 * `entitlement` is built from the request by `buildEntitlementContext` — the
 * pipeline's input comes from the server, never the body — and its `country`
 * is also the region the `rsvp.*` config rules are resolved at.
 */

import { eventMoneyPagePath, type ConfigContext, type FlagContext } from '@jeiger/contracts';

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

/**
 * `/events/:id/money` — the organizer Money page P77b built and P86b's ticket
 * figures join. A path a seeded template links to is a contract between the
 * copy and a surface that never imports it (PRD §12 q541), so it is written
 * once rather than typed into a notification's variables — and since P86c it
 * is written once in `@jeiger/contracts`, where the surface that serves it can
 * read the same spelling.
 */
export const eventMoneyPath = eventMoneyPagePath;
