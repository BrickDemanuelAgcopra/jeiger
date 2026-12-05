/**
 * The RSVP module's refusals, and the one place they become HTTP.
 *
 * - **404** `not_found` — including an event the caller may not see, or may not
 *   manage, which must not be distinguishable from one that does not exist.
 * - **400** `invalid`, `too_many_guests`, `answer_required` — the body, against
 *   the event's settings and the `rsvp.*` rules.
 * - **403** `capability` — the PDD §6 pipeline refused (`registration.forms`,
 *   or a capacity above the plan's `attendees.max`), in `RequiresGuard`'s shape.
 * - **409** everything a retry of the same body cannot fix: RSVPs not open, not
 *   yet open, closed, a kind that takes none, full, capacity below the
 *   headcount, a status move nobody may make — and P86a's queue and check-in
 *   refusals, for the same reason: a waitlist that is switched off, an event
 *   that is not full yet, a queue that is, an offer that has lapsed and a
 *   scanner outside its window are all states, not malformed requests — and
 *   P86b's ticketing refusals, which are the same: a tier that is not selling,
 *   one that has sold out, a code that has expired, an order already settled.
 * - **503** `payments_unavailable` — Stripe is not configured here. The status
 *   every other charging route on the platform answers, because a retry of the
 *   same body works once somebody deploys a key.
 *
 * **The switch is exhaustive over one union** (`RSVP_ERROR_CODES`, which is the
 * three modules' codes joined). A new code that nobody gave a status to fails
 * the typecheck here rather than falling out of the bottom as an unhandled
 * throw.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { RsvpErrorCode } from '@jeiger/contracts';

export class RsvpRejectedError extends Error {
  constructor(
    readonly reason: RsvpErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'RsvpRejectedError';
  }
}

export const rsvpNotFound = (): RsvpRejectedError =>
  new RsvpRejectedError('not_found', 'No such event.');

/** Run a service call and turn its refusal into the right status. */
export async function translateRsvpError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof RsvpRejectedError)) throw error;
    const body = { message: error.message, reason: error.reason, ...error.details };
    switch (error.reason) {
      case 'not_found': {
        throw new NotFoundException(error.message);
      }
      case 'invalid':
      case 'too_many_guests':
      case 'answer_required': {
        throw new BadRequestException(body);
      }
      case 'capability': {
        throw new ForbiddenException({ message: error.message, ...error.details });
      }
      // P100d: an editor or host the export policy does not name. Their role is
      // no secret to them, so a 403 rather than a 404.
      case 'export_not_permitted': {
        throw new ForbiddenException(body);
      }
      case 'rsvp_not_open':
      case 'rsvp_not_yet_open':
      case 'rsvp_closed':
      case 'event_not_rsvpable':
      case 'capacity_reached':
      case 'capacity_below_headcount':
      case 'illegal_transition':
      // P86a · `RSVP-2`.
      case 'waitlist_unavailable':
      case 'waitlist_closed':
      case 'waitlist_not_full':
      case 'waitlist_full':
      case 'waitlist_already_joined':
      case 'waitlist_already_rsvped':
      case 'waitlist_offer_expired':
      case 'waitlist_no_offer':
      // P86a · `RSVP-3`.
      case 'checkin_unavailable':
      case 'checkin_not_open':
      case 'checkin_closed':
      case 'checkin_unknown_token':
      case 'checkin_not_attending':
      // P86b · `RSVP-4`. Every one of these is a state rather than a malformed
      // request: a tier that is not selling, one that has sold out, a code that
      // has expired, an order that has already settled.
      case 'ticketing_unavailable':
      case 'event_not_paid':
      case 'tier_not_on_sale':
      case 'tier_sold_out':
      case 'tier_has_sales':
      case 'too_many_tiers':
      case 'too_many_promo_codes':
      case 'promo_rejected':
      case 'promo_code_taken':
      case 'order_not_open':
      case 'order_not_refundable':
      case 'payouts_unavailable':
      // P103a · `RSVP-5`. The same reading: dues switched off, somebody who is
      // not a member, already paying, no card on file, nothing owed, a payment
      // still in flight, a charge already paid out — all states.
      case 'dues_unavailable':
      case 'dues_not_member':
      case 'dues_already_subscribed':
      case 'dues_no_saved_method':
      case 'dues_not_subscribed':
      case 'dues_nothing_owed':
      case 'dues_payment_in_flight':
      case 'dues_charge_not_refundable':
      // P103b · `RSVP-5`. States again: fundraising off, a campaign that has
      // closed, a currency already given in, a pledge already open, a gift
      // already paid out.
      case 'fundraising_unavailable':
      case 'fundraising_not_fundraising_event':
      case 'fundraising_campaign_closed':
      case 'fundraising_currency_locked':
      case 'fundraising_pledge_exists':
      case 'fundraising_donation_not_refundable':
      // TASK-258c: a paid Meetup's Going is a ticket; buy one instead.
      case 'ticket_required':
      // TASK-264: the hosts approve guests first; ask, then buy once approved.
      case 'approval_required': {
        throw new ConflictException(body);
      }
      // A tier or an order the caller named that is not there — including one
      // on an event they may not manage, which must not be distinguishable.
      case 'tier_not_found':
      case 'order_not_found':
      // P103a: a group with no dues plan, or a charge on a group the caller
      // does not run, which must not be distinguishable from one not there.
      case 'dues_plan_not_found':
      case 'dues_charge_not_found':
      // P103b: no campaign, or a donation or pledge on an event the caller does
      // not run — indistinguishable from one that is not there.
      case 'fundraising_campaign_not_found':
      case 'fundraising_donation_not_found':
      case 'fundraising_pledge_not_found': {
        throw new NotFoundException(error.message);
      }
      // The body, against the event's rules.
      case 'quantity_too_large':
      case 'price_out_of_range':
      case 'currency_mismatch':
      // P103a: a plan against `dues.intervals` and `dues.trial_max_days`.
      case 'dues_interval_not_allowed':
      case 'dues_trial_too_long':
      // P103b: a deadline in the past or beyond `fundraising.max_duration_days`.
      case 'fundraising_deadline_invalid': {
        throw new BadRequestException(body);
      }
      /*
       * 503. Stripe is not configured in this environment, which is the state
       * `StripeNotConfiguredError` already answers 503 for everywhere else in
       * the platform — a retry of the same body will work once somebody
       * deploys a key, so it is neither a 400 nor a 409.
       */
      case 'payments_unavailable': {
        throw new ServiceUnavailableException(body);
      }
      // TASK-174: the host's daily invitation ceiling; `retryAfterSeconds` says when.
      case 'throttled': {
        throw new HttpException(body, HttpStatus.TOO_MANY_REQUESTS);
      }
    }
  }
}
