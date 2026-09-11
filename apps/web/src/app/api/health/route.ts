/**
 * `GET /api/health` — the container's liveness probe.
 *
 * `infra/docker/web.Dockerfile` names this route in its `HEALTHCHECK`:
 *
 * ```
 * CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/api/health')…"
 * ```
 *
 * Next has no built-in health route, so P28 supplies it.
 *
 * ## It answers for *this* process and does not call the API
 *
 * A health check that failed when a dependency was down would take the web tier
 * out during an API incident — turning a degraded service into an unreachable
 * one, and taking the sign-in page offline with it. The API has its own
 * `/health/ready` and its own probe; this one answers "is this Node process
 * serving HTTP", which is the only question a kubelet is asking here.
 *
 * That is the same rule `apps/api` follows: boot never depends on a store being
 * reachable, and readiness gates traffic separately.
 *
 * ## No `export const dynamic`
 *
 * Under `cacheComponents` every route is dynamic unless it opts into `"use
 * cache"`, and the segment config is rejected outright as redundant. The
 * `Cache-Control: no-store` below is the part that still matters: it stops an
 * intermediary caching a health check, which would make it answer for a pod
 * that is no longer there.
 */

import { NextResponse } from 'next/server';

export function GET(): NextResponse {
  return NextResponse.json(
    { status: 'ok', service: 'web-consumer' },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
