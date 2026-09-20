/**
 * `GET /api/search/suggest` — the suggestion panel's live source (`SRCH-2`).
 *
 * The field asks as somebody types, so this has to be reachable from the
 * browser; the first page of a search is server-rendered and its suggestions
 * are not, because a suggestion for a prefix nobody has typed yet is nothing.
 *
 * ## Through the BFF even though the API route is public
 *
 * `/api/search`'s reason, unchanged: `apiFetch` turns every failure into the
 * shared envelope, and a panel that had to handle both that and a raw network
 * error would handle one of them badly. It also keeps the browser talking to
 * one origin, which is what keeps the CSP's `connect-src` narrow.
 *
 * No CSRF: a suggestion mutates nothing. No session either — the API route is
 * `@Public()` and the list is the same for everybody in a region, which is the
 * design `search_query_stats` has (it carries no account id at all, PRD §12
 * q67). Sending a token would attach a person to a prefix for no gain.
 *
 * `no-store`, because a shared cache holding a prefix→suggestions pair would
 * keep serving a phrase after an administrator raised the floor or the PII
 * scrubber was fixed (PRD §12 q578 is exactly such a fix waiting to happen).
 */

import { NextResponse } from 'next/server';

import { unguarded } from '@/lib/server/bff';
import { suggest } from '@/lib/server/search';

export async function GET(request: Request): Promise<NextResponse> {
  return unguarded(async () => {
    const prefix = new URL(request.url).searchParams.get('q') ?? '';

    // Bounded here as well as at the API: `q` is `@Length(1, 200)` there, and a
    // longer one would be a 400 the panel cannot recover from. An empty or
    // over-long prefix is simply no suggestions.
    const answer = prefix.length > 200 ? { suggestions: [] } : await suggest(prefix);

    return NextResponse.json(answer, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  });
}
