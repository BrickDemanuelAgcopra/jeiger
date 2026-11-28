import 'server-only';

/**
 * TASK-248d (`TRN-12`, PRD §12 q1453) · `GET /tournament-ratings/:userId` — a
 * member's JEIGER ratings, one per sport: JEIGER's own Glicko-2 rating, never a
 * DUPR, UTR or USATT rating. Parsed with the strict contracts view. `null` when
 * there is nothing to show — signed out, the switch off (404), a block between
 * the two people (404) or an answer that could not be read — so a profile
 * simply leaves the section out.
 */

import { TournamentRatingsResponseSchema, type TournamentRatingsResponse } from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

export async function tournamentRatingsOf(
  userId: string,
): Promise<TournamentRatingsResponse | null> {
  const token = await accessToken();
  if (token === undefined) return null;
  try {
    const payload = await apiFetch<unknown>({
      path: `/tournament-ratings/${encodeURIComponent(userId)}`,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    const result = TournamentRatingsResponseSchema.safeParse(payload);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
