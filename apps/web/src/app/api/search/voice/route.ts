/**
 * `POST /api/search/voice` — say a search out loud (`SRCH-2`, feature map §5).
 *
 * ## A route handler, not a Server Action, and for `/api/media`'s reason
 *
 * The recording's **bytes** decide what format it is: `apps/api` sniffs magic
 * bytes against `upload.allowed_audio_mime_types` and refuses on that, never
 * on a declared type. A Server Action would carry the file inside React's
 * action payload and re-encode it, so a multipart POST forwarded verbatim is
 * the only shape that keeps the sniff honest.
 *
 * ## It needs a session, and the reason is money rather than privacy
 *
 * `POST /search/voice` is the one route on `SearchController` that is not
 * `@Public()` (PRD §12 q570): a text search is free and cacheable, while a
 * transcription is a per-call vendor charge on a recording nothing can cache,
 * so an anonymous route would be a money faucet with no account to rate-limit.
 * `AiThrottle` bounds it on top. Typing still works signed out, so `SRCH-1` is
 * untouched — and this handler says so in its 401 rather than bouncing to the
 * sign-in page, because the search box beside it still works.
 *
 * ## Nothing is stored, here or there
 *
 * The API transcribes and keeps no audio. This handler holds the bytes for one
 * request and forwards them; there is no upload, no media row and no id.
 *
 * ## Every refusal is the API's own
 *
 * `off` and `unavailable` are 503, `too_large` is 413, an unrecognised format
 * is 415. The panel renders the message; none of them is something this app
 * can fix or should restate, and a recording with no transcript has nothing to
 * search — which is why voice is the one AI call on the search path that
 * refuses rather than degrading to a keyword search (q567).
 */

import { NextResponse } from 'next/server';
import { VoiceSearchResultSchema } from '@jeiger/contracts';

import { ApiError, rawApiFetch } from '@/lib/server/api-client';
import { errorResponse, forwardedFrom, guarded } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

/** A transcription is a vendor round trip; `search.voice.timeoutMs` bounds its half. */
const VOICE_TIMEOUT_MS = 45_000;

export async function POST(request: Request): Promise<NextResponse> {
  return guarded(request, async () => {
    const token = await accessToken();
    if (token === undefined) {
      return NextResponse.json(
        {
          code: 'unauthenticated',
          message: 'Sign in to search by voice. Typing works either way.',
          fieldErrors: [],
        },
        { status: 401, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    let incoming: FormData;
    try {
      incoming = await request.formData();
    } catch {
      return errorResponse(
        new ApiError(400, {
          code: 'validation_failed',
          message: 'That recording could not be read.',
          fieldErrors: [],
        }),
      );
    }

    const audio = incoming.get('audio');
    if (!(audio instanceof File) || audio.size === 0) {
      return NextResponse.json(
        {
          code: 'validation_failed',
          message: 'A recording is required.',
          fieldErrors: [{ path: 'audio', code: 'required', message: 'Record something first.' }],
        },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    /*
     * Rebuilt rather than forwarded whole, for `/api/media`'s reason: the API
     * runs `ValidationPipe` with `forbidNonWhitelisted`, so one stray field
     * from the browser's form would turn every recording into a 400 that looks
     * like a rejected format.
     */
    const outgoing = new FormData();
    outgoing.set('audio', audio, audio.name === '' ? 'recording' : audio.name);

    const response = await rawApiFetch({
      method: 'POST',
      path: '/search/voice',
      rawBody: outgoing,
      accessToken: token,
      forward: forwardedFrom(request),
      timeoutMs: VOICE_TIMEOUT_MS,
    });

    const payload: unknown = await response.json();
    if (!response.ok) {
      // The API's own status and envelope: 413, 415 and 503 each mean something
      // different to the panel, and collapsing them would lose the one piece of
      // advice a reader can act on ("that recording is too long").
      return NextResponse.json(payload, {
        status: response.status,
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    const parsed = VoiceSearchResultSchema.safeParse(payload);
    if (!parsed.success) {
      return errorResponse(
        new ApiError(502, {
          code: 'service_unavailable',
          message: 'That recording could not be understood.',
          fieldErrors: [],
        }),
      );
    }

    return NextResponse.json(parsed.data, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  });
}
