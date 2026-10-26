/**
 * `POST /api/auth/logout` — end this session (`AUTH-3`).
 *
 * ## It always ends signed out, and that is the contract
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
 * ## Why the Sign out button posts here (TASK-199)
 *
 * The refresh token is path-scoped to `/api/auth`, so only a request to this
 * path carries it. The button used to post to a Server Action at the page's own
 * path, which never saw `jg_rt` and so never called `/auth/logout`: every
 * sign-out left its refresh-token family alive on the API. A form post (the
 * button's native `<form method="post">`, no JavaScript needed) is answered with
 * a 303 to `/login`; a script's call keeps the 204.
 *
 * ## CSRF is still checked
 *
 * Forced sign-out is a real nuisance attack — not a disclosure, but a denial —
 * so a request that fails the check revokes nothing on the API. Its cookies are
 * still cleared (TASK-199: never leave a session behind on the way to
 * `/login`), the failure is logged, and a script's call still gets the 403.
 */

import { NextResponse } from 'next/server';

import { rawApiFetch } from '@/lib/server/api-client';
import { errorResponse, forwardedFrom } from '@/lib/server/bff';
import {
  assertCsrf,
  assertCsrfRequest,
  assertSameOrigin,
  CSRF_FIELD,
  CsrfError,
} from '@/lib/server/csrf';
import { clearSession, refreshToken } from '@/lib/server/session';
import { SIGN_IN_PATH } from '@/lib/routes';

export async function POST(request: Request): Promise<NextResponse> {
  const form = isForm(request);
  const refusal = await csrfRefusal(request, form);

  if (refusal === undefined) {
    const token = await refreshToken();
    if (token !== undefined) {
      try {
        const response = await rawApiFetch({
          method: 'POST',
          path: '/auth/logout',
          body: { refreshToken: token },
          forward: forwardedFrom(request),
        });
        if (!response.ok) {
          // eslint-disable-next-line no-console -- the pod's stdout is collected (PDD §17).
          console.warn('[auth] sign-out: the API did not revoke the session', response.status);
        }
      } catch (error) {
        // eslint-disable-next-line no-console -- as above.
        console.warn(
          '[auth] sign-out: the API could not be reached',
          error instanceof Error ? error.name : 'unknown',
        );
      }
    }
  } else {
    // eslint-disable-next-line no-console -- as above.
    console.warn('[auth] sign-out: CSRF check failed; cookies cleared, nothing revoked');
  }

  await clearSession();

  if (form) {
    return new NextResponse(null, {
      status: 303,
      headers: { Location: SIGN_IN_PATH, 'Cache-Control': 'no-store' },
    });
  }
  if (refusal !== undefined) return errorResponse(refusal);
  return new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * The form's field for the button, the header for a script. Any failure — a
 * `CsrfError` or a body that is not a form — is a refusal, so it still ends at
 * a cleared session rather than a 500 that cleared nothing.
 */
async function csrfRefusal(request: Request, form: boolean): Promise<CsrfError | undefined> {
  try {
    await assertSameOrigin();
    if (form) await assertCsrf((await request.formData()).get(CSRF_FIELD));
    else await assertCsrfRequest(request);
    return undefined;
  } catch (error) {
    return error instanceof CsrfError ? error : new CsrfError();
  }
}

function isForm(request: Request): boolean {
  const type = request.headers.get('content-type') ?? '';
  return (
    type.startsWith('application/x-www-form-urlencoded') || type.startsWith('multipart/form-data')
  );
}
