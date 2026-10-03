/**
 * `GET /api/calls/:callId` — one call as it now stands (`SOC-3`; TASK-104b).
 *
 * `CallProvider`'s ask when the ring or the cap has passed and the stream has
 * not said what happened — the stream may be the thing that broke. A read, so
 * asking cannot hang up a call the callee answered a second before the ring
 * ran out (pressing end to find out would have). The API settles a lapsed ring
 * or cap on touch, so the answer is the call's real state.
 *
 * A named route, not a proxy (the room-token route's shape): a party's own
 * call, a stranger gets the API's 404 mirrored back. No CSRF token — a `GET`
 * that changes nothing the caller could not change by loading the page — but
 * same-origin is checked, so another site cannot read it with credentials.
 */

import { NextResponse } from 'next/server';
import { IdSchema } from '@jeiger/contracts';

import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom, unguarded } from '@/lib/server/bff';
import { assertSameOrigin } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

export async function GET(
  request: Request,
  context: { readonly params: Promise<{ callId: string }> },
): Promise<NextResponse> {
  return unguarded(async () => {
    await assertSameOrigin();
    const { callId } = await context.params;
    if (!IdSchema.safeParse(callId).success) {
      return NextResponse.json({ message: 'There is no such call.' }, { status: 404 });
    }
    const response = await rawApiFetch({
      path: `/calls/${encodeURIComponent(callId)}`,
      accessToken: await accessToken(),
      forward: forwardedFrom(request),
    });
    return new NextResponse(await response.text(), {
      status: response.status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store, private' },
    });
  });
}
