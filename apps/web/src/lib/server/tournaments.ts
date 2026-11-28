import 'server-only';

/**
 * Tournaments as the consumer pages read them (TASK-244e · `TRN-1`, `TRN-9`;
 * feature map §14a; the API's `modules/tournament/README.md` routes table).
 *
 * - **Parsed, never cast**: every body goes through the strict contracts views
 *   (`TournamentViewSchema`, `TournamentPublicEntryViewSchema`,
 *   `TournamentStageViewSchema`, `MyTournamentEntryViewSchema`,
 *   `TournamentManageViewSchema`, TASK-244i's browse page, ruleset list and
 *   fee bills, and the scoring layer's `TournamentMatchDetailViewSchema` and
 *   `TournamentStandingsViewSchema`).
 * - **A token goes with a public read when there is one**, and an expired one is
 *   retried as a visitor, so a public page never becomes an error page.
 * - **404 is an answer** (`null`): a draft, a switched-off sport or somebody
 *   else's tournament. A list read that fails is an empty list with `ok: false`,
 *   so a page can say "could not be read" rather than "you have none".
 */

import { cache } from 'react';
import { z } from 'zod';
import {
  MyTournamentEntryViewSchema,
  MyTournamentFeeBillsViewSchema,
  TournamentBrowsePageSchema,
  TournamentCourtGroupsViewSchema,
  TournamentManageViewSchema,
  TournamentLeaderboardViewSchema,
  TournamentCircuitViewSchema,
  TournamentCircuitLeagueWeekViewSchema,
  TournamentCircuitSummarySchema,
  TournamentOfflineScoreViewSchema,
  TournamentRotatingViewSchema,
  TournamentSwissViewSchema,
  TournamentScorecardsViewSchema,
  TournamentGolfMatchCardViewSchema,
  TournamentTieViewSchema,
  TournamentMatchDetailViewSchema,
  TournamentPublicEntryViewSchema,
  TournamentRulesetSummarySchema,
  TournamentStageViewSchema,
  TournamentStandingsViewSchema,
  TournamentViewSchema,
  TournamentVenueHoldViewSchema,
  VenueResultSchema,
  VenueSearchQuerySchema,
  type MyTournamentEntryView,
  type MyTournamentFeeBillsView,
  type TournamentBrowsePage,
  type TournamentCourtGroups,
  type TournamentLeaderboardView,
  type TournamentCircuitView,
  type TournamentCircuitLeagueWeekView,
  type TournamentCircuitSummary,
  type TournamentOfflineScoreView,
  type TournamentRotatingView,
  type TournamentSwissView,
  type TournamentScorecardsView,
  type TournamentGolfMatchCardView,
  type TournamentTieView,
  type TournamentManageView,
  type TournamentMatchDetailView,
  type TournamentPublicEntryView,
  type TournamentRulesetSummary,
  type TournamentSport,
  type TournamentStageView,
  type TournamentStandingsView,
  type TournamentVenueHoldView,
  type TournamentView,
  type VenueResult,
} from '@jeiger/contracts';

import {
  browseQueryOf,
  BROWSE_PAGE_SIZE,
  TournamentPageSchema,
  type BrowseFilter,
} from '@/lib/tournament-view';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

const tournamentPath = (tournamentId: string): string =>
  `/tournaments/${encodeURIComponent(tournamentId)}`;

function parsed<T>(path: string, schema: z.ZodType<T>, payload: unknown): T {
  const result = schema.safeParse(payload);
  if (!result.success) {
    throw new Error(`The API answered ${path} with a shape this app does not recognise.`);
  }
  return result.data;
}

/** A `@Public()` read, as this viewer when signed in; `null` on a 404. */
async function readPublic<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  const token = await accessToken();
  const forward = await forwardedFromHeaders();
  const attempt = async (withToken: string | undefined): Promise<T> =>
    parsed(path, schema, await apiFetch<unknown>({ path, accessToken: withToken, forward }));
  try {
    return await attempt(token);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 404) return null;
    if (error.status === 401 && token !== undefined) {
      try {
        return await attempt(undefined);
      } catch (retry) {
        if (retry instanceof ApiError && retry.status === 404) return null;
        throw retry;
      }
    }
    throw error;
  }
}

/** A read of the caller's own; `null` signed out and on a 401/403/404. */
async function readMine<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  const token = await accessToken();
  if (token === undefined) return null;
  try {
    return parsed(
      path,
      schema,
      await apiFetch<unknown>({ path, accessToken: token, forward: await forwardedFromHeaders() }),
    );
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) return null;
    throw error;
  }
}

/** `GET /tournaments/:id` — a published tournament and its divisions. Cached per request. */
export const publicTournament = cache(
  async (tournamentId: string): Promise<TournamentView | null> =>
    readPublic(tournamentPath(tournamentId), TournamentViewSchema),
);

/** `GET …/divisions/:divisionId/entries` — by name only; none on a 404. */
export async function divisionEntries(
  tournamentId: string,
  divisionId: string,
): Promise<readonly TournamentPublicEntryView[]> {
  return (
    (await readPublic(
      `${tournamentPath(tournamentId)}/divisions/${encodeURIComponent(divisionId)}/entries`,
      z.array(TournamentPublicEntryViewSchema),
    )) ?? []
  );
}

/** `GET …/divisions/:divisionId/draw` — stages and matches; empty before the lock. */
export async function divisionDraw(
  tournamentId: string,
  divisionId: string,
): Promise<readonly TournamentStageView[]> {
  return (
    (await readPublic(
      `${tournamentPath(tournamentId)}/divisions/${encodeURIComponent(divisionId)}/draw`,
      z.array(TournamentStageViewSchema),
    )) ?? []
  );
}

export interface ListRead<T> {
  readonly ok: boolean;
  readonly items: readonly T[];
}

/** `GET /me/tournaments` — the tournaments this account organizes, newest first. */
export async function myOrganizedTournaments(): Promise<ListRead<TournamentView>> {
  try {
    const page = await readMine('/me/tournaments?limit=100', TournamentPageSchema);
    return page === null ? { ok: false, items: [] } : { ok: true, items: page.items };
  } catch {
    return { ok: false, items: [] };
  }
}

/** `GET /me/tournament-entries` — every entry this account is on. Cached per request. */
export const myTournamentEntries = cache(async (): Promise<ListRead<MyTournamentEntryView>> => {
  try {
    const items = await readMine('/me/tournament-entries', z.array(MyTournamentEntryViewSchema));
    return items === null ? { ok: false, items: [] } : { ok: true, items };
  } catch {
    return { ok: false, items: [] };
  }
});

/** `GET /me/tournaments/:id` — the organizer's read; `null` for anybody else. */
export const manageTournament = cache(
  async (tournamentId: string): Promise<TournamentManageView | null> =>
    readMine(`/me/tournaments/${encodeURIComponent(tournamentId)}`, TournamentManageViewSchema),
);

/**
 * TASK-244i · `GET /tournaments?open=true` — published tournaments taking
 * entries, soonest first, for anybody (signed out too). `null` when the list
 * could not be read, so the page says so rather than "none".
 */
export async function browseOpenTournaments(
  filter: BrowseFilter,
): Promise<TournamentBrowsePage | null> {
  try {
    return await readPublic(
      `/tournaments?${browseQueryOf(filter, BROWSE_PAGE_SIZE)}`,
      TournamentBrowsePageSchema,
    );
  } catch {
    return null;
  }
}

/** TASK-244i · `GET /tournament-rulesets?sport=` — the published rulesets an organizer may pick. */
export async function tournamentRulesets(
  sport: TournamentSport,
): Promise<readonly TournamentRulesetSummary[]> {
  try {
    return (
      (await readPublic(
        `/tournament-rulesets?sport=${encodeURIComponent(sport)}`,
        z.array(TournamentRulesetSummarySchema),
      )) ?? []
    );
  } catch {
    return [];
  }
}

/** TASK-244h/244i · `GET /me/tournament-fee-bills` — the organizer's fee bills and standing. */
export async function myTournamentFeeBills(): Promise<MyTournamentFeeBillsView | null> {
  try {
    return await readMine('/me/tournament-fee-bills', MyTournamentFeeBillsViewSchema);
  } catch {
    return null;
  }
}

/**
 * TASK-244d/244e · `GET /tournaments/:id/matches` — every match for the
 * organizer and staff, a player's own matches for a player, with what the
 * viewer may do (`viewer`). Signed out, or nobody to this tournament: none.
 * Cached per request (the page and the draw both read it).
 */
export const tournamentMatches = cache(
  async (tournamentId: string): Promise<ListRead<TournamentMatchDetailView>> => {
    try {
      const items = await readMine(
        `${tournamentPath(tournamentId)}/matches`,
        z.array(TournamentMatchDetailViewSchema),
      );
      return items === null ? { ok: false, items: [] } : { ok: true, items };
    } catch {
      return { ok: false, items: [] };
    }
  },
);

/**
 * TASK-244d/244e · `GET …/divisions/:divisionId/standings` — a division's pool
 * standings from final results, each row saying why it ranks there; `null` on
 * a 404 or when it could not be read, so the page says so rather than "none".
 */
export async function divisionStandings(
  tournamentId: string,
  divisionId: string,
): Promise<TournamentStandingsView | null> {
  try {
    return await readPublic(
      `${tournamentPath(tournamentId)}/divisions/${encodeURIComponent(divisionId)}/standings`,
      TournamentStandingsViewSchema,
    );
  } catch {
    return null;
  }
}

/**
 * TASK-247: a golf or bowling division's leaderboards (public, computed by the
 * API from the cards); `null` when they could not be read.
 */
export async function divisionLeaderboard(
  tournamentId: string,
  divisionId: string,
): Promise<TournamentLeaderboardView | null> {
  try {
    return await readPublic(
      `${tournamentPath(tournamentId)}/divisions/${encodeURIComponent(divisionId)}/leaderboard`,
      TournamentLeaderboardViewSchema,
    );
  } catch {
    return null;
  }
}

/**
 * TASK-247b (q1408): a golf match-play match's card as the signed-in viewer may
 * see it (staff, or a player of either side); `null` for anybody else, for a
 * match that is not golf match play, or when unreadable.
 */
export async function golfMatchCard(
  tournamentId: string,
  matchId: string,
): Promise<TournamentGolfMatchCardView | null> {
  try {
    return await readMine(
      `${tournamentPath(tournamentId)}/matches/${encodeURIComponent(matchId)}/golf-card`,
      TournamentGolfMatchCardViewSchema,
    );
  } catch {
    return null;
  }
}

/**
 * TASK-245b (q1441): a table tennis team tie as the signed-in viewer may see it
 * (staff, or a player of either team); `null` for anybody else, for a match that
 * is not a tie, or when unreadable.
 */
export async function teamTie(
  tournamentId: string,
  matchId: string,
): Promise<TournamentTieView | null> {
  try {
    return await readMine(
      `${tournamentPath(tournamentId)}/matches/${encodeURIComponent(matchId)}/tie`,
      TournamentTieViewSchema,
    );
  } catch {
    return null;
  }
}

/**
 * TASK-247: a division's cards as the signed-in viewer may see them (staff, or a
 * player of the division); `null` for anybody else or when unreadable.
 */
export async function divisionScorecards(
  tournamentId: string,
  divisionId: string,
): Promise<TournamentScorecardsView | null> {
  try {
    return await readMine(
      `${tournamentPath(tournamentId)}/divisions/${encodeURIComponent(divisionId)}/scorecards`,
      TournamentScorecardsViewSchema,
    );
  } catch {
    return null;
  }
}

/**
 * TASK-248 (q1396): a Swiss division's rounds, byes and standings with their
 * tie-breaks (public); `null` when they could not be read.
 */
export async function divisionSwiss(
  tournamentId: string,
  divisionId: string,
): Promise<TournamentSwissView | null> {
  try {
    return await readPublic(
      `${tournamentPath(tournamentId)}/divisions/${encodeURIComponent(divisionId)}/swiss`,
      TournamentSwissViewSchema,
    );
  } catch {
    return null;
  }
}

/**
 * TASK-248a (q1420): a rotating-partner division's rounds, games of four and
 * individual standings (public); `null` when they could not be read.
 */
export async function divisionRotating(
  tournamentId: string,
  divisionId: string,
): Promise<TournamentRotatingView | null> {
  try {
    return await readPublic(
      `${tournamentPath(tournamentId)}/divisions/${encodeURIComponent(divisionId)}/rotating`,
      TournamentRotatingViewSchema,
    );
  } catch {
    return null;
  }
}

/** TASK-248a · `GET /me/tournament-circuits` — the circuits this account organizes, newest first. */
export async function myTournamentCircuits(): Promise<ListRead<TournamentCircuitSummary>> {
  try {
    const items = await readMine(
      '/me/tournament-circuits',
      z.array(TournamentCircuitSummarySchema),
    );
    return items === null ? { ok: false, items: [] } : { ok: true, items };
  } catch {
    return { ok: false, items: [] };
  }
}

/**
 * TASK-248a (q1402) · `GET /tournaments/:id/offline-scores` — the queued scores
 * kept as conflicts, for the organizer or a director; `null` when the read is
 * refused (not theirs, or offline scoring off) or failed.
 */
export async function offlineScoreConflicts(
  tournamentId: string,
): Promise<readonly TournamentOfflineScoreView[] | null> {
  try {
    return await readMine(
      `${tournamentPath(tournamentId)}/offline-scores?status=conflict`,
      z.array(TournamentOfflineScoreViewSchema),
    );
  } catch {
    return null;
  }
}

/**
 * TASK-248 (q1400): a season circuit, its stops and its points table (public
 * while circuits are on); `null` when there is none to show.
 */
export async function tournamentCircuit(circuitId: string): Promise<TournamentCircuitView | null> {
  try {
    return await readPublic(
      `/tournament-circuits/${encodeURIComponent(circuitId)}`,
      TournamentCircuitViewSchema,
    );
  } catch {
    return null;
  }
}

/**
 * TASK-248c (q1426) · `GET /tournament-circuits/:id/stops/:stopId/league-week` —
 * the week a stop names and the courts and window its booking holds, for the
 * circuit's organizer; `null` for anybody else or when it could not be read, so
 * the console says so rather than "not booked".
 */
export async function circuitStopLeagueWeek(
  circuitId: string,
  stopId: string,
): Promise<TournamentCircuitLeagueWeekView | null> {
  try {
    return await readMine(
      `/tournament-circuits/${encodeURIComponent(circuitId)}/stops/${encodeURIComponent(stopId)}/league-week`,
      TournamentCircuitLeagueWeekViewSchema,
    );
  } catch {
    return null;
  }
}

/**
 * TASK-246a (q1384) · `GET /tournaments/:id/court-groups` — the courts that share
 * one floor, for the organizer or a director; `null` for anybody else or when it
 * could not be read, so the console says so rather than "none".
 */
export async function tournamentCourtGroups(
  tournamentId: string,
): Promise<TournamentCourtGroups | null> {
  try {
    const view = await readMine(
      `${tournamentPath(tournamentId)}/court-groups`,
      TournamentCourtGroupsViewSchema,
    );
    return view === null ? null : view.courtGroups;
  } catch {
    return null;
  }
}

/**
 * TASK-247c (q1412, q1417) · `GET /tournaments/:id/venue-holds` — every request
 * the tournament made to a venue (the organizer or a director). `ok: false`
 * when it could not be read, so the console says so rather than "none".
 */
export async function tournamentVenueHolds(
  tournamentId: string,
): Promise<{ readonly ok: boolean; readonly items: readonly TournamentVenueHoldView[] }> {
  try {
    const items = await readMine(
      `${tournamentPath(tournamentId)}/venue-holds`,
      z.array(TournamentVenueHoldViewSchema),
    );
    return items === null ? { ok: false, items: [] } : { ok: true, items };
  } catch {
    return { ok: false, items: [] };
  }
}

const VenueSearchPageSchema = z
  .object({ items: z.array(VenueResultSchema), hasMore: z.boolean() })
  .strict();

/** The most venues the console's search lists. */
const VENUE_SEARCH_LIMIT = 10;

/**
 * TASK-247c (q1417) · `GET /businesses/venues?q=` — the public venue search, as
 * a visitor reads it, for the organizer to pick the course or bowling centre a
 * round is asked of. Only bookable venues that offer something (a venue type)
 * are kept: the request names one of its offers. `null` when the search could
 * not be read.
 */
export async function venueSearch(query: string): Promise<readonly VenueResult[] | null> {
  const checked = VenueSearchQuerySchema.safeParse({ q: query, limit: VENUE_SEARCH_LIMIT });
  if (!checked.success || checked.data.q === undefined) return [];
  const params = new URLSearchParams({ q: checked.data.q, limit: String(VENUE_SEARCH_LIMIT) });
  const path = `/businesses/venues?${params.toString()}`;
  try {
    const page = parsed(
      path,
      VenueSearchPageSchema,
      await apiFetch<unknown>({ path, forward: await forwardedFromHeaders() }),
    );
    return page.items.filter((venue) => venue.venueTypes.length > 0 && venue.bookable !== false);
  } catch {
    return null;
  }
}
