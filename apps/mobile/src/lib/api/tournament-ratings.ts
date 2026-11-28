/**
 * TASK-248d (`TRN-12`, PRD §12 q1453) · `GET /tournament-ratings/:userId` — a
 * member's JEIGER ratings, one per sport (JEIGER's own, never DUPR, UTR or
 * USATT). Parsed with the strict contracts view. It never throws: `null` when
 * there is nothing to show — the switch off or a block (both 404), or any
 * failure — so the profile simply leaves the section out.
 */

import { TournamentRatingsResponseSchema, type TournamentRatingsResponse } from '@jeiger/contracts';

import { api } from './client';

export async function tournamentRatings(userId: string): Promise<TournamentRatingsResponse | null> {
  try {
    return await api(
      { path: `/tournament-ratings/${encodeURIComponent(userId)}` },
      TournamentRatingsResponseSchema,
    );
  } catch {
    return null;
  }
}
