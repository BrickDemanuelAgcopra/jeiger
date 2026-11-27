/**
 * `VENUE_LEAGUE_FACTS` over `VenueLeagueStore.findLeague` (TASK-248, q1401) and
 * `VenueLeagueStore.bookedWeek` (TASK-248b, q1426).
 */

import { Injectable } from '@nestjs/common';

import type {
  VenueLeagueFact,
  VenueLeagueFactsPort,
  VenueLeagueWeekFact,
} from './venue-league-facts.port.js';
import { VenueLeagueStore } from './venue-league.store.js';

@Injectable()
export class VenueLeagueFactsProvider implements VenueLeagueFactsPort {
  constructor(private readonly store: VenueLeagueStore) {}

  async leagueFor(leagueId: string): Promise<VenueLeagueFact | null> {
    const row = await this.store.findLeague(leagueId);
    if (row === null) return null;
    return {
      leagueId: row.id,
      seriesId: row.seriesId,
      businessId: row.businessId,
      organizerUserId: row.organizerUserId,
      status: row.status,
      weeks: row.weeks,
    };
  }

  async weekOf(leagueId: string, week: number): Promise<VenueLeagueWeekFact | null> {
    const row = await this.store.bookedWeek(leagueId, week);
    if (row === null) return null;
    return {
      leagueId,
      week,
      units: row.unitLabels,
      startsAt: row.slotStart,
      endsAt: row.slotEnd,
    };
  }
}
