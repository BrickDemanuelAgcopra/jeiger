/**
 * `POST /api/auth/refresh` — the silent token rotation.
 *
 * **The only place in this app that spends a refresh token.** That is not
 * tidiness: `ADR-017` makes a session a *reuse-detected family*, so presenting
 * the same refresh token twice revokes the whole family and signs the real user
 * out. Two call sites racing each other would do exactly that to somebody who
 * did nothing wrong, which is why the client half
 * (`components/session/session-refresher.tsx`) also serialises its calls.
 *
 * ## No CSRF token, and a deliberate one
 *
 * Every other mutation here is `guarded`. This one cannot be: it is called on a
 * page that may have been open for hours, whose CSRF cookie may have aged out,
 * and the whole point is to recover a session without interrupting anyone.
 *
 * What protects it instead is narrower and stronger: the refresh cookie is
 * scoped to `Path=/api/auth`, so it is not attached to any other endpoint; the
 * `Origin` is still checked; and the endpoint grants nothing an attacker could
 * observe — a cross-origin page can cause a rotation but cannot read the
 * response or the new cookies, because both are same-origin. The worst outcome
 * of a forced refresh is a rotated token, which is the normal state of affairs.
 *
 * ## A failure clears the session
 *
 * If the API refuses, the refresh token is spent, revoked or expired. Leaving
 * the cookies in place would mean every subsequent request retries a credential
 * that can never work again — and, worse, would keep `proxy.ts` rendering the
 * signed-in shell for somebody who is signed out.
 */

import { NextResponse } from 'next/server';
import { AuthSessionResponseSchema } from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { errorResponse, forwardedFrom } from '@/lib/server/bff';
import { assertSameOrigin } from '@/lib/server/csrf';
import { clearSession, refreshToken, writeSession } from '@/lib/server/session';

export async function POST(request: Request): Promise<NextResponse> {
  try {
    await assertSameOrigin();

    const token = await refreshToken();
    if (token === undefined) {
      // Nothing to rotate. A 401 rather than a 400: the caller's next move is
      // the same either way, and it is "sign in".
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
      // See the header: a refusal means this credential is dead.
      await clearSession();
      return errorResponse(error);
    }

    const viewer = await writeSession(session);
    return NextResponse.json(
      { user: viewer, expiresAt: session.tokens.accessTokenExpiresAt },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
