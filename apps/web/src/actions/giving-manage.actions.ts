'use server';

/**
 * Running a fundraising campaign — the organizer's half of feature map §14
 * row 6 and the donations half of §28 row 4's Money page (TASK-103d;
 * `RSVP-5`; ADR-151).
 *
 * | Action | API route | Gate on the API |
 * |---|---|---|
 * | `saveCampaign` | `PUT /events/:id/fundraising/manage/campaign` | `@Requires('event.create.fundraising')`; editors; audited |
 * | `closeCampaign` | `POST …/fundraising/manage/campaign/close` | none — editors; audited |
 * | `refundDonation` | `POST …/fundraising/manage/donations/:donationId/refund` | none — editors; audited |
 * | `startMyPayouts` | `POST /me/payouts/onboarding` | your own account |
 *
 * Closing and refunding carry no capability on purpose: switching
 * fundraising off stops new money and never strands money already given
 * (the P85d rule, ADR-151 §2). The API decides who is an editor; this file
 * checks CSRF, same origin and a session, and sends.
 *
 * ## The deadline is the event's wall clock
 *
 * The form asks a date and a time **in the event's own zone** — what the
 * organizer means by "the campaign ends on Friday at six" — and the zone is
 * read back from the API's event view rather than believed from the form, so
 * a hand-edited field cannot move the instant.
 *
 * ## The goal is minor units in the campaign's currency
 *
 * Read with the same contracts parser a donor's gift is (`parseGiftAmount`),
 * in the currency's own decimals.
 *
 * ## A same-page write refreshes the page it was made on
 *
 * `revalidatePath` and `refresh()` together (P85e).
 */

import { refresh, revalidatePath } from 'next/cache';
import {
  DonationRefundInputSchema,
  eventMoneyPagePath,
  eventZone,
  FundraisingCampaignInputSchema,
  IdSchema,
  parseGiftAmount,
  zonedLocalToIso,
  type FundraisingCampaign,
} from '@jeiger/contracts';

import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';
import { eventHref } from '@/lib/event-form';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { eventView } from '@/lib/server/events';
import { accessToken } from '@/lib/server/session';

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  const token = await accessToken();
  if (token === undefined) return failure('Please sign in first.', { code: 'unauthenticated' });
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function idOf(form: FormData, name: string): string | null {
  const parsed = IdSchema.safeParse(field(form, name));
  return parsed.success ? parsed.data : null;
}

/** The module's reason whatever the status, except a 5xx — which arrives reasonless (q680). */
function refusalFrom(error: unknown, unavailable: string, fallback: string): ActionFailure {
  if (!(error instanceof ApiError)) return failure(fallback);
  if (error.status === 503) return failure(unavailable, { code: 'unavailable' });
  if (error.status >= 500) {
    return failure(
      'Something went wrong on our side. Refresh the page to see where things stand.',
      { code: 'server_error' },
    );
  }
  return failure(error.envelope.message || fallback, {
    fieldErrors: error.fieldErrors,
    code: error.denyReason ?? error.code,
  });
}

const managePath = (eventId: string): string =>
  `/events/${encodeURIComponent(eventId)}/fundraising/manage`;

function done(eventId: string): void {
  revalidatePath(eventMoneyPagePath(eventId));
  revalidatePath(eventHref(eventId));
  refresh();
}

/** Start the campaign, or change its goal, currency or deadline while it is open. */
export async function saveCampaign(
  _previous: ActionResult<FundraisingCampaign> | undefined,
  form: FormData,
): Promise<ActionResult<FundraisingCampaign>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });

  const currency = field(form, 'currency').toUpperCase();
  const goalMinor = parseGiftAmount(field(form, 'goal'), currency);
  if (goalMinor === null) {
    return failure('Enter the goal as a number, like 500 or 500.50.', {
      fieldErrors: [{ path: 'goalMinor', code: 'invalid', message: 'Enter a goal.' }],
    });
  }
  const event = await eventView(eventId);
  if (event === null) return failure('That event could not be found.', { code: 'not_found' });
  const deadline = zonedLocalToIso(
    { date: field(form, 'deadlineDate'), time: field(form, 'deadlineTime') || '23:59' },
    eventZone(event.timezone),
  );
  if (deadline === undefined) {
    return failure('Choose the day the campaign ends.', {
      fieldErrors: [{ path: 'deadline', code: 'invalid', message: 'Choose a date.' }],
    });
  }
  const parsed = FundraisingCampaignInputSchema.safeParse({ goalMinor, currency, deadline });
  if (!parsed.success) return fromZod(parsed.error, 'That campaign could not be saved as written.');

  try {
    const campaign = await apiFetch<FundraisingCampaign>({
      method: 'PUT',
      path: `${managePath(eventId)}/campaign`,
      body: parsed.data,
      accessToken: guarded.token,
      forward: await forwardedFromHeaders(),
    });
    done(eventId);
    return success(campaign);
  } catch (error) {
    return refusalFrom(
      error,
      'Fundraising isn’t available right now. Nothing was saved.',
      'The campaign could not be saved.',
    );
  }
}

/** Close before the deadline: nothing new is taken, open pledges expire, the payout is scheduled. */
export async function closeCampaign(
  _previous: ActionResult<FundraisingCampaign> | undefined,
  form: FormData,
): Promise<ActionResult<FundraisingCampaign>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });
  try {
    const campaign = await apiFetch<FundraisingCampaign>({
      method: 'POST',
      path: `${managePath(eventId)}/campaign/close`,
      accessToken: guarded.token,
      forward: await forwardedFromHeaders(),
    });
    done(eventId);
    return success(campaign);
  } catch (error) {
    return refusalFrom(
      error,
      'The campaign could not be closed right now. It is still open.',
      'The campaign could not be closed.',
    );
  }
}

/** Give one gift back, fee included unless `fundraising.fee_refundable` says otherwise. */
export async function refundDonation(
  _previous: ActionResult<{ readonly refunded: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly refunded: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  const donationId = idOf(form, 'donationId');
  if (eventId === null || donationId === null) {
    return failure('That gift could not be found.', { code: 'not_found' });
  }
  const parsed = DonationRefundInputSchema.safeParse({ reason: field(form, 'reason') });
  if (!parsed.success) {
    return failure('Give a reason for the refund.', {
      fieldErrors: [{ path: 'reason', code: 'required', message: 'Add a reason.' }],
    });
  }
  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `${managePath(eventId)}/donations/${donationId}/refund`,
      body: parsed.data,
      accessToken: guarded.token,
      forward: await forwardedFromHeaders(),
    });
    done(eventId);
    return success({ refunded: true });
  } catch (error) {
    return refusalFrom(
      error,
      'Refunds aren’t available right now. Nothing was refunded.',
      'The gift could not be refunded.',
    );
  }
}

/**
 * Open (or resume) the organizer's own payout account — where the campaign's
 * one payout goes, and what `no_payout_account` is waiting for (q1050). The
 * Stripe link is short-lived, so it is returned for the browser to follow.
 */
export async function startMyPayouts(
  _previous: ActionResult<{ readonly onboardingUrl: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly onboardingUrl: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const country = field(form, 'country').toUpperCase();
  if (!/^[A-Z]{2}$/u.test(country)) {
    return failure('Enter the two-letter code of the country your bank account is in.', {
      fieldErrors: [{ path: 'country', code: 'invalid', message: 'Two letters, like GB.' }],
    });
  }
  try {
    const result = await apiFetch<{ onboardingUrl: string }>({
      method: 'POST',
      path: '/me/payouts/onboarding',
      body: { country },
      accessToken: guarded.token,
      forward: await forwardedFromHeaders(),
    });
    return success({ onboardingUrl: result.onboardingUrl });
  } catch (error) {
    return refusalFrom(
      error,
      'Payouts can’t be set up on this deployment right now.',
      'Payouts could not be set up.',
    );
  }
}
