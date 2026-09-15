/**
 * `GET /api/events/:eventId/calendar.ics` — "add to calendar" as a file
 * (`EVT-9`, feature map §11 ".ics"), relayed to the API's
 * `GET /events/:eventId/calendar.ics`.
 *
 * Relayed rather than linked because the API decides by viewer: a private or
 * Date Event's `.ics` is only for somebody who may see the event, and the
 * browser never holds the token that proves it. The body is streamed back as
 * the API wrote it — an RFC 5545 VCALENDAR — with `no-store`, because it can
 * carry an online link the viewer is entitled to.
 */

import { NextResponse } from 'next/server';
import { IdSchema } from '@jeiger/contracts';

import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom, unguarded } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

export async function GET(
  request: Request,
  context: { readonly params: Promise<{ eventId: string }> },
): Promise<NextResponse> {
  return unguarded(async () => {
    const { eventId } = await context.params;
    if (!IdSchema.safeParse(eventId).success) {
      return new NextResponse('Not found', { status: 404 });
    }

    const response = await rawApiFetch({
      path: `/events/${encodeURIComponent(eventId)}/calendar.ics`,
      accessToken: await accessToken(),
      forward: forwardedFrom(request),
    });
    if (!response.ok) {
      return new NextResponse('Not found', { status: response.status === 404 ? 404 : 502 });
    }

    return new NextResponse(await response.text(), {
      status: 200,
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': `attachment; filename="event-${eventId}.ics"`,
        'Cache-Control': 'no-store, private',
      },
    });
  });
}
