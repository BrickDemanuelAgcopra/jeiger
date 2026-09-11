/**
 * `POST /api/auth/oauth/:provider` — begin a social sign-in (`AUTH-1`).
 *
 * The browser cannot build this URL itself. `POST /auth/oauth/:provider/start`
 * mints the `state` and the PKCE challenge and records them server-side, which
 * is exactly what makes the callback verifiable — a client that assembled the
 * authorize URL would be a client that could be talked into assembling a
 * different one.
 *
 * The provider name is validated against `OAUTH_PROVIDERS` here as well as on
 * the API, so an arbitrary path segment never reaches the upstream URL. It is
 * a closed set of three: "The three providers PRD `AUTH-1` names. Nothing else
 * is offered."
 *
 * ## The callback is not handled here
 *
 * The provider redirects to a URL the API owns, because the callback carries
 * the authorization code and the `state` that must be checked against what was
 * stored — and because `OauthService.start` records the link target *then*,
 * rather than trusting a claim in the callback. "The callback arrives from a
 * browser redirect that may carry no session, and trusting a claim in it would
 * let anyone attach their provider account to somebody else's JEIGER account."
 */

import { NextResponse } from 'next/server';
import { OAUTH_PROVIDERS } from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFrom, guarded } from '@/lib/server/bff';

export async function POST(
  request: Request,
  context: { params: Promise<{ provider: string }> },
): Promise<NextResponse> {
  return guarded(request, async () => {
    // Next 16: route params are async.
    const { provider } = await context.params;

    if (!(OAUTH_PROVIDERS as readonly string[]).includes(provider)) {
      return NextResponse.json(
        { code: 'not_found', message: 'That sign-in method is not available.', fieldErrors: [] },
        { status: 404, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const started = await apiFetch<{ authorizationUrl: string }>({
      method: 'POST',
      path: `/auth/oauth/${provider}/start`,
      body: {},
      forward: forwardedFrom(request),
    });

    return NextResponse.json(started, { headers: { 'Cache-Control': 'no-store' } });
  });
}
