/**
 * `POST /api/ads/clicks` — a sponsored unit's click, as a beacon (TASK-094a ·
 * `ADS-1`; P79's `POST /ads/clicks { impressionId }`).
 *
 * ## Why a beacon, and why through the BFF
 *
 * The click happens on a link that is already navigating, so the report must
 * survive the page going away: `navigator.sendBeacon` is the one request a
 * browser promises to finish. And the API judges a click's validity by the
 * client address and the edge's country (a click from another address than the
 * impression's is counted, never charged — q509), which only a request this app
 * forwards with `forwardedFrom(request)` carries — the analytics beacon's
 * reasoning (`app/api/analytics/events/route.ts`).
 *
 * ## Same-origin, no CSRF token, and the session when there is one
 *
 * A beacon cannot set a header, so there is no token to send. Nothing here acts
 * for anybody that anybody could not already do — the API route is
 * `@Public()` and answers a valid and an invalid click identically — and the
 * same-origin check keeps other sites from spending this app's forwarding. The
 * access token is attached when the visitor is signed in, because the API keys
 * its per-viewer rules on the account where there is one.
 *
 * ## The answer is read by nobody
 *
 * The destination the API answers is the page the link is already opening, so
 * this answers a bare status and never retries.
 */

import { NextResponse } from 'next/server';
import { AdClickRequestSchema } from '@jeiger/contracts';

import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom } from '@/lib/server/bff';
import { assertSameOrigin, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

/** `{ "impressionId": "<22 characters>" }` is about forty bytes. */
const MAX_BYTES = 256;

function bare(status: number): NextResponse {
  return new NextResponse(null, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    await assertSameOrigin();
  } catch (error) {
    if (error instanceof CsrfError) return bare(403);
    throw error;
  }

  const text = await request.text();
  if (text.length === 0 || text.length > MAX_BYTES) return bare(400);

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return bare(400);
  }
  const click = AdClickRequestSchema.safeParse(body);
  if (!click.success) return bare(400);

  const token = await accessToken();
  try {
    const response = await rawApiFetch({
      method: 'POST',
      path: '/ads/clicks',
      body: click.data,
      ...(token === undefined ? {} : { accessToken: token }),
      forward: forwardedFrom(request),
      platform: 'web',
    });
    return bare(response.ok ? 202 : response.status);
  } catch {
    return bare(502);
  }
}
