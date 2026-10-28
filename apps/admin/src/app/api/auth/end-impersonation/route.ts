/**
 * `POST /api/auth/end-impersonation` — end an impersonation and put the
 * operator back (`AUTH-7`; TASK-199b).
 *
 * ## Why a route handler and not a Server Action
 *
 * This used to be `endImpersonationAction`. The operator's refresh token is
 * path-scoped to `/api/auth` (`REFRESH_COOKIE_PATH`), and a Server Action posts
 * to the page it was rendered on, so `restoreOperatorSession` read
 * `refreshToken()` as `undefined` every time: the impersonation was revoked,
 * but the operator was then signed out instead of returned to the console
 * (`.claude/rules/web-consoles.md`, "Never read the refresh cookie from a
 * Server Action"). Under `/api/auth` the cookie arrives, and `proxy.ts`'s
 * matcher excludes `/api`.
 *
 * ## The order
 *
 * 1. Both CSRF gates. A refusal changes nothing and goes back to `/`, which is
 *    still the banner.
 * 2. `DELETE /me/impersonation` with the impersonation's own token, which is
 *    what authorises the stop and writes the closing audit row. It is outside
 *    `@AdminOnly()` for that reason. A 404 means this was not an impersonation;
 *    an API that did not answer still leaves a session bounded by
 *    `security.impersonation_ttl_minutes`. Either way the restore runs.
 * 3. The operator's own refresh cookie, which `adoptImpersonation` never
 *    touched, rotates their session back into place; `writeSession` removes
 *    `IMPERSONATION_COOKIE`. Then 303 → `/`.
 * 4. If there is nothing to rotate, or the API refuses: every session cookie is
 *    cleared and 303 → `/login`. Signed out is a correct end state; a console
 *    holding the subject's token is not.
 *
 * The banner's form is a native `<form method="post">`, so it works without
 * JavaScript.
 */

import { NextResponse } from 'next/server';
import { AuthSessionResponseSchema } from '@jeiger/contracts';

import { AFTER_SIGN_IN, SIGN_IN_PATH } from '@/lib/routes';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFrom } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD } from '@/lib/server/csrf';
import { accessToken, clearSession, restoreOperatorSession } from '@/lib/server/session';

export async function POST(request: Request): Promise<NextResponse> {
  if (!(await csrfPasses(request))) return seeOther(AFTER_SIGN_IN);

  const token = await accessToken();
  if (token !== undefined) {
    try {
      await apiFetch({
        method: 'DELETE',
        path: '/me/impersonation',
        accessToken: token,
        forward: forwardedFrom(request),
      });
    } catch {
      // See the header, step 2: the restore is still the right next move.
    }
  }

  const restored = await restoreOperatorSession(async (refresh) =>
    AuthSessionResponseSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/auth/refresh',
        body: { refreshToken: refresh },
        forward: forwardedFrom(request),
      }),
    ),
  );

  if (!restored) {
    await clearSession();
    return seeOther(SIGN_IN_PATH);
  }
  return seeOther(AFTER_SIGN_IN);
}

/** Same-origin plus the form's CSRF field. Any failure, a body that is not a form included, is a refusal. */
async function csrfPasses(request: Request): Promise<boolean> {
  try {
    await assertSameOrigin();
    const form = await request.formData();
    await assertCsrf(form.get(CSRF_FIELD));
    return true;
  } catch {
    return false;
  }
}

function seeOther(location: string): NextResponse {
  return new NextResponse(null, {
    status: 303,
    headers: { Location: location, 'Cache-Control': 'no-store' },
  });
}
