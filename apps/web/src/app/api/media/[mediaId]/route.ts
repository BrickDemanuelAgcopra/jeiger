/**
 * `GET /api/media/:mediaId` — one media item, with its variants' URLs (P72).
 *
 * A voice note's audio is private: `GET /media/:id` answers a short-TTL
 * `signedUrl` for a participant of the conversation it belongs to and 404 for
 * anybody else. The thread asks here when a voice bubble is played (and again
 * while the item is still `pending` transcoding), because the signed URL expires
 * and a server-rendered one would be stale by the time somebody presses play.
 *
 * The answer is parsed with `MediaViewSchema` and passed through; this handler
 * never builds a URL.
 */

import { NextResponse } from 'next/server';
import { IdSchema, MediaViewSchema } from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { errorResponse, forwardedFrom, unguarded } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

export async function GET(
  request: Request,
  { params }: { readonly params: Promise<{ mediaId: string }> },
): Promise<NextResponse> {
  return unguarded(async () => {
    const { mediaId } = await params;
    if (!IdSchema.safeParse(mediaId).success) {
      return errorResponse(
        new ApiError(404, { code: 'not_found', message: 'No such media.', fieldErrors: [] }),
      );
    }
    const token = await accessToken();
    const media = MediaViewSchema.parse(
      await apiFetch<unknown>({
        path: `/media/${mediaId}`,
        accessToken: token,
        forward: forwardedFrom(request),
      }),
    );
    return NextResponse.json(media, { headers: { 'Cache-Control': 'no-store, private' } });
  });
}
