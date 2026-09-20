'use server';

/**
 * Joining a restaurant's line and leaving it (`RST-1`, feature map §22 row 2
 * "Consumer"; P81b · TASK-081b).
 *
 * ## Two doors to one act, and only one of them has a session
 *
 * A guest with an account joins from the app and watches their place at
 * `/waitlist/:id`. A guest with no account — somebody a host added at the door
 * — is texted a bearer link, and `leaveByToken` is how they get out of the
 * line from it. The link's token is the whole credential, exactly as P53's
 * invitation link is, so that path deliberately sends **no session**: a
 * signed-in person following a forwarded link is not necessarily the party it
 * was sent to.
 *
 * Both still check CSRF and same-origin. The token arrives in the form body
 * rather than the query string, so it is not in a `Referer`, a browser history
 * entry or a proxy's access log.
 *
 * ## Leaving is never gated
 *
 * Neither route carries a capability. Nobody may be kept standing in a queue
 * because a subscription lapsed.
 */

import { revalidatePath } from 'next/cache';
import { WaitlistJoinSchema, type WaitlistJoinResult, type WaitlistParty } from '@jeiger/contracts';

import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';
import { MY_WAITLIST_PATH, waitlistPartyPath } from '@/lib/reservation-view';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

/** Same-origin and CSRF, with no session — the shape a bearer-link action needs. */
async function checked(form: FormData): Promise<ActionFailure | undefined> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  return undefined;
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

function fromApi(error: unknown, fallback: string): ActionFailure {
  if (!(error instanceof ApiError)) return failure(fallback);
  return failure(error.envelope.message || fallback, {
    fieldErrors: error.fieldErrors,
    code: error.denyReason ?? error.code,
  });
}

/**
 * Join a restaurant's line from the app.
 *
 * A phone number is optional and its absence is a real choice, not an
 * incomplete form: without one there are no texts and the restaurant calls the
 * name across the room. The page says which of the two will happen.
 */
export async function joinWaitlist(
  _previous: ActionResult<WaitlistJoinResult> | undefined,
  form: FormData,
): Promise<ActionResult<WaitlistJoinResult>> {
  const refused = await checked(form);
  if (refused !== undefined) return refused;

  const token = await accessToken();
  if (token === undefined) return failure('Please sign in again.', { code: 'unauthenticated' });

  const businessId = field(form, 'businessId') ?? '';
  const parsed = WaitlistJoinSchema.safeParse({
    partySize: Number(field(form, 'partySize') ?? ''),
    guestName: field(form, 'guestName') ?? '',
    phone: field(form, 'phone') ?? null,
    note: field(form, 'note') ?? null,
  });
  if (!parsed.success) return fromZod(parsed.error, 'You could not be added to the line.');

  let joined: WaitlistJoinResult;
  try {
    joined = await apiFetch<WaitlistJoinResult>({
      method: 'POST',
      path: `/restaurants/${encodeURIComponent(businessId)}/waitlist`,
      body: parsed.data,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return fromApi(error, 'You could not be added to the line.');
  }

  revalidatePath(MY_WAITLIST_PATH);
  return success(joined);
}

/** Leave the line, from the app. */
export async function leaveWaitlist(
  _previous: ActionResult<WaitlistParty> | undefined,
  form: FormData,
): Promise<ActionResult<WaitlistParty>> {
  const refused = await checked(form);
  if (refused !== undefined) return refused;

  const token = await accessToken();
  if (token === undefined) return failure('Please sign in again.', { code: 'unauthenticated' });

  const partyId = field(form, 'partyId') ?? '';

  let party: WaitlistParty;
  try {
    party = await apiFetch<WaitlistParty>({
      method: 'POST',
      path: `/me/waitlist/${encodeURIComponent(partyId)}/cancel`,
      body: {},
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return fromApi(error, 'You could not be taken out of the line.');
  }

  revalidatePath(MY_WAITLIST_PATH);
  revalidatePath(waitlistPartyPath(party.id));
  return success(party);
}

/**
 * Leave the line from the texted link.
 *
 * **No session.** The token is the credential and it travels in the body —
 * CSRF and same-origin are what make that safe without one, and a query string
 * would put it in the browser's history and every proxy's log on the way.
 */
export async function leaveWaitlistByToken(
  _previous: ActionResult<WaitlistParty> | undefined,
  form: FormData,
): Promise<ActionResult<WaitlistParty>> {
  const refused = await checked(form);
  if (refused !== undefined) return refused;

  const token = field(form, 't');
  if (token === undefined) {
    return failure('This link no longer works. Check the most recent message you were sent.', {
      code: 'not_found',
    });
  }

  try {
    const party = await apiFetch<WaitlistParty>({
      method: 'POST',
      path: '/waitlist/status/cancel',
      body: { t: token },
      forward: await forwardedFromHeaders(),
    });
    return success(party);
  } catch (error) {
    /*
     * Every refusal reads the same, for the reason the read gives: telling a
     * replaced link from a guessed one would tell somebody guessing which
     * guesses were close.
     */
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      return failure('This link no longer works. Check the most recent message you were sent.', {
        code: 'not_found',
      });
    }
    return fromApi(error, 'You could not be taken out of the line.');
  }
}
