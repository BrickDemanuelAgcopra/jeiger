/**
 * `GET /api/events/:eventId/invitee-suggestions?q=` — the invitee picker's
 * search (TASK-170 · `EVT-11`; PRD §12 q1266).
 *
 * The participants form asks this as the organizer types, the way the Theme
 * box asks `/api/products/search` (TASK-135). A named route, not a proxy: the
 * session goes with it because the list is the organizer's (the API answers a
 * 404 to anybody who may not change the event, mirrored back). No CSRF token —
 * a `GET` that changes nothing — but same-origin is checked, so another site
 * cannot read somebody's friends with their cookie.
 */

import { NextResponse } from 'next/server';
import { IdSchema, INVITEE_QUERY_MAX_LENGTH } from '@jeiger/contracts';

import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom, unguarded } from '@/lib/server/bff';
import { assertSameOrigin } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

export async function GET(
  request: Request,
  context: { readonly params: Promise<{ eventId: string }> },
): Promise<NextResponse> {
  return unguarded(async () => {
    await assertSameOrigin();
    const { eventId } = await context.params;
    if (!IdSchema.safeParse(eventId).success) {
      return NextResponse.json({ message: 'There is no such event.' }, { status: 404 });
    }
    const q = (new URL(request.url).searchParams.get('q') ?? '')
      .trim()
      .slice(0, INVITEE_QUERY_MAX_LENGTH);
    const query = q.length === 0 ? '' : `?${new URLSearchParams({ q }).toString()}`;
    const response = await rawApiFetch({
      path: `/events/${encodeURIComponent(eventId)}/invitee-suggestions${query}`,
      accessToken: await accessToken(),
      forward: forwardedFrom(request),
    });
    return new NextResponse(await response.text(), {
      status: response.status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store, private' },
    });
  });
}
