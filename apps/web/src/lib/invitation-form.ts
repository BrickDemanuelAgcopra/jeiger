/**
 * The invitation form and the organizer response console, as pure functions
 * (P53 · `CS-4`, `CS-5`, `CS-6`; PDD §8.2, §8.4).
 *
 * ## The rules moved to `@jeiger/contracts` in P56; the routes stayed here
 *
 * `apps/mobile`'s invitation screens answer the same three questions this
 * module answers — what a submitted counter-proposal means, where the API's
 * structured refusal belongs, and how much of the window is left — and a second
 * reader of a counter-proposal is a second set of rules about what an empty
 * field means. `invitation-form.ts` in the contracts package now holds them, and
 * this module re-exports it, so the pages, the Server Actions and
 * `test/unit/invitation-form.test.ts` are unchanged.
 *
 * What is still web's own is below: the four typed route helpers.
 */

import type { EventState, InvitationAction } from '@jeiger/contracts';

export {
  canResend,
  counterFieldErrors,
  counterTakesPct,
  isEventState,
  isInvitationAction,
  readInvitationAnswer,
  timeLeft,
  timeLeftUnit,
  type ReadAnswer,
  type SubmittedAnswer,
  type TimeLeft,
} from '@jeiger/contracts';

/* ------------------------------------------------------------------- paths */

/** The public link's page — `/i/:eventId`. The token is never part of a path this app builds. */
export const invitationLinkHref = (eventId: string): `/i/${string}` =>
  `/i/${encodeURIComponent(eventId)}`;

/** Where a link answer lands: nothing but the answer and the event's state. */
export function answeredHref(
  eventId: string,
  answer: InvitationAction,
  state: EventState,
): `/i/${string}` {
  const params = new URLSearchParams({ answer, state });
  return `/i/${encodeURIComponent(eventId)}/answered?${params.toString()}`;
}

/** The same form in-app — `/events/:eventId/invitation`. */
export const myInvitationHref = (eventId: string): `/events/${string}` =>
  `/events/${encodeURIComponent(eventId)}/invitation`;

/** The organizer response console — `/events/:eventId/responses`. */
export const responsesHref = (eventId: string): `/events/${string}` =>
  `/events/${encodeURIComponent(eventId)}/responses`;
