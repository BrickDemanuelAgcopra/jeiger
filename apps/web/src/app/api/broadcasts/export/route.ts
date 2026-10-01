/**
 * `GET /api/broadcasts/export?subjectType&subjectId&audience` — §32's
 * "Mailchimp-style export" as a file (`NOT-1`; P88d over P88a's
 * `GET /broadcasts/audience/export`).
 *
 * Relayed rather than linked because the browser never holds the token that
 * proves who is asking, and the API decides per caller (the flag, then the
 * owner's rule). The body is passed through as the API wrote it — `text/csv`,
 * every cell already made inert for a spreadsheet, and **no addresses**
 * (PRD §12 q692) — with `no-store`, because it is a list of people.
 *
 * A refusal is a sentence rather than a JSON envelope: this is a link a person
 * clicked, and what they see is whatever the browser renders.
 */

import { NextResponse } from 'next/server';
import {
  BROADCAST_AUDIENCE_KINDS,
  BROADCAST_SUBJECT_TYPES,
  IdSchema,
  broadcastAudienceAllowed,
} from '@jeiger/contracts';
import { z } from 'zod';

import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom, unguarded } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

const QuerySchema = z.object({
  subjectType: z.enum(BROADCAST_SUBJECT_TYPES),
  subjectId: IdSchema,
  audience: z.enum(BROADCAST_AUDIENCE_KINDS).exclude(['custom', 'segment']),
});

/** What the person reads when the file is refused. */
const REFUSED: Readonly<Record<number, string>> = {
  401: 'Your session has ended. Sign in again, then download the file.',
  403: 'This audience cannot be exported: broadcasts are switched off here, or it is not yours to export.',
  404: 'There is nothing here to export.',
  422: 'This audience is larger than one export carries.',
};

function plain(status: number, message: string): NextResponse {
  return new NextResponse(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function GET(request: Request): Promise<NextResponse> {
  return unguarded(async () => {
    const url = new URL(request.url);
    const parsed = QuerySchema.safeParse(Object.fromEntries(url.searchParams));
    if (
      !parsed.success ||
      !broadcastAudienceAllowed(parsed.data.subjectType, parsed.data.audience)
    ) {
      return plain(404, REFUSED[404] as string);
    }
    const token = await accessToken();
    if (token === undefined) return plain(401, REFUSED[401] as string);

    const response = await rawApiFetch({
      path: `/broadcasts/audience/export?${new URLSearchParams(parsed.data).toString()}`,
      accessToken: token,
      forward: forwardedFrom(request),
    });
    if (!response.ok) {
      const message = REFUSED[response.status];
      return message === undefined
        ? plain(502, 'The export could not be produced. Please try again.')
        : plain(response.status, message);
    }

    const { subjectType, subjectId, audience } = parsed.data;
    return new NextResponse(await response.text(), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        // Named here from validated parts, never echoed from the API's header.
        'Content-Disposition': `attachment; filename="${subjectType}-${subjectId}-${audience}.csv"`,
        'Cache-Control': 'no-store, private',
      },
    });
  });
}
