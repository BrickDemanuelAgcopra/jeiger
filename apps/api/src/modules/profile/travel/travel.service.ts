/**
 * Travel Mode — `GEO-3` (P70 · TASK-070; feature map §4 "Change city
 * (premium)", §15; ADR-078).
 *
 * A dater on Travel Mode is **placed** in a catalogued city: their candidate
 * feed is centred there and their people document says they are there, so the
 * daters of that city see them (`DatingProfilesService` reads this row). It is
 * a property of the dating profile, which is why it lives here rather than in
 * `modules/geo`: geo owns the catalogue, this module owns where a person
 * appears.
 *
 * - **Setting it is the paid capability** — `@Requires('geo.travel_mode')` on
 *   the route, which is `can()` with the `travel_mode` flag, the geo rules and
 *   the plan cell. It is asked when the dater makes the choice (the P44 rule
 *   for a capability exercised on their behalf later), and PRD §12 q414
 *   records what a later lapse of the plan should do.
 * - **Leaving it is never gated**, like turning Date Mode off: nobody may be
 *   stuck appearing in a city they left.
 * - **The destination must be offered** by the catalogue when it is set; one
 *   taken off the catalogue later reads as "not travelling" at the next read.
 *
 * No duration: no document gives Travel Mode one, so it lasts until the dater
 * comes home (q414).
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { MyTravel } from '@jeiger/contracts';

import { TravelCatalogService } from '../../geo/travel/travel-catalog.service.js';
import { ProfileEvents } from '../profile.events.js';
import { ProfileTravelRow } from './profile-travel.entity.js';

/** The city is not an enabled Travel Mode destination. */
export class NotADestinationError extends Error {
  constructor() {
    super('That city is not a Travel Mode destination.');
    this.name = 'NotADestinationError';
  }
}

@Injectable()
export class TravelService {
  private readonly logger = new Logger(TravelService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly catalog: TravelCatalogService,
    private readonly events: ProfileEvents,
  ) {}

  async current(userId: string): Promise<MyTravel> {
    const row = await this.dataSource
      .getRepository(ProfileTravelRow)
      .findOne({ where: { userId } });
    if (row === null) return { active: false, city: null, startedAt: null };
    const city = await this.catalog.offered(row.locationId);
    return city === null
      ? { active: false, city: null, startedAt: null }
      : { active: true, city, startedAt: row.startedAt.toISOString() };
  }

  async set(userId: string, locationId: string, now: Date = new Date()): Promise<MyTravel> {
    const city = await this.catalog.offered(locationId);
    if (city === null) throw new NotADestinationError();

    await this.dataSource
      .getRepository(ProfileTravelRow)
      .upsert({ userId, locationId, startedAt: now }, ['userId']);
    await this.announce(userId);
    return { active: true, city, startedAt: now.toISOString() };
  }

  /** Come home. Idempotent. */
  async clear(userId: string): Promise<void> {
    const result = await this.dataSource.getRepository(ProfileTravelRow).delete({ userId });
    if ((result.affected ?? 0) > 0) await this.announce(userId);
  }

  /**
   * `profile.updated` (`change: 'travel'`) reindexes the people document, so
   * the destination's daters see the traveller. Best effort, like the Date
   * Mode toggle: the choice is committed, and a missed event costs a stale
   * document until the next reindex.
   */
  private async announce(userId: string): Promise<void> {
    try {
      await this.events.publish({ userId, change: 'travel' });
    } catch (error) {
      this.logger.error(
        `could not publish profile.updated for ${userId}'s travel: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
