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
 * left here is this app's own: a path, and the list of refusal codes it has
 * worded.
 */

import { ORGANIZER_BOOST_REFUSALS } from '@jeiger/contracts';

/** The organizer's Boost screen for one event. */
export function boostHref(eventId: string): `/events/${string}/boost` {
  return `/events/${encodeURIComponent(eventId)}/boost`;
}

/**
 * Refusals this app deliberately does **not** word, so the API's own sentence
 * is shown instead.
 *
 * `too_many_boosts` carries the number — "You can have 3 boosts running or
 * waiting at once" — and that number is `ads.organizer_boosts_max`, a config
 * row resolved for the buyer's region which nothing in this app can read. A
 * sentence written here could only say "too many", which is the same refusal
 * with the useful part removed.
 *
 * `not_payable` and `unconfigured` are the payment half, and they are unworded
 * for a different reason: **they never reach a client at all**. Both are raised
 * as a 503, and `AllExceptionsFilter` strips a 5xx of its message and its
 * `details` on purpose — "the specifics of a fault of ours are
 * reconnaissance". So a deployment with no Stripe key answers the organizer
 * `{"code":"service_unavailable","message":"An unexpected error occurred."}`
 * while the log says "This deployment cannot take payments yet." Found by
 * buying a boost against a live `api-core`; raised as PRD §12 q680, because
 * whether a module's deliberate 503 should keep its reason is an API-wide
 * decision and not a surface's to make.
 *
 * What the surface can do is word the **status**, which is why
 * `service_unavailable` is in the list below: "nothing was charged, try again"
 * is true of every 503 on this path and is a great deal better than "an
 * unexpected error occurred" for somebody who has just pressed Pay.
 */
const UNWORDED: ReadonlySet<string> = new Set(['too_many_boosts', 'not_payable', 'unconfigured']);

/**
 * The refusals this app has a sentence for.
 *
 * The ads module's own codes, plus `can()`'s steps — the purchase asks the
 * `event_boost` flag in the service and the pipeline can still refuse on top
 * of it. Anything outside the list keeps the API's own message, which is the
 * `isKnownRefusal` contract: a wording invented for a code this app does not
 * recognise would be a guess about what went wrong.
 */
export const BOOST_REFUSALS: readonly string[] = [
  ...ORGANIZER_BOOST_REFUSALS.filter((code) => !UNWORDED.has(code)),
  'flag',
  'geo',
  'mode',
  'plan',
  'role',
  'quota',
  // The envelope code of a 503, which is all a 5xx ever carries (see above).
  'service_unavailable',
];
