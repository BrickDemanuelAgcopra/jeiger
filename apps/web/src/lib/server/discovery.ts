import 'server-only';

/**
 * `SRCH-4`'s discovery shelves — feature map §5 row 6 (P83d · TASK-083d).
 *
 * `GET /discovery`, `GET /discovery/interests` and `GET /discovery/related`:
 * three routes because §5's eight names have three shapes. All three are
 * `@Public()`.
 *
 * ## A shelf does not paginate, and the surface must not pretend otherwise
 *
 * A shelf answers `limit` items and no cursor (PRD §12 q577): promising a
 * position in an ordering that rotates daily and moves when a reader joins a
 * group is a promise nothing can keep. So "see all" deep-links into `/search`
 * with equivalent filters — a page that already exists and already pages
 * correctly — rather than asking for more of the shelf.
 *
 * ## With no `recommendation.weights` row a shelf is a daily shuffle
 *
 * Which is the shipped state, the key having no default. `seedDay` is what
 * makes that visible: two readers of one market see the same order on one day
 * and a different one tomorrow. A surface built against a fresh database
 * therefore sees no ordering change when weights are written **unless it
 * re-reads**, which is worth knowing before concluding a weight did nothing.
 *
 * ## "People also search for" is not co-occurrence
 *
 * `search_query_stats` carries no account id and no session id by design
 * (PRD §12 q67), so nothing can say two phrases were typed by one reader.
 * `GET /discovery/related` answers how far two phrases' **result sets**
 * overlap. The screen says so, because "people also searched for" is a claim
 * about people and this is a claim about results (q574).
 */

import {
  DiscoveryResponseSchema,
  RelatedQueriesResponseSchema,
  SuggestedInterestsResponseSchema,
  type DiscoveryResponse,
  type DiscoveryShelfKey,
  type RelatedQuery,
  type SuggestedInterest,
} from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

/** How many cards a shelf carries. Small: a band, not a page. */
export const SHELF_SIZE = 8;

/** Every failure resolves to no shelves — a band that is missing is invisible. */
const NO_SHELVES: DiscoveryResponse = { shelves: [], seedDay: '' };

export interface ShelfRequest {
  readonly shelves: readonly DiscoveryShelfKey[];
  /**
   * The reader's point, when they have offered one.
   *
   * Without it `near_you` answers `unavailableReason: 'location_required'`
   * rather than an empty band, and the surface renders that as an invitation
   * to share a location rather than as "nothing near you" — which would be a
   * different and false statement.
   */
  readonly point?: { readonly lat: number; readonly lon: number } | undefined;
}

export async function shelves(request: ShelfRequest): Promise<DiscoveryResponse> {
  const params = new URLSearchParams();
  for (const shelf of request.shelves) params.append('shelves', shelf);
  params.set('limit', String(SHELF_SIZE));
  if (request.point !== undefined) {
    params.set('lat', String(request.point.lat));
    params.set('lon', String(request.point.lon));
  }

  try {
    const parsed = DiscoveryResponseSchema.safeParse(
      await apiFetch<unknown>({
        path: `/discovery?${params.toString()}`,
        // The region decides the pools' scales and the daily seed, and it comes
        // from the edge headers. Without them every reader is in `global`.
        forward: await forwardedFromHeaders(),
      }),
    );
    return parsed.success ? parsed.data : NO_SHELVES;
  } catch {
    return NO_SHELVES;
  }
}

/** §5's "suggested interests" — taxonomy topics, with how much sits under each. */
export async function suggestedInterests(limit = 12): Promise<readonly SuggestedInterest[]> {
  try {
    const parsed = SuggestedInterestsResponseSchema.safeParse(
      await apiFetch<unknown>({
        path: `/discovery/interests?limit=${limit}`,
        forward: await forwardedFromHeaders(),
      }),
    );
    return parsed.success ? parsed.data.interests : [];
  } catch {
    return [];
  }
}

/** Phrases whose **results** overlap this one's. See the header. */
export async function relatedQueries(phrase: string): Promise<readonly RelatedQuery[]> {
  const trimmed = phrase.trim();
  if (trimmed.length === 0) return [];

  try {
    const parsed = RelatedQueriesResponseSchema.safeParse(
      await apiFetch<unknown>({
        path: `/discovery/related?q=${encodeURIComponent(trimmed)}`,
        forward: await forwardedFromHeaders(),
      }),
    );
    return parsed.success ? parsed.data.related : [];
  } catch {
    return [];
  }
}
