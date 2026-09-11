/**
 * `POST /api/auth/register` — create an account and sign in.
 *
 * Thin, for the reason every BFF route here is thin: the rules live on the API
 * (`AUTH-1` registration availability by country and platform, password policy,
 * CAPTCHA enforcement, the `users_identifier_check` that makes "email *or*
 * phone" a database rule). This handler carries the request across, and turns
 * whatever session comes back into cookies.
 *
 * ## Both registration shapes go through here
 *
 * `POST /auth/register` takes an email and a password; `POST /auth/register/phone`
 * takes a verified OTP challenge. They are one route from the browser's point
 * of view — "make me an account" — and the `path` below is chosen from the body
 * rather than the caller choosing an endpoint, so a client cannot reach the
 * phone route without having gone through the OTP flow that produces a
 * `challengeId`.
 */

import { NextResponse } from 'next/server';
import { AuthSessionResponseSchema } from '@jeiger/contracts';

import { apiFetch, CREDENTIAL_TIMEOUT_MS } from '@/lib/server/api-client';
import { forwardedFrom, guarded, readJsonBody } from '@/lib/server/bff';
import { writeSession } from '@/lib/server/session';

export async function POST(request: Request): Promise<NextResponse> {
  return guarded(request, async () => {
    const body = await readJsonBody(request);

    // A phone registration is the one carrying a verified challenge. Choosing
    // the endpoint from the payload keeps the OTP step from being skippable.
    const isPhone =
      typeof body === 'object' && body !== null && 'challengeId' in body;

    const session = AuthSessionResponseSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: isPhone ? '/auth/register/phone' : '/auth/register',
      timeoutMs: CREDENTIAL_TIMEOUT_MS,
        body,
        forward: forwardedFrom(request),
      }),
    );

    const viewer = await writeSession(session);

    return NextResponse.json(
      { user: viewer },
      { status: 201, headers: { 'Cache-Control': 'no-store' } },
    );
  });
}
