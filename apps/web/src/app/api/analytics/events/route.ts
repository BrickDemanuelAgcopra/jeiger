/**
 * `POST /api/analytics/events` — the browser's beacon (P89 · TASK-089b ·
 * `ANA-1`, `HOME-6`; feature map §34 "page views … website clicks, calls,
 * directions, traffic source").
 *
 * ## Why through the BFF
 *
 * `POST /analytics/events` stamps each batch with the **country the edge placed
 * the request in** and counts nobody (PRD §12 q711). A browser posting to the
 * API origin directly would arrive with no edge headers this app can vouch for,
 * so every view would land in the "no region" slice; posting here and
 * forwarding `forwardedFrom(request)` is what carries the geo and the client
 * address the API's throttle keys on.
 *
 * ## Same-origin, and no CSRF token
 *
 * `navigator.sendBeacon` cannot set a header, so there is no token to send —
 * and nothing here acts for anybody: the API records an anonymous count and
 * never an account (it is `@Public()`, and a forged view is exactly what
 * anybody could already post to it). The same-origin check keeps other sites
 * from spending this app's forwarding on their visitors.
 *
 * ## It never fails the page
 *
 * A beacon's answer is read by nobody. Everything that is not a batch the
 * contracts schema accepts is `400`; anything the API says is passed through
 * as a bare status; nothing is retried here.
 */

import { NextResponse } from 'next/server';
import { AnalyticsBatchSchema } from '@jeiger/contracts';

import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom } from '@/lib/server/bff';
import { assertSameOrigin, CsrfError } from '@/lib/server/csrf';

/** A batch is at most 25 small events; anything larger is not a beacon. */
const MAX_BYTES = 8_192;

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
  const batch = AnalyticsBatchSchema.safeParse(body);
  if (!batch.success) return bare(400);

  try {
    const response = await rawApiFetch({
      method: 'POST',
      path: '/analytics/events',
      body: batch.data,
      forward: forwardedFrom(request),
      platform: 'web',
    });
    return bare(response.ok ? 202 : response.status);
  } catch {
    return bare(502);
  }
}
