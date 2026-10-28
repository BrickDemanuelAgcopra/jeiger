/**
 * `POST /api/auth/refresh` — the silent token rotation (`AUTH-3`; TASK-199b).
 *
 * Until TASK-199b the dashboard had no refresh at all: `jgb_at`'s `maxAge` is
 * the access-token lifetime (`security.access_token_ttl_minutes`, 15 by
 * default), so a quarter of an hour after signing in the cookie was gone and
 * `proxy.ts` sent the next navigation to `/login`, with the refresh token still
 * valid for weeks. This is web's route (`apps/web/src/app/api/auth/refresh`),
 * and its reasoning carries over unchanged.
 *
 * **The only place in this app that spends a refresh token.** `ADR-017` makes a
 * session a *reuse-detected family*: the same refresh token presented twice
 * revokes the whole family and signs the real user out. The client half
 * (`components/session/session-refresher.tsx`) serialises its calls for the
 * same reason.
 *
 * ## No CSRF token, and a deliberate one
 *
 * It is called on a page that may have been open for hours, whose CSRF cookie
 * may have aged out, and the point is to keep a session without interrupting
 * anyone. The refresh cookie is scoped to `Path=/api/auth`, the `Origin` is
 * still checked, and a cross-origin page that forces a rotation can read
 * neither the answer nor the new cookies. The worst outcome is a rotated token.
 *
 * ## A refusal clears the session; an outage does not
 *
 * A 4xx from `/auth/refresh` means the token is spent, revoked or expired;
 * leaving the cookies would keep `proxy.ts` rendering the signed-in shell for
 * somebody who is not. An API that is down, slow or throttling (5xx, 408, 429,
 * or no answer at all, which `apiFetch` reports as 503) has not looked at the
 * token, so the cookies stay and the refresher tries again. Web's route clears
 * on both, which signs everybody out for the length of an outage.
 */

import { NextResponse } from 'next/server';
import { AuthSessionResponseSchema } from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { errorResponse, forwardedFrom } from '@/lib/server/bff';
import { isRefusalStatus } from '@/lib/refresh-status';
import { assertSameOrigin } from '@/lib/server/csrf';
import { clearSession, refreshToken, writeSession } from '@/lib/server/session';

export async function POST(request: Request): Promise<NextResponse> {
  try {
    await assertSameOrigin();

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
      // See the header: only a refusal means this credential is dead. An answer
      // that does not parse as a session counts as one, because the token may
      // already have been rotated and cannot be presented again.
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
