/**
 * `GET /api/auth/canva/resume` — the second half of `/api/canva/callback` when
 * the access token ran out while the person was at Canva (TASK-234).
 *
 * It lives under `/api/auth` because that is the only path the refresh cookie
 * is sent to (`REFRESH_COOKIE_PATH`). It renews the session through
 * `rotateSession` — the one function that spends a refresh token — and then
 * finishes the connection exactly as the callback does. A browser that still
 * has an access token (two tabs, a quick return) skips the rotation, so a
 * refresh token is never spent when it need not be.
 *
 * No CSRF token, for the callback's reason: Canva's redirect is a top-level
 * GET from canva.com. What protects it is the state — minted for this account
 * and session, single-use, ten minutes — which `api-core` checks.
 */

import { NextResponse } from 'next/server';

import { forwardedFrom } from '@/lib/server/bff';
import { back, complete, readCallback, startedFrom } from '@/lib/server/canva-callback';
import { accessToken } from '@/lib/server/session';
import { rotateSession } from '@/lib/server/session-rotation';

export async function GET(request: Request): Promise<NextResponse> {
  const callback = readCallback(new URL(request.url).searchParams);
  if (!callback.ok) return back(await startedFrom(), callback.outcome);

  let token = await accessToken();
  if (token === undefined) {
    const rotation = await rotateSession(forwardedFrom(request));
    if (!rotation.ok) return back(await startedFrom(), 'failed');
    token = rotation.session.tokens.accessToken;
  }
  return complete(request, callback, token);
}
