/**
 * `GET /api/data-licensing/release-csv?business=…&licence=…&release=…` — one
 * data release's table as CSV (TASK-106r · `MON-3`; P106d's
 * `…/data-licences/:licenceId/releases/:releaseId/csv`).
 *
 * The console's own gate first — the account holds
 * `permission.business.analytics` **at this business**, re-read from
 * `/me/businesses`, so an id somebody does not work at answers the same 404
 * as a made-up one — then the API's, which asks it again and **records the
 * download** (`data_release_downloads`, ADR-165 §4). The file is passed
 * through as the API wrote it: formula-inert (`dataReleaseCsv`), named after
 * the release's period.
 *
 * A GET with no CSRF token, for the analytics export's reason: it changes no
 * state a person could be tricked into, and the record it leaves names the
 * account that asked.
 */

import { NextResponse } from 'next/server';
import { IdSchema } from '@jeiger/contracts';

import { DATA_LICENSING_READ_PERMISSION } from '@/lib/data-licensing-view';
import { can } from '@/lib/membership';
import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom, unguarded } from '@/lib/server/bff';
import { membership } from '@/lib/server/memberships';
import { accessToken } from '@/lib/server/session';

function plain(status: number, message: string): NextResponse {
  return new NextResponse(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

const NOTHING = 'There is no such release to download.';

export async function GET(request: Request): Promise<NextResponse> {
  return unguarded(async () => {
    const params = new URL(request.url).searchParams;
    const businessId = params.get('business') ?? '';
    const licenceId = params.get('licence') ?? '';
    const releaseId = params.get('release') ?? '';
    if (![businessId, licenceId, releaseId].every((id) => IdSchema.safeParse(id).success)) {
      return plain(404, NOTHING);
    }

    const token = await accessToken();
    if (token === undefined) {
      return plain(401, 'Your session has ended. Sign in again, then download the file.');
    }
    if (!can(await membership(businessId), DATA_LICENSING_READ_PERMISSION)) {
      return plain(404, NOTHING);
    }

    const response = await rawApiFetch({
      path: `/businesses/${encodeURIComponent(businessId)}/data-licences/${encodeURIComponent(licenceId)}/releases/${encodeURIComponent(releaseId)}/csv`,
      accessToken: token,
      forward: forwardedFrom(request),
    });
    if (!response.ok) {
      if (response.status === 404 || response.status === 403) return plain(404, NOTHING);
      return plain(502, 'The file could not be produced. Please try again.');
    }

    const disposition =
      response.headers.get('content-disposition') ?? 'attachment; filename="release.csv"';
    return new NextResponse(await response.text(), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': disposition,
        'Cache-Control': 'no-store, private',
      },
    });
  });
}
