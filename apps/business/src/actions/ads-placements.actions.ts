'use server';

/**
 * Network reach and email placements — the business's writes (P106q over
 * P106e's `/businesses/:id/ads/{campaigns/:cid/network-reach, email/bookings}`;
 * ADR-166 §2, §4).
 *
 * Every action runs `authorise` first — same origin, CSRF, a session, and
 * `permission.marketing.manage` **at this business**, re-read from
 * `/me/businesses` — which is what every one of these routes asks. Opting in
 * and requesting a booking also carry `@Requires('ads.campaigns')` and ask a
 * switch in the service; withdrawing and cancelling never do, so the API is
 * the only judge of those and nothing here second-guesses them.
 *
 * A refusal keeps the module's `reason` as its code (`adsRefused`), worded by
 * `ads.refusals.*` on the form; success redirects with a closed-list `?done=`
 * after `revalidatePath` (the P85e rule).
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { AdNetworkReachSchema, EmailAdBookingSchema, IdSchema } from '@jeiger/contracts';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { adsCampaignPath } from '@/lib/ads-nav';
import { ADS_MARKETING } from '@/lib/ads-owner';
import {
  REACH_MOVES,
  emailBookingPath,
  emailPlacementsPath,
  parseEmailBookingForm,
} from '@/lib/ads-placements';
import { adsRefused } from '@/lib/server/ads-refusal';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}/ads`;

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** Opt a campaign in to partner networks (`PUT`), or withdraw it (`DELETE`). */
export async function setNetworkReach(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const businessId = IdSchema.safeParse(text(form, 'businessId'));
  const campaignId = IdSchema.safeParse(text(form, 'campaignId'));
  if (!businessId.success || !campaignId.success) {
    return failure('That campaign could not be found.', { code: 'not_found' });
  }
  const move = REACH_MOVES.find((candidate) => candidate === text(form, 'move'));
  if (move === undefined) {
    return failure('That is not something network reach can do.', {
      code: 'invalid_transition',
    });
  }

  const allowed = await authorise(form, businessId.data, ADS_MARKETING);
  if (!allowed.ok) return allowed;

  try {
    AdNetworkReachSchema.parse(
      await apiFetch<unknown>({
        method: move === 'opt_in' ? 'PUT' : 'DELETE',
        path: `${base(businessId.data)}/campaigns/${encodeURIComponent(campaignId.data)}/network-reach`,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return adsRefused(error);
  }

  const page = adsCampaignPath(businessId.data, campaignId.data);
  revalidatePath(page);
  redirect(`${page}?done=${move === 'opt_in' ? 'reach_on' : 'reach_off'}`);
}

/** Book one of the listing's campaigns into an email slot; it waits for review. */
export async function requestEmailBooking(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const businessId = IdSchema.safeParse(text(form, 'businessId'));
  if (!businessId.success) {
    return failure('That listing could not be found.', { code: 'not_found' });
  }
  const allowed = await authorise(form, businessId.data, ADS_MARKETING);
  if (!allowed.ok) return allowed;

  const parsed = parseEmailBookingForm(form);
  if (!parsed.ok) return parsed;

  let bookingId: string;
  try {
    bookingId = EmailAdBookingSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${base(businessId.data)}/email/bookings`,
        body: parsed.data,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    ).id;
  } catch (error) {
    return adsRefused(error);
  }

  revalidatePath(emailPlacementsPath(businessId.data));
  redirect(`${emailBookingPath(businessId.data, bookingId)}?done=email_requested`);
}

/** Cancel a booking. Sends already made stay counted. */
export async function cancelEmailBooking(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const businessId = IdSchema.safeParse(text(form, 'businessId'));
  const bookingId = IdSchema.safeParse(text(form, 'bookingId'));
  if (!businessId.success || !bookingId.success) {
    return failure('That booking could not be found.', { code: 'not_found' });
  }
  const allowed = await authorise(form, businessId.data, ADS_MARKETING);
  if (!allowed.ok) return allowed;

  try {
    EmailAdBookingSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${base(businessId.data)}/email/bookings/${encodeURIComponent(bookingId.data)}/cancel`,
        body: {},
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return adsRefused(error);
  }

  const page = emailBookingPath(businessId.data, bookingId.data);
  revalidatePath(emailPlacementsPath(businessId.data));
  revalidatePath(page);
  redirect(`${page}?done=email_cancelled`);
}
