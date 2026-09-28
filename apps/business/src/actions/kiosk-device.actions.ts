'use server';

/**
 * What the tablet on the counter does (P81b · `RST-1`).
 *
 * ## No session, no membership — and that is the whole point
 *
 * These are the only writes in this app that do not call `authorise`. A kiosk
 * has no account to hold a permission at, so `requireMembership` has nothing
 * to ask. Its credential is the device token, and the API's `KioskGuard` is
 * the whole of the authentication; `can('kiosk')` is re-asked on the owner's
 * plan per request.
 *
 * CSRF and same-origin **are** still checked. The token travels in an
 * `HttpOnly` cookie, which means the browser attaches it to a cross-site POST
 * exactly as it would a session — so without the CSRF field, any page a bored
 * customer opened on the tablet could add parties to the restaurant's line.
 *
 * ## Signing in is a write, not a read
 *
 * `signInKiosk` calls `GET /kiosk/session` with the typed token **before**
 * setting the cookie. A cookie set from an unvalidated value would leave the
 * tablet showing a sign-in form that accepted anything and then failed on
 * every screen after it, with no way for the person holding it to tell a typo
 * from an outage.
 */

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { KioskWaitlistResultSchema, type KioskWaitlistResult } from '@jeiger/contracts';

import { failure, success, type ActionResult } from '@/actions/action-result';
import {
  KIOSK_COOKIE,
  KIOSK_COOKIE_MAX_AGE,
  KIOSK_COOKIE_PATH,
  cookiesAreSecure,
  httpOnlyFlags,
} from '@/lib/cookies';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { siteUrl } from '@/lib/server/env';
import { readKioskCheckIn, readKioskJoin } from '@/lib/kiosk-form';
import { kioskCheckIn, kioskJoin, kioskSession, kioskToken } from '@/lib/server/kiosk';
import { KIOSK_PATH, kioskPartyPath } from '@/lib/routes';

type Write<T> = ActionResult<T>;

/** Same-origin and CSRF. There is deliberately no session check — see the header. */
async function checked(form: FormData): Promise<ActionResult<never> | undefined> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  return undefined;
}

/** Sign this tablet in with the token the dashboard showed once. */
export async function signInKiosk(
  _previous: Write<{ businessName: string }> | undefined,
  form: FormData,
): Promise<Write<{ businessName: string }>> {
  const refused = await checked(form);
  if (refused !== undefined) return refused;

  const token = String(form.get('token') ?? '').trim();
  if (token.length === 0) {
    return failure('Enter the kiosk token from the dashboard.', {
      fieldErrors: [{ path: 'token', code: 'required', message: 'Required.' }],
      code: 'validation_failed',
    });
  }

  const session = await kioskSession(token);
  if (!session.ok) {
    return session.reason === 'signed_out'
      ? failure('That token is not a kiosk, or it has been signed out.', {
          fieldErrors: [{ path: 'token', code: 'invalid', message: 'Check the token.' }],
          code: 'unauthenticated',
        })
      : failure(session.message ?? 'JEIGER could not be reached. Try again in a moment.');
  }

  (await cookies()).set(
    KIOSK_COOKIE,
    token,
    httpOnlyFlags({
      secure: cookiesAreSecure(siteUrl()),
      path: KIOSK_COOKIE_PATH,
      maxAge: KIOSK_COOKIE_MAX_AGE,
    }),
  );
  revalidatePath(KIOSK_PATH);
  return success({ businessName: session.data.businessName });
}

/** Forget the token on this tablet. The kiosk itself stays live for other devices. */
export async function signOutKiosk(
  _previous: Write<null> | undefined,
  form: FormData,
): Promise<Write<null>> {
  const refused = await checked(form);
  if (refused !== undefined) return refused;

  (await cookies()).delete({ name: KIOSK_COOKIE, path: KIOSK_COOKIE_PATH });
  revalidatePath(KIOSK_PATH);
  return success(null);
}

/**
 * A walk-in joining the line at the kiosk.
 *
 * P97c: with the structured requests the guest tapped (`request`, keys from
 * `session.requestOptions`), the language the screen was drawn in (`locale`,
 * which their texts are sent in) and, with their consent and a number, an
 * address for the restaurant (email capture, q873). The form is read by
 * `readKioskJoin`, and `KioskWaitlistJoinSchema` is what the API applies.
 *
 * Success **navigates** to the party's own screen (the P52 rule): the answer
 * changes what the tablet shows, and that screen keeps the place in line up to
 * date where a sentence under this form could not.
 */
export async function joinFromKiosk(
  _previous: Write<KioskWaitlistResult> | undefined,
  form: FormData,
): Promise<Write<KioskWaitlistResult>> {
  const refused = await checked(form);
  if (refused !== undefined) return refused;

  const token = await kioskToken();
  if (token === undefined) return signedOut();

  const read = readKioskJoin(form);
  if (!read.ok) return read.failure;

  const joined = await kioskJoin(token, read.data);
  if (!joined.ok) {
    return joined.reason === 'signed_out'
      ? signedOut()
      : failure(joined.message ?? 'The line could not be reached. Please ask a member of staff.');
  }

  const result = KioskWaitlistResultSchema.parse(joined.data);
  revalidatePath(KIOSK_PATH);
  redirect(
    kioskPartyPath(result.partyId, {
      lang: read.data.locale ?? undefined,
      sms: result.smsUpdates,
    }),
  );
}

/** Checking a booking in by its six-character confirmation code. */
export async function checkInAtKiosk(
  _previous: Write<{ startsAt: string; partySize: number; areaName: string | null }> | undefined,
  form: FormData,
): Promise<Write<{ startsAt: string; partySize: number; areaName: string | null }>> {
  const refused = await checked(form);
  if (refused !== undefined) return refused;

  const token = await kioskToken();
  if (token === undefined) return signedOut();

  const read = readKioskCheckIn(form);
  if (!read.ok) return read.failure;

  const result = await kioskCheckIn(token, read.data);
  if (!result.ok) {
    return result.reason === 'signed_out'
      ? signedOut()
      : /*
         * The API's own sentence, which covers "no such code", "too early" and
         * "that booking is not for today" without this screen having to
         * enumerate them — and without it telling a stranger at a kiosk which
         * of those it was, since guessing codes is exactly what the throttle
         * bucket on this route exists for.
         */
        failure(result.message ?? 'That code was not recognised. Please see a member of staff.');
  }

  revalidatePath(KIOSK_PATH);
  return success({
    startsAt: result.data.startsAt,
    partySize: result.data.partySize,
    areaName: result.data.areaName,
  });
}

function signedOut(): ActionResult<never> {
  return failure('This kiosk has been signed out. Please ask a member of staff.', {
    code: 'unauthenticated',
  });
}
