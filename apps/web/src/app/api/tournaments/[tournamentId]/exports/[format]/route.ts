/**
 * `GET /api/tournaments/:tournamentId/exports/:format` — a tournament's results
 * as a rating body's import file (TASK-248d, `TRN-12`, PRD §12 q1451, q1452),
 * relayed to the API's `GET /tournaments/:id/exports/{dupr|usatt}`.
 *
 * The API decides everything: who may download it (the organizer or a
 * director), whether `tournament_rating_exports` is on, which sport the format
 * is for, and what is in it (final, played results only; cells inert for a
 * spreadsheet). This route only carries the session the browser cannot, names
 * the file from the validated id and format, and words a refusal.
 */

import { NextResponse } from 'next/server';
import { IdSchema } from '@jeiger/contracts';

import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom, unguarded } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

const FORMATS = new Set(['dupr', 'usatt']);

const REFUSED: Readonly<Record<number, string>> = {
  401: 'Your session has ended. Sign in again, then download the file.',
  403: 'Rating files are not open to you here.',
  404: 'There is no tournament of yours here to export.',
  422: 'This file is not made for this tournament’s sport.',
};

function plain(status: number, message: string): NextResponse {
  return new NextResponse(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function GET(
  request: Request,
  context: { readonly params: Promise<{ tournamentId: string; format: string }> },
): Promise<NextResponse> {
  return unguarded(async () => {
    const { tournamentId, format } = await context.params;
    if (!IdSchema.safeParse(tournamentId).success || !FORMATS.has(format)) {
      return plain(404, REFUSED[404] as string);
    }
    const token = await accessToken();
    if (token === undefined) return plain(401, REFUSED[401] as string);

    const response = await rawApiFetch({
      path: `/tournaments/${encodeURIComponent(tournamentId)}/exports/${format}`,
      accessToken: token,
      forward: forwardedFrom(request),
    });
    if (!response.ok) {
      const message = REFUSED[response.status];
      return message === undefined
        ? plain(502, 'The file could not be produced. Please try again.')
        : plain(response.status, message);
    }

    return new NextResponse(await response.text(), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        // Named here from the validated id, never echoed from the API's header.
        'Content-Disposition': `attachment; filename="tournament-${tournamentId}-${format}.csv"`,
        'Cache-Control': 'no-store, private',
      },
    });
  });
}
