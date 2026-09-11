/**
 * `GET /api/search` — the next page of results (`SRCH-1`, feature map §5
 * "infinite scroll").
 *
 * The first page is server-rendered, so this exists only for scrolling and for
 * the filter panel's live result count. It forwards the query string verbatim
 * — the URL vocabulary is the API's own (`lib/search-params.ts`) — and parses
 * the answer through the shared schema on the way back.
 *
 * ## Through the BFF even though the API route is public
 *
 * Unlike the feed, nothing here is personalised, so this is not about a token.
 * It is about the error shape: `apiFetch` turns every failure into the shared
 * `ErrorEnvelope`, and a scroller that had to handle both that and a raw
 * network error would handle one of them badly. It also keeps the browser
 * talking to one origin, which is what makes the CSP's `connect-src` narrow.
 *
 * No CSRF: a search mutates nothing.
 */

import { NextResponse } from 'next/server';

import { unguarded } from '@/lib/server/bff';
import { searchParamsToQuery } from '@/lib/search-params';
import { search } from '@/lib/server/search';

export async function GET(request: Request): Promise<NextResponse> {
  return unguarded(async () => {
    const params = new URL(request.url).searchParams;

    // Re-parsed here rather than forwarded blind: this is a public endpoint on
    // this app's own origin, and the shrink-on-invalid behaviour is what turns
    // a hand-edited parameter into a broader search instead of a 400 the
    // scroller cannot recover from.
    const { query, attributes, ignored } = searchParamsToQuery(params);
    const results = await search({ query, attributes });

    return NextResponse.json(
      { ...results, ignored },
      {
        status: 200,
        /*
         * `SRCH-5` rather than privacy: sponsored slots are pinned to the first
         * page and are effective-dated, so a shared cache holding this would
         * keep serving a placement after its schedule ended.
         */
        headers: { 'Cache-Control': 'no-store' },
      },
    );
  });
}
