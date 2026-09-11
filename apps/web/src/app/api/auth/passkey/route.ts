/**
 * `POST /api/auth/passkey` — finish a sign-in with a passkey (`AUTH-4`).
 *
 * ## Why the passkey path is a route handler and not a Server Action
 *
 * A WebAuthn ceremony is three steps and the middle one is
 * `navigator.credentials.get()`, which only exists in the browser. So: the page
 * asks for options, the browser produces an assertion, and the assertion comes
 * back here. A Server Action cannot sit in the middle of that, because the
 * browser call has to happen between two server round trips rather than before
 * one.
 *
 * ## Two ceremonies, one handler
 *
 * - **With an `mfaToken`** — a passkey answering a pending login's second
 *   factor (`/auth/mfa/passkey/verify`).
 * - **Without one** — a usernameless sign-in, no password at all
 *   (`/auth/passkey/verify`).
 *
 * Choosing the endpoint from the presence of the token, rather than letting the
 * caller name it, means a client cannot reach the MFA-completion route without
 * a token that proves the password step already happened.
 *
 * ## The assertion is forwarded verbatim
 *
 * It is a signed challenge response the API verifies against a stored public
 * key with `@simplewebauthn/server@14`. Reshaping it here would break the
 * signature, and validating it here would be a second implementation of a
 * cryptographic check — so this handler passes it through and lets the one
 * verifier decide.
 */

import { NextResponse } from 'next/server';
import { AuthSessionResponseSchema } from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFrom, guarded, readJsonBody } from '@/lib/server/bff';
import { writeSession } from '@/lib/server/session';

/** `POST` with `{ step: 'options' | 'verify' }`. */
export async function POST(request: Request): Promise<NextResponse> {
  return guarded(request, async () => {
    const body = (await readJsonBody(request)) as Record<string, unknown>;
    const hasMfaToken = typeof body['mfaToken'] === 'string';
    const isOptions = body['step'] === 'options';

    if (isOptions) {
      const options = await apiFetch<unknown>({
        method: 'POST',
        path: hasMfaToken ? '/auth/mfa/passkey/options' : '/auth/passkey/options',
        body: hasMfaToken ? { mfaToken: body['mfaToken'] } : {},
        forward: forwardedFrom(request),
      });

      // Handed straight to `navigator.credentials`. Not reshaped: the two
      // options schemas in `@jeiger/contracts` are deliberately loose because
      // WebAuthn L3 keeps adding fields, and stripping an unknown one would
      // break the browser call rather than catch a bug.
      return NextResponse.json(options, { headers: { 'Cache-Control': 'no-store' } });
    }

    const session = AuthSessionResponseSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: hasMfaToken ? '/auth/mfa/passkey/verify' : '/auth/passkey/verify',
        body,
        forward: forwardedFrom(request),
      }),
    );

    const viewer = await writeSession(session);
    return NextResponse.json({ user: viewer }, { headers: { 'Cache-Control': 'no-store' } });
  });
}
