/**
 * `GET /api/v1/me/can?keys=…` — the one endpoint the entitlement SDK targets
 * from the browser (`PLAN-2`, PDD §6).
 *
 * ## Why the path mirrors the API's exactly
 *
 * `createEntitlementClient` builds its URL as `${baseUrl}/me/can`. Giving the
 * browser `baseUrl: '/api/v1'` means the same SDK — the same batching, the same
 * coalescing, the same 30-second memo, the same `gateOutcome` — runs unchanged
 * on the client and on the server. The alternative is a second client with its
 * own path, which is a second thing that can disagree with the resolver.
 *
 * ## It is a named route, not a catch-all proxy
 *
 * There is no `[...path]` handler in this app and there should not be one. A
 * blanket proxy that attached the session token to any path a client asked for
 * would hand the browser the entire authenticated API surface — including
 * `/admin/*` — with this app's credentials. Every BFF route here is written out
 * because writing it out is what makes the surface reviewable.
 *
 * ## No CSRF, because it mutates nothing
 *
 * `/me/can` is explicitly non-consuming on the API side: "It never consumes.
 * `canAll` does not take the option, so this is a property of the method rather
 * than of the call site." A GET that spends nothing needs no token.
 */

import { NextResponse } from 'next/server';

import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom, unguarded } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

/** `CanQuerySchema` allows at most 50; the SDK chunks to the same number. */
const MAX_KEYS = 50;

/** The subjects `GET /me/can` takes, in the order the SDK sends them. */
const SUBJECT_PARAMS = ['businessId', 'groupId', 'networkId'] as const;

export async function GET(request: Request): Promise<NextResponse> {
  return unguarded(async () => {
    const params = new URL(request.url).searchParams;
    const keys = params.get('keys') ?? '';
    // ADR-176, ADR-177: the business, group or network a console page acts on.
    // Passed through as it came; the API validates it (at most one) and honours
    // it only for a member holding the key's route permission there.
    const subject = SUBJECT_PARAMS.flatMap((name) => {
      const id = params.get(name);
      return id === null ? [] : [`&${name}=${encodeURIComponent(id)}`];
    }).join('');

    // Bounded here as well as on the API, so a client cannot make this pod
    // build a 10 000-key query string before the API refuses it.
    if (keys.split(',').filter((key) => key.length > 0).length > MAX_KEYS) {
      return NextResponse.json(
        {
          code: 'validation_failed',
          message: `At most ${MAX_KEYS} keys may be resolved at once.`,
          fieldErrors: [],
        },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const token = await accessToken();
    const response = await rawApiFetch({
      path: `/me/can?keys=${encodeURIComponent(keys)}${subject}`,
      accessToken: token,
      forward: forwardedFrom(request),
    });

    const body = await response.text();

    return new NextResponse(body, {
      status: response.status,
      headers: {
        'Content-Type': 'application/json',
        /*
         * Never cached by anything in front of this pod. A decision is
         * per-account by construction, and a shared cache holding one would
         * answer one person's entitlements for another — the worst possible
         * caching bug. The SDK's own 30-second in-memory memo is per client and
         * is where the round-trip saving actually comes from.
         */
        'Cache-Control': 'no-store, private',
      },
    });
  });
}
