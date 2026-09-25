/**
 * What the Boost screen knows without asking anybody (`EVT-10`; P87e).
 *
 * `lib/` rather than `lib/server/`: the panel is a Client Component, and
 * `server-boundary.test.ts` fails a client file that can reach a `server-only`
 * module transitively.
 *
 * Everything that is a **rule** — which boosts belong to this event, which
 * statuses the cap counts, where Cancel is offered, which refusals have a
 * sentence — lives in `@jeiger/contracts`, because `apps/mobile` applies the
 * same rules and a second copy could decide differently (the P56 bar). What is
 * left here is this app's own: a path. The refusal list moved there too at
 * P87f, when the phone became the second surface that draws it.
 */

import { BOOST_SURFACE_REFUSALS } from '@jeiger/contracts';

/** The organizer's Boost screen for one event. */
export function boostHref(eventId: string): `/events/${string}/boost` {
  return `/events/${encodeURIComponent(eventId)}/boost`;
}

/**
 * The refusals this app has a sentence for.
 *
 * The list itself is `@jeiger/contracts`' (P87f moved it there, with the long
 * reasoning about which three codes are deliberately left to the API's own
 * wording): `apps/mobile` draws the same screen, and two copies of "which
 * codes do we word" could word a code the other one does not know it has.
 * Anything outside the list keeps the API's own message, which is the
 * `isKnownRefusal` contract.
 */
export const BOOST_REFUSALS: readonly string[] = BOOST_SURFACE_REFUSALS;
