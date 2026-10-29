/**
 * `GET /api/canva/callback` — where Canva sends the browser back after consent
 * (TASK-177 · `EVT-18`; PRD §12 q1269, q1286). Registered at Canva for
 * jeiger.com, staging.jeiger.com and 127.0.0.1:3000.
 *
 * It holds no secret and exchanges nothing: it **forwards** `code` and `state`
 * server-side to `POST /me/canva/callback` with the session that started the
 * flow, and `api-core` — the one process with `CANVA_CLIENT_SECRET` — does the
 * token exchange. The state was minted for this account and is refused for any
 * other, so a link planted elsewhere connects nothing.
 *
 * The code and state are never logged or echoed. The browser is sent on with a
 * **relative** `303` (never one built from `request.url`, which is the
 * server's own bind address behind the proxy) to the event's edit page (its
 * details, where the cover and Design with Canva are), or to
 * the home page when the flow started elsewhere, with a one-word outcome;
 * `no-referrer` keeps the code out of the next request's `Referer`.
 */

import { NextResponse } from 'next/server';
import { CanvaCallbackResultSchema, CanvaCallbackSchema } from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFrom } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

function land(path: string): NextResponse {
  return new NextResponse(null, {
    status: 303,
    headers: { Location: path, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}

function back(eventId: string | null, outcome: 'connected' | 'failed'): NextResponse {
  return land(
    eventId === null
      ? `/?canva=${outcome}`
      : `/events/${encodeURIComponent(eventId)}/edit?canva=${outcome}#details`,
  );
}

export async function GET(request: Request): Promise<NextResponse> {
  const params = new URL(request.url).searchParams;
  const parsed = CanvaCallbackSchema.safeParse({
    code: params.get('code') ?? undefined,
    state: params.get('state') ?? undefined,
  });
  const token = await accessToken();
  if (!parsed.success || token === undefined) return back(null, 'failed');

  try {
    const result = CanvaCallbackResultSchema.safeParse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/me/canva/callback',
        body: parsed.data,
        accessToken: token,
        forward: forwardedFrom(request),
      }),
    );
    return back(result.success ? result.data.eventId : null, 'connected');
  } catch {
    return back(null, 'failed');
  }
}
