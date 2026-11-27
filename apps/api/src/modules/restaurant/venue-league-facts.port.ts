/**
 * `VENUE_LEAGUE_FACTS` — what another module may know about a venue league
 * (TASK-243m) without reading `venue_leagues` (TASK-248, PRD §12 q1401).
 *
 * A tournament circuit may name the league its season is played in; the
 * tournament module asks this port who organizes the league and whether it
 * stands, and nothing more. Read-only: a circuit never books or charges a week.
 *
 * TASK-248b (q1424, q1426): a circuit stop may be played **in** one of the
 * league's weeks; `weekOf` answers the courts and the window that week's
 * booking already holds, which the tournament scheduler takes as the stop's
 * courts and times. It answers a booking the venue accepted and nothing else —
 * never a second booking, and nothing the tournament module writes back.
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

/** TASK-248b (q1426): what one league week's accepted booking holds. */
export interface VenueLeagueWeekFact {
  readonly leagueId: string;
  readonly week: number;
  /** The booked units' labels (the courts), in the venue's layout order. */
  readonly units: readonly string[];
  /** The booking's slot, half-open. */
  readonly startsAt: Date;
  readonly endsAt: Date;
}

export interface VenueLeagueFactsPort {
  /** The league, whatever its status, or `null`. */
  leagueFor(leagueId: string): Promise<VenueLeagueFact | null>;
  /**
   * TASK-248b (q1426): week `week` of a league that is not cancelled, when its
   * booking stands accepted; `null` for no such week, a week not (or no longer)
   * booked, or a cancelled league.
   */
  weekOf(leagueId: string, week: number): Promise<VenueLeagueWeekFact | null>;
}

export const VENUE_LEAGUE_FACTS = Symbol.for('jeiger:restaurant:venue-league-facts');
