/**
 * `GET /api/analytics/export?dashboard=…&from=…&to=…[&subjectId=…]` — one §40
 * Analytics dashboard as a CSV (P89 · TASK-089c · `ANA-1`).
 *
 * The API's `GET /admin/analytics/dashboards/:dashboard/export` asks
 * `permission.analytics.view` itself; this route adds only the session (the
 * access token lives in an `HttpOnly` cookie) and passes the file through as
 * the API wrote it. Every query value is checked against a closed list or a
 * shape before it reaches the API, so nothing an operator pastes into the
 * address bar becomes part of an upstream path.
 *
 * A GET with no CSRF token, for the reason every export here gives: it changes
 * nothing, and a link somebody is tricked into clicking downloads figures they
 * may already read to their own machine.
 */

import { NextResponse } from 'next/server';
import { IdSchema, IsoDateSchema } from '@jeiger/contracts';

import { isAdminDashboard } from '@/lib/analytics-consoles';
import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom, unguarded } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

function plain(status: number, message: string): NextResponse {
  return new NextResponse(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function GET(request: Request): Promise<NextResponse> {
  return unguarded(async () => {
    const params = new URL(request.url).searchParams;
    const dashboard = params.get('dashboard') ?? '';
    const from = params.get('from') ?? '';
    const to = params.get('to') ?? '';
    const subjectId = params.get('subjectId');
    if (
      !isAdminDashboard(dashboard) ||
      !IsoDateSchema.safeParse(from).success ||
      !IsoDateSchema.safeParse(to).success ||
      (subjectId !== null && !IdSchema.safeParse(subjectId).success)
    ) {
      return plain(404, 'There is nothing here to export.');
    }

    const token = await accessToken();
    if (token === undefined) {
      return plain(401, 'Your session has ended. Sign in again, then download the file.');
    }

    const query = new URLSearchParams({ from, to });
    if (subjectId !== null) query.set('subjectId', subjectId);
    const response = await rawApiFetch({
      path: `/admin/analytics/dashboards/${dashboard}/export?${query.toString()}`,
      accessToken: token,
      forward: forwardedFrom(request),
    });
    if (!response.ok) {
      if (response.status === 403) {
        return plain(403, 'Exporting analytics needs permission.analytics.view.');
      }
      if (response.status === 400) return plain(400, 'That range cannot be exported.');
      return plain(502, 'The export could not be produced. Please try again.');
    }

    const suffix = subjectId === null ? '' : `-${subjectId}`;
    return new NextResponse(await response.text(), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="analytics-${dashboard}${suffix}-${from}-${to}.csv"`,
        'Cache-Control': 'no-store, private',
      },
    });
  });
}
