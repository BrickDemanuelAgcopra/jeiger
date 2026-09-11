/**
 * `POST /api/auth/logout` — end this session.
 *
 * ## It always answers 204, and that is the contract
 *
 * The API's own logout is idempotent — "an unknown or already-revoked token
 * answers 200 with `revoked: 0`, because 'log me out' must always end at 'you
 * are logged out'". This handler holds the same rule one level up: whatever the
 * API says, and even if it cannot be reached at all, the cookies are cleared.
 *
 * The alternative is worse in exactly the case that matters. If the API is down
 * and this returned an error, somebody trying to sign out on a shared computer
 * would be left signed in, looking at an error message. Clearing locally and
 * reporting success means the session is unusable from this browser; the
 * server-side revocation is retried by nobody, but the refresh token expires on
 * its own and the access token is short-lived by design.
 *
 * ## CSRF is still checked
 *
 * Forced sign-out is a real nuisance attack — not a disclosure, but a denial —
 * and the token costs nothing here because the page doing the signing out is
 * always freshly rendered.
 */

import { NextResponse } from 'next/server';

import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom, guarded } from '@/lib/server/bff';
import { clearSession, refreshToken } from '@/lib/server/session';

export async function POST(request: Request): Promise<NextResponse> {
  return guarded(request, async () => {
    const token = await refreshToken();

    if (token !== undefined) {
      try {
        await rawApiFetch({
          method: 'POST',
          path: '/auth/logout',
          body: { refreshToken: token },
          forward: forwardedFrom(request),
        });
      } catch {
        // Swallowed on purpose — see the header. The local clear below is what
        // the user asked for and it is about to happen regardless.
      }
    }

    await clearSession();
    return new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  });
}
