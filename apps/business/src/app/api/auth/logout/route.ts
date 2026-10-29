/**
 * `POST /api/auth/logout` — sign out (`AUTH-3`; TASK-199).
 *
 * ## Why a route handler and not a Server Action
 *
 * The refresh token is path-scoped to `/api/auth` (`REFRESH_COOKIE_PATH`), so
 * the browser sends it only to this path. A Server Action posts to the page it
 * was rendered on, never received the cookie, and therefore never called
 * `/auth/logout`: until TASK-199 every sign-out left its refresh-token family
 * alive on the API. `proxy.ts`'s matcher also excludes `/api`, so an expired
 * access cookie cannot turn the sign-out into a bare redirect to `/login`.
 *
 * ## It always ends signed out
 *
 * The cookies are cleared whatever happens — the API refusing or unreachable,
 * and a failed CSRF check too. A refused check only skips the API call: the
 * request is not trusted to revoke anything, but "log me out" must never end
 * at `/login` with a session still in the browser. Either failure is logged
 * (without the token), then the answer is a 303 to `/login`.
 *
 * The form is a native `<form method="post">`, so it works without JavaScript.
 */

import { NextResponse } from 'next/server';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFrom } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CSRF_HEADER } from '@/lib/server/csrf';
import { clearSession, refreshToken } from '@/lib/server/session';
import { SIGN_IN_PATH } from '@/lib/routes';

export async function POST(request: Request): Promise<NextResponse> {
  if (await csrfPasses(request)) {
    const token = await refreshToken();
    if (token !== undefined) {
      try {
        await apiFetch({
          method: 'POST',
          path: '/auth/logout',
          body: { refreshToken: token },
          forward: forwardedFrom(request),
        });
      } catch (error) {
        // eslint-disable-next-line no-console -- the pod's stdout is collected (PDD §17).
        console.warn('[auth] sign-out: the API did not revoke the session', failureOf(error));
      }
    }
  } else {
    // eslint-disable-next-line no-console -- as above.
    console.warn('[auth] sign-out: CSRF check failed; cookies cleared, nothing revoked');
  }

  await clearSession();
  return new NextResponse(null, {
    status: 303,
    headers: { Location: SIGN_IN_PATH, 'Cache-Control': 'no-store' },
  });
}

/**
 * The form's field, or the header for a script's call. Any failure — a
 * `CsrfError` or a body that is not a form — counts as a refusal, so it still
 * ends at a cleared session rather than a 500 that cleared nothing.
 */
async function csrfPasses(request: Request): Promise<boolean> {
  try {
    await assertSameOrigin();
    const form = isForm(request) ? await request.formData() : undefined;
    await assertCsrf(form === undefined ? request.headers.get(CSRF_HEADER) : form.get(CSRF_FIELD));
    return true;
  } catch {
    return false;
  }
}

function isForm(request: Request): boolean {
  const type = request.headers.get('content-type') ?? '';
  return (
    type.startsWith('application/x-www-form-urlencoded') || type.startsWith('multipart/form-data')
  );
}

function failureOf(error: unknown): string {
  if (error instanceof ApiError) return `${error.status} ${error.code}`;
  return error instanceof Error ? error.name : 'unknown';
}
