import 'server-only';

/**
 * Finishing a Canva connection, for the two routes Canva's redirect can reach
 * (TASK-177 · `EVT-18`; TASK-234 after Canva's review of Version 2):
 *
 *  - `GET /api/canva/callback`, the registered redirect URI;
 *  - `GET /api/auth/canva/resume`, where the callback sends the browser when
 *    the access token ran out while the person was at Canva signing in. Only a
 *    path under `/api/auth` receives the refresh cookie, so only there can the
 *    session be renewed. Before TASK-234 that case landed on the home page
 *    with nothing said: a reviewer who took fifteen minutes at Canva saw a
 *    connection that "did not work".
 *
 * The code and state are forwarded server-side to `POST /me/canva/callback`
 * and never logged. Every outcome lands on the event the connection started
 * from (the API's answer, or the `jg_canva_event` cookie the connect action
 * set), with `?canva=connected|failed|cancelled` for the form to say so; with
 * no event known it lands on the home page.
 */

import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { CanvaCallbackResultSchema, CanvaCallbackSchema, IdSchema } from '@jeiger/contracts';

import type { CanvaOutcome } from '@/lib/canva-outcome';
import { CANVA_EVENT_COOKIE, CANVA_EVENT_COOKIE_PATH } from '@/lib/cookies';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFrom } from '@/lib/server/bff';

/** The path Canva's redirect is resumed at once the session is renewed. */
export const CANVA_RESUME_PATH = '/api/auth/canva/resume';

/** A relative 303 that keeps the code out of the next request's `Referer`. */
export function land(path: string): NextResponse {
  return new NextResponse(null, {
    status: 303,
    headers: { Location: path, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}

/** The event the connection was started from, from the connect action's cookie. */
export async function startedFrom(): Promise<string | null> {
  const parsed = IdSchema.safeParse((await cookies()).get(CANVA_EVENT_COOKIE)?.value);
  return parsed.success ? parsed.data : null;
}

/** Where to land, and the cookie is spent: one connection, one landing. */
export async function back(eventId: string | null, outcome: CanvaOutcome): Promise<NextResponse> {
  (await cookies()).delete({ name: CANVA_EVENT_COOKIE, path: CANVA_EVENT_COOKIE_PATH });
  return land(
    eventId === null
      ? `/?canva=${outcome}`
      : `/events/${encodeURIComponent(eventId)}/edit?canva=${outcome}#details`,
  );
}

/**
 * What Canva sent back. `cancelled` is Canva's `error=access_denied` (the
 * person said no, or closed the consent); anything else unreadable is `failed`.
 */
export function readCallback(
  params: URLSearchParams,
): { ok: true; code: string; state: string } | { ok: false; outcome: CanvaOutcome } {
  if (params.get('error') === 'access_denied') return { ok: false, outcome: 'cancelled' };
  const parsed = CanvaCallbackSchema.safeParse({
    code: params.get('code') ?? undefined,
    state: params.get('state') ?? undefined,
  });
  return parsed.success
    ? { ok: true, code: parsed.data.code, state: parsed.data.state }
    : { ok: false, outcome: 'failed' };
}

/** Hand the code to `api-core`, which alone holds the client secret, and land. */
export async function complete(
  request: Request,
  callback: { code: string; state: string },
  accessToken: string,
): Promise<NextResponse> {
  const fallback = await startedFrom();
  try {
    const result = CanvaCallbackResultSchema.safeParse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/me/canva/callback',
        body: { code: callback.code, state: callback.state },
        accessToken,
        forward: forwardedFrom(request),
      }),
    );
    return await back(result.success ? (result.data.eventId ?? fallback) : fallback, 'connected');
  } catch {
    return await back(fallback, 'failed');
  }
}
