/**
 * `GET /api/health` — the container's liveness probe.
 *
 * `infra/docker/web.Dockerfile` names this route in its `HEALTHCHECK`, and Next
 * has no built-in health route, so this app supplies one.
 *
 * ## It answers for *this* process and does not call the API
 *
 * A health check that failed when a dependency was down would take the console
 * out during an API incident — which is precisely when somebody needs to reach
 * `/system/health` to find out what is wrong. The API has its own
 * `/health/ready` and its own probe; this one answers "is this Node process
 * serving HTTP", which is the only question a kubelet is asking here.
 *
 * ## It is unguarded, deliberately, and the allow-list does not reach it
 *
 * `proxy.ts`'s matcher excludes `/api`, so the proxy — and with it
 * `ADMIN_IP_ALLOWLIST` — never runs for this route. That is the behaviour a
 * probe needs: a kubelet's address is the pod network's, which nobody would
 * think to put in an allow-list of office ranges, and a liveness check that
 * 404ed would restart the pod forever.
 *
 * The same exclusion applies to the BFF routes beside it, which is why each of
 * them carries its own CSRF and session checks rather than leaning on the
 * proxy. The allow-list narrows who can reach the *console*; it was never the
 * authorisation, and `lib/ip-allowlist.ts` says so at more length.
 */

import { NextResponse } from 'next/server';

export function GET(): NextResponse {
  return NextResponse.json(
    { status: 'ok', service: 'web-admin' },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
