/**
 * `POST /api/auth/refresh` — the silent token rotation (`AUTH-3`; TASK-199b).
 *
 * Until TASK-199b the console had no refresh at all: `jga_at`'s `maxAge` is the
 * access-token lifetime (`security.access_token_ttl_minutes`, 15 by default),
 * so a quarter of an hour after signing in the cookie was gone and `proxy.ts`
 * sent the next navigation to `/login`. This is web's route
 * (`apps/web/src/app/api/auth/refresh`) and the business dashboard's, with one
 * addition for impersonation.
 *
 * **The only place in this app that rotates the session on a timer.** A
 * refresh token presented twice revokes its whole family (ADR-017), so the
 * client half (`components/session/session-refresher.tsx`) serialises its
 * calls. `POST /api/auth/end-impersonation` is the other caller, once, on an
 * operator's click, while this one is refusing.
 *
 * ## Not while impersonating
 *
 * `jga_at` is then the subject's token and `jga_rt` the operator's. Rotating
 * would put the operator back without `DELETE /me/impersonation`, so there
 * would be no closing audit row and the impersonated session would stay alive
 * on the API. While `IMPERSONATION_COOKIE` is set this answers 409 and touches
 * no cookie; the refresher stops without signing anybody out.
 *
 * ## No CSRF token, and a deliberate one
 *
 * It is called on a page that may have been open for hours, whose CSRF cookie
 * may have aged out. The refresh cookie is scoped to `Path=/api/auth`, the
 * `Origin` is still checked, and a cross-origin page that forces a rotation can
 * read neither the answer nor the new cookies.
 *
 * ## A refusal clears the session; an outage does not
 *
 * A 4xx from `/auth/refresh` means the token is spent, revoked or expired, and
 * the cookies are cleared. An API that is down, slow or throttling has not
 * looked at the token, so they stay and the refresher tries again
 * (`lib/refresh-status.ts`).
 */

import { NextResponse } from 'next/server';
import { AuthSessionResponseSchema } from '@jeiger/contracts';

import { IMPERSONATING_STATUS, isRefusalStatus } from '@/lib/refresh-status';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { errorResponse, forwardedFrom } from '@/lib/server/bff';
import { assertSameOrigin } from '@/lib/server/csrf';
import { clearSession, isImpersonating, refreshToken, writeSession } from '@/lib/server/session';

export async function POST(request: Request): Promise<NextResponse> {
  try {
    await assertSameOrigin();

    if (await isImpersonating()) {
      return NextResponse.json(
        {
          code: 'conflict',
          message: 'End the impersonation to return to your own session.',
          fieldErrors: [],
        },
        { status: IMPERSONATING_STATUS, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const token = await refreshToken();
    if (token === undefined) {
      await clearSession();
      return NextResponse.json(
        { code: 'unauthenticated', message: 'Please sign in again.', fieldErrors: [] },
        { status: 401, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    let session;
    try {
      session = AuthSessionResponseSchema.parse(
        await apiFetch<unknown>({
          method: 'POST',
          path: '/auth/refresh',
          body: { refreshToken: token },
          forward: forwardedFrom(request),
        }),
      );
    } catch (error) {
      // Only a refusal means this credential is dead. An answer that does not
      // parse as a session counts as one, because the token may already have
      // been rotated and cannot be presented again.
      if (!(error instanceof ApiError) || isRefusalStatus(error.status)) await clearSession();
      return errorResponse(error);
    }

    await writeSession(session);
    return NextResponse.json(
      { expiresAt: session.tokens.accessTokenExpiresAt },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
