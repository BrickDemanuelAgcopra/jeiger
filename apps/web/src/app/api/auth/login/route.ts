/**
 * `POST /api/auth/login` — password sign-in, turned into cookies.
 *
 * The browser posts an email and a password here; this handler posts them to
 * `POST /api/v1/auth/login`, and what comes back never reaches the browser.
 *
 * ## The two outcomes are different responses, not a flag
 *
 * `LoginResultSchema` in `@jeiger/contracts` is a union: an account with a
 * second factor enrolled answers `{ mfaRequired: true, mfaToken, methods }` and
 * **no tokens at all**. This handler mirrors that distinction rather than
 * flattening it — a challenge sets no cookies and returns the challenge, so a
 * client that ignored `mfaRequired` would end up with no session rather than a
 * usable one. That is what stops 2FA being a screen a client can skip.
 *
 * The `mfaToken` *is* returned to the browser, unlike an access token, and that
 * is correct: it is a short-lived, single-purpose credential that proves only
 * "this password was correct" and is useless without the second factor. It
 * lives in the page's memory for the length of one form.
 *
 * ## Why this is a route handler and not a Server Action
 *
 * The sign-in form is a Server Action (`actions/auth.actions.ts`) and that is
 * the path a browser without JavaScript takes. This handler exists for the
 * *other* callers: the MFA step, the passkey flow and the e2e suite all need to
 * complete a sign-in without a form submission and a redirect.
 */

import { NextResponse } from 'next/server';
import { LoginResultSchema } from '@jeiger/contracts';

import { apiFetch, CREDENTIAL_TIMEOUT_MS } from '@/lib/server/api-client';
import { forwardedFrom, guarded, readJsonBody } from '@/lib/server/bff';
import { writeSession } from '@/lib/server/session';

export async function POST(request: Request): Promise<NextResponse> {
  return guarded(request, async () => {
    const body = await readJsonBody(request);

    const result = await apiFetch<unknown>({
      method: 'POST',
      path: '/auth/login',
      timeoutMs: CREDENTIAL_TIMEOUT_MS,
      body,
      forward: forwardedFrom(request),
    });

    /*
     * Parsed, not cast. The union is the whole point of this endpoint, and a
     * response that satisfied neither member would otherwise be read as a
     * session with `undefined` tokens — which would write an empty cookie and
     * sign somebody in as nobody.
     */
    const parsed = LoginResultSchema.safeParse(result);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: 'internal_error',
          message: 'Sign-in could not be completed. Please try again.',
          fieldErrors: [],
        },
        { status: 502, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    if ('mfaRequired' in parsed.data) {
      // No cookies. There is no session yet — by design.
      return NextResponse.json(parsed.data, {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    // The tokens go into `Set-Cookie` here and are dropped. `writeSession`
    // hands back a `Viewer`, which is the only thing that can be serialised.
    const viewer = await writeSession(parsed.data);

    return NextResponse.json({ user: viewer }, { headers: { 'Cache-Control': 'no-store' } });
  });
}
