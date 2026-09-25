/**
 * `GET /api/broadcasts/export?groupId=…` — a group's active members as a CSV,
 * §32's "Mailchimp-style export" (`NOT-1`; P88d over P88a's
 * `GET /broadcasts/audience/export`).
 *
 * The console's own gate first — the account holds `permission.group.broadcast`
 * **at this group**, re-read from `GET /me/groups`, so an id somebody does not
 * organize answers the same 404 as a made-up one — and then the API's, which
 * asks the flag and the same permission again. The file is passed through as
 * the API wrote it: every cell inert for a spreadsheet and **no addresses**
 * (PRD §12 q692).
 *
 * A GET with no CSRF token, for the listing export's reason: it mutates
 * nothing, and a link somebody is tricked into clicking downloads a list they
 * may already read to their own machine.
 */

import { NextResponse } from 'next/server';
import { IdSchema } from '@jeiger/contracts';

import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom, unguarded } from '@/lib/server/bff';
import { requireGroupPermission } from '@/lib/server/groups';

function plain(status: number, message: string): NextResponse {
  return new NextResponse(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function GET(request: Request): Promise<NextResponse> {
  return unguarded(async () => {
    const groupId = new URL(request.url).searchParams.get('groupId') ?? '';
    if (!IdSchema.safeParse(groupId).success) return plain(404, 'There is nothing here to export.');

    const allowed = await requireGroupPermission(groupId, 'permission.group.broadcast');
    if (!allowed.ok) {
      return allowed.reason === 'unauthenticated'
        ? plain(401, 'Your session has ended. Sign in again, then download the file.')
        : plain(404, 'There is nothing here to export.');
    }

    const query = new URLSearchParams({
      subjectType: 'group',
      subjectId: groupId,
      audience: 'members',
    });
    const response = await rawApiFetch({
      path: `/broadcasts/audience/export?${query.toString()}`,
      accessToken: allowed.token,
      forward: forwardedFrom(request),
    });
    if (!response.ok) {
      if (response.status === 403) {
        return plain(403, 'The member list cannot be exported: broadcasts are switched off here.');
      }
      if (response.status === 422) {
        return plain(422, 'This group is larger than one export carries.');
      }
      return plain(502, 'The export could not be produced. Please try again.');
    }

    return new NextResponse(await response.text(), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="group-${groupId}-members.csv"`,
        'Cache-Control': 'no-store, private',
      },
    });
  });
}
