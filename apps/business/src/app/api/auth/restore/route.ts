/**
 * `GET /api/auth/restore?next=` — pick a session back up after its access
 * cookie lapsed (`AUTH-3`).
 *
 * `SessionRefresher` keeps a session alive only while a dashboard tab is open.
 * A merchant who closed the tab and came back after `jgb_at`'s fifteen minutes
 * was sent to `/login` with a refresh token still valid for weeks (found
 * walking a new merchant through prod, 2026-11-22). `proxy.ts` cannot see the
 * refresh cookie — it is scoped to `Path=/api/auth`, which is the point of the
 * scope — so it sends every lapsed navigation here first, and this route,
 * which can see it, rotates it once and goes back to `next`, or on to `/login`.
 *
 * A GET because it is the target of a redirect. Its whole effect is one
 * rotation of the caller's own token, the outcome `refresh/route.ts`'s header
 * already accepts from a cross-origin POST; `next` is held to `safeReturnTo`
 * on the way out. A refusal clears the session as the refresh route does; an
 * API that never looked at the token (5xx, 408, 429) keeps it and goes to
 * `/login` without spending it.
 */

import { NextResponse } from 'next/server';
import { AuthSessionResponseSchema } from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFrom } from '@/lib/server/bff';
import { isRefusalStatus } from '@/lib/refresh-status';
import { RETURN_TO_PARAM, safeReturnTo, SIGN_IN_PATH } from '@/lib/routes';
import { clearSession, refreshToken, writeSession } from '@/lib/server/session';

// A relative Location, as the logout route answers: the public host is the
// browser's, never whatever `request.url` says behind the ingress.
function go(location: string): NextResponse {
  return new NextResponse(null, {
    status: 303,
    headers: { Location: location, 'Cache-Control': 'no-store' },
  });
}

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const next = safeReturnTo(url.searchParams.get(RETURN_TO_PARAM));

  const signIn = (): NextResponse =>
    go(`${SIGN_IN_PATH}?${new URLSearchParams({ [RETURN_TO_PARAM]: next }).toString()}`);

  const token = await refreshToken();
  if (token === undefined) return signIn();

  try {
    const session = AuthSessionResponseSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/auth/refresh',
        body: { refreshToken: token },
        forward: forwardedFrom(request),
      }),
    );
    await writeSession(session);
  } catch (error) {
    if (!(error instanceof ApiError) || isRefusalStatus(error.status)) await clearSession();
    return signIn();
  }

  return go(next);
}
