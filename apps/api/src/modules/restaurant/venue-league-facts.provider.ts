/** `VENUE_LEAGUE_FACTS` over `VenueLeagueStore.findLeague` (TASK-248, q1401). */

import { Injectable } from '@nestjs/common';

import type { VenueLeagueFact, VenueLeagueFactsPort } from './venue-league-facts.port.js';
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
}
