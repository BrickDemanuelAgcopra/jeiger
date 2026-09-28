import 'server-only';

/**
 * The kiosk's own calls (P81b · `RST-1`; feature map §22 row 4).
 *
 * ## A device, not a person
 *
 * Nothing here reads a session. `GET /kiosk/session`, `POST /kiosk/waitlist`,
 * `GET /kiosk/waitlist/:partyId` (P97c) and `POST /kiosk/check-in` are
 * `@Public()` to the API's JWT guard and
 * authenticated entirely by `KioskGuard` against the device token on
 * `x-jeiger-kiosk-token`. `can('kiosk')` is re-asked per request on the
 * business owner's plan, so a tablet left on a counter stops working the day
 * a subscription lapses rather than the day somebody notices.
 *
 * ## Where the token lives, and why it is a cookie
 *
 * In an `HttpOnly` cookie on this origin, path-scoped to `/kiosk`. CLAUDE.md
 * forbids a token in `localStorage` outright, and a kiosk is the clearest case
 * for that rule: the tablet sits in a public room, so a value any script could
 * read would be the key to a restaurant's waitlist lying on a table. The
 * cookie is this app's storage; the header is the API's authentication, and
 * only this module ever turns one into the other.
 *
 * ## A revoked kiosk is a 401, and that is the whole session ending
 *
 * There is no refresh and nothing to rotate. `authenticate` answers `null`, the
 * page draws the sign-in form again, and the stale cookie is cleared by the
 * action that notices.
 */

import { cookies } from 'next/headers';
import {
  KioskCheckInResultSchema,
  KioskPartyStatusSchema,
  KioskSessionSchema,
  KioskWaitlistResultSchema,
  type KioskCheckInResult,
  type KioskPartyStatus,
  type KioskSession,
  type KioskWaitlistResult,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { KIOSK_COOKIE } from '@/lib/cookies';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

/** The device token this browser holds, if any. */
export async function kioskToken(): Promise<string | undefined> {
  const value = (await cookies()).get(KIOSK_COOKIE)?.value;
  return value === undefined || value.length === 0 ? undefined : value;
}

export type KioskRead<T> =
  | { readonly ok: true; readonly data: T }
  /** The token is missing, wrong or revoked — the tablet has to be signed in again. */
  | { readonly ok: false; readonly reason: 'signed_out' }
  /** Reachable and refused, or answered a shape this app does not recognise. */
  | { readonly ok: false; readonly reason: 'unavailable'; readonly message?: string };

/**
 * One kiosk call, parsed.
 *
 * A 401 is `signed_out` and everything else is `unavailable` with the API's
 * own sentence, because the two need different screens: one asks for the token
 * again, the other says to try in a moment. A shape this app does not
 * recognise is `unavailable` rather than rendered — the P51 rule.
 */
export async function kioskCall<T>(
  token: string,
  request: { readonly method?: 'GET' | 'POST'; readonly path: string; readonly body?: unknown },
  schema: z.ZodType<T>,
): Promise<KioskRead<T>> {
  let payload: unknown;
  try {
    payload = await apiFetch<unknown>({
      method: request.method ?? 'GET',
      path: request.path,
      ...(request.body === undefined ? {} : { body: request.body }),
      forward: await forwardedFromHeaders(),
      // A named field on `ApiRequest` rather than a forwarded header: this is
      // this app's credential for the device, not something the browser sent.
      kioskToken: token,
    });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 401) return { ok: false, reason: 'signed_out' };
    return { ok: false, reason: 'unavailable', message: error.envelope.message };
  }

  const parsed = schema.safeParse(payload);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}

/** Who this kiosk serves, in which language, and the line as it stands. */
export async function kioskSession(token: string): Promise<KioskRead<KioskSession>> {
  return kioskCall(token, { path: '/kiosk/session' }, KioskSessionSchema);
}

export async function kioskJoin(
  token: string,
  body: unknown,
): Promise<KioskRead<KioskWaitlistResult>> {
  return kioskCall(
    token,
    { method: 'POST', path: '/kiosk/waitlist', body },
    KioskWaitlistResultSchema,
  );
}

export async function kioskCheckIn(
  token: string,
  body: { readonly code: string; readonly requests: readonly string[] },
): Promise<KioskRead<KioskCheckInResult>> {
  return kioskCall(
    token,
    { method: 'POST', path: '/kiosk/check-in', body },
    KioskCheckInResultSchema,
  );
}

/**
 * A party this kiosk took: its place, the wait quoted at joining and whether
 * the table is ready (P97b). No name and no number — the screen is public —
 * and a party another kiosk took is the API's 404, which is `unavailable`.
 */
export async function kioskParty(
  token: string,
  partyId: string,
): Promise<KioskRead<KioskPartyStatus>> {
  return kioskCall(
    token,
    { path: `/kiosk/waitlist/${encodeURIComponent(partyId)}` },
    KioskPartyStatusSchema,
  );
}
