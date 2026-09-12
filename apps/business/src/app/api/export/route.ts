/**
 * `GET /api/export?businessId=…` — the listing's own data, as a JSON download.
 *
 * ## What this is, and what it is not
 *
 * It is a **composition of reads this account is already allowed to make**: the
 * listing, its hours and closures, its service area, its products, its team,
 * its verifications and its reviews, each fetched through the same
 * permission-scoped route the corresponding screen uses. Nothing here can see
 * anything a screen could not.
 *
 * It is **not** `AUTH-8`'s GDPR export. That is a person's data across every
 * store, assembled by `DataRightsRegistry` in a worker and delivered as a
 * signed link, because it spans Cassandra and Redis and takes minutes. This is
 * the business's own records — what a shop owner means when they ask for "our
 * data" — and it is small enough to build in a request. `GET /me/account/export`
 * is still there for the other thing.
 *
 * ## Why a route handler rather than a Server Action
 *
 * An action returns a value to a React tree; this returns a *file*, with a
 * `Content-Disposition` the browser acts on. There is no way to make a Server
 * Action produce a download without a second round trip through a route
 * handler, so it is one round trip through a route handler.
 *
 * ## It is a GET and carries no CSRF token
 *
 * It mutates nothing. `SameSite=Lax` means a cross-site *navigation* does carry
 * the session cookie, which is why every read here is scoped at the API to a
 * business the caller works at — a link somebody is tricked into clicking
 * downloads their own data to their own machine, which is not an attack.
 */

import { NextResponse } from 'next/server';

import { unguarded } from '@/lib/server/bff';
import {
  closures,
  businessDetail,
  schedule,
  serviceArea,
  verifications,
} from '@/lib/server/business';
import { gallery } from '@/lib/server/media';
import { products } from '@/lib/server/products';
import { reviews } from '@/lib/server/reviews';
import { team } from '@/lib/server/team';
import { membership } from '@/lib/server/memberships';

export async function GET(request: Request): Promise<NextResponse> {
  return unguarded(async () => {
    const businessId = new URL(request.url).searchParams.get('businessId') ?? '';

    /*
     * The membership check is what makes the `businessId` in the query string
     * safe: an id the caller does not work at answers 404, the same answer a
     * made-up uuid gets, so this cannot be used to probe for listings.
     */
    const mine = await membership(businessId);
    if (mine === undefined) {
      return NextResponse.json(
        { code: 'not_found', message: 'No such business.', fieldErrors: [] },
        { status: 404, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const [
      detail,
      hours,
      closureRows,
      area,
      productPage,
      roster,
      verificationRows,
      photos,
      reviewPage,
    ] = await Promise.all([
      businessDetail(businessId),
      schedule(businessId),
      closures(businessId),
      serviceArea(businessId),
      products(businessId, { limit: 500 }),
      team(businessId),
      verifications(businessId),
      gallery(businessId, 500),
      reviews(businessId, 200),
    ]);

    /*
     * A section the caller may not read becomes `null` rather than failing the
     * export. A Manager has no `permission.team.manage`, so their export has no
     * roster — and an export that refused entirely because one of nine reads
     * was forbidden would be an export only an Owner could ever produce.
     */
    const body = {
      exportedAt: new Date().toISOString(),
      business: unwrap(detail),
      hours: unwrap(hours),
      closures: unwrap(closureRows),
      serviceArea: unwrap(area),
      products: unwrap(productPage),
      team: unwrap(roster),
      verifications: unwrap(verificationRows),
      photos: unwrap(photos),
      reviews: unwrap(reviewPage),
    };

    const filename = `jeiger-${mine.slug}-${new Date().toISOString().slice(0, 10)}.json`;

    return new NextResponse(JSON.stringify(body, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        // Quoted, and the slug is `[a-z0-9-]` by construction — so there is no
        // header-injection surface in the name.
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store, private',
      },
    });
  });
}

/** A read that failed becomes `null`; the reason is not published. */
function unwrap<T>(result: { ok: true; data: T } | { ok: false }): T | null {
  return result.ok ? result.data : null;
}
