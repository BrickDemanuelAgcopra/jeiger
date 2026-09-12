import 'server-only';

/**
 * The Health console's read, and the Dashboard's first tile (feature map §40
 * System ▸ Health).
 *
 * ## `/health/ready` answers 503 when it is not ready, and that is the point
 *
 * A Terminus readiness check returns **503** with a body describing which
 * indicator failed. So this cannot go through `apiFetch`, which throws on any
 * non-2xx: a down database is exactly the case the screen exists to render, and
 * turning it into an exception would show an error page instead of the answer.
 *
 * `rawApiFetch` plus a parse of either status is the shape. The one thing that
 * is still a failure is not reaching the API at all — and that renders as its
 * own state rather than as "everything is down", because those are different
 * facts and only one of them means the data stores are fine.
 *
 * ## It is `@Public()`, and the console still sends the token
 *
 * The route needs no authentication, but every other call this app makes does,
 * and a code path that dropped the header for one endpoint is a code path
 * somebody later copies. The API ignores it.
 */

import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

/** Terminus's per-indicator result: `up`, or `down` with a message. */
export interface HealthIndicator {
  readonly name: string;
  readonly status: string;
  /** Terminus puts the failure text on the indicator; absent when it is up. */
  readonly message?: string;
}

export type HealthOutcome =
  | { readonly kind: 'ready'; readonly indicators: readonly HealthIndicator[] }
  | { readonly kind: 'degraded'; readonly indicators: readonly HealthIndicator[] }
  /** The API itself did not answer — which says nothing about the stores. */
  | { readonly kind: 'unreachable' };

/**
 * The four store checks `apps/api`'s `HealthController` runs: PostgreSQL,
 * Cassandra, Redis and OpenSearch.
 *
 * Terminus runs them concurrently, so this is one round trip rather than four.
 */
export async function readiness(): Promise<HealthOutcome> {
  const token = await accessToken();

  let response: Response;
  try {
    response = await rawApiFetch({
      path: '/health/ready',
      accessToken: token,
      forward: await forwardedFromHeaders(),
      // Shorter than the default: a readiness probe that takes ten seconds has
      // already told the operator what they needed to know.
      timeoutMs: 5_000,
    });
  } catch {
    return { kind: 'unreachable' };
  }

  const payload = (await readJson(response)) as
    { info?: Record<string, { status?: string }>; error?: Record<string, unknown> } | undefined;

  if (payload === undefined) return { kind: 'unreachable' };

  const indicators = toIndicators(payload);
  return { kind: response.ok ? 'ready' : 'degraded', indicators };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    const text = await response.text();
    return text.length === 0 ? undefined : (JSON.parse(text) as unknown);
  } catch {
    return undefined;
  }
}

/**
 * Terminus's `{ info, error, details }` flattened to a list.
 *
 * `details` holds both halves, so it is the one to read — `info` omits the
 * failing indicators and `error` omits the healthy ones, and a screen built
 * from either shows half the picture.
 */
function toIndicators(payload: unknown): readonly HealthIndicator[] {
  if (typeof payload !== 'object' || payload === null) return [];

  const details = (payload as { details?: unknown }).details;
  const source = typeof details === 'object' && details !== null ? details : payload;

  return Object.entries(source as Record<string, unknown>)
    .filter((entry): entry is [string, Record<string, unknown>] => {
      const [, value] = entry;
      return typeof value === 'object' && value !== null && 'status' in value;
    })
    .map(([name, value]) => {
      const message = value['message'];
      // Built rather than spread: `message` is absent on a healthy indicator
      // and `exactOptionalPropertyTypes` distinguishes absent from undefined.
      const indicator: { name: string; status: string; message?: string } = {
        name,
        status: typeof value['status'] === 'string' ? value['status'] : 'unknown',
      };
      if (typeof message === 'string') indicator.message = message;
      return indicator;
    });
}
