/**
 * `GET /api/events/:eventId/answers` — an event's registration answers as a
 * CSV (`NET-1`, `RSVP-1`; P100j · TASK-100j; feature map §27 row 3
 * "export/consent permissions"), relayed to the API's
 * `GET /events/:eventId/attendees/answers/export`.
 *
 * The API decides everything: which of the event's roles may download it
 * (`rsvp.answers_export`, the editor by default), whether a sensitive
 * question's column goes on it, and that the cells are inert. This route only
 * carries the session the browser cannot, names the file from the validated
 * id, and words a refusal — a 403 here is the export policy, not a plan.
 */

import { NextResponse } from 'next/server';
import { IdSchema } from '@jeiger/contracts';

import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom, unguarded } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

const REFUSED: Readonly<Record<number, string>> = {
  401: 'Your session has ended. Sign in again, then download the file.',
  403: 'Your role on this event may not download its answers.',
  404: 'There are no answers here to download.',
};

function plain(status: number, message: string): NextResponse {
  return new NextResponse(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function GET(
  request: Request,
  context: { readonly params: Promise<{ eventId: string }> },
): Promise<NextResponse> {
  return unguarded(async () => {
    const { eventId } = await context.params;
    if (!IdSchema.safeParse(eventId).success) return plain(404, REFUSED[404] as string);
    const token = await accessToken();
    if (token === undefined) return plain(401, REFUSED[401] as string);

    const response = await rawApiFetch({
      path: `/events/${encodeURIComponent(eventId)}/attendees/answers/export`,
      accessToken: token,
      forward: forwardedFrom(request),
    });
    if (!response.ok) {
      const message = REFUSED[response.status];
      return message === undefined
        ? plain(502, 'The answers could not be produced. Please try again.')
        : plain(response.status, message);
    }

    return new NextResponse(await response.text(), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        // Named here from the validated id, never echoed from the API's header.
        'Content-Disposition': `attachment; filename="event-${eventId}-answers.csv"`,
        'Cache-Control': 'no-store, private',
      },
    });
  });
}
