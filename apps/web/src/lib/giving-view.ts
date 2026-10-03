/**
 * Membership dues and fundraising — the pure half, importable from a Client
 * Component (`RSVP-5`; TASK-103c; feature map §14 rows 6 and 7).
 *
 * Which control a member or a donor is offered is `memberDuesActions` and
 * `fundraisingDonorActions` in `@jeiger/contracts`, the decision the phone
 * draws from too. What is here is only what is this app's own: where a screen
 * lives, and which refusals it has a sentence for.
 */

import {
  DUES_ERROR_CODES,
  FUNDRAISING_ERROR_CODES,
  type DuesPaymentResult,
} from '@jeiger/contracts';

/* ------------------------------------------------------------------ routes */

/** _My dues_: every group the account pays dues to. */
export const MY_DUES_PATH = '/dues';

/** _My donations_: everything the account has given. */
export const MY_DONATIONS_PATH = '/donations';

/** Donate — the card step, which the phone also opens in the browser (q656). */
export const donateHref = (eventId: string): `/events/${string}/donate` =>
  `/events/${encodeURIComponent(eventId)}/donate`;

/** A donation that names the donor's own open pledge (q1037). */
export const keepPledgeHref = (eventId: string): `/events/${string}/donate?pledge=1` =>
  `/events/${encodeURIComponent(eventId)}/donate?pledge=1`;

/**
 * Where a donor lands once Stripe has taken the payment: the event page, whose
 * read **settles** the donor's own open payments on the way (ADR-151), so the
 * gift is counted by the time it renders. The flag carries no id — a page
 * whose content came from the address bar would say whatever somebody typed
 * there (the P53 rule).
 */
export const donatedHref = (eventId: string): `/events/${string}?donated=1` =>
  `/events/${encodeURIComponent(eventId)}?donated=1`;

/** The group page, where the dues panel lives and where a dues notice links (`DUES_DEEP_LINK_TEMPLATE`). */
export const groupHref = (slug: string): `/groups/${string}` =>
  `/groups/${encodeURIComponent(slug)}`;

/* --------------------------------------------------------------- refusals */

/**
 * The refusals worded here, by code. The ticket codes dues and fundraising
 * share (`payments_unavailable`, `payouts_unavailable`, `currency_mismatch`,
 * `price_out_of_range`) are worded too, because each says something a member
 * can act on. Anything else keeps the API's own sentence (`refusal-copy.ts`).
 */
const SHARED_MONEY_REFUSALS = [
  'payments_unavailable',
  'payouts_unavailable',
  'currency_mismatch',
  'price_out_of_range',
  // A 5xx arrives with no message and no reason — the API's exception filter
  // strips both (PRD §12 q680) — so the actions word it by status instead.
  'unavailable',
  'server_error',
] as const;

export const DUES_REFUSALS: readonly string[] = [...DUES_ERROR_CODES, ...SHARED_MONEY_REFUSALS];

export const FUNDRAISING_REFUSALS: readonly string[] = [
  ...FUNDRAISING_ERROR_CODES,
  ...SHARED_MONEY_REFUSALS,
];

/* ------------------------------------------------------------- outcomes */

/** Which dues press a form makes: joining (or resuming), or paying an owed period. */
export type DuesPayKind = 'join' | 'pay';

/**
 * The sentence for a dues press that ended on the API's answer, as a
 * `giving.dues` key — by the status the dues landed in, because the API answers
 * a client secret on every on-session charge and the secret alone says nothing.
 */
export function duesDoneKey(
  kind: DuesPayKind,
  wasResume: boolean,
  result: DuesPaymentResult,
): 'done.resumed' | 'done.trial' | 'done.pending' | 'done.paid' | 'done.joined' {
  if (wasResume) return 'done.resumed';
  switch (result.dues.status) {
    case 'trialing':
      return 'done.trial';
    case 'active':
      return kind === 'pay' ? 'done.paid' : 'done.joined';
    default:
      return 'done.pending';
  }
}
