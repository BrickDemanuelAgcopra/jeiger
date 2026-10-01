/**
 * `GET /api/broadcasts/export?groupId=…` or `?networkId=…` — a group's active
 * members, or a Pro Network's (each person once across its groups), as a CSV:
 * §32's "Mailchimp-style export", §27's network "member … exports" (`NOT-1`;
 * P88d over P88a's `GET /broadcasts/audience/export`; the network's P100i over
 * P100b/c, q921).
 *
 * The console's own gate first — the account holds `permission.group.broadcast`
 * **at this group or network**, re-read from `GET /me/groups` or
 * `GET /me/networks`, so an id somebody does not organize answers the same 404
 * as a made-up one — and then the API's, which asks the flag and the same
 * permission again. Exactly one of the two ids is read; both, or neither, is
 * the 404. The file is passed through as the API wrote it: every cell inert
 * for a spreadsheet and **no addresses** (PRD §12 q692).
 *
 * A GET with no CSRF token, for the listing export's reason: it mutates
 * nothing, and a link somebody is tricked into clicking downloads a list they
 * may already read to their own machine.
 */

import { NextResponse } from 'next/server';
import { IdSchema } from '@jeiger/contracts';

import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom, unguarded } from '@/lib/server/bff';
import type { ConsoleBroadcastSubject } from '@/lib/broadcast-form';
import { requireGroupPermission } from '@/lib/server/groups';
import { requireNetworkPermission } from '@/lib/server/networks';

function plain(status: number, message: string): NextResponse {
  return new NextResponse(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/** The one subject the query names, or `undefined` for none, both or a malformed id. */
function subjectOf(params: URLSearchParams): ConsoleBroadcastSubject | undefined {
  const groupId = params.get('groupId');
  const networkId = params.get('networkId');
  if ((groupId === null) === (networkId === null)) return undefined;
  const subject =
    groupId === null
      ? { type: 'network' as const, id: networkId ?? '' }
      : { type: 'group' as const, id: groupId };
  return IdSchema.safeParse(subject.id).success ? subject : undefined;
}

async function permitted(
  subject: ConsoleBroadcastSubject,
): Promise<
  { readonly ok: true; readonly token: string } | { readonly ok: false; readonly reason: string }
> {
  return subject.type === 'group'
    ? requireGroupPermission(subject.id, 'permission.group.broadcast')
    : requireNetworkPermission(subject.id, 'permission.group.broadcast');
}

export async function GET(request: Request): Promise<NextResponse> {
  return unguarded(async () => {
    const subject = subjectOf(new URL(request.url).searchParams);
    if (subject === undefined) return plain(404, 'There is nothing here to export.');

    const allowed = await permitted(subject);
    if (!allowed.ok) {
      return allowed.reason === 'unauthenticated'
        ? plain(401, 'Your session has ended. Sign in again, then download the file.')
        : plain(404, 'There is nothing here to export.');
    }

    const query = new URLSearchParams({
      subjectType: subject.type,
      subjectId: subject.id,
      audience: 'members',
    });
    const response = await rawApiFetch({
      path: `/broadcasts/audience/export?${query.toString()}`,
      accessToken: allowed.token,
      forward: forwardedFrom(request),
    });
    if (!response.ok) {
      if (response.status === 404) return plain(404, 'There is nothing here to export.');
      if (response.status === 403) {
        return plain(403, 'The member list cannot be exported: broadcasts are switched off here.');
      }
      if (response.status === 422) {
        return plain(422, `This ${subject.type} is larger than one export carries.`);
      }
      return plain(502, 'The export could not be produced. Please try again.');
    }

    return new NextResponse(await response.text(), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${subject.type}-${subject.id}-members.csv"`,
        'Cache-Control': 'no-store, private',
      },
    });
  });
}
