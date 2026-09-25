/**
 * What the phone's Boost screen knows without asking anybody (`EVT-10`; P87f,
 * beside `apps/web`'s `lib/boost-view.ts`).
 *
 * Every **rule** — which boosts belong to this event, which statuses the cap
 * counts, where Cancel is offered, which codes a Boost surface can see — is in
 * `@jeiger/contracts`, because the web applies the same ones and a second copy
 * could decide differently (the P56 bar). What is left here is this app's own:
 * one sentence, for the one refusal that arrives with no sentence of its own.
 */

import {
  AD_CAMPAIGN_STATUSES,
  BOOST_SURFACE_REFUSALS,
  type AdCampaignStatus,
} from '@jeiger/contracts';

/**
 * What each status means to the person who bought the boost.
 *
 * Copy rather than a rule, so it is this app's — but it is written as a total
 * record over `AD_CAMPAIGN_STATUSES` and swept by the unit test, so a status
 * somebody adds later cannot reach a buyer's screen as a raw key. `draft` is
 * here for completeness; a promotion is never in it.
 */
export const BOOST_STATUS_LABELS: Readonly<Record<AdCampaignStatus, string>> = Object.freeze({
  draft: 'Not started',
  awaiting_payment: 'Waiting for payment',
  in_review: 'Being checked',
  rejected: 'Not approved',
  active: 'Running',
  paused: 'Paused',
  suspended: 'Stopped by JEIGER',
  completed: 'Finished',
  cancelled: 'Cancelled',
});

/** Every status is labelled — the list the sweep reads. */
export const BOOST_STATUSES: readonly AdCampaignStatus[] = AD_CAMPAIGN_STATUSES;

/**
 * What to show a person whose boost was refused.
 *
 * Everything keeps the API's own sentence — including `too_many_boosts`, which
 * carries the number (`ads.organizer_boosts_max`, a region-scoped config row
 * no client can read) that a wording here would have to throw away.
 *
 * The exception is a **5xx**. `AllExceptionsFilter` strips a 5xx of its message
 * and its `details` on purpose, so a deployment that cannot take payments
 * answers "An unexpected error occurred." to somebody who has just tried to buy
 * something (PRD §12 q680). What a surface can honestly say is what is true of
 * every 503 on this path: nothing was charged. The web's panel says the same
 * thing in its own words for the same reason; this is not a second rule, it is
 * the second place the one rule is applied.
 */
export function boostRefusalSentence(code: string, apiMessage: string): string {
  if (code === 'service_unavailable' || code === 'network') {
    return 'Boosting is not available right now — nothing was charged. Try again in a moment.';
  }
  return apiMessage.trim().length > 0 ? apiMessage : 'That could not be done.';
}

/**
 * The closed set of codes this screen can be shown, swept by its unit test to
 * prove each one produces a sentence somebody could act on.
 */
export const BOOST_CODES: readonly string[] = BOOST_SURFACE_REFUSALS;
