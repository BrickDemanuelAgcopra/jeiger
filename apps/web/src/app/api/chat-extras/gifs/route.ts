/**
 * `GET /api/chat-extras/gifs?q=` — GIF search for the chat composer (P72 over
 * P71's `GET /chat-extras/gifs`).
 *
 * The provider key stays on the API and the provider never sees the person
 * (PRD §12 q422); this route only forwards the query with the session and
 * parses the answer with `GifSearchResultSchema`, so the browser renders URLs
 * the server resolved and never one it built.
 */

import { NextResponse } from 'next/server';
import { GifSearchResultSchema } from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { errorResponse, forwardedFrom, unguarded } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

export async function GET(request: Request): Promise<NextResponse> {
  return unguarded(async () => {
    const q = new URL(request.url).searchParams.get('q')?.trim() ?? '';
    if (q.length === 0 || q.length > 100) {
      return errorResponse(
        new ApiError(400, {
          code: 'validation_failed',
          message: 'Type something to search for.',
          fieldErrors: [],
        }),
      );
    }
    const result = GifSearchResultSchema.parse(
      await apiFetch<unknown>({
        path: `/chat-extras/gifs?${new URLSearchParams({ q }).toString()}`,
        accessToken: await accessToken(),
        forward: forwardedFrom(request),
      }),
    );
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store, private' } });
  });
}
