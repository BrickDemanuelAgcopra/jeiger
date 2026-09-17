/**
 * `GET /api/games/:gameId/room-token` — a fresh room JWT for a re-join
 * (`RPS-2`, PDD §9.2; P62 · TASK-062).
 *
 * The browser holds no session token, so it cannot ask the API itself. The
 * page fetches the first token server-side; this route exists for the join
 * after that one — a room rebuilt on another pod, a socket the SDK gave up
 * on, a tab left open past the token's five minutes.
 *
 * A named route, not a proxy (see `/api/v1/me/can`): it hands the caller
 * exactly one credential, for exactly one game the API has already decided
 * they are in, and a stranger gets the API's 404 mirrored back.
 *
 * No CSRF token: a `GET` that mints a credential the caller could already
 * obtain by loading the page. Same-origin is still checked, so another site's
 * script cannot read the token through a credentialed fetch.
 */

import { NextResponse } from 'next/server';

import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom, unguarded } from '@/lib/server/bff';
import { assertSameOrigin } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

export async function GET(
  request: Request,
  context: { readonly params: Promise<{ gameId: string }> },
): Promise<NextResponse> {
  return unguarded(async () => {
    await assertSameOrigin();
    const { gameId } = await context.params;
    const response = await rawApiFetch({
      path: `/games/${encodeURIComponent(gameId)}/room-token`,
      accessToken: await accessToken(),
      forward: forwardedFrom(request),
    });
    // Mirrored with its status intact, as `/api/v1/me/can` does.
    return new NextResponse(await response.text(), {
      status: response.status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store, private' },
    });
  });
}
