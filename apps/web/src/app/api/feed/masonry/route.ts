/**
 * `GET /api/feed/masonry` — the next page of the home feed (`HOME-1`, PDD §7).
 *
 * ## Why the feed pages through the BFF rather than calling the API directly
 *
 * `GET /feed/masonry` is `@Public()` and the CSP already allows the API origin
 * in `connect-src`, so the browser *could* fetch it. It must not, for one
 * reason: the page carries `actions` — this caller's `can()` availability for
 * every card action — and resolving that needs the access token, which lives in
 * an `HttpOnly` cookie and never reaches script. A direct call would page
 * anonymously and quietly hide Like, Wishlist and Create Event from a signed-in
 * visitor on every page but the first.
 *
 * ## No CSRF, because it mutates nothing
 *
 * The same reasoning as `/api/v1/me/can`: a GET that spends nothing needs no
 * token. Card *actions* are a different route and they do carry one.
 *
 * ## A disabled feed answers 200 with an empty page
 *
 * `masonry_home_v2` off is not an error — the API's own Swagger says to render
 * the v1 home page rather than one — and the client half of that is an infinite
 * scroller that stops rather than one that shows an error under the last card.
 * `lib/server/feed.ts` holds the same rule for the server render.
 */

import { NextResponse } from 'next/server';

import { unguarded } from '@/lib/server/bff';
import { FEED_DISABLED, masonryPage } from '@/lib/server/feed';
import { viewerStateFor } from '@/lib/server/viewer-state';

/** Matches `MasonryQueryDto`. A larger page is refused rather than silently capped. */
const MAX_LIMIT = 60;

export async function GET(request: Request): Promise<NextResponse> {
  return unguarded(async () => {
    const params = new URL(request.url).searchParams;

    const limitParam = params.get('limit');
    const limit = limitParam === null ? undefined : Number(limitParam);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)) {
      return NextResponse.json(
        {
          code: 'validation_failed',
          message: `limit must be a whole number from 1 to ${MAX_LIMIT}.`,
          fieldErrors: [{ path: 'limit', code: 'out_of_range', message: 'Out of range.' }],
        },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const page = await masonryPage({
      cursor: params.get('cursor') ?? undefined,
      limit,
      categoryId: params.get('categoryId') ?? undefined,
    });

    if (page === FEED_DISABLED) {
      return NextResponse.json(
        { items: [], nextCursor: null, hasMore: false, disabled: true },
        { status: 200, headers: { 'Cache-Control': 'no-store, private' } },
      );
    }

    // TASK-182 (q1292): this page's viewer state, one call, read with the
    // session; `null` signed out or when it could not be read.
    const viewer = await viewerStateFor(page.items.map((item) => item.productId));

    return NextResponse.json(
      { ...page, viewer },
      {
        status: 200,
        // Personalised by `actions` and ordered by a per-region daily seed, so
        // nothing in front of this pod may hold it.
        headers: { 'Cache-Control': 'no-store, private' },
      },
    );
  });
}
