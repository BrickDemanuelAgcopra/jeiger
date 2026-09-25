/**
 * `GET /api/analytics/export?subject=business|group&id=…&from=…&to=…` — a
 * business's or a group's analytics as a CSV (P89 · TASK-089b; §34 organizer
 * "exports", §39 "analytics & data tools").
 *
 * The console's own gate first — the account holds the dashboard's permission
 * **at this subject** (`permission.business.analytics` at the business,
 * `permission.group.analytics` at the group), re-read from `/me/businesses` or
 * `/me/groups`, so an id somebody does not work at answers the same 404 as a
 * made-up one — then the API's, which asks the permission again **and**
 * `@Requires('analytics.pro')`. The file is passed through as the API wrote it.
 *
 * The page draws the link only where `can('analytics.pro')` allows it, so a 403
 * here is the window where the decision changed between the page and the click;
 * it is answered with a sentence rather than the API's JSON.
 *
 * A GET with no CSRF token, for the listing export's reason: it mutates
 * nothing, and a link somebody is tricked into clicking downloads figures they
 * may already read to their own machine.
 */

import { NextResponse } from 'next/server';
import { IdSchema, IsoDateSchema } from '@jeiger/contracts';

import { isExportSubject } from '@/lib/analytics-view';
import { can } from '@/lib/membership';
import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom, unguarded } from '@/lib/server/bff';
import { requireGroupPermission } from '@/lib/server/groups';
import { membership } from '@/lib/server/memberships';
import { accessToken } from '@/lib/server/session';

function plain(status: number, message: string): NextResponse {
  return new NextResponse(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

const NOTHING = 'There is nothing here to export.';
const SIGNED_OUT = 'Your session has ended. Sign in again, then download the file.';

type Allowed =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly response: NextResponse };

async function allowBusiness(businessId: string): Promise<Allowed> {
  const token = await accessToken();
  if (token === undefined) return { ok: false, response: plain(401, SIGNED_OUT) };
  const mine = await membership(businessId);
  if (!can(mine, 'permission.business.analytics')) {
    return { ok: false, response: plain(404, NOTHING) };
  }
  return { ok: true, token };
}

async function allowGroup(groupId: string): Promise<Allowed> {
  const allowed = await requireGroupPermission(groupId, 'permission.group.analytics');
  if (allowed.ok) return { ok: true, token: allowed.token };
  return {
    ok: false,
    response: allowed.reason === 'unauthenticated' ? plain(401, SIGNED_OUT) : plain(404, NOTHING),
  };
}

export async function GET(request: Request): Promise<NextResponse> {
  return unguarded(async () => {
    const params = new URL(request.url).searchParams;
    const subject = params.get('subject');
    const id = params.get('id') ?? '';
    const from = params.get('from') ?? '';
    const to = params.get('to') ?? '';
    if (
      !isExportSubject(subject) ||
      !IdSchema.safeParse(id).success ||
      !IsoDateSchema.safeParse(from).success ||
      !IsoDateSchema.safeParse(to).success
    ) {
      return plain(404, NOTHING);
    }

    const allowed = subject === 'business' ? await allowBusiness(id) : await allowGroup(id);
    if (!allowed.ok) return allowed.response;

    const base = subject === 'business' ? 'businesses' : 'groups';
    const response = await rawApiFetch({
      path: `/${base}/${encodeURIComponent(id)}/analytics/export?${new URLSearchParams({ from, to }).toString()}`,
      accessToken: allowed.token,
      forward: forwardedFrom(request),
    });
    if (!response.ok) {
      if (response.status === 403) {
        return plain(403, 'Exporting analytics is not part of your current plan.');
      }
      if (response.status === 400) return plain(400, 'That range cannot be exported.');
      return plain(502, 'The export could not be produced. Please try again.');
    }

    return new NextResponse(await response.text(), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${subject}-${id}-analytics-${from}-${to}.csv"`,
        'Cache-Control': 'no-store, private',
      },
    });
  });
}
