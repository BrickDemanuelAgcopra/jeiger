/**
 * `VENUE_LEAGUE_FACTS` — what another module may know about a venue league
 * (TASK-243m) without reading `venue_leagues` (TASK-248, PRD §12 q1401).
 *
 * A tournament circuit may name the league its season is played in; the
 * tournament module asks this port who organizes the league and whether it
 * stands, and nothing more. Read-only: a circuit never books or charges a week.
 */

import type { VenueLeagueStatus } from '@jeiger/contracts';

export interface VenueLeagueFact {
  readonly leagueId: string;
  readonly seriesId: string;
  readonly businessId: string;
  /** `null` once the organizer's account is erased. */
  readonly organizerUserId: string | null;
  readonly status: VenueLeagueStatus;
  readonly weeks: number;
}

export interface VenueLeagueFactsPort {
  /** The league, whatever its status, or `null`. */
  leagueFor(leagueId: string): Promise<VenueLeagueFact | null>;
}

export const VENUE_LEAGUE_FACTS = Symbol.for('jeiger:restaurant:venue-league-facts');
